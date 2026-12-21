"""Triangle meshes of the device cross-section.

The app sends the conforming triangle mesh of the cut it built with Mesh 1's settings
(web/js/cutmesh.js): vertices (y, z), counter-clockwise triangles and the part of each
triangle. Without an app (plain Python), `grid_mesh` triangulates a rasterised cut instead.

Everything the solver needs per triangle (area, gradients of the linear shape functions)
and per vertex (control area, the triangles around it) is computed here once.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .kp.params import ModelError


@dataclass
class TriMesh:
    pts: np.ndarray            # (n, 2) vertex coordinates (y, z) in nm
    tris: np.ndarray           # (m, 3) vertex indices, counter-clockwise
    tri_mat: np.ndarray        # (m,) index into materials, -1 for empty space
    tri_part: np.ndarray       # (m,) index into parts, -1 for empty space
    tri_doping: np.ndarray     # (m,) net donors - acceptors, cm^-3
    materials: list            # material ids
    parts: list                # the model parts the cut goes through
    x0: float = 0.0            # position of the plane along its normal (x, or y for 'xz')
    source: str = "app"
    info: dict = field(default_factory=dict)
    plane: str = "yz"          # 'yz': cross-section (vertices (y, z)); 'xz': longitudinal (x, z)

    def __post_init__(self):
        self.pts = np.asarray(self.pts, float)
        self.tris = np.asarray(self.tris, np.int64)
        P = self.pts[self.tris]                                       # (m, 3, 2)
        e1, e2 = P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]
        cross = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
        if np.any(cross <= 0):
            bad = int(np.sum(cross <= 0))
            raise ModelError(f"the cross-section mesh has {bad} inverted or degenerate triangles")
        self.area = cross / 2
        # gradients of the P1 shape functions: grad phi_i = perp(opposite edge) / (2A)
        y, z = P[:, :, 0], P[:, :, 1]
        gy = np.stack([z[:, 1] - z[:, 2], z[:, 2] - z[:, 0], z[:, 0] - z[:, 1]], axis=1)
        gz = np.stack([y[:, 2] - y[:, 1], y[:, 0] - y[:, 2], y[:, 1] - y[:, 0]], axis=1)
        self.grad = np.stack([gy, gz], axis=2) / (2 * self.area[:, None, None])   # (m, 3, 2)
        n = len(self.pts)
        self.node_area = np.bincount(self.tris.ravel(), np.repeat(self.area / 3, 3), minlength=n)
        # edges on the outer boundary: those used by one triangle only
        e = np.sort(np.concatenate([self.tris[:, [0, 1]], self.tris[:, [1, 2]], self.tris[:, [2, 0]]]), axis=1)
        uniq, counts = np.unique(e, axis=0, return_counts=True)
        self.on_boundary = np.zeros(n, bool)
        self.on_boundary[uniq[counts == 1].ravel()] = True

    @property
    def n(self):
        return len(self.pts)

    @property
    def m(self):
        return len(self.tris)

    def node_sum(self, tri_values, mask=None):
        """sum over the triangles around each vertex of value * area / 3 (control-volume integral)."""
        w = self.area / 3 * (tri_values if mask is None else tri_values * mask)
        return np.bincount(self.tris.ravel(), np.repeat(w, 3), minlength=self.n)

    def touches(self, tri_mask):
        """Vertices of the triangles in tri_mask."""
        out = np.zeros(self.n, bool)
        out[self.tris[tri_mask].ravel()] = True
        return out

    def only(self, tri_mask):
        """Vertices whose triangles are all in tri_mask."""
        return self.touches(tri_mask) & ~self.touches(~tri_mask)

    def to_dict(self):
        from .scsp import _b64

        return dict(pts=_b64(self.pts), tris=_b64i(self.tris), tri_mat=_b64i(self.tri_mat),
                    tri_part=_b64i(self.tri_part), materials=self.materials,
                    parts=[p["name"] for p in self.parts], x=self.x0, source=self.source, info=self.info,
                    plane=self.plane)


def _b64i(a):
    import base64

    a = np.asarray(a, np.int32)
    return {"shape": list(a.shape), "i32": base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()}


MAX_VERTICES = 400_000


def from_app(mesh, model):
    """TriMesh from the app's cut mesh: {x0, pts, tris, part, parts (part ids)}."""
    try:
        pts = np.asarray(mesh["pts"], float).reshape(-1, 2)
        tris = np.asarray(mesh["tris"], np.int64).reshape(-1, 3)
        lab = np.asarray(mesh["part"], np.int64)
        ids = [str(i) for i in mesh["parts"]]
        x0 = float(mesh["x0"])
        plane = str(mesh.get("plane", "yz"))
    except (KeyError, TypeError, ValueError) as e:
        raise ModelError(f"the cross-section mesh is malformed ({e})") from None
    if plane not in ("yz", "xz"):
        raise ModelError("the cut mesh's plane must be 'yz' or 'xz'")
    if not (0 < len(pts) <= MAX_VERTICES) or len(tris) == 0 or len(lab) != len(tris):
        raise ModelError("the cross-section mesh is empty, too large or inconsistent")
    if not np.all(np.isfinite(pts)) or tris.min() < 0 or tris.max() >= len(pts):
        raise ModelError("the cross-section mesh has invalid vertices or triangles")
    if lab.min() < -1 or lab.max() >= len(ids):
        raise ModelError("the cross-section mesh refers to unknown parts")
    by_id = {str(p.get("id", "")): p for p in model["parts"]}
    parts = []
    for pid in ids:
        if pid not in by_id:
            raise ModelError(f"the cross-section mesh refers to part {pid[:40]!r}, which is not in the model")
        parts.append(by_id[pid])
    mats = sorted({p["material"] for p in parts})
    mindex = {m: i for i, m in enumerate(mats)}
    part_mat = np.array([mindex[p["material"]] for p in parts] + [-1])
    part_dop = np.array([_net_doping(p) for p in parts] + [0.0])
    return TriMesh(pts, tris, part_mat[lab], lab, part_dop[lab], mats, parts, x0, "app",
                   {"qmin": mesh.get("qmin"), "h": mesh.get("h"), "hq": mesh.get("hq")}, plane)


