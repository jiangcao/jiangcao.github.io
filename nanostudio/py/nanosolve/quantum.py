"""Subbands of the cross-section and the carrier densities they hold.

For one carrier type, a QuantumRegion holds the discretised k.p Hamiltonian of every valley
(H0, H1, H2 on the active nodes, with band offsets from the electron-affinity rule). Each
self-consistent step adds the electrostatic energy -phi on the diagonal and:

* single-band models without k_x coupling: solves k_x = 0 only; each subband is parabolic
  along the wire with mass m_n = hbar^2/2 / <psi_n|H2|psi_n>, and holds
  n_1D = g sqrt(m_n kT / (hbar^2/2)) / (2 sqrt(pi)) F_{-1/2}(eta_n);
* multi-band (or tilted-valley) models: solves a few k_x samples with shift-invert, builds a
  small orthonormal basis from those eigenvectors, and evaluates H(k_x) in it on a
  Gauss-Legendre k_x grid (LAPACK subset eigensolves: only the states that can hold carriers). The density follows
  from the reduced density matrix, n_p = sum_k w_k sum_n f(E_nk) |<p|psi_nk>|^2.

Energies are on the vacuum-level scale (eV); the semiconductor Fermi level is mu = 0.
"""
from __future__ import annotations

import math

import numpy as np
import scipy.linalg as la
from scipy.special import expit

from .constants import HB2M
from .eigen import eig_near, nested_dissection
from .fermi import fd_minus_half
from .kp.discretize import discretise

_GL_K = 16           # Gauss-Legendre k_x points (24 agree to 1e-7 in the carrier density)
_STATE_TOL = 2e-5    # eV: residual ||H psi - E psi|| of every computed state
_MODEL_TOL = 1e-4    # eV: occupation-weighted residual f ||H psi - E psi|| of the reduced k_x model
_SHIFT_GAP = 0.1     # eV: shift-invert shift outside the nearest wanted state (k_x > 0)
_REUSE_DV = 0.03      # eV: largest potential change for which earlier eigen-solutions are reused
_COVER_KT = 8.0       # computed subbands reach at least this many kT beyond the Fermi level:
                      # each neglected subband then holds < e^-8 = 3e-4 of an occupied one
_MAX_STATES = 128


def _fermi(x):
    """Occupation 1 / (1 + exp(-x)), overflow-safe."""
    return expit(x)


def _forget(v):
    """Drop a valley's stored states (warm starts), e.g. after a big potential change."""
    v["state"] = {}
    v["st0"] = None
    v["samples"] = None
    v["kstates"] = None


def _more_states(nv, E, mu, kT, side):
    """A larger subband count that should reach _COVER_KT beyond the Fermi level.

    In a 2-D cross-section the number of subbands grows about linearly with energy: extrapolate
    the count that reaches the target, with 20 % to spare."""
    n_have = min(nv, len(E))
    span = side * (E[n_have - 1] - E[0])
    need = side * (mu - E[0]) + _COVER_KT * kT
    guess = int(math.ceil(n_have * need / span * 1.2)) if span > 0 else 2 * nv
    return min(_MAX_STATES, max(int(1.5 * nv), guess) + 1) // 2 * 2   # keep Kramers pairs together


