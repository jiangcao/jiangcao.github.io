"""Mirror and rotation symmetry of the cross-section, used to split the equations into blocks.

The operations that keep the transport direction x (and so k_x) are the mirrors y -> -y (My)
and z -> -z (Mz) through the centre of the cut, and the rotations about the wire axis by
2 pi / n (Cn; C2 = My Mz is the 2-D inversion). A round wire meshed as a fan of thin sectors
has a rotation of high order: one angular-momentum block per n is then a radial cut of the
cylinder, a ladder of nodes from the axis to the gate. When the mesh, the materials, the doping
and the electrodes are symmetric:

* Poisson: the potential is symmetric, so it lives on the orbits of the mesh nodes (a node
  and its images): a Galerkin reduction onto orbit-constant functions divides the unknowns by
  the size of the group (a round wire: one unknown per ring).
* Schrodinger: H(k_x) commutes with each operation O = P (node permutation) x U (its action on
  the bands): the identity for spinless effective-mass bands; for k.p the p orbitals transform
  as a vector and the spin turns with the rotation (a mirror is inversion times a rotation by
  pi about its normal). Projecting onto the eigen-subspaces of a rotation Cn splits H into n
  blocks, one per angular momentum m (eigenvalue e^(2 pi i m / n); with spin, m + 1/2):
    - a mirror (or, without spin, complex conjugation) maps m onto -m at the same k_x:
      identical subbands and mirrored densities, so only one of the two is solved;
    - m = 0 (and m = n/2) blocks without spin split once more by mirror parity;
    - without any rotation, a single mirror gives two parity blocks.
  Whether an operation really is a symmetry of a valley is checked numerically on the
  discretised matrices: an anisotropic valley keeps only C2 of a round wire's C40, cubic k.p
  keeps C4, and tilted valleys, edited k.p tables or asymmetric meshes fail the check.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import scipy.sparse as sp

MIRRORS = {"My": (-1, 1), "Mz": (1, -1)}
MAX_ORDER = 256
_SIGMA = {"x": np.array([[0, 1], [1, 0]], complex), "y": np.array([[0, -1j], [1j, 0]]),
          "z": np.array([[1, 0], [0, -1]], complex)}


def _order(op):
    return int(op[1:]) if op.startswith("C") else 2


def _geometry(op):
    """(2x2 map of (y, z) about the centre, 2x2 action on spin) of an operation."""
    if op in MIRRORS:
        sy, sz = MIRRORS[op]
        return np.diag([sy, sz]).astype(float), -1j * _SIGMA["y" if op == "My" else "z"]
    th = 2 * math.pi / _order(op)
    c, s = math.cos(th), math.sin(th)
    if op == "C2":
        c, s = -1.0, 0.0
    A = np.array([[c, -s], [s, c]])
    return A, math.cos(th / 2) * np.eye(2) - 1j * math.sin(th / 2) * _SIGMA["x"]


def node_maps(mesh, labels, tol=1e-6):
    """Node permutations of the symmetry operations of a mesh: {op: perm} (perm[i] = image of i).

    labels: per-triangle array (or tuple of arrays) that the operation must preserve, e.g.
    material and doping. The centre is the centroid of the nodes (every symmetry fixes it).
    Rotations: the highest order n that maps the mesh onto itself is reported as 'Cn'
    (n >= 3), and the rotation by pi as 'C2'."""
    from scipy.spatial import cKDTree

    P = np.asarray(mesh.pts, float)
    c = P.mean(0)
    lo, hi = P.min(0), P.max(0)
    scale = float(np.hypot(*(hi - lo))) or 1.0
    tree = cKDTree(P)
    labels = labels if isinstance(labels, (tuple, list)) else (labels,)
    n = P.shape[0]
    T = np.asarray(mesh.tris, np.int64)
    tri_code = lambda tt: (lambda q: (q[:, 0] * n + q[:, 1]) * n + q[:, 2])(np.sort(tt, axis=1))  # noqa: E731
    code = tri_code(T)
    order = np.argsort(code)
    sorted_code = code[order]

    def mapping(A):
        img = c + (P - c) @ A.T
        d, perm = tree.query(img)
        if d.max() > tol * scale:
            return None
        ic = tri_code(perm[T])
        pos = np.minimum(np.searchsorted(sorted_code, ic), code.size - 1)
        if not np.array_equal(sorted_code[pos], ic):
            return None                       # a triangle maps onto no triangle
        tri_img = order[pos]
        if all(np.array_equal(np.asarray(lab)[tri_img], np.asarray(lab)) for lab in labels):
            return perm
        return None

    out = {}
    for op in ("My", "Mz", "C2"):
        perm = mapping(_geometry(op)[0])
        if perm is not None:
            out[op] = perm
    # the order of a rotation divides the number of nodes on every circle about the centre
    r = np.sort(np.hypot(*(P - c).T))
    r = r[r > tol * scale]
    if r.size:
        cuts = np.flatnonzero(np.diff(r) > 1e-9 * scale) + 1
        g = 0
        for cnt in np.diff(np.r_[0, cuts, r.size]):
            g = math.gcd(g, int(cnt))
        for rot in sorted((d for d in range(3, min(g, MAX_ORDER) + 1) if g % d == 0), reverse=True):
            perm = mapping(_geometry(f"C{rot}")[0])
            if perm is not None:
                out[f"C{rot}"] = perm
                break
    return out


def orbits(perms, n):
    """Orbits of nodes under the group generated by the permutations: (rep_of, reps, size).

    rep_of[i]: index of i's orbit (0..len(reps)-1); reps: one node per orbit; size: orbit sizes."""
    rep_of = np.arange(n)
    for _ in range(MAX_ORDER + 2):           # union of i and perm[i], to a fixed point
        new = rep_of
        for perm in perms:
            new = np.minimum(new, new[perm])
        for _ in range(4):
            new = new[new]
        if np.array_equal(new, rep_of):
            break
        rep_of = new
    reps, inv, size = np.unique(rep_of, return_inverse=True, return_counts=True)
    return inv, reps, size


