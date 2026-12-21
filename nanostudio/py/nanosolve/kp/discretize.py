"""Finite-volume discretisation of k.p tables on a triangle mesh of the cross-section.

The device is a wire along x (transport) with a cross-section in (y, z). k_x stays a number
(the wave vector along the wire), k_y and k_z act on the envelope, so after discretisation

    H(k_x) = H0 + k_x H1 + k_x^2 H2        (sparse, Hermitian)

Control-volume finite elements (CVFEM)
--------------------------------------
Unknowns sit on the mesh vertices; materials, and so k.p tables, are constant on each
triangle. Each vertex owns the median-dual control volume (a third of every triangle around
it). The envelope is linear on each triangle, psi = sum_i psi_i phi_i, so its gradient there is
constant. Integrating H psi over the control volumes gives per-triangle contributions that use
only that triangle's own coefficients, so nothing is interpolated across a material interface:

* k_a C k_b  -> A  (d_a phi_i) C (d_b phi_j)                 (flux through the dual faces)
* C k_a      -> (A/3) [ -i C d_a phi_j  +  i d_a phi_i C ] / 2
* C (const)  -> lumped: A/3 to each vertex

For piecewise-constant coefficients the flux form above is exactly the box (finite-volume)
method on the median dual, and on a uniform grid split into right triangles it reduces to
the familiar 5-point stencil. Every triangle contribution is a Hermitian form when the table
is Hermitian (C[ba] = C[ab]^+), so the global matrix is exactly Hermitian, interfaces
included, and the flux (C grad psi) is continuous across them in the weak sense: the
Burt-Foreman boundary condition comes out of the scheme instead of being imposed.

The vertex control areas form a diagonal overlap matrix M. The returned matrices are
symmetrically scaled, H~ = M^-1/2 H M^-1/2, so the eigenproblem is the standard one and
|psi~_p|^2 is the probability of vertex p. A vertex potential V_p (eV) is added on the diagonal.

Wavefunctions vanish on vertices that touch a triangle outside the quantum region or lie
on the outer boundary: hard walls on the boundary of the quantum region.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp

from .table import CONST, DX, DY, DZ, QUAD


@dataclass
class Discretised:
    H0: sp.csr_matrix
    H1: sp.csr_matrix
    H2: sp.csr_matrix
    nb: int
    active: np.ndarray        # (n,) bool: vertices that carry the wavefunction
    index: np.ndarray         # (n,) int, position among the active vertices, -1 elsewhere
    volume: np.ndarray        # control area (nm^2) of each active vertex
    coords: np.ndarray        # (n_active, 2) coordinates of the active vertices

    @property
    def size(self):
        return self.H0.shape[0]

    def at(self, kx, potential=None):
        """H(kx), plus a vertex potential in eV (given on the active vertices) on the diagonal."""
        H = self.H0 + kx * self.H1 + (kx * kx) * self.H2
        if potential is not None:
            H = H + sp.diags(np.repeat(np.asarray(potential, float), self.nb))
        return H.tocsr()

    def graph(self):
        """Vertex adjacency (CSR, active vertices) from the sparsity of H0."""
        nb = self.nb
        A = (abs(self.H0) + abs(self.H1)).tocoo()
        G = sp.csr_matrix((np.ones(A.nnz), (A.row // nb, A.col // nb)), shape=(self.size // nb,) * 2)
        G.data[:] = 1
        return G


def active_vertices(mesh, tri_ok):
    """Vertices whose triangles are all quantum triangles and which are not on the outer boundary."""
    return mesh.only(tri_ok) & ~mesh.on_boundary


def _assemble(mesh, tris_sel, blocks, nb, n):
    """Scatter per-triangle 3x3 blocks of nb x nb matrices: blocks (t, 3, 3, nb, nb)."""
    T = mesh.tris[tris_sel]                                   # (t, 3)
    t = len(T)
    I = np.broadcast_to(T[:, :, None, None, None], (t, 3, 3, nb, nb))
    J = np.broadcast_to(T[:, None, :, None, None], (t, 3, 3, nb, nb))
    p = np.broadcast_to(np.arange(nb)[None, None, None, :, None], (t, 3, 3, nb, nb))
    q = np.broadcast_to(np.arange(nb)[None, None, None, None, :], (t, 3, 3, nb, nb))
    rows = (I * nb + p).ravel()
    cols = (J * nb + q).ravel()
    keep = blocks.ravel() != 0
    return sp.csr_matrix((blocks.ravel()[keep], (rows[keep], cols[keep])), shape=(n * nb, n * nb))


def discretise(tables, tri_table, mesh, active=None):
    """Assemble H0, H1, H2 on the triangle mesh.

    tables: list of KPTables or (nb, nb, 13) arrays, all in the same band basis;
    tri_table: (m,) int, index into tables for each triangle, -1 outside the quantum region;
    mesh: a TriMesh; active: optional (n,) bool mask of unknown vertices.
    """
    tables = [np.asarray(getattr(t, "coeff", t), complex) for t in tables]
    nb = tables[0].shape[0]
    if any(t.shape != (nb, nb, 13) for t in tables):
        raise ValueError("all materials in the quantum region need band models with the same bands")
    tri_table = np.asarray(tri_table)
    tri_ok = tri_table >= 0
    if active is None:
        active = active_vertices(mesh, tri_ok)
    if not active.any():
        raise ValueError("the quantum region has no interior vertices; refine the mesh")
    n = mesh.n
    # only triangles that touch an active vertex contribute
    used = tri_ok & active[mesh.tris].any(axis=1)
    sel = np.flatnonzero(used)
    C = np.stack(tables)[tri_table[sel]]                     # (t, nb, nb, 13)
    A = mesh.area[sel]                                        # (t,)
    Gr = mesh.grad[sel]                                       # (t, 3, 2): d phi_i / d(y, z)
    t = len(sel)

    def quad(a, b, coeff):
        """A (d_a phi_i)(d_b phi_j) C  -> (t, 3, 3, nb, nb)."""
        w = A[:, None, None] * Gr[:, :, None, a] * Gr[:, None, :, b]
        return w[..., None, None] * coeff[:, None, None]

    def lump(coeff):
        out = np.zeros((t, 3, 3, nb, nb), complex)
        for i in range(3):
            out[:, i, i] = (A / 3)[:, None, None] * coeff
        return out

    def linear(a, left, right):
        """(A/3) [ -i left d_a phi_j  +  i d_a phi_i right ]: k_a acting to the right / left."""
        w = (A / 3)[:, None]
        out = np.zeros((t, 3, 3, nb, nb), complex)
        if left is not None:
            out += (-1j * w * Gr[:, :, a])[:, None, :, None, None] * left[:, None, None]
        if right is not None:
            out += (1j * w * Gr[:, :, a])[:, :, None, None, None] * right[:, None, None]
        return out

    blk0 = lump(C[..., CONST])
    for a in (0, 1):
        for b in (0, 1):
            Cab = C[..., QUAD[a + 1][b + 1]]
            if np.any(Cab):
                blk0 = blk0 + quad(a, b, Cab)
    for a, k in ((0, DY), (1, DZ)):
        if np.any(C[..., k]):
            blk0 = blk0 + 0.5 * linear(a, C[..., k], C[..., k])
    blk1 = lump(C[..., DX])
    for b in (0, 1):
        Cxb, Cbx = C[..., QUAD[0][b + 1]], C[..., QUAD[b + 1][0]]
        if np.any(Cxb) or np.any(Cbx):
            # k_x C k_b -> k_x C (k_b psi);  k_b C k_x -> (k_b psi)^+ C k_x psi
            blk1 = blk1 + linear(b, Cxb, Cbx)
    blk2 = lump(C[..., QUAD[0][0]])

    idx_active = np.flatnonzero(active)
    sel_dofs = (idx_active[:, None] * nb + np.arange(nb)).ravel()
    volume = mesh.node_sum(tri_ok.astype(float))[idx_active]
    s = sp.diags(np.repeat(1.0 / np.sqrt(volume), nb))
    out = []
    for blk in (blk0, blk1, blk2):
        H = _assemble(mesh, sel, blk, nb, n)
        H = H[sel_dofs][:, sel_dofs]
        H = (s @ H @ s).tocsr()
        H = (0.5 * (H + H.conj().T)).tocsr()   # remove round-off asymmetry
        H.eliminate_zeros()
        out.append(H)
    index = np.full(n, -1, int)
    index[active] = np.arange(idx_active.size)
    return Discretised(*out, nb=nb, active=active, index=index, volume=volume, coords=mesh.pts[idx_active])
