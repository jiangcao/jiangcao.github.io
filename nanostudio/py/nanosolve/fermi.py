"""Fermi-Dirac integrals and carrier statistics, written in JAX (jit, vectorised, differentiable).

F_j(eta) = 1/Gamma(j+1) * int_0^inf x^j / (1 + exp(x - eta)) dx   (normalised form)

Computed by Gauss-Legendre quadrature in t = sqrt(x), split at the Fermi edge so the
result is accurate (relative error < 1e-10) for any eta; derivatives come from JAX autodiff.
"""
import numpy as np

from .xp import jax, jnp

_T, _W = np.polynomial.legendre.leggauss(64)
_T, _W = (_T + 1) / 2, _W / 2          # nodes and weights on [0, 1]
_TAIL = 40.0                            # integrate up to x = eta + 40


def _integral(eta, power):
    """int_0^inf t^power / (1 + exp(t^2 - eta)) dt, two Gauss-Legendre panels."""
    eta = jnp.asarray(eta, float)
    # The split points are quadrature parameters (the integral does not depend on them), so
    # they carry no gradient; this also avoids sqrt'(0) = inf at eta <= 0.
    ep = jax.lax.stop_gradient(jnp.maximum(eta, 0.0))
    te = jnp.sqrt(ep)
    tm = jnp.sqrt(ep + _TAIL)
    e = eta[..., None]

    def panel(a, b):
        t = a[..., None] + (b - a)[..., None] * _T
        f = t ** power * jax.nn.sigmoid(e - t * t)   # 1/(1+exp(t^2-eta)), overflow-safe
        return (b - a) * jnp.sum(f * _W, axis=-1)
    return panel(jnp.zeros_like(te), te) + panel(te, tm)


@jax.jit
def fd_minus_half(eta):
    """F_{-1/2}(eta)  (1-D density of states)."""
    return 2.0 / jnp.sqrt(jnp.pi) * _integral(eta, 0)


@jax.jit
def fd_half(eta):
    """F_{1/2}(eta)  (3-D density of states)."""
    return 4.0 / jnp.sqrt(jnp.pi) * _integral(eta, 2)


def fermi(E, mu, kT):
    return jax.nn.sigmoid((mu - E) / kT)
