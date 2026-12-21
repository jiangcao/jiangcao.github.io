"""Self-consistent Schrödinger-Poisson solution of a device cross-section.

    result = simulate(model, materials, gate_voltage=0.5, carriers="electron")

model is the app's model (dict, same as a .nano.json file); materials maps material ids to
the app's records ({category, props, extra}) and may be omitted for built-in materials.

Algorithm (predictor-corrector, Trellakis et al., J. Appl. Phys. 81, 7880 (1997)):
  1. semiclassical (Fermi-Dirac, 3-D density of states) nonlinear Poisson for a start;
  2. subbands and quantum densities n_q, p_q for the current potential phi_s;
  3. nonlinear Poisson with n(phi) = n_q exp((phi - phi_s)/kT), p(phi) = p_q exp(-(phi - phi_s)/kT);
  4. repeat 2-3 until phi changes by less than `tol`.
Energies: vacuum-level scale, E_c = -chi - phi; the semiconductor Fermi level is 0 eV
(grounded through source and drain), a gate at V_g has phi = V_g - work function.
"""
from __future__ import annotations

import base64
import math
import time

import numpy as np
import scipy.sparse as sp
from scipy.special import expit

from .constants import CM3, HB2M, KB, Q_EPS0
from .fermi import fd_half_and_derivative
from .geometry import rasterise
from .kp.params import BAND, ModelError, band_model, band_parameters, barrier_table, dos_mass
from .kp.table import CONST, KPTable
from .mesh import from_app, grid_mesh
from .poisson import PoissonSolver, stiffness
from .quantum import QuantumRegion
from .symmetry import node_maps, orbits

BUILTIN = {  # category and props of the app's built-in materials (web/js/materials.js)
    **{k: ("semiconductor", {"epsr": v["epsr"], "Eg": v["Eg"], "chi": v["chi"]}) for k, v in BAND.items()},
    "SiO2": ("dielectric", {"epsr": 3.9, "Eg": 9.0, "chi": 0.95}),
    "HfO2": ("dielectric", {"epsr": 25, "Eg": 5.8, "chi": 2.0}),
    "Al2O3": ("dielectric", {"epsr": 9.0, "Eg": 8.8, "chi": 1.0}),
    "Si3N4": ("dielectric", {"epsr": 7.5, "Eg": 5.1, "chi": 2.1}),
    "TiN": ("conductor", {"wf": 4.6}), "W": ("conductor", {"wf": 4.55}),
    "PolySi": ("conductor", {"epsr": 11.7, "wf": 4.05}), "Cu": ("conductor", {"wf": 4.65}),
    "Al": ("conductor", {"wf": 4.28}), "Air": ("gas", {"epsr": 1.0}),
}

DEFAULTS = dict(
    plane="yz",                # 'yz': cross-section x = const (carriers free along x);
                               # 'xz': longitudinal cut y = const from source to drain (free along y)
    x=None,                    # position of the plane along its normal (x, or y for 'xz', nm);
                               #   None: through the channel
    h=None,                    # grid spacing (nm); None: chosen from the model and band models
    temperature=300.0,
    gate_voltage=0.0,
    sweep=None,                # list of gate voltages: solved in order, each from the last
    voltages=None,             # {part name: V} for metals at other voltages than the gate
    carriers="electron",       # 'electron', 'hole' or 'both'
    electron_model="effective_mass",   # 'effective_mass' or 'kane8'
    hole_model="lk6",          # 'effective_mass', 'lk4', 'lk6' or 'kane8'
    orientation=None,          # {'x': [1,1,0], 'z': [0,0,1]}: crystal directions of device x and z
    states=None,               # subbands per valley (None: 8 for single-band, 16 for k.p)
    penetration=0.0,           # nm of dielectric next to the semiconductor included in the quantum region
    barrier_mass=0.5,          # effective mass in that dielectric (single-band models)
    kp_tables=None,            # {material: {carrier: [table dicts]}}: edited k.p tables (crystal frame,
                               #   E_v = 0) used instead of the ones built from the material parameters
    tol=2e-5,                  # potential convergence (V): largest update of the last iteration
    max_iter=40,
    maps=True,
    symmetry=True,             # use mirror / rotation symmetry of the cut to split the equations
)


class RequestError(ValueError):
    """A solve request that is malformed or out of bounds (reported to the client, HTTP 400)."""


MAX_PARTS = 500
MAX_LOOP_POINTS = 2000
MAX_UNKNOWNS = 600_000     # quantum unknowns (nodes x bands) per carrier type


def _finite(v, lo, hi, what):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise RequestError(f"{what} must be a number between {lo:g} and {hi:g}")
    return float(v)


def _opt(v, fn):
    return None if v is None else fn(v)


_SETTINGS = {
    "x": lambda v: _opt(v, lambda u: _finite(u, -1e4, 1e4, "x")),
    "plane": lambda v: _enum(v, ("yz", "xz"), "plane"),
    "h": lambda v: _opt(v, lambda u: _finite(u, 0.05, 2.0, "grid spacing h")),
    "temperature": lambda v: _finite(v, 1.0, 1000.0, "temperature"),
    "gate_voltage": lambda v: _finite(v, -20.0, 20.0, "gate voltage"),
    "sweep": lambda v: _opt(v, _sweep),
    "voltages": lambda v: _opt(v, _voltages),
    "carriers": lambda v: _enum(v, ("electron", "hole", "both"), "carriers"),
    "electron_model": lambda v: _enum(v, ("effective_mass", "kane8"), "electron_model"),
    "hole_model": lambda v: _enum(v, ("effective_mass", "lk4", "lk6", "kane8"), "hole_model"),
    "orientation": lambda v: _opt(v, _orientation),
    "states": lambda v: _opt(v, lambda u: int(_finite(u, 1, 128, "states"))),
    "penetration": lambda v: _finite(v, 0.0, 5.0, "penetration"),
    "barrier_mass": lambda v: _finite(v, 0.01, 10.0, "barrier_mass"),
    "tol": lambda v: _finite(v, 1e-7, 0.1, "tol"),
    "max_iter": lambda v: int(_finite(v, 1, 200, "max_iter")),
    "maps": lambda v: _enum(v, (True, False), "maps"),
    "symmetry": lambda v: _enum(v, (True, False), "symmetry"),
    "kp_tables": lambda v: _opt(v, _kp_tables),
}

