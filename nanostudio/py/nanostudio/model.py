"""NanoStudio models: build and edit nanoscale transistor geometry from Python.

The model is the same data the app saves as ``.nano.json``: a list of parts (solids) with
their shape parameters, material and doping, plus mesh settings. All lengths are in nm.
Axes: x = transport direction (source -> drain), y = width, z = vertical.
"""
from __future__ import annotations

import json
import math
import warnings

from . import materials as _materials
from .materials import MATERIALS, check_material, is_semiconductor
from .templates import TEMPLATES, TEMPLATE_ALIASES, template_options
from . import profile as _profile

UNIT = "nm"
AXES = ("x", "y", "z")

# Part types: model-file parameter keys (in order), keys that may be 0, defaults,
# and the friendly keyword names used in Python.
PART_TYPES = {
    "block": {
        "label": "Block", "keys": ["sx", "sy", "sz", "rc"], "zero": {"rc"},
        "defaults": {"sx": 12, "sy": 12, "sz": 12, "rc": 0, "axis": "x"},
        "names": {"corner_radius": "rc"},
    },
    "cylinder": {
        "label": "Cylinder", "keys": ["r", "L"], "zero": set(),
        "defaults": {"r": 5, "L": 20, "axis": "x"},
        "names": {"radius": "r", "length": "L"},
    },
    "tube": {
        "label": "Tube", "keys": ["ri", "ro", "L"], "zero": set(),
        "defaults": {"ri": 5, "ro": 8, "L": 20, "axis": "x"},
        "names": {"inner_radius": "ri", "outer_radius": "ro", "length": "L"},
    },
    "wrap": {
        "label": "Wrap gate", "keys": ["wi", "hi", "t", "tt", "L"], "zero": set(),
        "defaults": {"wi": 8, "hi": 20, "t": 3, "tt": 3, "L": 20, "axis": "x"},
        "names": {"inner_width": "wi", "inner_height": "hi", "thickness": "t",
                  "top_thickness": "tt", "length": "L"},
    },
    "frame": {
        "label": "Sleeve", "keys": ["wi", "hi", "t", "tt", "L", "rci", "rco"], "zero": {"rci", "rco"},
        "defaults": {"wi": 24, "hi": 6, "t": 3, "tt": 3, "L": 20, "rci": 0, "rco": 0, "axis": "x"},
        "names": {"inner_width": "wi", "inner_height": "hi", "thickness": "t",
                  "top_thickness": "tt", "length": "L", "inner_radius": "rci", "outer_radius": "rco"},
    },
    "profile": {
        "label": "Profile", "keys": ["L"], "zero": set(),
        "defaults": {"L": 20, "axis": "x", "outer": [[-5, -10], [5, -10], [3, 10, 1.5], [-3, 10, 1.5]], "holes": []},
        "names": {"length": "L"},
    },
}
TYPE_NAMES = {"block": "block", "cylinder": "cylinder", "tube": "tube", "wrap": "wrap",
              "wrap_gate": "wrap", "sleeve": "frame", "frame": "frame", "profile": "profile"}
PUBLIC_TYPE = {"frame": "sleeve"}

SIZE_PRESETS = {
    # key: label (same presets as the app)
    "xxfine": "Extremely fine", "xfine": "Extra fine", "finer": "Finer", "fine": "Fine",
    "normal": "Normal", "coarse": "Coarse", "coarser": "Coarser", "xcoarse": "Extra coarse",
    "xxcoarse": "Extremely coarse",
}
_PRESET_LOOKUP = {**{k: k for k in SIZE_PRESETS},
                  **{v.lower().replace(" ", "_"): k for k, v in SIZE_PRESETS.items()},
                  **{v.lower(): k for k, v in SIZE_PRESETS.items()}}


# ---------------------------------------------------------------- doping

def n_type(concentration):
    """Donor doping in cm^-3, e.g. ``n_type(1e20)`` for an n+ source."""
    return {"type": "n", "conc": _positive(concentration, "Doping concentration")}


