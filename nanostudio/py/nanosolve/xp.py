"""Array backend: NumPy for dense math, SciPy for sparse algebra and LAPACK subset eigensolvers.

nanosolve used JAX for batched dense eigensolves, Fermi integrals and the charge derivative of
Newton's method. Measured on the solver's own problems, LAPACK through NumPy/SciPy is as fast
for the eigensolves, the derivatives are exact closed forms (dF_j/deta = F_{j-1}), and JAX's
compilation cost seconds per solve, so the solver now runs on NumPy/SciPy alone, the same code
on a server and in the browser (Pyodide).
"""
import numpy as np
import scipy

BACKEND = f"NumPy {np.__version__}, SciPy {scipy.__version__}"

__all__ = ["BACKEND"]
