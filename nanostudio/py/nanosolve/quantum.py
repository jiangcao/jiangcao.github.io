"""Subbands of the cross-section and the carrier densities they hold.

For one carrier type, a QuantumRegion holds the discretised k.p Hamiltonian of every valley
(H0, H1, H2 on the active nodes, with band offsets from the electron-affinity rule). Each
self-consistent step adds the electrostatic energy -phi on the diagonal and:

* single-band models without k_x coupling: solves k_x = 0 only; each subband is parabolic
  along the wire with mass m_n = hbar^2/2 / <psi_n|H2|psi_n>, and holds
  n_1D = g sqrt(m_n kT / (hbar^2/2)) / (2 sqrt(pi)) F_{-1/2}(eta_n);
* multi-band (or tilted-valley) models: solves a few k_x samples with shift-invert, builds a
  small orthonormal basis from those eigenvectors, and evaluates H(k_x) in it on a
  Gauss-Legendre k_x grid, all k at once with JAX (batched dense eigh). The density follows
  from the reduced density matrix, n_p = sum_k w_k sum_n f(E_nk) |<p|psi_nk>|^2.

Energies are on the vacuum-level scale (eV); the semiconductor Fermi level is mu = 0.
"""
from __future__ import annotations

import math

import numpy as np

from .constants import HB2M
from .eigen import eig_near, nested_dissection
from .fermi import fd_minus_half
from .kp.discretize import discretise
from .xp import jax, jnp

_GL_K = 24
_BASIS_TOL = 3e-4     # eV: residual for k.p sample states (seeds of the reduced basis)
_MODEL_TOL = 2e-4     # eV: residual of the reduced k_x model at check points
_REUSE_DV = 0.03      # eV: largest potential change for which earlier eigen-solutions are reused
_COVER_KT = 8.0       # computed subbands reach at least this many kT beyond the Fermi level:
                      # each neglected subband then holds < e^-8 = 3e-4 of an occupied one
_MAX_STATES = 128


@jax.jit
def _kx_sweep(h0, h1, h2, ks):
    """Eigen-decomposition of h0 + k h1 + k^2 h2 for all k (dense, batched)."""
    H = h0[None] + ks[:, None, None] * h1[None] + (ks ** 2)[:, None, None] * h2[None]
    return jnp.linalg.eigh(H)