def p_type(concentration):
    """Acceptor doping in cm^-3, e.g. ``p_type(1e16)`` for a channel."""
    return {"type": "p", "conc": _positive(concentration, "Doping concentration")}


def intrinsic():
    """Undoped semiconductor."""
    return {"type": "i", "conc": 1e15}


def _doping(value):
    if value is None:
        return None
    if isinstance(value, dict) and value.get("type") in ("n", "p", "i"):
        conc = float(value.get("conc", 1e15))
        return {"type": value["type"], "conc": _positive(conc, "Doping concentration")}
    raise ValueError("doping must be n_type(c), p_type(c), intrinsic() or None")


# ---------------------------------------------------------------- numbers and validation

def _positive(v, what):
    v = float(v)
    if not (math.isfinite(v) and v > 0):
        raise ValueError(f"{what} must be a positive number, got {v}")
    return v


def _clean(v):
    """Whole floats as ints, so files and scripts read 20 rather than 20.0."""
    if isinstance(v, float) and math.isfinite(v) and v == int(v) and abs(v) < 1e15:
        return int(v)
    return v


_FRAMES = {"x": (1, 2, 0), "y": (0, 2, 1), "z": (0, 1, 2)}  # world axes of (a, b, c)


def _max_radii(type_, p):
    if type_ == "block":
        ka, kb, _ = _FRAMES[p.get("axis", "x")]
        s = (p["sx"], p["sy"], p["sz"])
        return {"rc": min(s[ka], s[kb]) / 2}
    if type_ == "frame":
        rci = min(p["wi"], p["hi"]) / 2
        return {"rci": rci, "rco": min(p.get("rci", 0), rci) + min(p["t"], p["tt"])}
    return {}


def validate_params(type_, p):
    """Raise ValueError if the parameters do not describe a valid solid."""
    spec = PART_TYPES[type_]
    nice = {v: k for k, v in spec["names"].items()}
    for k in ("cx", "cy", "cz"):
        if not isinstance(p.get(k), (int, float)) or not math.isfinite(p[k]):
            raise ValueError("center must be three numbers (x, y, z) in nm")
    for k in spec["keys"]:
        v = p.get(k)
        label = nice.get(k, k)
        if not isinstance(v, (int, float)) or not math.isfinite(v):
            raise ValueError(f"{label} must be a number")
        if k in spec["zero"]:
            if v < 0:
                raise ValueError(f"{label} must be zero or positive, got {v}")
        elif v <= 0:
            raise ValueError(f"{label} must be positive, got {v}")
    if p.get("axis", "x") not in AXES:
        raise ValueError(f"axis must be one of x, y, z, got {p.get('axis')!r}")
    if type_ == "profile":
        err = _profile.validate_profile(p.get("outer"), p.get("holes") or [])
        if err:
            raise ValueError(err)
    if type_ == "tube" and not p["ri"] < p["ro"]:
        raise ValueError("inner_radius must be smaller than outer_radius")
    lim = _max_radii(type_, p)
    if type_ == "block" and p["rc"] > lim["rc"] + 1e-9:
        raise ValueError(f"corner_radius can be at most {lim['rc']:g} nm (half the smaller side)")
    if type_ == "frame":
        if p["rci"] > lim["rci"] + 1e-9:
            raise ValueError(f"inner_radius can be at most {lim['rci']:g} nm (half the opening)")
        if p["rco"] > lim["rco"] + 1e-9:
            raise ValueError(f"outer_radius can be at most {lim['rco']:g} nm (inner radius + thinnest wall)")


# ---------------------------------------------------------------- app bridge (browser only)

class _AppState:
    shown = None       # model passed to show()
    last = None        # most recently created model
    current_json = None


def _bridge():
    """The NanoStudio app's JavaScript side, when running inside the app (Pyodide)."""
    try:
        import _nanostudio_js  # provided by the app's Python worker
        return _nanostudio_js
    except ImportError:
        return None


def in_app():
    """True when the script runs inside the NanoStudio app."""
    return _bridge() is not None


