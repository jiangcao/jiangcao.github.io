"""Array backend. JAX (64-bit, CPU by default) does the dense math; SciPy the sparse algebra.

JAX is used where it helps: batched dense eigenproblems (bulk band structures over many k),
k-resolved carrier densities, Fermi-Dirac integrals, and automatic derivatives of the
charge model for Newton's method. Sparse shift-invert eigensolves (ARPACK) and sparse LU
stay in SciPy, which JAX does not provide on CPU.

Without JAX (in the browser, under Pyodide, or with NANOSOLVE_BACKEND=numpy) the same code
runs on NumPy: jit is a no-op, vmap a loop, and the charge derivative for Newton's method
comes from central differences (the charge models are elementwise, so the Jacobian is
diagonal). Results agree with the JAX backend to the solver tolerance; it is slower.
"""
import os

os.environ.setdefault("JAX_PLATFORMS", "cpu")

try:
    if os.environ.get("NANOSOLVE_BACKEND", "").lower() == "numpy":
        raise ImportError("NumPy backend requested")
    import jax  # noqa: E402
    import jax.numpy as jnp  # noqa: E402

    jax.config.update("jax_enable_x64", True)
    BACKEND = f"JAX {jax.__version__}"

    def add_at(a, idx, v):
        """a with v added at idx (a new array)."""
        return a.at[idx].add(v)

except ImportError:
    import numpy as jnp  # noqa: E402
    from scipy.special import expit as _expit

    BACKEND = f"NumPy {jnp.__version__}"

    class _NN:
        sigmoid = staticmethod(_expit)

    class _Lax:
        @staticmethod
        def stop_gradient(x):
            return x

    class _Config:
        @staticmethod
        def update(*_):
            pass

    class jax:  # noqa: N801 - stands in for the jax module
        """The few pieces of JAX that nanosolve uses, on NumPy."""
        __version__ = None
        nn = _NN
        lax = _Lax
        config = _Config

        @staticmethod
        def jit(f=None, **_):
            return f if f is not None else (lambda g: g)

        @staticmethod
        def vmap(f, in_axes=0):
            def mapped(*args):
                axes = in_axes if isinstance(in_axes, (tuple, list)) else (in_axes,) * len(args)
                n = next(len(a) for a, ax in zip(args, axes) if ax is not None)
                return jnp.stack([f(*(a if ax is None else a[i] for a, ax in zip(args, axes))) for i in range(n)])
            return mapped

        @staticmethod
        def jvp(f, primals, tangents, step=1e-6):
            """Value and directional derivative by central differences (step in the units of x)."""
            (x,), (t,) = primals, tangents
            x = jnp.asarray(x, float)
            return f(x), (f(x + step * t) - f(x - step * t)) / (2 * step)

    def add_at(a, idx, v):
        b = jnp.array(a, dtype=float, copy=True)
        jnp.add.at(b, idx, v)
        return b


__all__ = ["jax", "jnp", "add_at", "BACKEND"]