MAX_KP_BANDS = 8
MAX_KP_VALLEYS = 8


def _kp_table(d, what):
    """One edited k.p table: {re, im: [13][nb][nb], bands, carriers, degeneracy, name}."""
    from .kp.table import NUM_K, KPTable

    if not isinstance(d, dict):
        raise RequestError(f"{what} must be a table record")
    try:
        re = np.asarray(d.get("re"), dtype=float)
        im = np.asarray(d.get("im", np.zeros_like(re)), dtype=float)
    except (TypeError, ValueError):
        raise RequestError(f"{what}: re and im must be arrays of numbers") from None
    if re.ndim != 3 or re.shape[0] != NUM_K or re.shape[1] != re.shape[2] or not 1 <= re.shape[1] <= MAX_KP_BANDS \
            or im.shape != re.shape:
        raise RequestError(f"{what}: re and im must have shape [13][nb][nb] with nb up to {MAX_KP_BANDS}")
    if not (np.all(np.isfinite(re)) and np.all(np.isfinite(im))) or max(np.abs(re).max(), np.abs(im).max()) > 1e4:
        raise RequestError(f"{what}: coefficients must be finite and at most 1e4")
    nb = re.shape[1]
    bands = d.get("bands") or [f"b{i}" for i in range(nb)]
    if not isinstance(bands, list) or len(bands) != nb:
        raise RequestError(f"{what}: bands must list {nb} labels")
    t = KPTable((re + 1j * im).transpose(1, 2, 0), tuple(str(b)[:16] for b in bands),
                _enum(d.get("carriers", "electron"), ("electron", "hole", "both"), f"{what} carriers"),
                _finite(d.get("degeneracy", 1), 0.001, 48, f"{what} degeneracy"), str(d.get("name", ""))[:100])
    try:
        t.check(1e-6)
    except ValueError:
        raise RequestError(f"{what} is not Hermitian: C[const] and C[a] must be Hermitian and "
                           "C[ba] the conjugate transpose of C[ab]") from None
    return t.to_dict()


def _kp_tables(v):
    if not isinstance(v, dict) or len(v) > 50:
        raise RequestError("kp_tables must map material ids to {carrier: [tables]}")
    out = {}
    for mid, per in v.items():
        if not isinstance(per, dict) or set(per) - {"electron", "hole"}:
            raise RequestError("kp_tables: each material maps 'electron' and/or 'hole' to a list of tables")
        out[str(mid)[:40]] = {}
        for carrier, tabs in per.items():
            if not isinstance(tabs, list) or not 1 <= len(tabs) <= MAX_KP_VALLEYS:
                raise RequestError(f"kp_tables: 1 to {MAX_KP_VALLEYS} tables (valleys) per carrier")
            clean = [_kp_table(t, f"k.p table {str(mid)[:40]} {carrier} {i + 1}") for i, t in enumerate(tabs)]
            if len({len(t["bands"]) for t in clean}) > 1:
                raise RequestError(f"kp_tables: the valleys of {str(mid)[:40]} need the same number of bands")
            out[str(mid)[:40]][carrier] = clean
    return out


def _enum(v, options, what):
    if v not in options or isinstance(v, bool) != isinstance(options[0], bool):
        raise RequestError(f"{what} must be one of {', '.join(map(str, options))}")
    return v


def _sweep(v):
    if not isinstance(v, list) or not 1 <= len(v) <= 101:
        raise RequestError("sweep must be a list of 1 to 101 gate voltages")
    return [_finite(u, -20.0, 20.0, "sweep voltage") for u in v]


def _voltages(v):
    if not isinstance(v, dict) or len(v) > 100:
        raise RequestError("voltages must map part names to voltages")
    return {str(k)[:100]: _finite(u, -20.0, 20.0, f"voltage of {str(k)[:40]}") for k, u in v.items()}


def _orientation(v):
    if not isinstance(v, dict) or set(v) - {"x", "z"}:
        raise RequestError("orientation must be {x: [h, k, l], z: [h, k, l]}")
    out = {}
    for k, d in v.items():
        if not isinstance(d, list) or len(d) != 3:
            raise RequestError("orientation directions need three numbers")
        out[k] = [_finite(u, -100, 100, "orientation") for u in d]
        if not any(out[k]):
            raise RequestError("orientation directions must not be zero")
    return out


def _check_loop(loop, what):
    if not isinstance(loop, list) or not 3 <= len(loop) <= MAX_LOOP_POINTS:
        raise RequestError(f"{what} needs 3 to {MAX_LOOP_POINTS} points")
    for pt in loop:
        if not isinstance(pt, list) or not 2 <= len(pt) <= 3:
            raise RequestError(f"{what}: every point is [a, b] or [a, b, r]")
        for u in pt:
            _finite(u, -1e4, 1e4, what)


