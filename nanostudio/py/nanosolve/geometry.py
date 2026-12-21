"""Cut a NanoStudio model (.nano.json data) by a plane and rasterise the cut.

The cross-section (plane 'yz') is the plane x = x0 across the transport direction; the
longitudinal cut (plane 'xz') is the plane y = y0 through the channel, from source to drain.
The result is a uniform grid in the plane's two axes (u, v) = (y, z) or (x, z): nodes carry
potentials and wavefunctions, cells carry materials (index into a material list), doping and
the part they belong to. Axes as in the app: x = transport (source -> drain), y = width,
z = vertical; lengths in nm.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

FRAMES = {  # local (a, b, c) axes of a part in world coordinates (web/js/shapes.js)
    "x": ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
    "y": ((-1, 0, 0), (0, 0, 1), (0, 1, 0)),
    "z": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
}


def _local_half(part):
    p, t = part["params"], part["type"]
    if t == "block":
        a, b, c = FRAMES[p.get("axis", "x")]
        S = (p["sx"], p["sy"], p["sz"])
        w = lambda v: S[[abs(x) for x in v].index(1)] / 2  # noqa: E731
        return w(a), w(b), w(c)
    if t == "cylinder":
        return p["r"], p["r"], p["L"] / 2
    if t == "tube":
        return p["ro"], p["ro"], p["L"] / 2
    if t == "wrap":
        return p["wi"] / 2 + p["t"], (p["hi"] + p["tt"]) / 2, p["L"] / 2
    if t == "frame":
        return p["wi"] / 2 + p["t"], p["hi"] / 2 + p["tt"], p["L"] / 2
    if t == "profile":
        pts = np.asarray([v[:2] for v in p["outer"]], float)
        return np.abs(pts[:, 0]).max(), np.abs(pts[:, 1]).max(), p["L"] / 2
    raise ValueError(f"unknown part type {t!r}")


def _round_rect(a, b, ha, hb, r):
    r = min(max(r, 0.0), ha, hb)
    qa = np.abs(a) - (ha - r)
    qb = np.abs(b) - (hb - r)
    out = np.hypot(np.maximum(qa, 0), np.maximum(qb, 0)) + np.minimum(np.maximum(qa, qb), 0) - r
    return out <= 1e-12


def _fillet_polygon(loop, step=math.pi / 36):
    """Points of a profile loop with its rounded corners sampled (web/js/profile.js)."""
    n = len(loop)
    P = [np.array(v[:2], float) for v in loop]
    r = np.array([max(0.0, v[2]) if len(v) > 2 else 0.0 for v in loop])
    tan_half = []
    for i in range(n):
        u, w = P[i - 1] - P[i], P[(i + 1) % n] - P[i]
        cos = np.clip(u @ w / (np.linalg.norm(u) * np.linalg.norm(w) or 1), -1, 1)
        th = math.acos(cos)
        tan_half.append(None if th > math.pi - 1e-6 or th < 1e-6 else math.tan(th / 2))
    for _ in range(8):
        k = []
        for i in range(n):
            j = (i + 1) % n
            L = np.linalg.norm(P[j] - P[i])
            d = (r[i] / tan_half[i] if tan_half[i] else 0) + (r[j] / tan_half[j] if tan_half[j] else 0)
            k.append(L / d if d > L + 1e-9 else 1.0)
        if all(x == 1.0 for x in k):
            break
        r = r * np.minimum(k, np.roll(k, 1))
    pts = []
    for i in range(n):
        if not (r[i] > 1e-6 and tan_half[i]):
            pts.append(P[i])
            continue
        u = (P[i - 1] - P[i]) / np.linalg.norm(P[i - 1] - P[i])
        w = (P[(i + 1) % n] - P[i]) / np.linalg.norm(P[(i + 1) % n] - P[i])
        th = math.acos(np.clip(u @ w, -1, 1))
        d = r[i] / math.tan(th / 2)
        bis = (u + w) / np.linalg.norm(u + w)
        c = P[i] + bis * (r[i] / math.sin(th / 2))
        t1, t2 = P[i] + u * d, P[i] + w * d
        a0 = math.atan2(*(t1 - c)[::-1])
        sw = math.atan2(*(t2 - c)[::-1]) - a0
        sw = (sw + math.pi) % (2 * math.pi) - math.pi
        m = max(2, math.ceil(abs(sw) / step))
        for s in range(m + 1):
            a = a0 + sw * s / m
            pts.append(c + r[i] * np.array([math.cos(a), math.sin(a)]))
    return np.array(pts)


def _in_polygon(x, y, poly):
    inside = np.zeros(x.shape, bool)
    xj, yj = poly[-1]
    for xi, yi in poly:
        cross = (yi > y) != (yj > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            xint = (xj - xi) * (y - yi) / (yj - yi) + xi
        inside ^= cross & (x < xint)
        xj, yj = xi, yi
    return inside


def _inside_2d(part, a, b):
    p, t = part["params"], part["type"]
    if t == "block":
        ha, hb, _ = _local_half(part)
        return _round_rect(a, b, ha, hb, p.get("rc", 0) or 0)
    if t == "cylinder":
        return a * a + b * b <= p["r"] ** 2
    if t == "tube":
        rr = a * a + b * b
        return (rr <= p["ro"] ** 2) & (rr >= p["ri"] ** 2)
    if t == "wrap":
        wo, H = p["wi"] + 2 * p["t"], p["hi"] + p["tt"]
        box = (np.abs(a) <= wo / 2) & (np.abs(b) <= H / 2)
        return box & ~((np.abs(a) < p["wi"] / 2) & (b < -H / 2 + p["hi"]))
    if t == "frame":
        wo, ho = p["wi"] / 2 + p["t"], p["hi"] / 2 + p["tt"]
        return (_round_rect(a, b, wo, ho, p.get("rco", 0) or 0)
                & ~_round_rect(a, b, p["wi"] / 2, p["hi"] / 2, p.get("rci", 0) or 0))
    if t == "profile":
        ins = _in_polygon(a, b, _fillet_polygon(p["outer"]))
        for h in p.get("holes") or []:
            ins &= ~_in_polygon(a, b, _fillet_polygon(h))
        return ins
    raise ValueError(f"unknown part type {t!r}")


def part_mask(part, x0, Y, Z):
    """Boolean mask of the points (x0, Y, Z) inside a part."""
    return part_mask_xyz(part, x0, Y, Z)


def part_mask_xyz(part, X, Y, Z):
    """Boolean mask of the points (X, Y, Z) inside a part (arrays or numbers)."""
    p = part["params"]
    fa, fb, fc = (np.array(v, float) for v in FRAMES[p.get("axis", "x")])
    d = (X - p["cx"], Y - p["cy"], Z - p["cz"])
    a = fa[0] * d[0] + fa[1] * d[1] + fa[2] * d[2]
    b = fb[0] * d[0] + fb[1] * d[1] + fb[2] * d[2]
    c = fc[0] * d[0] + fc[1] * d[1] + fc[2] * d[2]
    _, _, hc = _local_half(part)
    a, b, c = np.broadcast_arrays(a, b, c)
    return (np.abs(c) <= hc + 1e-9) & _inside_2d(part, a, b)


def part_box_yz(part):
    """(ymin, ymax, zmin, zmax) of a part's bounding box."""
    p = part["params"]
    ha, hb, hc = _local_half(part)
    f = FRAMES[p.get("axis", "x")]
    he = [abs(f[0][i]) * ha + abs(f[1][i]) * hb + abs(f[2][i]) * hc for i in range(3)]
    return p["cy"] - he[1], p["cy"] + he[1], p["cz"] - he[2], p["cz"] + he[2], p["cx"] - he[0], p["cx"] + he[0]