_AXIS = {"x": 0, "y": 1, "z": 2}


def _world(op, axes):
    """(3x3 action on device-frame vectors, 2x2 action on spin) of an operation of the cut whose
    coordinates (u, v) and free direction are the device axes `axes` (e.g. ('y', 'z', 'x'))."""
    A = _geometry(op)[0]
    iu, iv, _ = (_AXIS[a] for a in axes)
    Q = np.eye(3)
    Q[np.ix_([iu, iv], [iu, iv])] = A
    eu, ev = np.eye(3)[iu], np.eye(3)[iv]
    sig = lambda n: sum(n[k] * _SIGMA["xyz"[k]] for k in range(3))   # noqa: E731
    if op in MIRRORS:
        # a mirror is inversion (no effect on spin) times a rotation by pi about its normal
        return Q, -1j * sig(eu if op == "My" else ev)
    th = math.pi if op == "C2" else 2 * math.pi / _order(op)
    n = np.cross(eu, ev)                       # the rotation turns u towards v: about u x v
    return Q, math.cos(th / 2) * np.eye(2) - 1j * math.sin(th / 2) * sig(n)


def band_action(bands, op, axes=("y", "z", "x")):
    """Unitary action of a symmetry operation on the band basis, or None if the basis is unknown.

    Spinless single bands: the identity. Cartesian basis S, X, Y, Z (x spin, spin-major order,
    labels such as 'X+'): orbitals as a polar vector (those in the plane of the cut turn with
    the operation), spin turned by the operation's rotation. The |J, mJ> basis of the 4-band
    model: projected from the 6-band one. axes: the device axes of the cut's coordinates (u, v)
    and of the free direction: ('y', 'z', 'x') for a cross-section, ('x', 'z', 'y') for the
    longitudinal cut."""
    bands = tuple(bands)
    if len(bands) == 1:
        return np.eye(1, dtype=complex)
    if bands == ("3/2", "1/2", "-1/2", "-3/2"):
        from .kp.models import j_basis

        U6 = band_action(("X+", "Y+", "Z+", "X-", "Y-", "Z-"), op, axes)
        U32, _ = j_basis()
        return U32.conj().T @ U6 @ U32
    orb = [b[:-1] for b in bands]
    spins = [b[-1] for b in bands]
    if any(s not in "+-" for s in spins) or any(o not in ("S", "X", "Y", "Z") for o in orb):
        return None
    norb = len(bands) // 2
    if orb[:norb] != orb[norb:] or spins != ["+"] * norb + ["-"] * norb:
        return None
    orb = orb[:norb]
    Q, Us = _world(op, axes)
    U_orb = np.zeros((norb, norb), complex)
    for i, o in enumerate(orb):
        for j, q in enumerate(orb):
            if o == "S" or q == "S":
                U_orb[i, j] = 1.0 if o == q else 0.0
            else:
                U_orb[i, j] = Q[_AXIS[o.lower()], _AXIS[q.lower()]]
    if not np.allclose(U_orb.conj().T @ U_orb, np.eye(norb)):
        return None                                   # an orbital turns into one that is not in the basis
    return np.kron(Us, U_orb)


