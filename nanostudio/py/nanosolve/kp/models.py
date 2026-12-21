"""Band models built from material parameters, all as KPTable coefficient tables.

* effective_mass  - one band, any mass tensor (conduction or valence)
* valleys         - several ellipsoidal valleys (Si Delta, Ge L), each its own table
* luttinger_kohn6 - 6-band Luttinger-Kohn valence model with spin-orbit coupling
* luttinger_kohn4 - 4-band model: the J = 3/2 projection of the 6-band one
* kane8           - 8-band Kane model (conduction + valence + split-off)

The multi-band models are built in the Cartesian basis |S>, |X>, |Y>, |Z> times spin
(spin-major order: all spin-up orbitals, then spin-down), so spin-orbit coupling is simply
(Delta/3) L.sigma and the valence block is the Dresselhaus-Kip-Kittel L, M, N form.
Energies are measured from the valence-band top, E_v = 0.
"""
from __future__ import annotations

import numpy as np

from ..constants import HB2M
from .table import CONST, LINEAR, QUAD, KPTable, empty

# l = 1 angular momentum in the Cartesian p basis: (L_k)_ij = -i eps_kij
_EPS = np.zeros((3, 3, 3))
for _i, _j, _k in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
    _EPS[_i, _j, _k], _EPS[_i, _k, _j] = 1, -1
L_OPS = [-1j * _EPS[k] for k in range(3)]
SIGMA = [np.array([[0, 1], [1, 0]], complex), np.array([[0, -1j], [1j, 0]]), np.array([[1, 0], [0, -1]], complex)]


def inverse_mass_tensor(m):
    """m: a number (isotropic), three principal masses, or a 3x3 tensor (units of m0)."""
    m = np.asarray(m, dtype=float)
    if m.ndim == 0:
        return np.eye(3) / float(m)
    if m.shape == (3,):
        return np.diag(1.0 / m)
    if m.shape == (3, 3):
        return np.linalg.inv(m)
    raise ValueError("mass must be a number, three principal masses or a 3x3 tensor")


def effective_mass(mass, edge=0.0, band="conduction", degeneracy=2.0, name="", axes=None):
    """Single-band effective-mass model.

    mass: isotropic mass, principal masses or a full tensor (m0). axes: optional 3x3 rows giving
    the principal axes (crystal frame) of principal masses. band: 'conduction' (curves up,
    electrons) or 'valence' (curves down, holes). degeneracy: spin x equivalent valleys.
    """
    W = inverse_mass_tensor(mass)
    if axes is not None:
        A = np.asarray(axes, float)
        A = A / np.linalg.norm(A, axis=1, keepdims=True)
        W = A.T @ W @ A
    sign = 1.0 if band == "conduction" else -1.0
    c = empty(1)
    c[0, 0, CONST] = edge
    for a in range(3):
        for b in range(3):
            c[0, 0, QUAD[a][b]] = sign * HB2M * W[a, b]
    return KPTable(c, ("c",) if sign > 0 else ("v",), "electron" if sign > 0 else "hole",
                   degeneracy, name or f"{band} band", {"model": "effective_mass"})


def _orth_axes(d):
    """Orthonormal frame (rows) whose first axis is d."""
    d = np.asarray(d, float)
    d = d / np.linalg.norm(d)
    t = np.array([1.0, 0, 0]) if abs(d[0]) < 0.9 else np.array([0, 1.0, 0])
    e2 = np.cross(d, t)
    e2 /= np.linalg.norm(e2)
    return np.array([d, e2, np.cross(d, e2)])


VALLEY_SETS = {
    # directions of the valley axes; each entry is one table (a +/- pair or a half-valley pair)
    "delta": [(1, 0, 0), (0, 1, 0), (0, 0, 1)],          # Si: 6 valleys -> 3 pairs
    "l": [(1, 1, 1), (-1, 1, 1), (1, -1, 1), (1, 1, -1)],  # Ge: 8 half valleys -> 4
    "gamma": [(0, 0, 1)],
}