@dataclass
class CrossSection:
    """A rasterised cut through the device: x = x0 (plane 'yz') or y = x0 (plane 'xz')."""

    x0: float                     # position of the plane along its normal
    y: np.ndarray                 # node coordinates (ny,) along the plane's first axis (y, or x)
    z: np.ndarray                 # node coordinates (nz,)
    cell_part: np.ndarray         # (ny-1, nz-1) index into parts, -1 for empty space
    parts: list                   # the model parts that cross the plane
    materials: list = field(default_factory=list)   # material id per cell index (see cell_material)
    cell_material: np.ndarray = None                 # (ny-1, nz-1) index into materials, -1 = vacuum
    cell_doping: np.ndarray = None                   # (ny-1, nz-1) net donors - acceptors, cm^-3
    plane: str = "yz"

    @property
    def h(self):
        return float(self.y[1] - self.y[0]), float(self.z[1] - self.z[0])

    @property
    def shape(self):
        return self.y.size, self.z.size


def default_cut(model, plane="yz"):
    """Cut through the channel: a part named 'channel' (or 'sheet'), else the gate centre. The
    plane 'yz' is placed at the channel's x, the plane 'xz' at its y (its centre line)."""
    key_c = "cx" if plane == "yz" else "cy"
    parts = [p for p in model["parts"] if p.get("visible", True) is not False]
    for key in ("channel", "sheet", "fin", "wire"):
        hits = [p for p in parts if key in p["name"].lower()]
        if hits:
            return float(np.mean([p["params"][key_c] for p in hits]))
    gates = [p for p in parts if "gate" in p["name"].lower()]
    pool = gates or parts
    xs = [part_box_yz(p)[4:] if plane == "yz" else part_box_yz(p)[:2] for p in pool]
    return float((min(a for a, _ in xs) + max(b for _, b in xs)) / 2)


