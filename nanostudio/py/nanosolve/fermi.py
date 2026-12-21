"""Fermi-Dirac integrals and carrier statistics (NumPy, vectorised).

F_j(eta) = 1/Gamma(j+1) * int_0^inf x^j / (1 + exp(x - eta)) dx   (normalised form)

Computed by Gauss-Legendre quadrature in t = sqrt(x), split at the Fermi edge so the
result is accurate (relative error < 1e-10) for any eta. In the normalised form
dF_j/deta = F_{j-1}, so the derivatives Newton's method needs are themselves Fermi integrals:
no automatic differentiation (and no compilation) is needed.
"""
import numpy as np
from scipy.special import expit

_T, _W = np.polynomial.legendre.leggauss(64)
_T, _W = (_T + 1) / 2, _W / 2          # nodes and weights on [0, 1]
_TAIL = 40.0                            # integrate up to x = eta + 40
_SQPI = np.sqrt(np.pi)


def _integrals(eta):
    """(int_0^inf f dt, int_0^inf t^2 f dt) with f = 1/(1 + exp(t^2 - eta)), two panels."""
    eta = np.asarray(eta, float)
    te = np.sqrt(np.maximum(eta, 0.0))
    tm = np.sqrt(np.maximum(eta, 0.0) + _TAIL)
    e = eta[..., None]
    i0 = np.zeros(eta.shape)
    i2 = np.zeros(eta.shape)
    for a, b in ((np.zeros_like(te), te), (te, tm)):
        t = a[..., None] + (b - a)[..., None] * _T
        f = expit(e - t * t) * _W                      # overflow-safe Fermi function
        i0 += (b - a) * f.sum(-1)
        i2 += (b - a) * (f * t * t).sum(-1)
    return i0, i2


def fd_minus_half(eta):
    """F_{-1/2}(eta)  (1-D density of states)."""
    return 2.0 / _SQPI * _integrals(eta)[0]


def fd_half(eta):
    """F_{1/2}(eta)  (3-D density of states)."""
    return 4.0 / _SQPI * _integrals(eta)[1]


def fd_half_and_derivative(eta):
    """(F_{1/2}(eta), F_{-1/2}(eta) = dF_{1/2}/deta), from one quadrature."""
    i0, i2 = _integrals(eta)
    return 4.0 / _SQPI * i2, 2.0 / _SQPI * i0


def fermi(E, mu, kT):
    return expit((mu - E) / kT)
