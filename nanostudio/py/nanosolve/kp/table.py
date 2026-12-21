"""The universal k.p coefficient table.

Same layout as KP_schroedinger (src/kpHam.f90): a model with ``nb`` bands is a complex array
``C[nb, nb, 13]``, one ``nb x nb`` matrix per k-term, so that the bulk Hamiltonian is

    H(k) = C[const] + sum_a C[a] k_a + sum_ab C[ab] k_a k_b .

The 13 terms keep the Fortran order (const, x, y, z, xy, xz, yz, xx, yy, zz, yx, zx, zy).
Here the ordered pair matters: term ``ab`` is the operator  k_a C k_b  (Burt-Foreman style
ordering), which is what keeps the discretised Hamiltonian Hermitian where the
coefficients change across a heterointerface. A table is Hermitian when C[const] and the
C[a] are Hermitian and C[ba] = C[ab]^dagger.

Units: eV for C[const], eV nm for linear terms, eV nm^2 for quadratic terms; k in 1/nm.
Band edges are measured from the material's valence-band top (E_v = 0), so an
effective-mass conduction band has C[const] = E_g. The device shifts every table by
-chi - E_g - phi(r) to put it on the vacuum-level energy scale.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace

import numpy as np


TERMS = ("const", "x", "y", "z", "xy", "xz", "yz", "xx", "yy", "zz", "yx", "zx", "zy")
NUM_K = 13
CONST, DX, DY, DZ, DXDY, DXDZ, DYDZ, DX2, DY2, DZ2, DYDX, DZDX, DZDY = range(NUM_K)
LINEAR = (DX, DY, DZ)
# QUAD[a][b] is the index of the term  k_a C k_b
QUAD = ((DX2, DXDY, DXDZ),
        (DYDX, DY2, DYDZ),
        (DZDX, DZDY, DZ2))


@dataclass
class KPTable:
    """One band model of one material: coefficients plus what the bands are.

    degeneracy counts copies not in the basis (spin for spinless models, equivalent
    valleys), so carrier densities are multiplied by it. carriers says which states
    count as electrons and which as holes: 'electron', 'hole', or 'both' (8-band Kane,
    split at mid-gap).
    """

    coeff: np.ndarray
    bands: tuple = ()
    carriers: str = "electron"
    degeneracy: float = 1.0
    name: str = ""
    info: dict = field(default_factory=dict)

    def __post_init__(self):
        c = np.asarray(self.coeff, dtype=complex)
        if c.ndim != 3 or c.shape[0] != c.shape[1] or c.shape[2] != NUM_K:
            raise ValueError(f"k.p coefficients must have shape (nb, nb, 13), got {c.shape}")
        self.coeff = c
        if not self.bands:
            self.bands = tuple(f"b{i}" for i in range(c.shape[0]))

    @property
    def nb(self):
        return self.coeff.shape[0]

    # ------------------------------------------------------------ checks

    def hermiticity_error(self):
        """Largest violation of the Hermiticity conditions (0 for a valid table)."""
        c = self.coeff
        err = 0.0
        for t in (CONST, *LINEAR):
            err = max(err, np.abs(c[:, :, t] - c[:, :, t].conj().T).max())
        for a in range(3):
            for b in range(3):
                err = max(err, np.abs(c[:, :, QUAD[b][a]] - c[:, :, QUAD[a][b]].conj().T).max())
        return float(err)

    def check(self, tol=1e-9):
        e = self.hermiticity_error()
        if e > tol * max(1.0, np.abs(self.coeff).max()):
            raise ValueError(f"k.p table {self.name!r} is not Hermitian (error {e:.3g})")
        return self

    # ------------------------------------------------------------ transformations

    def shifted(self, energy):
        """The same table with every band moved by `energy` (eV)."""
        c = self.coeff.copy()
        c[:, :, CONST] += energy * np.eye(self.nb)
        return replace(self, coeff=c)

    def rotate_k(self, R):
        """Express the table in a rotated k frame.

        R (3x3) has the new axes as rows, written in the old (crystal) frame, so that
        k_new = R k_old. Use it to put a crystal-frame model into the device frame,
        e.g. a [110] channel. Same as rotate_k_vector in kpHam.f90.
        """
        R = np.asarray(R, dtype=float)
        R = R / np.linalg.norm(R, axis=1, keepdims=True)
        if np.abs(R @ R.T - np.eye(3)).max() > 1e-8:
            raise ValueError("the rotation must have three orthogonal axes")
        c = self.coeff
        out = np.zeros_like(c)
        out[:, :, CONST] = c[:, :, CONST]
        for ap in range(3):
            for a in range(3):
                out[:, :, LINEAR[ap]] += R[ap, a] * c[:, :, LINEAR[a]]
                for bp in range(3):
                    for b in range(3):
                        out[:, :, QUAD[ap][bp]] += R[ap, a] * R[bp, b] * c[:, :, QUAD[a][b]]
        return replace(self, coeff=out)

    def rotate_basis(self, U, bands=None):
        """Change the band basis: C' = U^dagger C U for every term.

        U (nb x nb') has the new basis vectors as columns; a rectangular U projects the model
        onto a subspace (how the 4-band Luttinger model is cut from the 6-band one).
        """
        U = np.asarray(U, dtype=complex)
        out = np.einsum("im,ijt,jn->mnt", U.conj(), self.coeff, U)
        return replace(self, coeff=out, bands=tuple(bands) if bands else ())

    # ------------------------------------------------------------ bulk bands

    def hamiltonian(self, k):
        """Bulk Hamiltonian at one k (1/nm), a dense nb x nb matrix (NumPy)."""
        return _bulk_h(self.coeff, np.asarray(k, dtype=float)[None])[0]

    def bands_at(self, kpts):
        """Bulk band energies (eV) at many k-points: array (nk, nb), all k at once (batched LAPACK)."""
        k = np.atleast_2d(np.asarray(kpts, dtype=float))
        return np.linalg.eigvalsh(_bulk_h(self.coeff, k))

    def masses(self, direction, dk=1e-3):
        """Band curvature masses (units of m0) at Gamma along a direction, from finite differences."""
        from ..constants import HB2M

        d = np.asarray(direction, float)
        d = d / np.linalg.norm(d)
        E = self.bands_at([-dk * d, 0 * d, dk * d])
        curv = (E[0] + E[2] - 2 * E[1]) / dk ** 2
        with np.errstate(divide="ignore"):
            return 2 * HB2M / curv

    # ------------------------------------------------------------ files

    def to_dict(self):
        c = self.coeff
        return {"name": self.name, "bands": list(self.bands), "carriers": self.carriers,
                "degeneracy": self.degeneracy, "terms": list(TERMS),
                "re": c.real.transpose(2, 0, 1).tolist(), "im": c.imag.transpose(2, 0, 1).tolist()}

    @classmethod
    def from_dict(cls, d):
        c = (np.asarray(d["re"], float) + 1j * np.asarray(d.get("im", 0.0), float)).transpose(1, 2, 0)
        return cls(c, tuple(d.get("bands", ())), d.get("carriers", "electron"),
                   float(d.get("degeneracy", 1)), d.get("name", ""))

    def save_fortran(self, path, length_unit="m"):
        """Write the table in KP_schroedinger's text format (save_KP_coeff), SI lengths by default."""
        scale = {"m": 1e-9, "nm": 1.0}[length_unit]
        with open(path, "w") as f:
            for t in range(NUM_K):
                order = 0 if t == CONST else 1 if t in LINEAR else 2
                block = self.coeff[:, :, t] * scale ** order
                for row in block:
                    f.write(" ".join(f"({v.real:.6E}, {v.imag:.6E})" for v in row) + "\n")
                f.write("\n")

    @classmethod
    def load_fortran(cls, path, nb, length_unit="m", **kw):
        """Read a table written by KP_schroedinger's save_KP_coeff."""
        import re

        scale = {"m": 1e-9, "nm": 1.0}[length_unit]
        with open(path) as f:
            text = f.read().replace("D", "E")
        nums = [complex(float(a), float(b)) for a, b in
                re.findall(r"\(\s*([-+0-9.EeDd]+)\s*,\s*([-+0-9.EeDd]+)\s*\)", text)]
        if len(nums) != nb * nb * NUM_K:
            raise ValueError(f"expected {nb * nb * NUM_K} coefficients for nb={nb}, found {len(nums)}")
        c = np.array(nums).reshape(NUM_K, nb, nb).transpose(1, 2, 0)
        for t in range(NUM_K):
            order = 0 if t == CONST else 1 if t in LINEAR else 2
            c[:, :, t] /= scale ** order
        return cls(c, **kw)


def _bulk_h(c, k):
    """H(k) for k-points k (nk, 3): array (nk, nb, nb)."""
    h = np.broadcast_to(c[:, :, CONST], (len(k),) + c.shape[:2]).astype(complex)
    for a in range(3):
        h = h + c[None, :, :, LINEAR[a]] * k[:, a, None, None]
        for b in range(3):
            h = h + c[None, :, :, QUAD[a][b]] * (k[:, a] * k[:, b])[:, None, None]
    return h


def empty(nb):
    return np.zeros((nb, nb, NUM_K), dtype=complex)