def show(model):
    """Display this model in the app when the script finishes (locally: print a summary)."""
    if not isinstance(model, Model):
        raise TypeError("show() expects a Model")
    _AppState.shown = model
    if not in_app():
        print(model.summary())
    return model


def current():
    """The model open in the app when the script started (app only)."""
    if _AppState.current_json is None:
        raise RuntimeError("current() is only available when the script runs inside the NanoStudio app. "
                           "Locally, use nanostudio.load('file.nano.json').")
    return Model.from_json(_AppState.current_json)


def _reset_app_state(current_json=None, materials_json="[]"):
    _AppState.shown = None
    _AppState.last = None
    _AppState.current_json = current_json
    # the app's material library (materials loaded from databases there)
    _materials.CUSTOM.clear()
    _materials.register(json.loads(materials_json or "[]"), quiet=True)


def _app_result():
    m = _AppState.shown or _AppState.last
    return m.to_json() if m is not None else None


# ---------------------------------------------------------------- parts

class Part:
    """One solid of a model. Read and set its properties as attributes:

    >>> gate = model["Gate"]
    >>> gate.material = "TiN"
    >>> gate.center = (0, 0, 14)
    >>> gate.length = 25          # friendly names for the shape parameters
    """

    def __init__(self, model, data):
        object.__setattr__(self, "_model", model)
        object.__setattr__(self, "_data", data)

    # identity -------------------------------------------------------------
    @property
    def id(self):
        return self._data["id"]

    @property
    def name(self):
        return self._data["name"]

    @name.setter
    def name(self, value):
        value = str(value).strip()
        if not value:
            raise ValueError("name must not be empty")
        self._data["name"] = value

    @property
    def type(self):
        """'block', 'cylinder', 'tube', 'wrap' or 'sleeve'."""
        return PUBLIC_TYPE.get(self._data["type"], self._data["type"])

    @property
    def domain(self):
        """Domain number as shown in the app (1-based)."""
        return self._model._data["parts"].index(self._data) + 1

    # appearance and physics -----------------------------------------------
    @property
    def material(self):
        return self._data["material"]

    @material.setter
    def material(self, value):
        self._data["material"] = check_material(value)
        if is_semiconductor(value) and not self._data.get("doping"):
            self._data["doping"] = intrinsic()

    @property
    def doping(self):
        d = self._data.get("doping")
        return dict(d) if d else None

    @doping.setter
    def doping(self, value):
        self._data["doping"] = _doping(value)

    @property
    def visible(self):
        return self._data.get("visible", True)

    @visible.setter
    def visible(self, value):
        self._data["visible"] = bool(value)

    # geometry -------------------------------------------------------------
    @property
    def params(self):
        """All shape parameters as stored in the model file (a copy)."""
        return dict(self._data["params"])

    @property
    def center(self):
        p = self._data["params"]
        return (p["cx"], p["cy"], p["cz"])

    @center.setter
    def center(self, value):
        x, y, z = value
        self.set(cx=x, cy=y, cz=z)

    @property
    def size(self):
        """Block size (x, y, z) in nm."""
        self._require("block", "size")
        p = self._data["params"]
        return (p["sx"], p["sy"], p["sz"])

    @size.setter
    def size(self, value):
        self._require("block", "size")
        x, y, z = value
        self.set(sx=x, sy=y, sz=z)

    @property
    def outline(self):
        """Profile outline: [(a, b) or (a, b, corner_radius), ...] in nm, around the part centre."""
        self._require("profile", "outline")
        return [tuple(v) for v in self._data["params"]["outer"]]

    @outline.setter
    def outline(self, points):
        self.set_profile(points, self._data["params"].get("holes") or [])

    @property
    def holes(self):
        """Profile holes: a list of point lists like the outline."""
        self._require("profile", "holes")
        return [[tuple(v) for v in h] for h in self._data["params"].get("holes") or []]

    @holes.setter
    def holes(self, loops):
        self.set_profile(self._data["params"]["outer"], loops)

    def set_profile(self, outline, holes=()):
        """New cross-section for a profile part. It is re-centred on the part centre and the
        centre moves to match, so the shape stays where its coordinates put it."""
        self._require("profile", "set_profile")
        outer = [list(map(float, v)) for v in outline]
        hl = [[list(map(float, v)) for v in h] for h in holes or []]
        err = _profile.validate_profile(outer, hl)
        if err:
            raise ValueError(err)
        outer, hl, (da, db) = _profile.recenter(outer, hl)
        p = dict(self._data["params"])
        ka, kb, _ = _FRAMES[p.get("axis", "x")]
        sa = -1 if p.get("axis", "x") == "y" else 1  # the y-axis frame's a runs along -x
        c = [p["cx"], p["cy"], p["cz"]]
        c[ka] += sa * da
        c[kb] += db
        p.update(outer=outer, holes=hl, cx=_clean(round(c[0], 6)), cy=_clean(round(c[1], 6)), cz=_clean(round(c[2], 6)))
        validate_params("profile", p)
        self._data["params"] = p
        return self

    @property
    def axis(self):
        return self._data["params"].get("axis", "x")

    @axis.setter
    def axis(self, value):
        self.set(axis=value)

    def move(self, dx=0, dy=0, dz=0):
        """Shift the part by (dx, dy, dz) nm."""
        x, y, z = self.center
        self.center = (x + dx, y + dy, z + dz)
        return self

    def set(self, **changes):
        """Change shape parameters by friendly name (radius=6) or file key (r=6); validated together."""
        spec = PART_TYPES[self._data["type"]]
        new = dict(self._data["params"])
        for k, v in changes.items():
            key = spec["names"].get(k, k)
            if key == "axis":
                new["axis"] = str(v)
                continue
            if key not in spec["keys"] and key not in ("cx", "cy", "cz"):
                allowed = ", ".join(["center"] + list(spec["names"]) + (["size"] if self._data["type"] == "block" else []))
                raise AttributeError(f"{self.type} has no parameter {k!r}; use one of: {allowed}")
            new[key] = float(v)
        validate_params(self._data["type"], new)
        self._data["params"] = {k: _clean(v) for k, v in new.items()}
        return self

    def _require(self, type_, what):
        if self._data["type"] != type_:
            raise AttributeError(f"{what} only applies to {type_} parts; this is a {self.type}")

    def __getattr__(self, name):
        spec = PART_TYPES[self._data["type"]]
        key = spec["names"].get(name)
        if key is not None:
            return self._data["params"][key]
        raise AttributeError(f"{type(self).__name__} has no attribute {name!r}")

    def __setattr__(self, name, value):
        if name in PART_TYPES[self._data["type"]]["names"]:
            self.set(**{name: value})
        elif hasattr(type(self), name):
            object.__setattr__(self, name, value)
        else:
            raise AttributeError(f"{self.type} has no property {name!r}")

    def to_dict(self):
        return json.loads(json.dumps(self._data))

    def __repr__(self):
        shape = ", ".join(f"{n}={_fmt(self._data['params'][k])}" for n, k in PART_TYPES[self._data["type"]]["names"].items())
        if self._data["type"] == "block":
            shape = f"size={_fmt_tuple(self.size)}" + (f", {shape}" if self._data["params"].get("rc") else "")
        if self._data["type"] == "profile":
            q = self._data["params"]
            shape = f"length={_fmt(q['L'])}, {len(q['outer'])} points" + (f", {len(q['holes'])} hole{'s' if len(q['holes']) > 1 else ''}" if q.get("holes") else "")
        return f"<Part {self.name!r} {self.type} {self.material} center={_fmt_tuple(self.center)} {shape}>"


