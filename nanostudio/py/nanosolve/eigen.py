"""Interior eigenpairs of the sparse cross-section Hamiltonian.

Shift-invert Lanczos (ARPACK) around a band edge, with two speed-ups:

* a geometric nested-dissection ordering of the 2-D grid (separators last), which roughly
  halves the fill and time of the sparse LU compared with SuperLU's default ordering;
* factorisation reuse across self-consistent iterations: the previous LU (of H_old - sigma)
  preconditions block inverse iteration with Rayleigh-Ritz on the new H. While the potential
  changes little, this converges in a few cheap triangular solves instead of a new LU.
"""
from __future__ import annotations

import numpy as np
import scipy.linalg as la
import scipy.sparse as sp
import scipy.sparse.linalg as sla


def nested_dissection(coords, graph, leaf=64):
    """Fill-reducing order of mesh vertices: nested dissection by recursive coordinate bisection.

    Each set is split at the median of its longer coordinate extent; the vertices of the first
    half that have neighbours in the second half form the separator, which is ordered after
    both halves. graph: (n, n) sparse adjacency of the vertices. Returns a permutation.
    """
    G = sp.csr_matrix(graph)
    n = coords.shape[0]
    out = []
    # iterative post-order: a set pushes its separator, then its halves (popped first)
    work = [("set", np.arange(n))]
    while work:
        kind, idx = work.pop()
        if kind == "sep":
            out.append(idx)
            continue
        if idx.size <= leaf:
            out.append(idx)
            continue
        c = coords[idx]
        ax = int(np.argmax(c.max(0) - c.min(0)))
        med = np.median(c[:, ax])
        left = c[:, ax] <= med
        if left.all() or not left.any():
            out.append(idx)
            continue
        L, R = idx[left], idx[~left]
        nbr_r = G[L][:, R].getnnz(axis=1) > 0           # vertices of L with a neighbour in R
        sep, L = L[nbr_r], L[~nbr_r]
        # processed in reverse: L first, then R, then the separator
        work.append(("sep", sep))
        work.append(("set", R))
        work.append(("set", L))
    return np.concatenate(out) if out else np.arange(n)


class ShiftInvert:
    """LU of (H - sigma) in nested-dissection order, usable as a solver for many vectors.
    Real when H is real (single-band models without k_x coupling): half the work."""

    def __init__(self, H, sigma, node_order, nb):
        self.sigma = sigma
        perm = (node_order[:, None] * nb + np.arange(nb)).ravel()
        self.perm = perm
        if np.iscomplexobj(H.data) and not np.any(H.data.imag):
            H = H.real
        A = (H - sigma * sp.identity(H.shape[0], dtype=H.dtype, format="csr"))[perm][:, perm].tocsc()
        self.lu = sla.splu(A, permc_spec="NATURAL", diag_pivot_thresh=0.1,
                           options=dict(SymmetricMode=True))
        self.n = H.shape[0]
        self.real = not np.iscomplexobj(A.data)

    def solve(self, X):
        X = np.asarray(X)
        if self.real and np.iscomplexobj(X):
            return self.solve(X.real) + 1j * self.solve(X.imag)
        Y = np.empty(X.shape, dtype=np.result_type(X.dtype, self.lu.L.dtype))
        Y[self.perm] = self.lu.solve(np.ascontiguousarray(X[self.perm]))
        return Y


def eig_near(H, sigma, k, node_order, nb, previous=None, max_iter=25, res_tol=2e-5):
    """k eigenpairs of the Hermitian H closest to sigma, by block Davidson with a shift-invert
    preconditioner (exact for a fresh factorisation of H - sigma, approximate for one reused
    from an earlier, nearby H).

    previous: state from an earlier call on a nearby H (the caller decides what is nearby: a
    stale subspace can miss states that moved a long way); its factorisation and vectors are reused
    while they still converge quickly (the energy error is ~ res_tol^2 / gap, far below kT).
    Returns (E, V, state): E sorted by distance from sigma, and state to pass back next time.
    """
    k = min(k, H.shape[0] - 2)
    if previous is not None and previous["X"].shape[0] == H.shape[0]:
        res = _davidson(H, previous["fact"], previous["X"], k, res_tol, max_iter=8, target=sigma)
        if res is not None:
            E, X, its = res
            return E[:k], X[:, :k], {"fact": previous["fact"], "X": X, "E": E, "refactored": False, "iters": its}
        X0 = previous["X"]
    else:
        X0 = None
    fact = ShiftInvert(H, sigma, node_order, nb)
    if X0 is None:
        X0 = np.random.default_rng(1).standard_normal((H.shape[0], k + _guard(k)))
        X0 = fact.solve(X0)              # one inverse iteration: a good start
    res = _davidson(H, fact, X0, k, res_tol, max_iter=max_iter, target=sigma)
    if res is None:
        # Slow Davidson convergence (dense, interleaved spectra such as 8-band Kane):
        # implicitly restarted Lanczos/Arnoldi on the same shift-invert operator.
        kk = min(k + _guard(k), H.shape[0] - 2)
        op = sla.LinearOperator(H.shape, matvec=fact.solve, matmat=fact.solve,
                                dtype=np.result_type(H.dtype, complex if not fact.real else float))
        E, X = sla.eigsh(H, k=kk, sigma=sigma, which="LM", OPinv=op, tol=1e-10)
        order = np.argsort(np.abs(E - sigma))
        E, X = E[order], X[:, order]
        its = -1
    else:
        E, X, its = res
    return E[:k], X[:, :k], {"fact": fact, "X": X, "E": E, "refactored": True, "iters": its}


def _guard(k):
    return max(4, k // 2)


def _davidson(H, fact, X0, k, res_tol, max_iter, target, max_basis_blocks=6):
    """Block Davidson: expand with fact^-1 (H x - theta x) for the unconverged Ritz pairs.

    The Ritz pairs kept are those nearest `target` (the caller's current shift), which may differ
    from the shift the factorisation was made with. Returns (theta, X, iterations) for the
    k + guard pairs nearest target, or None."""
    sigma = target
    m = k + _guard(k)
    dtype = np.result_type(H.dtype, X0.dtype)
    V = _orth(np.asarray(X0, dtype))
    HV = H @ V
    for it in range(1, max_iter + 1):
        G = V.conj().T @ HV
        w, c = la.eigh(0.5 * (G + G.conj().T))
        order = np.argsort(np.abs(w - sigma))[:m]
        w, c = w[order], c[:, order]
        X = V @ c
        HX = HV @ c
        R = HX - X * w
        rn = np.linalg.norm(R, axis=0)
        if np.all(rn[:k] < res_tol):
            return w, X, it
        todo = np.flatnonzero(rn > res_tol)
        T = fact.solve(R[:, todo])
        if V.shape[1] + T.shape[1] > max_basis_blocks * m:      # thick restart
            V, HV = X, HX
        T = T - V @ (V.conj().T @ T)
        T = T - V @ (V.conj().T @ T)
        T = _orth(T)
        if T.shape[1] == 0:
            return None
        V = np.hstack([V, T])
        HV = np.hstack([HV, H @ T])
    return None


def _orth(M, rtol=1e-10):
    """Orthonormal basis of the column space of M (drops near-dependent directions)."""
    Q, R = la.qr(M, mode="economic")
    d = np.abs(np.diag(R))
    if d.size == 0:
        return Q
    keep = d > rtol * d.max()
    if keep.all():
        return Q
    u, sv, _ = la.svd(R, full_matrices=False)
    return Q @ u[:, sv > rtol * sv[0]]
