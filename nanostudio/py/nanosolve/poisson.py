"""Nonlinear Poisson equation on the cross-section mesh, by control-volume finite elements.

    -div( eps_r grad phi ) = (q / eps0) * (p - n + N_D - N_A)

Vertices carry phi; triangles carry eps_r. Each vertex owns the median-dual control volume
(a third of every triangle around it); the flux through its faces inside a triangle uses
that triangle's permittivity, so dielectric interfaces need no special treatment (for
piecewise-constant eps this is the P1 stiffness matrix, eps A grad phi_i . grad phi_j).
Vertices touching a metal are Dirichlet vertices (phi = V_gate - work function); the outer
boundary is a zero-flux (Neumann) boundary. Charges are lumped on the control volumes.

The charge is any JAX function of phi on the free nodes; Newton's method gets its derivative
by forward-mode autodiff (one jvp, since the charge at a node depends only on phi there).
"""
from __future__ import annotations

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as sla

from .constants import Q_EPS0
from .xp import jax, jnp


def stiffness(mesh, eps_tri):
    """Control-volume / P1 operator L with (L phi)_i = flux out of vertex i's control volume."""
    G = mesh.grad                                                    # (m, 3, 2)
    K = (eps_tri * mesh.area)[:, None, None] * np.einsum("tia,tja->tij", G, G)
    rows = np.repeat(mesh.tris, 3, axis=1).ravel()
    cols = np.tile(mesh.tris, (1, 3)).ravel()
    return sp.csr_matrix((K.ravel(), (rows, cols)), shape=(mesh.n, mesh.n))


class PoissonSolver:
    def __init__(self, L, fixed):
        """L: stiffness matrix (stiffness()); fixed: (n,) bool, Dirichlet vertices."""
        self.L = sp.csr_matrix(L)
        self.fixed = fixed.ravel()
        self.free = np.flatnonzero(~self.fixed)
        self.fix = np.flatnonzero(self.fixed)
        Lc = self.L.tocsc()
        self.Lff = Lc[self.free][:, self.free].tocsc()
        self.Lfd = Lc[self.free][:, self.fix].tocsr()
        self.Lff_csr = self.Lff.tocsr()
        self._lu = None          # factorisation of Lff + diag(d_ref), reused as a preconditioner
        self.factorisations = 0

    def _linear_solve(self, d, rhs):
        """Solve (Lff + diag(d)) x = rhs. The Jacobian only changes on the diagonal from one
        Newton step (and one outer iteration) to the next, so an older LU is an excellent
        preconditioner for conjugate gradients; refactorise only when CG struggles."""
        J = self.Lff_csr + sp.diags(d)
        if self._lu is not None:
            M = sla.LinearOperator(J.shape, matvec=self._lu.solve, dtype=float)
            it = [0]
            x, info = sla.cg(J, rhs, M=M, rtol=1e-10, atol=0.0, maxiter=25,
                             callback=lambda _: it.__setitem__(0, it[0] + 1))
            if info == 0:
                return x
        self._lu = sla.splu(J.tocsc(), permc_spec="MMD_AT_PLUS_A")
        self.factorisations += 1
        return self._lu.solve(rhs)

    def solve(self, phi, phi_fixed, charge, tol=1e-7, max_iter=60, max_step=0.5):
        """Newton iterations. phi: initial full-grid potential; phi_fixed: values at Dirichlet nodes;
        charge(phi_free) -> net positive charge per node (carriers per nm, JAX function).
        Returns (phi, iterations, last update)."""
        phi = np.array(phi, float).ravel()
        phi[self.fix] = phi_fixed
        b = self.Lfd @ phi_fixed
        x = phi[self.free]
        one = jnp.ones_like(jnp.asarray(x))
        dx = np.inf
        for it in range(1, max_iter + 1):
            Qn, dQ = jax.jvp(charge, (jnp.asarray(x),), (one,))
            Qn, dQ = np.asarray(Qn), np.asarray(dQ)
            F = self.Lff @ x + b - Q_EPS0 * Qn
            d = -Q_EPS0 * dQ
            step = self._linear_solve(d, -F)
            m = np.abs(step).max()
            if m > max_step:
                step *= max_step / m
            x = x + step
            dx = float(np.abs(step).max())
            if dx < tol:
                break
        phi[self.free] = x
        return phi, it, dx
