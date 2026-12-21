"""Interior eigenpairs of the sparse cross-section Hamiltonian.

Shift-invert Lanczos (ARPACK) around a band edge, on an LU in a geometric nested-dissection
ordering of the mesh (separators last), which roughly halves the fill and time of the sparse
LU compared with SuperLU's default ordering. Block Davidson (preconditioned by an LU) is kept
as a fallback and for refining reduced k.p bases.
"""
from __future__ import annotations

import numpy as np
import scipy.linalg as la
import scipy.sparse as sp
import scipy.sparse.linalg as sla

_DENSE = 160   # problems up to this size (symmetry blocks of a round wire) use dense LAPACK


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


class _LazyFactor:
    """A ShiftInvert made on first use (dense solves of small blocks rarely need one)."""

    def __init__(self, *args):
        self.args = args
        self.f = None

    def solve(self, X):
        if self.f is None:
            self.f = ShiftInvert(*self.args)
        return self.f.solve(X)


def eig_near(H, sigma, k, node_order, nb, previous=None, max_iter=25, res_tol=2e-5):
    """k eigenpairs of the Hermitian H closest to sigma.

    Shift-invert Krylov on a fresh nested-dissection LU of H - sigma: on 2-D cross-sections the
    LU takes milliseconds, and a Krylov method converges in a few restarts. Real (single-band)
    problems use ARPACK's symmetric Lanczos, complex (k.p) ones block_shift_invert. Both beat
    block Davidson with a reused LU by 3-10x as soon as more than a handful of states is wanted
    (its dense Rayleigh-Ritz work grows with the square of the number of states). previous:
    the state of an earlier call on a nearby H; its vectors give the Krylov start. Block
    Davidson remains as the fallback. Returns (E, V, state): E sorted by distance from sigma, and state for next time.
    """
    n = H.shape[0]
    if np.iscomplexobj(H.data) and not np.any(H.data.imag):
        H = H.real
    if n <= _DENSE:
        E, X = la.eigh(H.toarray())
        order = np.argsort(np.abs(E - sigma))[:max(1, min(k, n))]
        E, X = E[order], X[:, order]
        return E, X, {"fact": _LazyFactor(H, sigma, node_order, nb), "X": X, "E": E, "refactored": True, "iters": 0}
    k = min(k, n - 2)
    fact = ShiftInvert(H, sigma, node_order, nb)
    dtype = np.result_type(H.dtype, float if fact.real else complex)
    v0 = None
    if previous is not None and previous.get("X") is not None and previous["X"].shape[0] == n:
        v0 = np.asarray(previous["X"].sum(axis=1), dtype)
        if not np.all(np.isfinite(v0)) or not np.any(v0):
            v0 = None
    op = sla.LinearOperator(H.shape, matvec=fact.solve, matmat=fact.solve, dtype=dtype)
    try:
        if fact.real:
            # real symmetric (single-band): ARPACK's symmetric Lanczos is the fastest
            E, X = sla.eigsh(H, k=k, sigma=sigma, which="LM", OPinv=op, tol=1e-10, v0=v0,
                             ncv=min(n - 1, max(2 * k + 1, k + 32)), maxiter=50 * n)
            its = 0
        else:
            # complex Hermitian (k.p): ARPACK has only non-symmetric Arnoldi with single solves;
            # block shift-invert Krylov is 2-3x faster, warm-started from the previous vectors
            X0 = previous["X"] if previous is not None and previous.get("X") is not None \
                and previous["X"].shape[0] == n else None
            res = None
            if X0 is not None and X0.shape[1] >= k:
                # a good start (a moment ago, or a neighbouring k_x): Davidson with the exact LU
                # corrects every state at once and usually converges in one or two steps
                res = _safe(_davidson, H, fact, X0, k, res_tol, max_iter=3, target=sigma)
            if res is None:
                res = _safe(block_shift_invert, H, fact, sigma, k, tol=res_tol, X0=X0)
            if res is None:
                # last resort: ARPACK's Arnoldi on the same shift-invert operator
                E, X = sla.eigsh(H, k=k, sigma=sigma, which="LM", OPinv=op, tol=1e-10,
                                 ncv=min(n - 1, max(2 * k + 1, k + 32)), maxiter=50 * n)
                res = (E, X, -1)
            E, X, its = res
    except sla.ArpackNoConvergence:
        X0 = fact.solve(np.random.default_rng(1).standard_normal((n, k + _guard(k))))
        res = _davidson(H, fact, X0, k, res_tol, max_iter=max_iter, target=sigma)
        if res is None:
            raise
        E, X, its = res
    order = np.argsort(np.abs(E - sigma))
    E, X = E[order][:k], X[:, order][:, :k]
    return E, X, {"fact": fact, "X": X, "E": E, "refactored": True, "iters": its}