def validate_request(body):
    """Check a /api/solve request ({model, materials, settings}) and return a clean copy.

    Bounds every size and setting so that no request can make the server misbehave; the
    physics checks (materials, geometry) happen later and are reported as solver errors."""
    if set(body) - {"model", "materials", "settings", "mesh"}:
        raise RequestError("a request has only model, materials, settings and mesh")
    model = body.get("model")
    if not isinstance(model, dict) or not isinstance(model.get("parts"), list):
        raise RequestError("send {model, materials, settings}")
    parts = model["parts"]
    if not 1 <= len(parts) <= MAX_PARTS:
        raise RequestError(f"a model has 1 to {MAX_PARTS} parts")
    from .geometry import FRAMES

    clean_parts = []
    for p in parts:
        if not isinstance(p, dict) or not isinstance(p.get("params"), dict):
            raise RequestError("every part needs type and params")
        t = p.get("type")
        if t not in ("block", "cylinder", "tube", "wrap", "frame", "profile"):
            raise RequestError(f"unknown part type {str(t)[:40]!r}")
        params = {}
        for k, v in p["params"].items():
            if k == "axis":
                params[k] = _enum(v, tuple(FRAMES), "axis")
            elif k == "outer" and t == "profile":
                _check_loop(v, "profile outline")
                params[k] = v
            elif k == "holes" and t == "profile":
                if not isinstance(v, list) or len(v) > 100:
                    raise RequestError("profile holes must be a list of loops")
                for loop in v:
                    _check_loop(loop, "profile hole")
                params[k] = v
            else:
                params[str(k)[:20]] = _finite(v, -1e5, 1e5, f"parameter {str(k)[:20]}")
        dop = p.get("doping")
        if dop is not None:
            if not isinstance(dop, dict):
                raise RequestError("doping must be {type, conc}")
            dop = {"type": _enum(dop.get("type"), ("n", "p", "i"), "doping type"),
                   "conc": _finite(dop.get("conc", 0), 0, 1e23, "doping concentration")}
        mat = p.get("material")
        if not isinstance(mat, str) or not 0 < len(mat) <= 40:
            raise RequestError("every part needs a material id")
        clean_parts.append({"id": str(p.get("id", ""))[:40], "name": str(p.get("name", t))[:100], "type": t, "params": params,
                            "material": mat, "doping": dop, "visible": p.get("visible", True) is not False})
    clean_model = {"parts": clean_parts}
    clean_mats = _clean_materials(body.get("materials") or {})
    settings = body.get("settings") or {}
    if not isinstance(settings, dict):
        raise RequestError("settings must be a record")
    unknown = set(settings) - set(_SETTINGS)
    if unknown:
        raise RequestError(f"unknown settings: {', '.join(sorted(map(str, unknown)))[:200]}")
    clean_settings = {k: _SETTINGS[k](v) for k, v in settings.items()}
    out = {"model": clean_model, "materials": clean_mats, "settings": clean_settings}
    if body.get("mesh") is not None:
        out["mesh"] = _mesh(body["mesh"], len(clean_parts))
    return out


def _clean_materials(materials):
    if not isinstance(materials, dict) or len(materials) > 500:
        raise RequestError("materials must map ids to records")
    clean_mats = {}
    for mid, rec in materials.items():
        if not isinstance(rec, dict):
            raise RequestError("every material is a record")
        props = rec.get("props") or {}
        extra = rec.get("extra") or {}
        if not isinstance(props, dict) or not isinstance(extra, dict) or len(props) > 100 or len(extra) > 200:
            raise RequestError(f"material {str(mid)[:40]}: props and extra must be records")
        clean_props = {str(k)[:40]: _finite(v, -1e30, 1e30, f"{str(mid)[:40]} {str(k)[:40]}")
                       for k, v in props.items() if v is not None}
        clean_extra = {}
        for k, v in extra.items():
            val = v.get("value") if isinstance(v, dict) else v
            if isinstance(val, str):
                clean_extra[str(k)[:40]] = {"value": val[:40]}
            elif val is not None:
                clean_extra[str(k)[:40]] = {"value": _finite(val, -1e30, 1e30, f"{str(mid)[:40]} {str(k)[:40]}")}
        clean_mats[str(mid)[:40]] = {"id": str(mid)[:40],
                                     "category": _enum(rec.get("category"), ("semiconductor", "dielectric", "conductor", "gas"), "category"),
                                     "props": clean_props, "extra": clean_extra}
    return clean_mats


def kp_defaults(body):
    """/api/kp: the k.p tables the solver builds from the material parameters.

    body: {materials: {id: record}, ids: [material ids], models: {"electron": model, "hole": model}}.
    Returns {id: {carrier: {model, tables: [table dicts]} | {model, error}}}, crystal frame, E_v = 0."""
    if not isinstance(body, dict) or set(body) - {"materials", "ids", "models"}:
        raise RequestError("send {materials, ids, models}")
    mats = _clean_materials(body.get("materials") or {})
    ids = body.get("ids")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 50:
        raise RequestError("ids must list 1 to 50 material ids")
    models = body.get("models")
    if not isinstance(models, dict) or not models or set(models) - {"electron", "hole"}:
        raise RequestError("models must map 'electron' and/or 'hole' to a band model")
    models = {c: _SETTINGS[f"{c}_model"](m) for c, m in models.items()}
    out = {}
    for mid in ids:
        mid = str(mid)[:40]
        try:
            rec = _material_records({"parts": [{"material": mid}]}, mats)[mid]
            params = band_parameters(mid, rec)
        except ModelError as e:
            out[mid] = {c: {"model": m, "error": str(e)} for c, m in models.items()}
            continue
        out[mid] = {}
        for c, m in models.items():
            try:
                tabs = band_model(mid, c, m, params)
                out[mid][c] = {"model": m, "tables": [{**t.to_dict(), "info": t.info} for t in tabs]}
            except ModelError as e:
                out[mid][c] = {"model": m, "error": str(e)}
    return _clean(out)


MAX_MESH_VERTICES = 400_000