def valleys(ml, mt, kind="delta", edge=0.0, spin=2.0, valley_degeneracy=None, offsets=None, name=""):
    """Ellipsoidal conduction valleys (longitudinal mass ml, transverse mt), one table each.

    kind: 'delta' (Si, 3 tables, each two valleys), 'l' (Ge, 4 tables, each two half
    valleys) or a list of axis directions. offsets: optional energy shift per valley (strain).
    """
    dirs = VALLEY_SETS[kind] if isinstance(kind, str) else kind
    gv = valley_degeneracy if valley_degeneracy is not None else (2.0 if kind in ("delta", "l") else 1.0)
    out = []
    for i, d in enumerate(dirs):
        dE = offsets[i] if offsets is not None else 0.0
        t = effective_mass([ml, mt, mt], edge + dE, "conduction", spin * gv,
                           f"{name or 'valley'} [{' '.join(str(int(x)) for x in d)}]", axes=_orth_axes(d))
        t.info.update(model="valley", axis=list(d), ml=ml, mt=mt)
        out.append(t)
    return out


def _p_block(gamma1, gamma2, gamma3):
    """Valence 3x3 (X, Y, Z) quadratic coefficients from (modified) Luttinger parameters.

    H_aa = k_a L k_a + sum_{b != a} k_b M k_b,  H_ab = N/2 (k_a k_b + k_b k_a); energies
    decrease with k (electron picture): L = -(g1 + 4 g2), M = -(g1 - 2 g2), N = -6 g3, in hbar^2/2m0.
    """
    L = -HB2M * (gamma1 + 4 * gamma2)
    M = -HB2M * (gamma1 - 2 * gamma2)
    N = -HB2M * 6 * gamma3
    c = np.zeros((3, 3, 13), complex)
    for a in range(3):
        for b in range(3):
            c[a, a, QUAD[b][b]] = L if a == b else M
            if a != b:
                c[a, b, QUAD[a][b]] += N / 2
                c[a, b, QUAD[b][a]] += N / 2
    return c


def _with_spin(orbital, so_block=None):
    """kron(I_spin, orbital) for every term, plus spin-orbit in the const term."""
    n = orbital.shape[0]
    c = np.zeros((2 * n, 2 * n, 13), complex)
    for t in range(13):
        c[:, :, t] = np.kron(np.eye(2), orbital[:, :, t])
    if so_block is not None:
        c[:, :, CONST] += so_block
    return c


def _spin_orbit(delta, offset=0, n_orb=3):
    """(Delta/3) L.sigma on the p orbitals (starting at orbital index `offset`)."""
    Lfull = []
    for Lk in L_OPS:
        m = np.zeros((n_orb, n_orb), complex)
        m[offset:offset + 3, offset:offset + 3] = Lk
        Lfull.append(m)
    return (delta / 3.0) * sum(np.kron(SIGMA[k], Lfull[k]) for k in range(3))


def luttinger_kohn6(gamma1, gamma2, gamma3, delta, edge=0.0, name=""):
    """6-band Luttinger-Kohn valence model (heavy, light and split-off holes, with spin).

    Basis X, Y, Z (spin up), X, Y, Z (spin down). The J = 3/2 bands sit at `edge` and the
    split-off band at edge - delta.
    """
    orb = _p_block(gamma1, gamma2, gamma3)
    orb[:, :, CONST] = (edge - delta / 3.0) * np.eye(3)
    c = _with_spin(orb, _spin_orbit(delta))
    labels = ("X+", "Y+", "Z+", "X-", "Y-", "Z-")
    return KPTable(c, labels, "hole", 1.0, name or "Luttinger-Kohn 6-band",
                   {"model": "lk6", "gamma": [gamma1, gamma2, gamma3], "delta": delta}).check()