def block_shift_invert(H, fact, sigma, k, tol=2e-5, X0=None, block=None, max_restarts=30, span=None):
    """k eigenpairs of the Hermitian H nearest sigma by block shift-invert Krylov with thick restarts.

    The subspace grows by blocks W <- (H - sigma)^-1 W (one block solve on the LU `fact`, which
    is much cheaper per vector than single solves), fully re-orthogonalised. Rayleigh-Ritz uses H
    itself, with the projected matrix updated incrementally. After each cycle the k + block Ritz
    vectors nearest sigma are kept and the subspace is extended from the residuals of the
    unconverged ones. A block of b vectors finds degenerate levels of multiplicity up to b, so
    Kramers pairs and symmetric wires are safe. Returns (E, X, cycles) sorted by distance from
    sigma, residuals ||H x - E x|| < tol.
    """
    n = H.shape[0]
    k = min(k, n - 2)
    b = block or max(4, min(24, k // 4 + 2))
    keep = min(n - 1, k + b)
    maxdim = min(n - 1, span or max(2 * k + 3 * b, keep + 4 * b))
    dtype = np.result_type(H.dtype, float if fact.real else complex)
    rng = np.random.default_rng(1)
    if X0 is not None and X0.shape[0] == n and X0.shape[1]:
        start = np.asarray(X0, dtype)
        extra = max(0, b - start.shape[1])
        if extra:
            start = np.hstack([start, rng.standard_normal((n, extra)).astype(dtype)])
    else:
        start = rng.standard_normal((n, b)).astype(dtype)
    V = np.empty((n, maxdim + b), dtype)              # basis and H times it, filled in place
    HV = np.empty((n, maxdim + b), dtype)
    G = np.empty((maxdim + b, maxdim + b), dtype)

    def put(m, T):
        """Append the orthonormal block T after the first m columns; returns the new size."""
        t = T.shape[1]
        HT = H @ T
        V[:, m:m + t], HV[:, m:m + t] = T, HT
        TH = T.conj().T
        G[m:m + t, :m] = TH @ HV[:, :m]
        G[:m, m:m + t] = G[m:m + t, :m].conj().T
        G[m:m + t, m:m + t] = TH @ HT
        return m + t

    def project_out(m, T):
        for _ in range(2):                              # classical Gram-Schmidt, twice
            T = T - V[:, :m] @ (T.conj().T @ V[:, :m]).conj().T
        return T

    m = put(0, _orth(fact.solve(start)))
    W = V[:, :m]
    warm = X0 is not None and start.shape[1] >= k
    w = X = None
    for cycle in range(1, max_restarts + 1):
        if warm:
            warm = False
            Gm = G[:m, :m]
            w, c = la.eigh(0.5 * (Gm + Gm.conj().T))
            order = np.argsort(np.abs(w - sigma))[:keep]
            w, c = w[order], c[:, order]
            X, HX = V[:, :m] @ c, HV[:, :m] @ c
            R = HX - X * w
            rn = np.linalg.norm(R, axis=0)
            if c.shape[1] >= k and np.all(rn[:k] < tol):
                return w[:k], X[:, :k], 0
            bad = np.flatnonzero(rn[:min(k, rn.size)] >= tol)
            W = R[:, bad[:b]] if bad.size else W
        # expand the Krylov space of (H - sigma)^-1 block by block
        while m < maxdim:
            T = _orth(project_out(m, fact.solve(W[:, :min(W.shape[1], maxdim - m)])))
            if T.shape[1] == 0:
                break
            m = put(m, T)
            W = T
        Gm = G[:m, :m]
        w, c = la.eigh(0.5 * (Gm + Gm.conj().T))
        order = np.argsort(np.abs(w - sigma))[:keep]
        w, c = w[order], c[:, order]
        X = V[:, :m] @ c
        HX = HV[:, :m] @ c
        R = HX - X * w
        rn = np.linalg.norm(R, axis=0)
        if np.all(rn[:k] < tol) or m >= n - 1:
            return w[:k], X[:, :k], cycle
        # thick restart: keep the nearest Ritz pairs, continue from the unconverged residuals
        bad = np.flatnonzero(rn[:k] >= tol)
        kk = X.shape[1]
        V[:, :kk], HV[:, :kk] = X, HX
        G[:kk, :kk] = np.diag(w)
        m = kk
        W = R[:, bad[:b]] if bad.size else R[:, :b]
    raise sla.ArpackNoConvergence("block shift-invert did not converge", w[:k], X[:, :k])


def _safe(solver, *args, **kw):
    """Run an eigensolver; None if it fails to converge or meets a numerical breakdown (a shift
    that sits almost on an eigenvalue makes the shift-invert vectors overflow)."""
    try:
        with np.errstate(over="raise", invalid="raise"):
            return solver(*args, **kw)
    except (sla.ArpackNoConvergence, np.linalg.LinAlgError, FloatingPointError, ValueError):
        return None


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