def _mesh(m, nparts):
    """The app's cut mesh: {x0, pts: [y, z, ...], tris: [i, j, k, ...], part: [...], parts: [ids]}."""
    if not isinstance(m, dict):
        raise RequestError("mesh must be a record")
    try:
        pts = np.asarray(m.get("pts"), dtype=float)
        tris = np.asarray(m.get("tris"), dtype=float)
        part = np.asarray(m.get("part"), dtype=float)
    except (TypeError, ValueError):
        raise RequestError("mesh arrays must hold numbers") from None
    if pts.ndim != 1 or tris.ndim != 1 or part.ndim != 1 or pts.size % 2 or tris.size % 3:
        raise RequestError("mesh: pts is [y, z, ...], tris is [i, j, k, ...]")
    nv, nt = pts.size // 2, tris.size // 3
    if not (3 <= nv <= MAX_MESH_VERTICES and 1 <= nt <= 3 * MAX_MESH_VERTICES and part.size == nt):
        raise RequestError("mesh is empty, too large or inconsistent")
    if not np.all(np.isfinite(pts)) or np.abs(pts).max() > 1e5:
        raise RequestError("mesh coordinates must be finite and within 1e5 nm")
    if np.any(tris != np.round(tris)) or tris.min() < 0 or tris.max() >= nv:
        raise RequestError("mesh triangles must index its vertices")
    if np.any(part != np.round(part)) or part.min() < -1:
        raise RequestError("mesh part labels must be integers")
    parts = m.get("parts")
    if not isinstance(parts, list) or len(parts) > nparts or part.max() >= len(parts):
        raise RequestError("mesh parts must list the ids of the parts it labels")
    clean = {"x0": _finite(m.get("x0"), -1e5, 1e5, "mesh x0"), "pts": pts, "tris": tris.astype(np.int64),
             "part": part.astype(np.int64), "parts": [str(i)[:40] for i in parts],
             "plane": _enum(m.get("plane", "yz"), ("yz", "xz"), "mesh plane")}
    for k in ("qmin", "h", "hq"):
        if isinstance(m.get(k), (int, float)) and not isinstance(m.get(k), bool) and math.isfinite(m[k]):
            clean[k] = float(m[k])
    return clean


def _material_records(model, materials):
    recs = {}
    used = {p["material"] for p in model["parts"]}
    custom = {m["id"]: m for m in model.get("materials", []) or []}
    for mid in used:
        rec = (materials or {}).get(mid) or custom.get(mid)
        if rec is None and mid in BUILTIN:
            cat, props = BUILTIN[mid]
            rec = {"id": mid, "category": cat, "props": dict(props), "extra": {}}
        if rec is None:
            raise ModelError(f"unknown material {mid!r}: send its properties with the request")
        recs[mid] = rec
    return recs


def _rotation(orientation):
    if not orientation:
        return None
    x = np.asarray(orientation.get("x", (1, 0, 0)), float)
    z = np.asarray(orientation.get("z", (0, 0, 1)), float)
    x, z = x / np.linalg.norm(x), z / np.linalg.norm(z)
    if abs(x @ z) > 1e-6:
        raise ModelError("the transport (x) and vertical (z) crystal directions must be perpendicular")
    y = np.cross(z, x)
    return np.array([x, y, z])


def _b64(a):
    a = np.asarray(a, np.float32)
    return {"shape": list(a.shape), "f32": base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()}