def j_basis(delta_sign=1.0, n_orb=3, offset=0):
    """Columns: |J, mJ> states of the p shell in the spin x orbital basis.

    Returns (U32, U12): J = 3/2 (mJ = 3/2, 1/2, -1/2, -3/2) and J = 1/2 (mJ = 1/2, -1/2).
    """
    LS = _spin_orbit(3.0, offset, n_orb)  # = L.sigma
    Jz = np.kron(np.eye(2), np.pad(L_OPS[2], ((offset, n_orb - 3 - offset),) * 2)) \
        + 0.5 * np.kron(SIGMA[2], np.pad(np.eye(3), ((offset, n_orb - 3 - offset),) * 2))
    w, V = np.linalg.eigh(LS)
    out = []
    for target in (1.0, -2.0):
        S = V[:, np.abs(w - target) < 1e-8]
        jw, jv = np.linalg.eigh(S.conj().T @ Jz @ S)
        order = np.argsort(-jw)
        out.append(S @ jv[:, order])
    return out[0], out[1]


def luttinger_kohn4(gamma1, gamma2, gamma3, edge=0.0, name=""):
    """4-band Luttinger-Kohn model (heavy and light holes): the J = 3/2 block of the 6-band model."""
    six = luttinger_kohn6(gamma1, gamma2, gamma3, delta=1.0, edge=edge)
    U32, _ = j_basis()
    t = six.rotate_basis(U32, bands=("3/2", "1/2", "-1/2", "-3/2"))
    t.name = name or "Luttinger-Kohn 4-band"
    t.info = {"model": "lk4", "gamma": [gamma1, gamma2, gamma3]}
    return t.check()


def kane8(Eg, Ep, delta, me, gamma1, gamma2, gamma3, edge=0.0, foreman=True, name=""):
    """8-band Kane model (Gamma conduction band coupled to heavy, light and split-off holes).

    Remote-band (modified) Luttinger parameters are g~1 = g1 - Ep/(3Eg), g~2,3 = g2,3 - Ep/(6Eg).
    The conduction band keeps s = 1/me - Ep (Eg + 2Delta/3) / (Eg (Eg + Delta)) of its own
    curvature. A small or negative s gives spurious solutions, and s = 0 leaves the S band with
    no kinetic term, so hard walls are ill-posed; foreman=True (or a number s_min, default 1)
    lowers Ep until s = s_min (Foreman, PRB 56, R12748 (1997)). foreman=False keeps Ep.
    Basis: S, X, Y, Z (spin up), S, X, Y, Z (spin down).
    """
    def s_of(ep):
        return 1.0 / me - ep * (Eg + 2 * delta / 3) / (Eg * (Eg + delta))

    ep = Ep
    if foreman is True:
        foreman = 1.0
    if foreman is not False and foreman is not None and s_of(Ep) < foreman:
        ep = (1.0 / me - foreman) * Eg * (Eg + delta) / (Eg + 2 * delta / 3)
    s = s_of(ep)
    g1 = gamma1 - ep / (3 * Eg)
    g2 = gamma2 - ep / (6 * Eg)
    g3 = gamma3 - ep / (6 * Eg)
    P = np.sqrt(ep * HB2M)  # eV nm
    orb = np.zeros((4, 4, 13), complex)
    orb[0, 0, CONST] = edge + Eg
    for a in range(3):
        orb[0, 0, QUAD[a][a]] = HB2M * s
        orb[0, 1 + a, LINEAR[a]] = 1j * P
        orb[1 + a, 0, LINEAR[a]] = -1j * P
    orb[1:, 1:, :] = _p_block(g1, g2, g3)
    orb[1:, 1:, CONST] = (edge - delta / 3.0) * np.eye(3)
    c = _with_spin(orb, _spin_orbit(delta, offset=1, n_orb=4))
    labels = ("S+", "X+", "Y+", "Z+", "S-", "X-", "Y-", "Z-")
    return KPTable(c, labels, "both", 1.0, name or "Kane 8-band",
                   {"model": "kane8", "Ep": ep, "Ep_input": Ep, "s": s, "Eg": Eg, "delta": delta,
                    "gamma_modified": [g1, g2, g3]}).check()
