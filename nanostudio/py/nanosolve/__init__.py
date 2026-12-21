"""nanosolve: Schrödinger-Poisson backend of NanoStudio.

k.p and effective-mass Hamiltonians built from material parameters (the universal 13-term
coefficient table of KP_schroedinger), discretised by finite volumes on the device cross-section,
solved self-consistently with Poisson's equation. NumPy/SciPy throughout (sparse LU and
shift-invert Krylov eigensolvers, LAPACK subset eigensolves), so the same code runs on a
server and in the browser (Pyodide).

    from nanosolve import simulate
    result = simulate(model_dict, gate_voltage=0.5, carriers="electron")
"""
__version__ = "0.2.0"

from .kp.models import effective_mass, kane8, luttinger_kohn4, luttinger_kohn6, valleys  # noqa: E402,F401
from .kp.params import BAND, band_model, band_parameters  # noqa: E402,F401
from .kp.table import TERMS, KPTable  # noqa: E402,F401
from .scsp import DEFAULTS, Device, simulate  # noqa: E402,F401


def capabilities():
    from .xp import BACKEND

    return {
        "jax": "not used",
        "backend": BACKEND,
        "carriers": ["electron", "hole", "both"],
        "electron_models": ["effective_mass", "kane8"],
        "hole_models": ["effective_mass", "lk4", "lk6", "kane8"],
        "features": ["kp_tables", "export_npz"],
        "band_materials": sorted(BAND),
        "defaults": {k: v for k, v in DEFAULTS.items()},
    }