def _fmt(v):
    return f"{_clean(v)}" if not isinstance(_clean(v), float) else f"{v:g}"


def _fmt_tuple(t):
    return "(" + ", ".join(_fmt(v) for v in t) + ")"


# ---------------------------------------------------------------- mesh settings

class Mesh:
    """Mesh settings of a model, and building the mesh (inside the app)."""

    def __init__(self, model):
        self._model = model
        self.stats = None

    @property
    def _s(self):
        return self._model._data["mesh"]

    @property
    def preset(self):
        return self._s["preset"]

    @preset.setter
    def preset(self, value):
        key = _PRESET_LOOKUP.get(str(value).strip().lower())
        if key is None:
            raise ValueError(f"Unknown element size {value!r}; choose one of: {', '.join(SIZE_PRESETS)}")
        self._s["preset"] = key
        self._s["custom"] = False

    def custom(self, max_size, curvature_factor=0.4, growth_rate=1.5):
        """Use your own sizes: max_size in nm; curvature_factor = max. element edge / radius on curves;
        growth_rate = how much bigger each element may be than its neighbour."""
        self._s.update(custom=True, hmax=_positive(max_size, "max_size"),
                       cf=_positive(curvature_factor, "curvature_factor"),
                       growth=float(growth_rate))
        if self._s["growth"] <= 1:
            raise ValueError("growth_rate must be greater than 1")
        return self

    @property
    def relaxation(self):
        """Relaxation passes for curved cross-sections (0-50)."""
        return self._s.get("relax", 8)

    @relaxation.setter
    def relaxation(self, value):
        self._s["relax"] = max(0, min(50, int(value)))

    @property
    def method(self):
        """'graded' (remesh curved sections, then relax) or 'structured'."""
        return self._s.get("method", "graded")

    @method.setter
    def method(self, value):
        if value not in ("graded", "structured"):
            raise ValueError("method must be 'graded' or 'structured'")
        self._s["method"] = value

    def build(self):
        """Build the tetrahedral mesh and return its statistics (inside the app).

        Running locally, the mesher is not available: this warns and returns None. Save the
        model (or the script) and open it in NanoStudio to mesh it there.
        """
        js = _bridge()
        if js is None:
            warnings.warn("Meshing runs in the NanoStudio app. Save the model or script and open it there.",
                          stacklevel=2)
            self.stats = None
            return None
        self.stats = json.loads(js.mesh(self._model.to_json()))
        return self.stats

    def __repr__(self):
        s = self._s
        size = (f"custom max {s['hmax']} nm, curvature {s['cf']}, growth {s['growth']}"
                if s.get("custom") else SIZE_PRESETS[s["preset"]])
        return f"<Mesh {size}, {self.method}, relaxation {self.relaxation}>"