@jax.jit
def _reduced_density(Q, C, occ):
    """Node-band probabilities  sum_k,n occ[k,n] |Q C[k,:,n]|^2  (Q: N x m, C: nk x m x m)."""
    D = jnp.einsum("kin,kn,kjn->ij", C, occ, C.conj())       # reduced density matrix (m x m)
    return jnp.real(jnp.sum((Q @ D) * Q.conj(), axis=1))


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
            # Reuse factorisations and subspaces only while the potential moved little since the
            # last solve; after a big change (a new bias point) start afresh, so that no state that
            # moved into the window can be missed.
            Vp = v.get("V_prev")
            if Vp is None or np.abs(V - Vp).max() > _REUSE_DV:
                v["state"] = {}
                v["Q"] = None
            v["V_prev"] = np.array(V, copy=True)
            # enough subbands to reach _COVER_KT above the Fermi level (more where it is high)
            nv = max(nev, v.get("nev", nev))
            while True:
                n_nodes, info = self._valley(v, edge, V, kT, nv, mu, keep)
                E = info["E"]
                cover = self.side * (E[min(nv, len(E)) - 1] - mu) / kT if E else np.inf
                if cover >= _COVER_KT or nv >= _MAX_STATES:
                    break
                # In a 2-D cross-section the number of subbands grows about linearly with energy:
                # extrapolate the count that reaches the target, with 20 % to spare.
                n_have = min(nv, len(E))
                span = self.side * (E[n_have - 1] - E[0])
                need = self.side * (mu - E[0]) + _COVER_KT * kT
                guess = int(math.ceil(n_have * need / span * 1.2)) if span > 0 else 2 * nv
                nv = min(_MAX_STATES, max(int(1.5 * nv), guess) + 1) // 2 * 2   # keep Kramers pairs together
                v["state"] = {}
                v["Q"] = None
            v["nev"] = nv
            info["states"] = nv
            info["coverage_kT"] = float(cover)
            density += n_nodes
            out.append(info)
        coverage = min(o["coverage_kT"] for o in out) if out else 0.0
        return dict(valleys=out, density=density, coverage_kT=coverage)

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

    def _kx_resolved(self, v, V, sigma, nev, kT, mu, keep):
        """Multi-band subbands over k_x in a reduced basis Q, kept across calls.

        First call: Q spans the eigenvectors at k_x = 0, kmax/2 and kmax plus the first-order
        (Lowdin) partners F0^-1 H1 X0. Every call then checks the reduced model against the full
        H(k_x) at several k_x and adds Davidson corrections (preconditioned by the nearest stored
        factorisation) until the residual of the relevant states is below _MODEL_TOL. Between
        self-consistent steps and bias points the potential changes little, so the stored basis
        usually needs no new eigensolve at all. Finally Q is compressed to the span of the
        occupied reduced states.
        """
        D = v["D"]
        H0V = D.H0 + _diag(V, D.nb)
        fresh = v.get("Q") is None
        if fresh:
            E0, X0, st0 = eig_near(D.at(0.0, V), sigma, nev, v["order"], D.nb, None, res_tol=_BASIS_TOL)
            side_ok = (E0 - sigma) * self.side > 0
            top = (E0[side_ok] * self.side).min() * self.side if side_ok.any() else None
            kmax = self._kmax(v, top, kT, mu)
            v["facts"] = [(0.0, st0["fact"])]
            parts = [st0["X"], st0["fact"].solve(D.H1 @ st0["X"])]
            for kx in (kmax / 2, kmax):
                _, _, st = eig_near(D.at(kx, V), sigma, nev, v["order"], D.nb, None, res_tol=_BASIS_TOL)
                v["facts"].append((kx, st["fact"]))
                parts.append(st["X"])
            Q = _orth(np.hstack(parts))
        else:
            Q, kmax = v["Q"], v["kmax"]
        nchk = max(2, min(nev // 2, 8))
        resid = np.inf
        for _ in range(10):
            h = _project(Q, H0V, D)
            resid, extra = 0.0, []
            for kt in (0.0, 0.35 * kmax, 0.7 * kmax, kmax):
                e, c = np.linalg.eigh(h[0] + kt * h[1] + kt * kt * h[2])
                ok = np.flatnonzero((e - sigma) * self.side > 0)
                sel = ok[np.argsort(e[ok] * self.side)][:nchk]
                Y = Q @ c[:, sel]
                R = D.at(kt, V) @ Y - Y * e[sel]
                rn = np.linalg.norm(R, axis=0)
                resid = max(resid, float(rn.max()))
                bad = rn > _MODEL_TOL
                if bad.any():
                    near = min(v["facts"], key=lambda f: abs(f[0] - kt))[1]
                    extra.append(near.solve(R[:, bad]))
            if resid < _MODEL_TOL:
                break
            Q = _extend(Q, np.hstack(extra))
        else:
            h = _project(Q, H0V, D)
        # reduced k_x model: subbands at k_x = 0, and the k_x range for the occupied states
        e0, c0 = np.linalg.eigh(h[0])
        ok = np.flatnonzero((e0 - sigma) * self.side > 0)
        ok = ok[np.argsort(e0[ok] * self.side)]
        E = e0[ok]
        new_kmax = self._kmax(v, E[0] if E.size else None, kT, mu)
        if new_kmax > 1.05 * kmax:       # more states occupied than the basis was built for
            kmax = new_kmax
        x, w = np.polynomial.legendre.leggauss(_GL_K)
        ks = (x + 1) / 2 * kmax
        wk = w / 2 * kmax / math.pi            # int_-inf^inf dk / 2pi = (1/pi) int_0^inf
        # pad the reduced model to a fixed size bucket, so the jitted kernels compile once per
        # bucket; padding states sit far outside the energy window and are never occupied
        hp, Qp = _pad(h, Q, sigma - self.side * 1e3)
        Ek, C = _kx_sweep(*(jnp.asarray(m) for m in hp), jnp.asarray(ks))
        Ek = np.asarray(Ek)
        side_ok = (Ek - sigma) * self.side > 0
        side_ok &= np.abs(Ek - sigma) < 500.0
        occ = np.asarray(jax.nn.sigmoid(self.side * (mu - Ek) / kT)) * side_ok * wk[:, None] * v["g"]
        pn = np.asarray(_reduced_density(jnp.asarray(Qp), C, jnp.asarray(occ)))
        n_nodes = pn.reshape(-1, D.nb).sum(1)
        C = np.asarray(C)[:, :Q.shape[1], :]
        X0 = Q @ c0[:, ok[:keep]]
        prob = (np.abs(X0) ** 2).reshape(-1, D.nb, X0.shape[1]).sum(1)
        # dispersion of the lowest subbands (for plots), from the same sweep plus k_x = 0
        order = np.argsort(ks)
        kp = np.r_[0.0, ks[order]]
        Ep = np.vstack([np.pad(E[:Ek.shape[1]], (0, max(0, Ek.shape[1] - E.size)), constant_values=np.nan)[None],
                        np.where(side_ok, Ek, np.nan)[order]])
        Ep = np.sort(Ep * self.side, axis=1) * self.side
        nkeep = min(keep, int(np.sum(np.isfinite(Ep[0]))))
        # keep a compact basis for the next call: the span of the occupied reduced states,
        # weighted by occupation (anything this drops is restored by the next residual check)
        f = np.asarray(jax.nn.sigmoid(self.side * (mu - Ek) / kT))
        rel = side_ok & (f > 1e-7)
        cols = [C[i][:, rel[i]] * np.sqrt(f[i, rel[i]]) for i in range(len(ks))] + [c0[:, ok[:nev]]]
        u, sv, _ = np.linalg.svd(np.hstack(cols), full_matrices=False)
        r = max(int(np.sum(sv > 1e-4 * sv[0])), min(nev, Q.shape[1]))
        v["Q"], v["kmax"] = Q @ u[:, :r], kmax
        return n_nodes, prob, dict(E=E[:max(keep, nev)].tolist(), refactored=fresh,
                                   kx=kp.tolist(), dispersion=[Ep[:, n].tolist() for n in range(nkeep)],
                                   kmax=kmax, basis=Q.shape[1], basis_residual=resid, mass=None, n1d=None)


def _pad(h, Q, far, bucket=32):
    """Pad the reduced matrices to a multiple of `bucket` with decoupled states at energy `far`."""
    m = Q.shape[1]
    M = -(-m // bucket) * bucket
    if M == m:
        return h, Q
    hp = []
    for i, x in enumerate(h):
        y = np.zeros((M, M), complex)
        y[:m, :m] = x
        if i == 0:
            y[np.arange(m, M), np.arange(m, M)] = far
        hp.append(y)
    Qp = np.zeros((Q.shape[0], M), complex)
    Qp[:, :m] = Q
    return hp, Qp


def _extend(Q, T, rtol=1e-8):
    """Q with the new directions of T appended (block Gram-Schmidt, twice)."""
    nrm = np.linalg.norm(T, axis=0)
    T = T[:, nrm > 0] / nrm[nrm > 0]
    for _ in range(2):
        T = T - Q @ (Q.conj().T @ T)
    if T.shape[1] == 0:
        return Q
    return np.hstack([Q, _orth(T, rtol)])


def _project(Q, H0V, D):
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