class Device:
    """A cross-section ready to solve: mesh, materials, electrostatics and quantum regions."""

    def __init__(self, model, materials=None, mesh=None, **settings):
        s = {**DEFAULTS, **{k: v for k, v in settings.items() if v is not None}}
        self.settings = s
        recs = _material_records(model, materials)
        if s["carriers"] not in ("electron", "hole", "both"):
            raise ModelError("carriers must be 'electron', 'hole' or 'both'")
        if mesh is not None:
            M = from_app(mesh, model)                      # the app's cut mesh (Mesh 1 settings)
        else:
            kp = (s["carriers"] in ("electron", "both") and s["electron_model"] != "effective_mass") or \
                 (s["carriers"] in ("hole", "both") and s["hole_model"] != "effective_mass")
            M = grid_mesh(rasterise(model, s["x"], s["h"] or (0.3 if kp else 0.2), plane=s["plane"]))  # plain Python
        self.mesh = M
        s["plane"] = M.plane
        # the cut's axes (u, v) and the free direction carriers move along: k_x for the
        # cross-section, k_y for the longitudinal cut (the solver always calls it k_x)
        self.axes = ("y", "z", "x") if M.plane == "yz" else ("x", "z", "y")
        self.kT = KB * s["temperature"]
        mats = M.materials
        missing = [m for m in mats if m not in recs]
        if missing:
            raise ModelError(f"unknown material {missing[0]!r}: send its properties with the request")
        cat = np.array([recs[m].get("category", "dielectric") for m in mats] + ["gas"])
        tm = np.where(M.tri_mat >= 0, M.tri_mat, len(mats))
        tri_cat = cat[tm]
        semi = tri_cat == "semiconductor"
        if not semi.any():
            raise ModelError(f"no semiconductor in the cut at {self.axes[2]} = {M.x0:g} nm")

        # ---------------- electrostatics: P1 / control-volume Poisson on the mesh
        eps = np.array([float((recs[m].get("props") or {}).get("epsr") or (1.0 if cat[i] == "gas" else 10.0))
                        for i, m in enumerate(mats)] + [1.0])
        fixed = np.zeros(M.n, bool)
        self.electrodes = []
        volts = s["voltages"] or {}
        semi_nodes = M.touches(semi)
        for k, part in enumerate(M.parts):
            if recs[part["material"]].get("category") != "conductor":
                continue
            tri = M.tri_part == k
            if not tri.any():
                continue
            nodes = M.touches(tri) & ~fixed
            wf = (recs[part["material"]].get("props") or {}).get("wf")
            if wf is None:
                raise ModelError(f"metal {part['material']!r} has no work function")
            # a metal on a semiconductor is an ohmic contact (source, drain): in equilibrium it
            # holds the potential at which that semiconductor is neutral, set further down
            ohmic = part["name"] not in volts and bool(np.any(nodes & semi_nodes))
            self.electrodes.append(dict(name=part["name"], nodes=nodes, wf=float(wf), ohmic=ohmic,
                                        on_semi=nodes & semi_nodes, phi=None,
                                        gate=not ohmic and part["name"] not in volts, fixed_v=volts.get(part["name"])))
            fixed |= nodes
        self.fixed = fixed

        # vertex properties of the semiconductor (control-area averages over semiconductor triangles)
        vs = M.node_sum(semi.astype(float))                 # semiconductor area per vertex (nm^2)
        self.vsemi = vs
        semis = [m for m in mats if recs[m].get("category") == "semiconductor"]
        params = {m: band_parameters(m, recs[m]) for m in semis}
        self.params = params

        def semi_avg(key, fn=None):
            val = np.zeros(len(mats) + 1)
            for i, m in enumerate(mats):
                if m in params:
                    val[i] = fn(params[m]) if fn else params[m].get(key, 0.0)
            v = M.node_sum(val[tm], semi)
            return np.divide(v, vs, out=np.zeros_like(v), where=vs > 0)
        self.chi = semi_avg("chi")
        self.Eg = semi_avg("Eg")
        kT = self.kT
        Nc = lambda p: 2 * (dos_mass(p, "electron") * kT / (4 * math.pi * HB2M)) ** 1.5  # noqa: E731
        Nv = lambda p: 2 * (dos_mass(p, "hole") * kT / (4 * math.pi * HB2M)) ** 1.5  # noqa: E731
        self.Nc = semi_avg(None, Nc)
        self.Nv = semi_avg(None, Nv)
        self.dop = M.node_sum(np.where(semi, M.tri_doping, 0.0) * CM3)     # net donors per vertex (1/nm)
        for e in self.electrodes:
            if e["ohmic"]:
                e["phi"] = self._neutral_potential(e["on_semi"])
        ohmic_names = {e["name"] for e in self.electrodes if e["ohmic"]}
        self.ohmic_tris = np.isin(M.tri_part, [k for k, part in enumerate(M.parts) if part["name"] in ohmic_names])

        # ---------------- symmetry: mirror / rotation images of every node, if the cut has them
        self.sym_ops = {}
        if s["symmetry"]:
            maps = node_maps(M, (M.tri_mat, M.tri_doping))
            # electrodes must map onto electrodes at the same voltage
            probe = [self._fixed_full(Vg) for Vg in (0.0, 1.0)]
            self.sym_ops = {op: perm for op, perm in maps.items()
                            if all(np.array_equal(fixed[perm], fixed) and np.allclose(v[perm], v) for v in probe)}

        # ---------------- quantum regions
        R = _rotation(s["orientation"])
        # the solver's frame: k_x along the free direction, (k_y, k_z) in the plane of the cut.
        # For the longitudinal cut that is a turn by 90 degrees about z: (-y, x, z) of the device
        Rp = None if M.plane == "yz" else np.array([[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]])
        qtri = semi.copy()
        pen = float(s["penetration"] or 0)
        if pen > 0:
            from scipy.spatial import cKDTree

            centroids = M.pts[M.tris].mean(axis=1)
            dist, _ = cKDTree(M.pts[M.touches(semi)]).query(centroids)
            qtri |= (tri_cat == "dielectric") & (dist <= pen)
        self.regions = {}
        carriers = ["electron", "hole"] if s["carriers"] == "both" else [s["carriers"]]
        edited = s["kp_tables"] or {}
        self.edited = {}

        def tables_for(m, carrier, model_name):
            """The material's k.p tables (crystal frame, E_v = 0): edited ones if given."""
            given = (edited.get(m) or {}).get(carrier)
            if given:
                self.edited.setdefault(carrier, []).append(m)
                return [KPTable.from_dict(d).check(1e-6) for d in given]
            return band_model(m, carrier, model_name, params[m])

        for carrier in carriers:
            model_name = s["electron_model"] if carrier == "electron" else s["hole_model"]
            per_mat = {}
            for i, m in enumerate(mats):
                if m in params:
                    tabs = tables_for(m, carrier, model_name)
                    if R is not None:
                        tabs = [t.rotate_k(R) for t in tabs]
                    if Rp is not None:
                        tabs = [t.rotate_k(Rp) for t in tabs]
                    Ev = -params[m]["chi"] - params[m]["Eg"]
                    per_mat[i] = [t.shifted(Ev) for t in tabs]
            first = next(iter(per_mat.values()))
            for i, tabs in per_mat.items():
                if len(tabs) != len(first) or tabs[0].nb != first[0].nb:
                    raise ModelError("the semiconductors in this cross-section have different band "
                                     "structures (valleys or bands); use one semiconductor or a k.p model")
            host_m = mats[next(iter(per_mat))]
            for i, m in enumerate(mats):
                if cat[i] == "dielectric" and (qtri & (M.tri_mat == i)).any():
                    pr = recs[m].get("props") or {}
                    if pr.get("chi") is None or pr.get("Eg") is None:
                        raise ModelError(f"dielectric {m} needs a band gap and electron affinity for penetration")
                    Ev_b = -pr["chi"] - pr["Eg"]
                    Ev_h = -params[host_m]["chi"] - params[host_m]["Eg"]
                    base = tables_for(host_m, carrier, model_name)
                    if R is not None:
                        base = [t.rotate_k(R) for t in base]
                    if Rp is not None:
                        base = [t.rotate_k(Rp) for t in base]
                    per_mat[i] = [barrier_table(t, params[host_m]["Eg"], pr["Eg"], Ev_b - Ev_h,
                                                s["barrier_mass"]).shifted(Ev_h) for t in base]
            tri_table = np.full(M.m, -1)
            order = sorted(per_mat)
            for j, i in enumerate(order):
                tri_table[(M.tri_mat == i) & qtri] = j
            nval = len(first)
            valley_tables = [[per_mat[i][v] for i in order] for v in range(nval)]
            side = 1 if carrier == "electron" else -1
            reg = QuantumRegion(carrier, valley_tables, tri_table, M, side, split=False, axes=self.axes,
                                open_tris=self.ohmic_tris)
            # band edge of each valley (absolute, flat band): min conduction / max valence diagonal
            edges = []
            for v in range(nval):
                vals = []
                for i in order:
                    if cat[i] != "semiconductor":
                        continue
                    d = np.real(np.diag(per_mat[i][v].coeff[:, :, CONST]))
                    Evm = -params[mats[i]]["chi"] - params[mats[i]]["Eg"]
                    if side > 0:
                        vals.append(d[d > Evm + params[mats[i]]["Eg"] / 2].min())
                    else:
                        vals.append(d[d < Evm + params[mats[i]]["Eg"] / 2].max())
                edges.append(min(vals) if side > 0 else max(vals))
            reg.edges = edges
            reg.model = model_name
            self.regions[carrier] = reg
        self.carriers = carriers
        # the potential keeps only what every carrier's set of valleys keeps (silicon's anisotropic
        # valleys reduce a round wire's C40 to C4); then Poisson on node orbits, valleys in blocks
        for reg in self.regions.values():
            self.sym_ops = reg.invariant_ops(self.sym_ops)
        rep_of, reps, size = orbits(list(self.sym_ops.values()), M.n) if self.sym_ops else (np.arange(M.n), np.arange(M.n), None)
        self.rep_of, self.reps = rep_of, reps
        S = sp.csr_matrix((np.ones(M.n), (np.arange(M.n), rep_of)), shape=(M.n, reps.size))
        # Poisson on node orbits (Galerkin with orbit-constant functions): the potential is symmetric
        self.poisson = PoissonSolver((S.T @ stiffness(M, eps[tm]) @ S).tocsr(), fixed[reps])
        for reg in self.regions.values():
            reg.split(self.sym_ops or None)
        for c, reg in self.regions.items():
            if reg.full_size > MAX_UNKNOWNS:
                raise ModelError(f"the {c} problem would have {reg.full_size:,} unknowns (limit {MAX_UNKNOWNS:,}); "
                                 "use a coarser mesh in the semiconductor")
        nst = s["states"]
        self.nev = {c: int(nst or (8 if self.regions[c].valleys[0]["nb_full"] == 1 else 16)) for c in carriers}
        self.phi = None
        self.solved = []          # the last (V_g, phi) solutions, for extrapolating a sweep

    # ------------------------------------------------------------ pieces of the loop

    def _fixed_full(self, Vg):
        vals = np.zeros(self.mesh.n)
        for e in self.electrodes:
            if e["ohmic"]:
                vals[e["nodes"]] = e["phi"]
                continue
            V = Vg if e["gate"] else float(e["fixed_v"])
            vals[e["nodes"]] = V - e["wf"]
        return vals

    def _neutral_potential(self, nodes):
        """Potential at which the semiconductor at these nodes is neutral with E_F = 0 (an ohmic
        contact in equilibrium): Nc F1/2((phi + chi)/kT) - Nv F1/2((-phi - chi - Eg)/kT) = N_D - N_A,
        solved by bisection and averaged over the nodes."""
        idx = np.flatnonzero(nodes & (self.vsemi > 0))
        if idx.size == 0:
            return 0.0
        chi, Eg, Nc, Nv = self.chi[idx], self.Eg[idx], self.Nc[idx], self.Nv[idx]
        N = self.dop[idx] / self.vsemi[idx]
        kT = self.kT
        lo, hi = -chi - Eg - 2.0, -chi + 2.0
        for _ in range(80):
            mid = 0.5 * (lo + hi)
            n = Nc * fd_half_and_derivative((mid + chi) / kT)[0]
            p = Nv * fd_half_and_derivative((-mid - chi - Eg) / kT)[0]
            pos = n - p > N                      # too many electrons: lower phi
            hi = np.where(pos, mid, hi)
            lo = np.where(pos, lo, mid)
        return float(np.mean(0.5 * (lo + hi)))

    def _fixed_values(self, Vg):
        return self._fixed_full(Vg)[self.reps][self.poisson.fix]

    def _fold(self, a):
        """An extensive node quantity (per control volume) summed over each node orbit."""
        return np.bincount(self.rep_of, weights=a, minlength=self.reps.size)

    def _semiclassical_charge(self):
        free = self.poisson.free
        vs = self._fold(self.vsemi)
        sel = vs[free] > 0
        idx = free[sel]
        node = self.reps[idx]                     # orbit representatives: intensive quantities
        chi, Eg = self.chi[node], self.Eg[node]
        vol = vs[idx]
        Nc, Nv = self.Nc[node], self.Nv[node]
        dop = self._fold(self.dop)[free]
        kT = self.kT
        use_n = "electron" in self.carriers
        use_p = "hole" in self.carriers
        pos = np.flatnonzero(sel)

        def charge(phi):
            """Net charge on the free nodes and its derivative d/dphi (elementwise)."""
            ph = phi[pos]
            Ec = -chi - ph
            Ev = Ec - Eg
            q, dq = np.zeros(pos.size), np.zeros(pos.size)
            if use_n:                                   # n = Nc F1/2((phi + chi)/kT)
                F, dF = fd_half_and_derivative(-Ec / kT)
                q -= Nc * F * vol
                dq -= Nc * dF * vol / kT
            if use_p:                                   # p = Nv F1/2((-phi - chi - Eg)/kT)
                F, dF = fd_half_and_derivative(Ev / kT)
                q += Nv * F * vol
                dq -= Nv * dF * vol / kT
            Q = dop.copy()
            Q[pos] += q
            dQ = np.zeros(dop.size)
            dQ[pos] = dq
            return Q, dQ
        return charge

    def _quantum_charge(self, phi_s, nq, pq, bands=None):
        """Predictor-corrector charge on the free nodes as phi moves away from phi_s, and d/dphi.

        With the local density of states of the subbands just computed (bands[c]["ldos"]), the
        carriers follow the exact Fermi-Dirac response to a rigid shift of the levels by the
        local potential change; this is what makes inversion layers and narrow-gap materials
        converge in a few iterations. Without it: n = n_q exp((phi - phi_s)/kT) (Boltzmann).
        Either way the charge equals the quantum charge at phi = phi_s, so the fixed point is
        the same."""
        free = self.poisson.free
        dop = self._fold(self.dop)[free]
        ps = phi_s[self.reps][free]
        kT = self.kT
        models = []
        for c, nfull in (("electron", nq), ("hole", pq)):
            if c not in self.regions:
                continue
            side = 1.0 if c == "electron" else -1.0
            ld = (bands or {}).get(c, {}).get("ldos")
            n0 = self._fold(nfull)[free]
            if ld is None:
                models.append((side, n0, None, None))
                continue
            reg = self.regions[c]
            orb = self.rep_of[reg.nodes]                            # orbit of each region node
            pos = np.searchsorted(free, orb)                        # ... among the free orbits
            ok = (pos < free.size) & (free[np.minimum(pos, free.size - 1)] == orb)
            # the members of an orbit see the same level shift: add up their densities of states
            up, inv = np.unique(pos[ok], return_inverse=True)
            F = sp.csr_matrix((np.ones(inv.size), (inv, np.arange(inv.size))), shape=(up.size, inv.size))
            models.append((side, n0, up, dict(L=F @ ld["L"][ok], x=ld["x"], tail=F @ ld["tail"][ok], xt=ld["x_tail"])))

        def charge(phi):
            raw = (phi - ps) / kT
            u = np.clip(raw, -40, 40)
            Q = dop.copy()
            dQ = np.zeros(dop.size)
            for side, n0, pos, ld in models:
                sign = -side                                        # electrons negative, holes positive
                if ld is None:
                    e = n0 * np.exp(side * u)
                    Q += sign * e
                    dQ += sign * np.where(np.abs(raw) < 40, side * e / kT, 0.0)
                    continue
                uu = side * u[pos][:, None]                         # level shift in kT, per node
                f1 = expit(ld["x"][None, :] + uu)
                f0 = expit(ld["x"])[None, :]
                t1 = ld["xt"] + uu[:, 0]
                dn = (ld["L"] * (f1 - f0)).sum(1) + ld["tail"] * (np.logaddexp(0, t1) - np.logaddexp(0, ld["xt"]))
                dd = (ld["L"] * f1 * (1 - f1)).sum(1) + ld["tail"] * expit(t1)
                Q += sign * n0
                Q[pos] += sign * dn                                 # one entry per orbit
                dQ[pos] += sign * side * dd / kT
            return Q, dQ
        return charge

    def _quantum(self, phi):
        dens = {}
        bands = {}
        for c, reg in self.regions.items():
            V = -phi[reg.nodes]                              # electron potential energy (eV)
            res = reg.solve(V, self.kT, self.nev[c], reg.edges)
            full = np.zeros(phi.size)
            full[reg.nodes] = res["density"]
            dens[c] = full
            bands[c] = res
        return dens, bands

    # ------------------------------------------------------------ main loop

    def solve(self, Vg=0.0, progress=None):
        say = progress or (lambda msg, **kw: None)
        t0 = time.time()
        fixed_vals = self._fixed_values(Vg)
        if self.phi is None:
            # start from the flat-band potential, then semiclassical
            on = self.vsemi > 0
            phi = np.full(self.mesh.n, -float(np.mean(self.chi[on] + self.Eg[on] / 2)))
            phi, it, dx = self.poisson.solve(phi[self.reps], fixed_vals, self._semiclassical_charge())
            phi = phi[self.rep_of]
            say(f"semiclassical start: {it} Newton steps", stage="start")
        elif len(self.solved) >= 2 and self.solved[-1][0] != self.solved[-2][0]:
            # a sweep: extrapolate linearly from the last two bias points (fewer iterations)
            (v1, p1), (v2, p2) = self.solved[-2:]
            phi = p2 + (p2 - p1) * ((Vg - v2) / (v2 - v1))
            phi[self.fixed] = self._fixed_full(Vg)[self.fixed]
        else:
            phi = self.phi.copy()
        history = []
        converged = False
        for k in range(1, self.settings["max_iter"] + 1):
            dens, bands = self._quantum(phi)
            nq = dens.get("electron", np.zeros_like(phi))
            pq = dens.get("hole", np.zeros_like(phi))
            new, it, _ = self.poisson.solve(phi[self.reps], fixed_vals, self._quantum_charge(phi, nq, pq, bands))
            new = new[self.rep_of]
            dphi = float(np.abs(new - phi).max())
            history.append(dphi)
            refac = sum(v["refactored"] for b in bands.values() for v in b["valleys"])
            say(f"iteration {k}: max |Δφ| = {dphi:.2e} V  ({it} Newton steps, {refac} new factorisations)",
                stage="iterate", iteration=k, dphi=dphi)
            if dphi < self.settings["tol"]:
                # converged: report the potential the subbands belong to (within tol of the next)
                converged = True
                self.phi = new
                break
            phi = new
        else:
            dens, bands = self._quantum(phi)       # not converged: subbands of the last potential
            self.phi = phi
        self.solved = (self.solved + [(float(Vg), self.phi.copy())])[-2:]
        self.phi_reported = phi            # the potential the reported subbands belong to
        return self._result(Vg, phi, dens, bands, history, converged, time.time() - t0)

    def _result(self, Vg, phi, dens, bands, history, converged, seconds):
        out = dict(gate_voltage=Vg, converged=converged, iterations=len(history), history=history,
                   seconds=round(seconds, 2))
        line = {c: float(dens[c].sum()) for c in self.carriers}      # carriers per nm of wire
        out["line_density"] = line
        out["line_charge"] = (line.get("hole", 0.0) - line.get("electron", 0.0)) * 1.602176634e-19 * 1e9  # C/m
        subbands = {}
        for c, b in bands.items():
            reg = self.regions[c]
            vs = []
            for v in b["valleys"]:
                prob = v.pop("prob")
                v["wavefunctions"] = []
                if self.settings["maps"]:
                    for n in range(prob.shape[1]):
                        full = np.zeros(phi.size)
                        full[reg.nodes] = prob[:, n] / reg.volume       # probability density (1/nm^2)
                        v["wavefunctions"].append(_b64(full))
                vs.append(v)
            subbands[c] = dict(model=reg.model, valleys=vs, coverage_kT=b["coverage_kT"])
        out["subbands"] = subbands
        if self.settings["maps"]:
            with np.errstate(invalid="ignore", divide="ignore"):
                semi = self.vsemi > 0
                Ec = np.where(semi, -self.chi - phi, np.nan)
                maps = dict(potential=_b64(phi), Ec=_b64(Ec), Ev=_b64(Ec - self.Eg))
                for c in self.carriers:
                    # carriers per vertex / semiconductor control area -> cm^-3
                    maps[f"{c}_density"] = _b64(np.where(semi, dens[c] / np.where(semi, self.vsemi, 1) / CM3, 0.0))
            out["maps"] = maps
        return out

    def describe(self):
        M = self.mesh
        return dict(
            mesh=M.to_dict(), x=M.x0, plane=M.plane, axes=list(self.axes),
            materials=M.materials, parts=[p["name"] for p in M.parts],
            vertices=M.n, triangles=M.m,
            electrodes=[e["name"] for e in self.electrodes],
            contacts={e["name"]: e["phi"] for e in self.electrodes if e["ohmic"]},
            unknowns={c: r.full_size for c, r in self.regions.items()},
            symmetry=dict(
                ops=sorted(self.sym_ops),
                poisson=[int(M.n), int(self.reps.size)],
                blocks={c: [None if q is None else dict(valley=v["name"], ops=q[0], blocks=[[b, int(n)] for b, n in q[1]],
                                                       full=int(v["D"].size))
                            for v, q in zip(r.export_valleys, r.symmetry)] for c, r in self.regions.items()},
            ),
            models={c: [v["name"] for v in r.valleys] for c, r in self.regions.items()},
            edited_kp={c: sorted(set(m)) for c, m in self.edited.items()},
            temperature=self.settings["temperature"], kT=self.kT,
        )


