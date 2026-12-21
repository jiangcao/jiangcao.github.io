"""Physical constants (CODATA 2022, from scipy.constants) in the solver's units.

Lengths in nm, energies in eV, potentials in V, densities in nm^-3.
"""
import math

from scipy import constants as _c

HBAR = _c.hbar              # J s
M0 = _c.m_e                 # kg
Q = _c.e                    # C (exact)
KB = _c.k / _c.e            # eV / K (exact)
EPS0 = _c.epsilon_0         # F / m
CODATA = "CODATA 2022" if abs(M0 - 9.1093837139e-31) < 1e-40 else "CODATA (scipy.constants)"

# hbar^2 / (2 m0) in eV nm^2  (about 0.0381 eV nm^2)
HB2M = HBAR ** 2 / (2 * M0) / Q * 1e18

# q / eps0 in V nm: Poisson's equation  div(eps_r grad phi) = -(q/eps0) * (p - n + N), densities in nm^-3
Q_EPS0 = Q / EPS0 * 1e9

CM3 = 1e-21                 # 1 cm^-3 in nm^-3
SQRT_PI = math.sqrt(math.pi)


def thermal_voltage(T):
    """kT/q in V (= kT in eV)."""
    return KB * T