# ---------------------------------------------------------------- the model

class Model:
    """A device: a list of parts plus mesh settings.

    >>> m = Model.from_template("finfet")
    >>> m["Channel"].size = (30, 8, 20)
    >>> m.add_block("Cap", center=(0, 0, 32), size=(20, 23, 4), material="SiO2")
    """

    def __init__(self, name="Device"):
        self._data = {
            "version": 1, "name": _safe_name(name), "template": None, "templateOptions": {},
            "unit": UNIT, "parts": [],
            "mesh": {"preset": "normal", "custom": False, "hmax": 4, "cf": 0.4, "growth": 1.5,
                     "relax": 8, "method": "graded"},
            "nextId": 0,
        }
        self.mesh = Mesh(self)
        _AppState.last = self

    # construction ----------------------------------------------------------
    @classmethod
    def from_template(cls, template, **options):
        """Start from a built-in device: 'planar', 'finfet', 'dg' (double gate), 'gaa' (nanowire),
        'hex' (hexagonal nanowire) or 'sheet' (nanosheet; options sheets=1..6, corner_radius=0..3)."""
        key = TEMPLATE_ALIASES.get(str(template).lower())
        if key is None:
            raise ValueError(f"Unknown template {template!r}; choose planar, finfet, dg, gaa, hex or sheet")
        t = TEMPLATES[key]
        opts = template_options(key, options)
        m = cls(t["file"])
        m._data["template"] = key
        m._data["templateOptions"] = opts
        for i, p in enumerate(t["build"](opts)):
            m._data["parts"].append({"id": f"p{i + 1}", **_clean_part(p)})
        m._data["nextId"] = len(m._data["parts"])
        return m

    @classmethod
    def from_dict(cls, data):
        """Model from the app's file format (a dict)."""
        if not isinstance(data, dict) or not isinstance(data.get("parts"), list):
            raise ValueError("not a NanoStudio model (missing 'parts')")
        if isinstance(data.get("materials"), list):  # definitions of the database materials it uses
            _materials.register(data["materials"], quiet=True)
        m = cls(data.get("name", "Device"))
        m._data["template"] = data.get("template")
        m._data["templateOptions"] = dict(data.get("templateOptions") or {})
        m._data["mesh"].update({k: v for k, v in (data.get("mesh") or {}).items() if k in m._data["mesh"]})
        # physics interfaces (and the study settings of files saved before Physics existed) ride along unchanged
        for key in ("physics", "study"):
            if isinstance(data.get(key), (list, dict)):
                m._data[key] = json.loads(json.dumps(data[key]))
        for p in data["parts"]:
            type_ = p.get("type")
            if type_ not in PART_TYPES:
                raise ValueError(f"unknown part type {type_!r}")
            params = {"cx": 0, "cy": 0, "cz": 0, **PART_TYPES[type_]["defaults"], **p.get("params", {})}
            validate_params(type_, params)
            m._data["parts"].append({
                "id": str(p.get("id") or f"p{len(m._data['parts']) + 1}"),
                "name": str(p.get("name") or PART_TYPES[type_]["label"]),
                "type": type_, "params": {k: _clean(v) for k, v in params.items()},
                "material": p.get("material") if p.get("material") in _materials.all_materials() else "Si",
                "doping": _doping(p.get("doping")), "visible": p.get("visible", True) is not False,
            })
        ids = [int("".join(c for c in p["id"] if c.isdigit()) or 0) for p in m._data["parts"]]
        m._data["nextId"] = max([int(data.get("nextId") or 0), len(ids), *ids])
        return m

    @classmethod
    def from_json(cls, text):
        return cls.from_dict(json.loads(text))

    # basic properties -------------------------------------------------------
    @property
    def name(self):
        return self._data["name"]

    @name.setter
    def name(self, value):
        self._data["name"] = _safe_name(value)

    @property
    def parts(self):
        return [Part(self, p) for p in self._data["parts"]]

    def part(self, key):
        """A part by name, id ('p3') or domain number (1-based)."""
        return self[key]

    def __getitem__(self, key):
        if isinstance(key, int):
            if not 1 <= key <= len(self._data["parts"]):
                raise IndexError(f"domain {key} does not exist (model has {len(self)} domains)")
            return Part(self, self._data["parts"][key - 1])
        for p in self._data["parts"]:
            if p["name"] == key or p["id"] == key:
                return Part(self, p)
        names = ", ".join(repr(p["name"]) for p in self._data["parts"])
        raise KeyError(f"no part named {key!r}. Parts: {names}")

    def __contains__(self, key):
        return any(p["name"] == key or p["id"] == key for p in self._data["parts"])

    def __iter__(self):
        return iter(self.parts)

    def __len__(self):
        return len(self._data["parts"])

    # adding and removing parts ---------------------------------------------
    def add(self, type, name, center=(0, 0, 0), material=None, doping=None, **shape):
        """Add a part of any type ('block', 'cylinder', 'tube', 'wrap', 'sleeve')."""
        type_ = TYPE_NAMES.get(str(type).lower())
        if type_ is None:
            raise ValueError(f"Unknown part type {type!r}; choose block, cylinder, tube, wrap or sleeve")
        spec = PART_TYPES[type_]
        params = {"cx": 0, "cy": 0, "cz": 0, **spec["defaults"]}
        cx, cy, cz = center
        params.update(cx=float(cx), cy=float(cy), cz=float(cz))
        if type_ == "profile":
            outline = shape.pop("outline", None) or spec["defaults"]["outer"]
            holes = shape.pop("holes", None) or []
        for k, v in shape.items():
            if k == "size" and type_ == "block":
                params["sx"], params["sy"], params["sz"] = (float(x) for x in v)
                continue
            key = spec["names"].get(k, k)
            if key != "axis" and key not in spec["keys"]:
                raise TypeError(f"{PUBLIC_TYPE.get(type_, type_)} has no parameter {k!r}; "
                                f"use: {', '.join(list(spec['names']) + (['size'] if type_ == 'block' else []) + ['axis'])}")
            params[key] = str(v) if key == "axis" else float(v)
        validate_params(type_, params)
        mat = check_material(material or ("SiO2" if type_ == "block" else "Si" if type_ == "cylinder" else "TiN"))
        dop = _doping(doping)
        if dop is None and is_semiconductor(mat):
            dop = intrinsic()
        self._data["nextId"] += 1
        data = {"id": f"p{self._data['nextId']}", "name": str(name), "type": type_,
                "params": {k: _clean(v) for k, v in params.items()},
                "material": mat, "doping": dop, "visible": True}
        self._data["parts"].append(data)
        part = Part(self, data)
        if type_ == "profile":
            try:
                part.set_profile(outline, holes)
            except ValueError:
                self._data["parts"].remove(data)
                self._data["nextId"] -= 1
                raise
        return part

    def add_block(self, name, center, size, material="SiO2", doping=None, corner_radius=0, axis="x"):
        """Rectangular solid; corner_radius rounds the four edges along `axis`."""
        return self.add("block", name, center, material, doping, size=size, corner_radius=corner_radius, axis=axis)

    def add_cylinder(self, name, center, radius, length, axis="x", material="Si", doping=None):
        """Solid cylinder, e.g. a nanowire channel."""
        return self.add("cylinder", name, center, material, doping, radius=radius, length=length, axis=axis)

    def add_tube(self, name, center, inner_radius, outer_radius, length, axis="x", material="TiN", doping=None):
        """Hollow cylinder, e.g. a gate-all-around oxide or gate."""
        return self.add("tube", name, center, material, doping, inner_radius=inner_radius,
                        outer_radius=outer_radius, length=length, axis=axis)

    def add_wrap(self, name, center, inner_width, inner_height, thickness, length,
                 top_thickness=None, axis="x", material="TiN", doping=None):
        """Three-sided shell (∩ profile) that wraps a fin, e.g. a tri-gate."""
        return self.add("wrap", name, center, material, doping, inner_width=inner_width,
                        inner_height=inner_height, thickness=thickness,
                        top_thickness=thickness if top_thickness is None else top_thickness,
                        length=length, axis=axis)

    def add_sleeve(self, name, center, inner_width, inner_height, thickness, length,
                   top_thickness=None, inner_radius=0, outer_radius=0, axis="x", material="TiN", doping=None):
        """Rectangular shell closed on four sides, e.g. a gate around a nanosheet."""
        return self.add("sleeve", name, center, material, doping, inner_width=inner_width,
                        inner_height=inner_height, thickness=thickness,
                        top_thickness=thickness if top_thickness is None else top_thickness,
                        length=length, inner_radius=inner_radius, outer_radius=outer_radius, axis=axis)

    def add_profile(self, name, center, outline, length, holes=(), axis="x", material="Si", doping=None):
        """Solid with a drawn cross-section: outline = [(a, b) or (a, b, corner_radius), ...] in nm,
        holes = list of such point lists. For axis 'x' the points are (y, z) relative to `center`."""
        return self.add("profile", name, center, material, doping, outline=outline, holes=holes,
                        length=length, axis=axis)

    def remove(self, key):
        """Remove a part (by name, id, domain number or Part)."""
        data = (key if isinstance(key, Part) else self[key])._data
        self._data["parts"].remove(data)

    def duplicate(self, key, name=None, offset=(0, 0, 0)):
        """Copy a part, optionally renamed and shifted by `offset` nm."""
        src = (key if isinstance(key, Part) else self[key])._data
        data = json.loads(json.dumps(src))
        self._data["nextId"] += 1
        data["id"] = f"p{self._data['nextId']}"
        data["name"] = name or f"{src['name']} copy"
        self._data["parts"].append(data)
        part = Part(self, data)
        part.move(*offset)
        return part

    # inspection -------------------------------------------------------------
    def bounding_box(self):
        """((xmin, ymin, zmin), (xmax, ymax, zmax)) of all parts, in nm."""
        lo = [math.inf] * 3
        hi = [-math.inf] * 3
        for p in self._data["parts"]:
            for i, (c, h) in enumerate(zip(_center(p), _half_extents(p))):
                lo[i] = min(lo[i], c - h)
                hi[i] = max(hi[i], c + h)
        return tuple(lo), tuple(hi)

    def summary(self):
        """A table of the parts."""
        rows = [f"Model {self.name!r}: {len(self)} domains, mesh {self.mesh!r}"]
        for i, p in enumerate(self.parts, 1):
            dop = p.doping
            d = "" if not dop or not is_semiconductor(p.material) else (
                " intrinsic" if dop["type"] == "i" else f" {dop['type']}-type {dop['conc']:.1e} cm^-3")
            rows.append(f"{i:>3}  {p.name:<22} {p.type:<9} {p.material:<6}{d}")
        return "\n".join(rows)

    def __repr__(self):
        return f"<Model {self.name!r}: {len(self)} parts>"

    # files ----------------------------------------------------------------
    def used_materials(self):
        """Definitions of the database (non-built-in) materials this model uses."""
        ids = []
        for p in self._data["parts"]:
            if p["material"] in _materials.CUSTOM and p["material"] not in ids:
                ids.append(p["material"])
        return [json.loads(json.dumps(_materials.CUSTOM[i])) for i in ids]

    def to_dict(self):
        """The model in the app's file format (with the definitions of any database materials it uses)."""
        d = json.loads(json.dumps(self._data))
        used = self.used_materials()
        if used:
            d["materials"] = used
        return d

    def to_json(self, indent=None):
        return json.dumps(self.to_dict(), indent=indent)

    def save(self, path):
        """Save as a .nano.json file that the app opens with File > Open."""
        with open(path, "w", encoding="utf-8") as f:
            f.write(self.to_json(indent=2))
        return path

    def to_script(self):
        """A Python workflow script that rebuilds this model."""
        from .script import model_to_script
        return model_to_script(self)

    def save_script(self, path):
        """Save the workflow script that rebuilds this model."""
        with open(path, "w", encoding="utf-8") as f:
            f.write(self.to_script())
        return path