def simulate(model, materials=None, progress=None, mesh=None, keep=None, **settings):
    """Solve a cross-section (or a gate-voltage sweep) and return a JSON-ready dict.

    mesh: the app's triangle mesh of the cut ({x0, pts, tris, part, parts}); without it the
    cut is rasterised with spacing `h` and triangulated (for plain Python use).
    keep: optional dict; receives keep["export"], what nanosolve.export needs to write the
    Hamiltonian and overlap matrices of every bias point."""
    dev = Device(model, materials, mesh=mesh, **settings)
    s = dev.settings
    sweep = s["sweep"] if s["sweep"] else [s["gate_voltage"]]
    say = progress or (lambda msg, **kw: None)
    M = dev.mesh
    say(f"{'mesh' if M.source == 'app' else 'grid'} of the cut at {dev.axes[2]} = {M.x0:g} nm"
        + (" (source to drain)" if M.plane == "xz" else "") + f": {M.n:,} vertices, {M.m:,} triangles; "
        + ", ".join(f"{c}: {r.full_size:,} unknowns" + (f" in symmetry blocks of up to {r.size:,}" if r.size < r.full_size / len(r.export_valleys) else "")
                    for c, r in dev.regions.items()), stage="setup")
    points = []
    phis = []
    for i, Vg in enumerate(sweep):
        say(f"V_g = {Vg:g} V ({i + 1}/{len(sweep)})", stage="bias", index=i)
        r = dev.solve(float(Vg), progress)
        phis.append(dev.phi_reported.copy())
        if len(sweep) > 1 and i < len(sweep) - 1 and len(sweep) > 6:
            r.pop("maps", None)
            for c in r["subbands"].values():
                for v in c["valleys"]:
                    v["wavefunctions"] = []
        points.append(r)
    if keep is not None:
        from .export import snapshot

        keep["export"] = snapshot(dev, phis, sweep)
    out = dict(device=dev.describe(), points=points,
               settings={k: v for k, v in s.items() if k != "kp_tables"})
    if len(points) > 1:
        V = np.array([p["gate_voltage"] for p in points])
        Qc = np.array([p["line_charge"] for p in points])   # C/m
        # gate capacitance per length: |dQ/dV| in F/m; 1 aF/nm = 1e-9 F/m
        out["cv"] = dict(V=V.tolist(), Q=Qc.tolist(), C=(np.abs(np.gradient(Qc, V)) * 1e9).tolist(),
                         Q_unit="C/m", C_unit="aF/nm")
    return _clean(out)


def _clean(o):
    """JSON-safe copy: NaN / inf -> None, NumPy scalars -> Python numbers."""
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, np.ndarray):
        return _clean(o.tolist())
    if isinstance(o, (float, np.floating)):
        return float(o) if math.isfinite(o) else None
    if isinstance(o, np.integer):
        return int(o)
    return o
