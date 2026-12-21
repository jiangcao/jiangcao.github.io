"""Export the discretised Hamiltonian and overlap matrices of a solved cross-section (.npz).

For every carrier type and valley the file holds the generalised eigenproblem of the
self-consistent solution,

    H(k_x) psi = E S psi,      H(k_x) = H0 + k_x H1 + k_x^2 H2,

with H0 including the band offsets and the self-consistent electrostatic energy, on the
control-volume finite-element discretisation the solver uses (unknowns on the mesh vertices
inside the quantum region, `nb` bands per vertex, vertex-major: row = vertex * nb + band).
S is the (diagonal, lumped) overlap matrix: the control area of each vertex in nm^2. Energies
in eV on the vacuum-level scale with the Fermi level at 0, k_x in 1/nm, lengths in nm.
For the longitudinal cut (plane 'xz', source to drain) the vertices are (x, z) and the free
direction is y: k_x above then stands for k_y (and (y, z) below for (x, z)).

Each sparse matrix M is stored in CSR form as four arrays  <prefix>.M.data / .indices /
.indptr / .shape  (scipy.sparse.csr_matrix((data, indices, indptr), shape=shape)).
"""
from __future__ import annotations

import io

import numpy as np
import scipy.sparse as sp

MAX_EXPORT_NNZ = 30_000_000     # nonzeros in all matrices of one file (about 0.5 GB)

README = __doc__ + """
Keys (one block per carrier c in {electron, hole} and valley v = 0, 1, ...):
  c.v.H0, c.v.H1, c.v.H2, c.v.S    sparse matrices (CSR, see above)
  c.v.V          electrostatic potential energy -phi on each unknown vertex (eV), already in H0
                 (H0 - S diag(V) is the Hamiltonian without the self-consistent potential)
  c.v.vertex     mesh vertex of each unknown vertex;  c.v.coords  its (y, z) in nm
  c.v.bands      band labels;  c.v.nb  bands per vertex;  c.v.degeneracy  spin x valley copies
  c.v.name       valley / model name
  mesh.pts (y, z per vertex), mesh.tris (vertex indices), x0 (cut position), plane, gate_voltage

Load in Python:
  import numpy as np, scipy.sparse as sp
  f = np.load("file.npz")
  M = lambda k: sp.csr_matrix((f[k + ".data"], f[k + ".indices"], f[k + ".indptr"]), shape=tuple(f[k + ".shape"]))
  H0, S = M("electron.0.H0"), M("electron.0.S")
  import scipy.sparse.linalg as sla
  E, psi = sla.eigsh(H0, k=4, M=S, sigma=0.0)      # subbands at k_x = 0 near the Fermi level
"""


def snapshot(dev, potentials, voltages):
    """What an export needs from a solved Device, without its factorisations."""
    regions = {}
    for c, reg in dev.regions.items():
        regions[c] = dict(nodes=reg.nodes.copy(), valleys=[
            dict(D=v["D"], name=v["name"], g=float(v["g"]), bands=[str(b) for b in v["table"].bands])
            for v in getattr(reg, "export_valleys", reg.valleys)])
    M = dev.mesh
    return dict(regions=regions, pts=M.pts.copy(), tris=M.tris.copy(), x0=float(M.x0), plane=getattr(M, "plane", "yz"),
                potentials=[np.asarray(p, float).copy() for p in potentials], voltages=[float(v) for v in voltages])


def nnz(snap):
    return sum(sum(v["D"].H0.nnz + v["D"].H1.nnz + v["D"].H2.nnz + v["D"].size for v in r["valleys"])
               for r in snap["regions"].values())


def _put(out, key, M):
    M = sp.csr_matrix(M)
    M.sort_indices()
    data = M.data
    if np.iscomplexobj(data) and not np.any(data.imag):
        data = data.real
    out[f"{key}.data"] = data
    out[f"{key}.indices"] = M.indices.astype(np.int32 if M.shape[0] < 2**31 else np.int64)
    out[f"{key}.indptr"] = M.indptr.astype(np.int64)
    out[f"{key}.shape"] = np.array(M.shape, np.int64)


def arrays(snap, point):
    """The npz contents for bias point `point` (index into the sweep)."""
    phi = snap["potentials"][point]
    out = {"README": np.array(README), "x0": np.array(snap["x0"]), "plane": np.array(snap.get("plane", "yz")),
           "gate_voltage": np.array(snap["voltages"][point]),
           "mesh.pts": snap["pts"], "mesh.tris": snap["tris"].astype(np.int32)}
    for c, r in snap["regions"].items():
        V = -phi[r["nodes"]]
        for k, v in enumerate(r["valleys"]):
            D = v["D"]
            nb = D.nb
            vol = np.repeat(D.volume, nb)
            half = sp.diags(np.sqrt(vol))
            # the solver keeps H~ = S^-1/2 H S^-1/2; undo the scaling
            pre = f"{c}.{k}"
            _put(out, f"{pre}.H0", half @ (D.H0 + sp.diags(np.repeat(V, nb))) @ half)
            _put(out, f"{pre}.H1", half @ D.H1 @ half)
            _put(out, f"{pre}.H2", half @ D.H2 @ half)
            _put(out, f"{pre}.S", sp.diags(vol))
            out[f"{pre}.V"] = V
            out[f"{pre}.vertex"] = r["nodes"].astype(np.int32)
            out[f"{pre}.coords"] = D.coords
            out[f"{pre}.bands"] = np.array(v["bands"])
            out[f"{pre}.nb"] = np.array(nb)
            out[f"{pre}.degeneracy"] = np.array(v["g"])
            out[f"{pre}.name"] = np.array(v["name"])
    return out


def npz_bytes(snap, point):
    if nnz(snap) > MAX_EXPORT_NNZ:
        raise ValueError(f"the matrices have more than {MAX_EXPORT_NNZ:,} nonzeros; export a coarser mesh")
    buf = io.BytesIO()
    np.savez_compressed(buf, **arrays(snap, point))
    return buf.getvalue()