def _net_doping(part):
    d = part.get("doping")
    if not d:
        return 0.0
    return float(d["conc"]) * (1 if d["type"] == "n" else -1 if d["type"] == "p" else 0)


def grid_mesh(cs):
    """Triangulate a rasterised cross-section (geometry.CrossSection): two triangles per cell,
    in a "union jack" pattern (in each quadrant the diagonals point to the centre), so a grid
    with an even number of cells each way is mirror symmetric about both centre lines and the
    solver can use that symmetry."""
    ny, nz = cs.shape
    idx = np.arange(ny * nz).reshape(ny, nz)
    Y, Z = np.meshgrid(cs.y, cs.z, indexing="ij")
    pts = np.stack([Y.ravel(), Z.ravel()], axis=1)
    a, b = idx[:-1, :-1], idx[1:, :-1]
    c, d = idx[1:, 1:], idx[:-1, 1:]
    flip = (np.arange(ny - 1)[:, None] < (ny - 1) / 2) ^ (np.arange(nz - 1)[None, :] < (nz - 1) / 2)
    t1 = np.where(flip[..., None], np.stack([a, b, d], -1), np.stack([a, b, c], -1))
    t2 = np.where(flip[..., None], np.stack([b, c, d], -1), np.stack([a, c, d], -1))
    tris = np.concatenate([t1.reshape(-1, 3), t2.reshape(-1, 3)])
    rep = lambda v: np.concatenate([v.ravel(), v.ravel()])  # noqa: E731
    return TriMesh(pts, tris, rep(cs.cell_material), rep(cs.cell_part), rep(cs.cell_doping),
                   list(cs.materials), list(cs.parts), cs.x0, "grid", {"h": cs.h[0]}, getattr(cs, "plane", "yz"))


def box_mesh(Ly, Lz, h, cell_index=None, y0=0.0, z0=0.0):
    """Uniform triangle mesh of a box with a cell index per grid cell (tests and examples)."""
    ny, nz = int(round(Ly / h)) + 1, int(round(Lz / h)) + 1

    class _CS:
        pass

    cs = _CS()
    cs.shape = (ny, nz)
    cs.y = y0 + np.arange(ny) * h
    cs.z = z0 + np.arange(nz) * h
    cs.h = (h, h)
    cs.cell_material = np.zeros((ny - 1, nz - 1), int) if cell_index is None else np.asarray(cell_index(ny, nz, h))
    cs.cell_part = cs.cell_material
    cs.cell_doping = np.zeros((ny - 1, nz - 1))
    cs.materials = []
    cs.parts = []
    cs.x0 = 0.0
    return grid_mesh(cs)