def _operator(perm_active, U):
    """Sparse O = P x U on the active nodes (node-major dofs): (O psi)[perm[i]] = U psi[i]."""
    n = perm_active.size
    P = sp.csr_matrix((np.ones(n), (perm_active, np.arange(n))), shape=(n, n))
    return sp.kron(P, sp.csr_matrix(U), format="csr")


def _commutes(O, mats, rtol=1e-9):
    for M in mats:
        if M.nnz == 0:
            continue
        R = O @ M - M @ O
        if R.nnz and abs(R).max() > rtol * abs(M).max():
            return False
    return True


def power(perm, k):
    """The permutation applied k times."""
    q = np.arange(perm.size)
    for _ in range(k):
        q = perm[q]
    return q


def rotation_subgroups(op):
    """(name, power of op) of op and, for a rotation Cn, its subgroups Cd (d | n), largest first."""
    if not op.startswith("C") or op == "C2":
        return [(op, 1)]
    n = _order(op)
    return [(f"C{d}", n // d) for d in sorted((d for d in range(3, n + 1) if n % d == 0), reverse=True)]


def valley_set_keeps(Ds, gs, bands, op, perm, axes=("y", "z", "x"), rtol=1e-9):
    """True if the operation maps every valley's H(k_x) onto that of a valley of the same
    degeneracy (itself, or another one: C4 swaps silicon's valleys along y and z)."""
    U = band_action(bands, op, axes)
    if U is None or U.shape[0] != Ds[0].nb:
        return False
    O = _operator(perm, U)
    OH = O.conj().T.tocsr()
    for D, g in zip(Ds, gs):
        img = [O @ M @ OH for M in (D.H0, D.H1, D.H2)]
        if not any(g == g2 and all(_close(a, b, rtol) for a, b in zip(img, (D2.H0, D2.H1, D2.H2)))
                   for D2, g2 in zip(Ds, gs)):
            return False
    return True


def _close(A, B, rtol):
    R = (A - B).tocsr()
    ref = max(abs(A).max() if A.nnz else 0.0, abs(B).max() if B.nnz else 0.0)
    return R.nnz == 0 or abs(R).max() <= rtol * max(ref, 1e-300)


@dataclass
class Block:
    """One symmetry block of a valley: H_b = B^+ H B on columns B (orthonormal, sparse)."""
    label: str
    B: sp.csr_matrix                 # (n_dof, m)
    col_node: np.ndarray             # active-node index of the orbit representative of each column
    partner: np.ndarray | None = None   # node permutation giving the density of a skipped partner block
    mult: int = 1                     # states of the full problem per state of this block
    average: tuple | None = None   # (S, S^T / size): the pair's density is 2 x the rotation average S S^T p / size


@dataclass
class ValleySymmetry:
    ops: list
    blocks: list = field(default_factory=list)

    @property
    def factor(self):
        return sum(b.B.shape[0] for b in self.blocks[:1]) / max(1, max(b.B.shape[1] for b in self.blocks))


def valley_blocks(D, active_perm, tables_bands, cache=None, axes=("y", "z", "x")):
    """Symmetry blocks of one valley's discretised Hamiltonian D, or None.

    active_perm: {op: permutation of the active nodes}; tables_bands: band labels of its tables;
    cache: a dict shared between the valleys of a region (the same band action gives the same
    symmetry-adapted basis, so it is built once)."""
    nb = D.nb
    acts = {}

    def test(op, perm):
        U = band_action(tables_bands, op, axes)
        if U is None or U.shape[0] != nb:
            return False
        O = _operator(perm, U)
        if _commutes(O, (D.H0, D.H1, D.H2)):
            acts[op] = (O, U, perm)
            return True
        return False

    for op, perm in active_perm.items():
        # the largest rotation subgroup that this valley keeps (cubic k.p: C4 of C40)
        for name, k in rotation_subgroups(op):
            if test(name, power(perm, k)):
                break
    if not acts:
        return None
    real = nb == 1 and all(not np.iscomplexobj(M.data) or not np.any(M.data.imag) for M in (D.H0, D.H1, D.H2))
    if cache is not None:
        key = (nb, real, tuple(axes), tuple(sorted((op, U.tobytes()) for op, (_, U, _) in acts.items())))
        if key not in cache:
            cache[key] = _choose(acts, nb, D, real, axes)
        return cache[key]
    return _choose(acts, nb, D, real, axes)


def _frac(j2):
    """j2 / 2 as text: 1/2, -3/2, 2."""
    return str(j2 // 2) if j2 % 2 == 0 else f"{j2}/2"


def _choose(acts, nb, D, real, axes=("y", "z", "x")):
    """Blocks from the highest rotation (and a mirror that pairs m with -m), or a mirror alone."""
    memo = {}
    ax = {"My": axes[0], "Mz": axes[1]}       # the cut's mirrors, named by the device axis they flip
    rots = sorted((_order(op) for op in acts if op.startswith("C")), reverse=True)
    mir = next((op for op in ("My", "Mz") if op in acts), None)
    n_nodes = D.size // nb
    if not rots:
        O, U, _ = acts[mir]
        spin = np.allclose(U @ U, -np.eye(nb))
        mus = (1j, -1j) if spin else (1, -1)
        axis = ax[mir]
        targets = [(dict(gen=mir, lam=mu), f"M{axis} = {'+' if np.imag(mu) > 0 else '-'}i" if spin
                    else f"{axis}-{'even' if mu > 0 else 'odd'}", None) for mu in mus]
        return ValleySymmetry(ops=sorted(acts), blocks=[_build(acts, t, lab, part, D, memo) for t, lab, part in targets])
    n = rots[0]
    g = f"C{n}"
    O, U, _ = acts[g]
    Un = np.linalg.matrix_power(U, n)
    spin = np.allclose(Un, -np.eye(nb))
    pair = mir or ("conj" if real and not spin else None)
    partner = acts[mir][2] if mir else np.arange(n_nodes)
    targets = []
    for m in range(n):
        j2 = 2 * m + (1 if spin else 0)          # twice the angular momentum, mod 2n
        if j2 > n:
            j2 -= 2 * n
        lam = np.exp(1j * math.pi * j2 / n)
        is_real = abs(lam.imag) < 1e-9
        if n == 2 and spin:
            name = f"C2 = {'+' if j2 > 0 else '-'}i"
        elif n == 2:
            name = None
        else:
            name = f"{'j' if spin else 'm'} = {_frac(j2) if spin else j2 // 2}"
        if pair and not is_real:
            if lam.imag < 0:
                continue                          # the partner of +|m|
            if n == 2:
                name += f", and its M{ax[mir]} image" if mir else ", and its complex conjugate"
            else:
                name = name.replace("= ", "= ±")
            if mir and not spin:
                # without spin, the pair m, -m in its mirror-even (real, cos-like) form: a real
                # symmetric block; the mirror-odd (sin-like) partner has the same subbands
                targets.append((dict(gen=g, lam=lam, mir=mir, mu=1, both=True), name, "average"))
            else:
                targets.append((dict(gen=g, lam=lam), name, partner))
        elif is_real and mir and not spin:
            for mu in (1, -1):
                if n == 2:
                    other = "Mz" if mir == "My" else "My"
                    par = {mir: mu, other: mu * int(round(lam.real))}
                    lab = ", ".join(f"{ax[o]}-{'even' if par[o] > 0 else 'odd'}" for o in ("My", "Mz"))
                else:
                    lab = f"{name}, {ax[mir]}-{'even' if mu > 0 else 'odd'}"
                targets.append((dict(gen=g, lam=lam, mir=mir, mu=mu), lab, None))
        else:
            if n == 2 and not spin:
                name = f"{ax['My']}{ax['Mz']}-{'even' if lam.real > 0 else 'odd'}"
            targets.append((dict(gen=g, lam=lam), name, None))
    return ValleySymmetry(ops=sorted(acts), blocks=[_build(acts, t, lab, part, D, memo) for t, lab, part in targets])


def _real_pair(C, OM, reps, label, memo, gen, perm, n_nodes):
    """Mirror-even real form of the pair m, -m (single band): per orbit of the rotation and
    mirror, (1 + M) Re(P e) (cos-like) and (1 + M) Im(P e) (sin-like), orthonormalised.
    The pair's density is twice the rotation average of the density of these states."""
    A, Bi = C.real.tocsc(), C.imag.tocsc()
    C1 = (A + OM @ A).tocsc()
    C2 = (Bi + OM @ Bi).tocsc()
    for X in (C1, C2):
        X.data[np.abs(X.data) < 1e-13] = 0
        X.eliminate_zeros()
    colsum = lambda X: np.asarray(X.sum(axis=0)).ravel()   # noqa: E731
    g11 = colsum(C1.multiply(C1))
    g12 = colsum(C1.multiply(C2))
    ok1 = g11 > 1e-24
    c = np.where(ok1, g12 / np.where(ok1, g11, 1), 0.0)
    C2 = (C2 - C1 @ sp.diags(c)).tocsc()
    g22 = colsum(C2.multiply(C2))
    ok2 = g22 > 1e-20 * np.maximum(1.0, g11)
    B = sp.hstack([C1[:, np.flatnonzero(ok1)] @ sp.diags(1 / np.sqrt(g11[ok1])),
                   C2[:, np.flatnonzero(ok2)] @ sp.diags(1 / np.sqrt(g22[ok2]))], format="csr")
    blk = Block(label, B, np.r_[reps[ok1], reps[ok2]])
    key = ("average", gen)
    if key not in memo:
        ro, _, sz = orbits([perm], n_nodes)
        S = sp.csr_matrix((np.ones(n_nodes), (np.arange(n_nodes), ro)), shape=(n_nodes, sz.size))
        memo[key] = (S, (sp.diags(1.0 / sz) @ S.T).tocsr())
    blk.average = memo[key]
    blk.mult = 2
    return blk


def _powers(acts, gen, nb, memo):
    """Node permutations R^k and band actions U^k, k < n, of a generator (cached)."""
    if gen not in memo:
        O, U, perm = acts[gen]
        n = _order(gen)
        Pk = np.empty((n, perm.size), np.int64)
        Pk[0] = np.arange(perm.size)
        Uk = np.empty((n, nb, nb), complex)
        Uk[0] = np.eye(nb)
        for k in range(1, n):
            Pk[k] = perm[Pk[k - 1]]
            Uk[k] = U @ Uk[k - 1]
        memo[gen] = (Pk, Uk)
    return memo[gen]


def _build(acts, t, label, partner, D, memo=None):
    """Symmetry-adapted columns P e of one block, per node orbit of the projecting group.

    P = (1/n) sum_k conj(lam)^k O^k for the generator (O^n = +-1, lam^n the same sign), times
    (1 + mu M)/2 for a mirror; 'both': the real mirror-even form of lam and conj(lam)."""
    memo = {} if memo is None else memo
    nb = D.nb
    n_nodes = D.size // nb
    gen = t["gen"]
    n = _order(gen)
    perm = acts[gen][2]
    used = [perm] + ([acts[t["mir"]][2]] if "mir" in t else [])
    group = n * len(used)
    key = ("orbits", gen, t.get("mir"))
    if key not in memo:
        memo[key] = orbits(used, n_nodes)
    rep_of, reps, size = memo[key]
    Pk, Uk = _powers(acts, gen, nb, memo)
    ks = np.arange(n)
    w = np.conj(t["lam"]) ** ks / n
    # entries (k, orbit, band a, band b): row = R^k(rep) a, column = (orbit, b), value w_k U^k[a, b]
    nr = reps.size
    rows = (Pk[:, reps][:, :, None, None] * nb + np.arange(nb)[None, None, :, None])
    cols = (np.arange(nr)[None, :, None, None] * nb + np.arange(nb)[None, None, None, :])
    vals = w[:, None, None, None] * Uk[:, None, :, :]
    shape = (n, nr, nb, nb)
    C = sp.csc_matrix((np.broadcast_to(vals, shape).ravel(), (np.broadcast_to(rows, shape).ravel(),
                       np.broadcast_to(cols, shape).ravel())), shape=(D.size, nr * nb))
    if t.get("both"):
        return _real_pair(C, acts[t["mir"]][0], reps, label, memo, gen, perm, n_nodes)
    if "mir" in t:
        C = (0.5 * (C + t["mu"] * (acts[t["mir"]][0] @ C))).tocsc()
    C.data[np.abs(C.data) < 1e-13] = 0
    C.eliminate_zeros()
    # one column per band at a node of a full orbit (and one per orbit for a single band: its
    # column cannot depend on another); the projected unit vectors are orthogonal: normalise
    generic = np.repeat((size == group) | (nb == 1), nb)
    norms = np.sqrt(np.asarray(abs(C.multiply(C.conj())).sum(axis=0)).ravel())
    good = generic & (norms > 1e-12)
    cols = [C[:, np.flatnonzero(good)] @ sp.diags(1.0 / norms[good])]
    col_node = [np.repeat(reps, nb)[good]]
    # a node on a mirror line or the axis is its own image: orthonormalise its band components
    for k in (np.flatnonzero(size < group) if nb > 1 else []):
        sub = C[:, k * nb:(k + 1) * nb]
        if sub.nnz == 0:
            continue
        rows_k = np.unique(sub.indices)
        u, sv, _ = np.linalg.svd(sub[rows_k].toarray(), full_matrices=False)
        keep = sv > 1e-8 * max(1.0, sv[0])
        if not keep.any():
            continue
        Uk_ = u[:, keep]
        cols.append(sp.csc_matrix((Uk_.ravel(), (np.repeat(rows_k, Uk_.shape[1]), np.tile(np.arange(Uk_.shape[1]), rows_k.size))),
                                  shape=(D.size, Uk_.shape[1])))
        col_node.append(np.full(Uk_.shape[1], reps[k]))
    B = sp.hstack(cols, format="csr")
    blk = Block(label, B, np.concatenate(col_node))
    if partner is not None:
        blk.partner = partner
        blk.mult = 2
    return blk