def load(path):
    """Load a model saved by the app or by Model.save()."""
    with open(path, encoding="utf-8") as f:
        return Model.from_json(f.read())


# ---------------------------------------------------------------- helpers

def _safe_name(name):
    clean = "".join(c for c in str(name) if c.isalnum() or c in "-_ ").strip()[:60]
    return clean or "Device"


def _clean_part(p):
    return {**p, "params": {k: _clean(v) for k, v in p["params"].items()}}


def _center(p):
    q = p["params"]
    return (q["cx"], q["cy"], q["cz"])


def _half_extents(p):
    q, t = p["params"], p["type"]
    if t == "block":
        return (q["sx"] / 2, q["sy"] / 2, q["sz"] / 2)
    ka, kb, kc = _FRAMES[q.get("axis", "x")]
    if t == "cylinder":
        ha = hb = q["r"]
    elif t == "tube":
        ha = hb = q["ro"]
    elif t == "wrap":
        ha, hb = q["wi"] / 2 + q["t"], (q["hi"] + q["tt"]) / 2
    elif t == "profile":
        ha, hb = _profile.half_size(q["outer"])
    else:
        ha, hb = q["wi"] / 2 + q["t"], q["hi"] / 2 + q["tt"]
    out = [0, 0, 0]
    out[ka], out[kb], out[kc] = ha, hb, q["L"] / 2
    return tuple(out)