class QuantumRegion:
    """Discretised k.p model of one carrier type over the quantum part of the cross-section."""

    def __init__(self, carrier, valley_tables, tri_table, mesh, sigma_side):
        """valley_tables: list over valleys of lists over materials (absolute-energy KPTables);
        tri_table: per triangle, index into those lists (-1 outside the quantum region)."""
        self.carrier = carrier            # 'electron' or 'hole'
        self.side = sigma_side            # +1: states above the edge (electrons), -1: below (holes)
        self.valleys = []
        order = None
        for tables in valley_tables:
            D = discretise(tables, tri_table, mesh)
            if order is None:
                order = nested_dissection(D.coords, D.graph())
            t0 = tables[0]
            self.valleys.append(dict(
                D=D, table=t0, g=t0.degeneracy, name=t0.name,
                parabolic=(D.nb == 1 and D.H1.nnz == 0),
                order=order, state={},
            ))
        D0 = self.valleys[0]["D"]
        self.active = D0.active
        self.index = D0.index
        self.nodes = np.flatnonzero(self.active)
        self.volume = D0.volume

    @property
    def size(self):
        return sum(v["D"].size for v in self.valleys)

    def solve(self, V, kT, nev, edges, mu=0.0, keep=6):
        """Subbands and density for node potential energy V (eV, on active nodes).

        edges: per valley, the bulk band edge (absolute, before -phi) used as the shift reference.
        Returns dict with per-valley subbands and the node density (carriers per nm).
        """
        density = np.zeros(self.nodes.size)
        out = []
        for v, edge in zip(self.valleys, edges):
            # Warm-start from earlier states only while the potential moved little since the
            # last solve; after a big change (a new bias point) start afresh, so that no state that
            # moved into the window can be missed.
            Vp = v.get("V_prev")
            if Vp is None or np.abs(V - Vp).max() > _REUSE_DV:
                _forget(v)
            v["V_prev"] = np.array(V, copy=True)
            # enough subbands to reach _COVER_KT above the Fermi level (more where it is high)
            nv = max(nev, v.get("nev", nev))
            while True:
                n_nodes, info = self._valley(v, edge, V, kT, nv, mu, keep)
                nv = max(nv, info.pop("nev_used", nv))      # k.p grows its count on k_x = 0 solves
                E = info["E"]
                cover = self.side * (E[min(nv, len(E)) - 1] - mu) / kT if E else np.inf
                if cover >= _COVER_KT or nv >= _MAX_STATES:
                    break
                nv = _more_states(nv, E, mu, kT, self.side)
                _forget(v)
            v["nev"] = nv
            info["states"] = nv
            info["coverage_kT"] = float(cover)
            density += n_nodes
            out.append(info)
        coverage = min(o["coverage_kT"] for o in out) if out else 0.0
        ldos = self._ldos([o.pop("_ldos") for o in out], coverage)
        return dict(valleys=out, density=density, coverage_kT=coverage, ldos=ldos)

    def _ldos(self, parts, coverage, dx=0.5, x_lo=-40.0):
        """Local density of states on the node-energy grid, for the Poisson predictor.

        x = side (mu - E) / kT is a state's distance below (electrons) or above (holes) the Fermi
        level in kT. L[node, b] counts the carriers per nm a node can hold in bin b; a level
        shift of u kT moves every x by side*u (rigid shift by the potential change). States
        beyond the computed window are a tail with the density of states at its edge.
        Returns dict(L, x (bin centres), tail, x_tail)."""
        xmax = max([np.max(q["x"]) for q in parts if q["x"].size] + [x_lo + 1.0]) + dx
        edges = np.arange(x_lo, min(xmax, 400.0) + dx, dx)
        nb = edges.size - 1
        L = np.zeros((self.nodes.size, nb))
        for q in parts:
            if q["kind"] == "parabolic":
                # states of a 1-D parabolic subband with x <= x_n: C(X) = A sqrt(x_n - X)
                cum = q["A"][:, None] * np.sqrt(np.maximum(q["x"][:, None] - edges[None, :], 0.0))
                L += q["prob"] @ (cum[:, :-1] - cum[:, 1:])
            else:
                for pk, xk, wk in zip(q["prob"], q["xs"], q["w"]):
                    b = np.floor((xk - x_lo) / dx).astype(int)
                    ok = (b >= 0) & (b < nb)
                    if ok.any():
                        onehot = np.zeros((ok.sum(), nb))
                        onehot[np.arange(ok.sum()), b[ok]] = wk[ok]
                        L += pk[:, ok] @ onehot
        x_tail = -float(coverage) if np.isfinite(coverage) else x_lo
        near = (edges[:-1] >= x_tail) & (edges[:-1] < x_tail + 2.0)
        tail = L[:, near].sum(1) / (2.0 if near.any() else 1.0)
        return dict(L=L, x=edges[:-1] + dx / 2, tail=tail, x_tail=x_tail)

    def _valley(self, v, edge, V, kT, nev, mu, keep):
        """Subbands and node density of one valley for the potential energy V."""
        D = v["D"]
        Vmin = (V.min() if self.side > 0 else V.max())
        sigma = edge + Vmin - self.side * 0.05
        info = dict(name=v["name"], degeneracy=v["g"])
        if v["parabolic"]:
            E, X, v["state"]["k0"] = eig_near(D.at(0.0, V), sigma, nev, v["order"], D.nb,
                                              v["state"].get("k0"), res_tol=2e-5)
            keepside = (E - sigma) * self.side > 0
            E, X = E[keepside], X[:, keepside]
            srt = np.argsort(E * self.side)
            E, X = E[srt], X[:, srt]
            prob = (np.abs(X) ** 2).reshape(-1, D.nb, X.shape[1]).sum(1)      # (nodes, states)
            eta = self.side * (mu - E) / kT
            h2 = np.real(np.sum(X.conj() * (D.H2 @ X), axis=0))    # <psi|H2|psi> (eV nm^2)
            curv = np.abs(h2)
            n1d = v["g"] * np.sqrt(kT / curv) / (2 * math.sqrt(math.pi)) * np.asarray(fd_minus_half(eta))
            n_nodes = prob @ n1d
            kmax = math.sqrt((max(0.0, self.side * (mu - E[0])) + 16 * kT) / curv[0]) if E.size else 0.0
            ks = np.linspace(0, kmax, 25)
            info["_ldos"] = dict(kind="parabolic", prob=prob, x=eta,
                                 A=v["g"] / math.pi * np.sqrt(kT / curv))
            info.update(E=E.tolist(), refactored=v["state"]["k0"]["refactored"],
                        mass=(HB2M / curv).tolist(), n1d=n1d.tolist(), kx=ks.tolist(),
                        dispersion=[(E[n] + h2[n] * ks ** 2).tolist() for n in range(min(keep, E.size))])
        else:
            n_nodes, prob, kpinfo = self._kx_resolved(v, V, sigma, nev, kT, mu, keep)
            info.update(kpinfo)
        info["prob"] = prob[:, :keep]
        return n_nodes, info

    def _kmax(self, v, E0, kT, mu):
        """k_x range: the occupied states plus 12 kT, from the lightest bulk mass along x."""
        m_x = np.abs(v["table"].masses((1, 0, 0)))
        m_x = m_x[np.isfinite(m_x)]
        m_light = max(0.01, float(m_x.min()) if m_x.size else 0.1)
        window = (max(0.0, self.side * (mu - E0)) if E0 is not None else 0.0) + 12 * kT
        return 1.2 * math.sqrt(window * m_light / HB2M)

    def _window_states(self, H, sigma, nmax, start, order, nb, kT, mu, E_near):
        """The states of H within _COVER_KT (+2 kT) of the Fermi level.

        Asks for as many as a nearby k_x of this same potential had in that window (E_near) plus
        two, so the result depends on the potential only; if the farthest state found is still
        inside the window, asks for more, so none is missed. The shift follows the window: it
        sits _SHIFT_GAP outside the nearest state of the neighbouring k_x (subbands move by
        tenths of an eV along k_x, and shift-invert converges slowly when every wanted state is
        far from the shift); a state found on the wrong side moves the shift back.
        start: warm-start vectors."""
        need = lambda e: int(np.sum(self.side * (mu - e) / kT > -_COVER_KT - 2.0))  # noqa: E731
        nreq = min(nmax, need(E_near) + 2)
        edge = (np.min(E_near) if self.side > 0 else np.max(E_near)) if np.size(E_near) else sigma + self.side * _SHIFT_GAP
        sig = edge - self.side * _SHIFT_GAP
        if (sig - sigma) * self.side < 0:
            sig = sigma
        while True:
            st = start if start is None or start.get("X") is None else dict(start, X=start["X"][:, :nreq])
            e, X, st = eig_near(H, sig, max(nreq, 2), order, nb, st, res_tol=_STATE_TOL)
            below = (e - sig) * self.side < 0
            if below.any() and (sig - sigma) * self.side > 0 and np.any(np.abs(e[below] - sig) < 2 * _SHIFT_GAP):
                sig = max(sigma, sig - 4 * _SHIFT_GAP) if self.side > 0 else min(sigma, sig + 4 * _SHIFT_GAP)
                continue                                    # a subband moved past the shift
            on = (e - sig) * self.side > 0
            if nreq >= nmax or need(e[on]) < on.sum():
                keep = (e - sigma) * self.side > 0
                return e[keep], X[:, keep], st
            nreq = min(nmax, int(1.5 * nreq) + 2)
            start = st

    def _kx_direct(self, v, Vn, sigma, nev, kT, mu, keep, E0, ok0, st0, kmax, fresh):
        """Every Gauss-Legendre k_x point solved exactly (shift-invert on a sparse LU), for the
        states within _COVER_KT of the Fermi level. Used for the 8-band Kane model."""
        D = v["D"]
        x, w = np.polynomial.legendre.leggauss(_GL_K)
        ks = (x + 1) / 2 * kmax
        wk = w / 2 * kmax / math.pi
        old = v.get("kstates") or {}
        srt0 = np.flatnonzero(ok0)[np.argsort(E0[ok0] * self.side)]
        E = E0[srt0]
        E_near, prev = E0[ok0], st0
        n_nodes = np.zeros(self.nodes.size)
        Ek = np.full((len(ks), nev), np.nan)
        lprob, lx, lw, new = [], [], [], {}
        for i in np.argsort(ks):
            key = round(ks[i] / kmax, 6)
            e, X, st = self._window_states(D.at(ks[i], Vn), sigma, nev, old.get(key) or prev,
                                           v["order"], D.nb, kT, mu, E_near)
            new[key] = prev = st
            on = (e - sigma) * self.side > 0
            e, X = e[on], X[:, on]
            E_near = e
            Ek[i, :e.size] = np.sort(e * self.side) * self.side
            f = _fermi(self.side * (mu - e) / kT)
            pr = (np.abs(X) ** 2).reshape(-1, D.nb, X.shape[1]).sum(1)
            n_nodes += pr @ (f * wk[i] * v["g"])
            xk = self.side * (mu - e) / kT
            near = xk > -40.0
            lprob.append(pr[:, near])
            lx.append(xk[near])
            lw.append(np.full(near.sum(), wk[i] * v["g"]))
        v["kstates"] = new
        X0k = st0["X"][:, srt0[:keep]]
        prob = (np.abs(X0k) ** 2).reshape(-1, D.nb, X0k.shape[1]).sum(1)
        kp, disp = _dispersion(E, Ek, ks, keep, self.side)
        return n_nodes, prob, dict(_ldos=dict(kind="kp", prob=lprob, xs=lx, w=lw,
                                              x=np.concatenate(lx) if lx else np.zeros(0)),
                                   E=E[:max(keep, nev)].tolist(), refactored=fresh, nev_used=nev,
                                   kx=kp, dispersion=disp, kmax=kmax, basis=None, basis_residual=0.0,
                                   mass=None, n1d=None)

    def _kx_resolved(self, v, V, sigma, nev, kT, mu, keep):
        """Multi-band subbands over k_x in a reduced basis rebuilt from exact states each call.

        The basis Q spans the exact states in the carrier window (within _COVER_KT of the Fermi
        level) at k_x = 0, kmax/3, 2 kmax/3 and kmax, plus the first-order partners
        (H(0) - sigma)^-1 H1 psi of the k_x = 0 states. Each sample is solved by shift-invert on a
        fresh sparse LU. Because Q is a function of the current potential only (no history), the
        density is a smooth function of the potential and the self-consistent loop converges
        cleanly (a basis that is extended and compressed from call to call makes it jitter).
        H(k_x) is then diagonalised in Q at the Gauss-Legendre points (LAPACK subset
        eigensolves); the occupation-weighted residual half-way between samples is reported.
        """
        D = v["D"]
        Vn = np.asarray(V, float)
        H0V = D.H0 + _diag(Vn, D.nb)
        # k_x = 0, with enough states to reach _COVER_KT beyond the Fermi level
        H00 = D.at(0.0, Vn)
        st0 = v.get("st0")
        fresh = st0 is None
        while True:
            E0, X0, st0 = eig_near(H00, sigma, nev, v["order"], D.nb, st0, res_tol=_STATE_TOL)
            ok0 = (E0 - sigma) * self.side > 0
            Es = np.sort(E0[ok0] * self.side) * self.side
            cover = self.side * (Es[-1] - mu) / kT if Es.size else np.inf
            if cover >= _COVER_KT or nev >= _MAX_STATES or Es.size < 2:
                break
            nev = _more_states(nev, Es.tolist(), mu, kT, self.side)
        v["st0"] = st0
        kmax = max(v.get("kmax", 0.0), self._kmax(v, Es[0] if Es.size else None, kT, mu))
        if kmax > 1.05 * v.get("kmax", 0.0):
            v["kmax"], v["samples"], v["kstates"] = kmax, None, None    # new k_x points: no warm starts
        kmax = v["kmax"]
        if v["table"].carriers == "both":
            # 8-band Kane: the conduction band sits inside the spectrum, where Rayleigh-Ritz in a
            # subspace produces spurious (ghost) states; solve every k_x point exactly instead
            return self._kx_direct(v, Vn, sigma, nev, kT, mu, keep, E0, ok0, st0, kmax, fresh)
        # exact window states at sample points, refined where the reduced model is not accurate
        win0 = ok0 & (self.side * (mu - E0) / kT > -_COVER_KT - 2.0)
        base = [X0[:, win0], st0["fact"].solve(D.H1 @ X0[:, win0])] if win0.any() else [X0[:, :2]]
        old = v.get("samples") or {}
        got = {0.0: (E0[ok0], X0[:, win0] if win0.any() else X0[:, :2], st0)}

        def sample(kx):
            key = round(kx / kmax, 6)
            near = min(got, key=lambda q: abs(q - kx))
            e, X, st = self._window_states(D.at(kx, Vn), sigma, nev, old.get(key) or got[near][2],
                                           v["order"], D.nb, kT, mu, got[near][0])
            on = (e - sigma) * self.side > 0
            got[kx] = (e[on], X[:, on], st)

        for kx in (kmax / 3, 2 * kmax / 3, kmax):
            sample(kx)
        resid = 0.0
        for level in range(4):
            Q = _orth(np.hstack(base + [got[q][1] for q in sorted(got) if q > 0]), rtol=1e-5)
            h = _project(Q, H0V, D)
            # occupation-weighted residual of the occupied states half-way between samples
            pts = sorted(got)
            worst = []
            resid = 0.0
            for a, b in zip(pts[:-1], pts[1:]):
                kt = 0.5 * (a + b)
                e, c = la.eigh(h[0] + kt * h[1] + kt * kt * h[2])
                f = _fermi(self.side * (mu - e) / kT)
                sel = np.flatnonzero(((e - sigma) * self.side > 0) & (f > 1e-3))
                if not sel.size:
                    continue
                Y = Q @ c[:, sel]
                r = float((np.linalg.norm(D.at(kt, Vn) @ Y - Y * e[sel], axis=0) * f[sel]).max())
                resid = max(resid, r)
                if r > _MODEL_TOL:
                    worst.append(kt)
            if not worst or level == 3:
                break
            for kt in worst:
                sample(kt)
        v["samples"] = {round(q / kmax, 6): got[q][2] for q in got if q > 0}
        # reduced model at k_x = 0 (subbands) and on the Gauss-Legendre grid (density)
        e0, c0 = la.eigh(h[0])
        ok = np.flatnonzero((e0 - sigma) * self.side > 0)
        ok = ok[np.argsort(e0[ok] * self.side)]
        E = e0[ok]
        x, w = np.polynomial.legendre.leggauss(_GL_K)
        ks = (x + 1) / 2 * kmax
        wk = w / 2 * kmax / math.pi            # int_-inf^inf dk / 2pi = (1/pi) int_0^inf
        far = self.side * max(40 * kT + self.side * (mu - sigma),
                              (self.side * (E[min(keep, E.size) - 1] - sigma) + 1.0) if E.size else 0.0)
        lo, hi = sorted((sigma, sigma + far))
        m = Q.shape[1]
        Ek = np.full((len(ks), m), np.nan)
        Dred = np.zeros((m, m), complex)          # reduced density matrix, sum_k,n occ |c><c|
        lprob, lx, lw = [], [], []
        for i, kt in enumerate(ks):
            e, c = la.eigh(h[0] + kt * h[1] + kt * kt * h[2], subset_by_value=(lo, hi), driver="evr")
            Ek[i, :e.size] = e
            f = _fermi(self.side * (mu - e) / kT)
            Dred += (c * (f * wk[i] * v["g"])) @ c.conj().T
            xk = self.side * (mu - e) / kT
            near = xk > -40.0
            if near.any():
                Yk = Q @ c[:, near]
                lprob.append((np.abs(Yk) ** 2).reshape(-1, D.nb, Yk.shape[1]).sum(1))
                lx.append(xk[near])
                lw.append(np.full(near.sum(), wk[i] * v["g"]))
        pn = np.real(np.sum((Q @ Dred) * Q.conj(), axis=1))
        n_nodes = pn.reshape(-1, D.nb).sum(1)
        X0k = Q @ c0[:, ok[:keep]]
        prob = (np.abs(X0k) ** 2).reshape(-1, D.nb, X0k.shape[1]).sum(1)
        # dispersion of the lowest subbands (for plots): k_x = 0 plus the grid
        order = np.argsort(ks)
        kp = np.r_[0.0, ks[order]]
        Ep = np.vstack([np.pad(E[:m], (0, max(0, m - E.size)), constant_values=np.nan)[None], Ek[order]])
        Ep = np.sort(Ep * self.side, axis=1) * self.side
        nkeep = min(keep, int(np.sum(np.isfinite(Ep[0]))))
        return n_nodes, prob, dict(_ldos=dict(kind="kp", prob=lprob, xs=lx, w=lw,
                                              x=np.concatenate(lx) if lx else np.zeros(0)),
                                   E=E[:max(keep, nev)].tolist(), refactored=fresh, nev_used=nev,
                                   kx=kp.tolist(), dispersion=[Ep[:, n].tolist() for n in range(nkeep)],
                                   kmax=kmax, basis=m, basis_residual=resid, mass=None, n1d=None)