def rasterise(model, x0=None, h=0.25, margin=0.0, max_nodes=250_000, plane="yz"):
    """Rasterise the cut of `model` on a grid of spacing ~h (nm): the cross-section x = x0
    (plane 'yz', grid in y, z) or the longitudinal cut y = x0 (plane 'xz', grid in x, z)."""
    if plane not in ("yz", "xz"):
        raise ValueError("plane must be 'yz' or 'xz'")
    if x0 is None:
        x0 = default_cut(model, plane)
    parts = [p for p in model["parts"] if p.get("visible", True) is not False]
    # bounding boxes as (u0, u1, z0, z1, n0, n1): the plane's axes and its normal
    box = (lambda b: b) if plane == "yz" else (lambda b: (b[4], b[5], b[2], b[3], b[0], b[1]))
    cut = [p for p in parts if box(part_box_yz(p))[4] - 1e-9 <= x0 <= box(part_box_yz(p))[5] + 1e-9]
    if not cut:
        raise ValueError(f"no part crosses the plane {'x' if plane == 'yz' else 'y'} = {x0:g} nm")
    boxes = np.array([box(part_box_yz(p))[:4] for p in cut])
    y0, y1 = boxes[:, 0].min() - margin, boxes[:, 1].max() + margin
    z0, z1 = boxes[:, 2].min() - margin, boxes[:, 3].max() + margin
    # an even number of cells each way: the centre lines are grid lines (symmetric meshes)
    ny = 2 * max(2, int(math.ceil((y1 - y0) / h / 2 - 1e-9))) + 1
    nz = 2 * max(2, int(math.ceil((z1 - z0) / h / 2 - 1e-9))) + 1
    if ny * nz > max_nodes:
        raise ValueError(f"the grid would have {ny * nz} nodes; use a coarser spacing than {h} nm")
    y = np.linspace(y0, y1, ny)
    z = np.linspace(z0, z1, nz)
    Yc, Zc = np.meshgrid((y[:-1] + y[1:]) / 2, (z[:-1] + z[1:]) / 2, indexing="ij")
    cell_part = np.full(Yc.shape, -1)
    keep = []
    for k, part in enumerate(cut):
        m = part_mask_xyz(part, x0, Yc, Zc) if plane == "yz" else part_mask_xyz(part, Yc, x0, Zc)
        if m.any():
            cell_part[m] = k          # later parts win where parts overlap, as drawn in the app
            keep.append(k)
    mats = sorted({cut[k]["material"] for k in set(cell_part.ravel()) if k >= 0})
    mindex = {m: i for i, m in enumerate(mats)}
    cell_material = np.full(cell_part.shape, -1)
    cell_doping = np.zeros(cell_part.shape)
    for k, part in enumerate(cut):
        m = cell_part == k
        if not m.any():
            continue
        cell_material[m] = mindex[part["material"]]
        d = part.get("doping")
        if d:
            cell_doping[m] = d["conc"] * (1 if d["type"] == "n" else -1 if d["type"] == "p" else 0)
    return CrossSection(float(x0), y, z, cell_part, cut, mats, cell_material, cell_doping, plane)