def _dispersion(E, Ek, ks, keep, side):
    """k_x = 0 plus the grid, sorted per k_x: the lowest `keep` subbands for plots."""
    order = np.argsort(ks)
    m = Ek.shape[1]
    Ep = np.vstack([np.pad(E[:m], (0, max(0, m - E.size)), constant_values=np.nan)[None], Ek[order]])
    Ep = np.sort(Ep * side, axis=1) * side
    nkeep = min(keep, int(np.sum(np.isfinite(Ep[0]))))
    return np.r_[0.0, ks[order]].tolist(), [Ep[:, n].tolist() for n in range(nkeep)]


def _project(Q, H0V, D):
    """Q^+ H Q for the k_x = 0, linear and quadratic parts (Hermitian)."""
    h = [Q.conj().T @ (M @ Q) for M in (H0V, D.H1, D.H2)]
    return [0.5 * (m + m.conj().T) for m in h]


def _orth(M, rtol=1e-10):
    """Orthonormal basis of the column space (rank-revealing via SVD of the QR factor)."""
    Q, R = np.linalg.qr(M)
    u, sv, _ = np.linalg.svd(R)
    keep = sv > rtol * sv[0]
    return Q @ u[:, keep]


def _diag(V, nb):
    import scipy.sparse as sp
    return sp.diags(np.repeat(np.asarray(V, float), nb))
