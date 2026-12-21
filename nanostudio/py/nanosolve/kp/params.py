"""Band parameters of the built-in semiconductors, and band models built from them.

Room-temperature values for teaching. III-V data follow Vurgaftman, Meyer and Ram-Mohan,
J. Appl. Phys. 89, 5815 (2001) (with 300 K gaps); Si and Ge Luttinger parameters as in
KP_schroedinger's test input and Lawaetz, PRB 4, 3460 (1971). In0.53Ga0.47As is interpolated
from GaAs and InAs with the bowing parameters of Vurgaftman et al.

A material from a database file can carry its own band parameters as extra columns, e.g.
``me``, ``ml``, ``mt``, ``valleys`` (delta / l / gamma), ``mh``, ``gamma1``, ``gamma2``,
``gamma3``, ``delta_so`` and ``ep``.
"""
from __future__ import annotations

import numpy as np

from .models import effective_mass, kane8, luttinger_kohn4, luttinger_kohn6, valleys

# epsr, Eg (eV), chi (eV): same values as the app's material library (web/js/materials.js)
BAND = {
    "Si": dict(epsr=11.7, Eg=1.12, chi=4.05, valleys="delta", ml=0.916, mt=0.19,
               gamma=(4.285, 0.339, 1.446), delta_so=0.044, mdos_e=1.08, mdos_h=0.81),
    "Ge": dict(epsr=16.0, Eg=0.66, chi=4.0, valleys="l", ml=1.59, mt=0.0815,
               gamma=(13.38, 4.24, 5.69), delta_so=0.29, mdos_e=0.56, mdos_h=0.29),
    "GaAs": dict(epsr=12.9, Eg=1.42, chi=4.07, me=0.067, ep=28.8, delta_so=0.341,
                 gamma=(6.98, 2.06, 2.93), mdos_e=0.067, mdos_h=0.48),
    "InAs": dict(epsr=15.15, Eg=0.354, chi=4.9, me=0.026, ep=21.5, delta_so=0.39,
                 gamma=(20.0, 8.5, 9.2), mdos_e=0.026, mdos_h=0.41),
    "InP": dict(epsr=12.5, Eg=1.344, chi=4.38, me=0.0795, ep=20.7, delta_so=0.108,
                gamma=(5.08, 1.60, 2.10), mdos_e=0.0795, mdos_h=0.6),
    "MoS2": dict(epsr=7.0, Eg=1.8, chi=4.2, me=0.45, mh=0.6, mdos_e=0.45, mdos_h=0.6),
}


def _alloy(a, b, x, bowing):
    """Parameter of A_x B_(1-x): x a + (1-x) b - x (1-x) C."""
    return x * a + (1 - x) * b - x * (1 - x) * bowing


def ingaas(x=0.53):
    """In_x Ga_(1-x) As band parameters (Vurgaftman et al. bowing)."""
    A, B = BAND["InAs"], BAND["GaAs"]
    return dict(
        epsr=_alloy(A["epsr"], B["epsr"], x, 0), Eg=_alloy(A["Eg"], B["Eg"], x, 0.477),
        chi=_alloy(A["chi"], B["chi"], x, -0.38),
        me=_alloy(A["me"], B["me"], x, 0.0091), ep=_alloy(A["ep"], B["ep"], x, -1.48),
        delta_so=_alloy(A["delta_so"], B["delta_so"], x, 0.15),
        gamma=tuple(_alloy(a, b, x, 0) for a, b in zip(A["gamma"], B["gamma"])),
        mdos_e=_alloy(A["me"], B["me"], x, 0.0091), mdos_h=_alloy(A["mdos_h"], B["mdos_h"], x, 0))


BAND["InGaAs"] = ingaas(0.53)

# extra-column names a material database may use for band parameters
_EXTRA = {
    "me": "me", "m_e": "me", "electron_mass": "me", "ml": "ml", "mt": "mt", "mh": "mh", "m_h": "mh",
    "gamma1": "g1", "gamma2": "g2", "gamma3": "g3", "g1": "g1", "g2": "g2", "g3": "g3",
    "delta_so": "delta_so", "spin_orbit": "delta_so", "so": "delta_so", "ep": "ep", "kane_ep": "ep",
    "mdos_e": "mdos_e", "mdos_h": "mdos_h",
}

MODELS = {
    "electron": ("effective_mass", "kane8"),
    "hole": ("effective_mass", "lk4", "lk6", "kane8"),
}


def band_parameters(material_id, material=None):
    """Merge the built-in band parameters with the app's material record (props / extra)."""
    p = dict(BAND.get(material_id, {}))
    if material:
        for k in ("epsr", "Eg", "chi"):
            v = (material.get("props") or {}).get(k)
            if v is not None:
                p[k] = float(v)
        extra = material.get("extra") or {}
        gam = list(p.get("gamma", (None, None, None)))
        for key, item in extra.items():
            name = _EXTRA.get(key)
            if name is None:
                continue
            v = float(item["value"] if isinstance(item, dict) else item)
            if name in ("g1", "g2", "g3"):
                gam[int(name[1]) - 1] = v
            else:
                p[name] = v
        if all(g is not None for g in gam):
            p["gamma"] = tuple(gam)
        v = extra.get("valleys")
        if isinstance(v, dict):
            v = v.get("value")
        if isinstance(v, str):
            p["valleys"] = v.lower()
    return p


class ModelError(ValueError):
    pass


def band_model(material_id, carrier, model="effective_mass", params=None):
    """List of KPTables (one per valley) for one material and carrier type.

    carrier: 'electron' or 'hole'. model: 'effective_mass', 'lk4', 'lk6' (holes) or 'kane8'.
    Every table is measured from the material's valence-band top (E_v = 0).
    """
    p = params if params is not None else band_parameters(material_id)
    name = material_id
    need = lambda *keys: [k for k in keys if p.get(k) is None]  # noqa: E731
    Eg = p.get("Eg")
    if Eg is None:
        raise ModelError(f"{name}: no band gap")
    if model == "kane8":
        miss = need("me", "ep", "delta_so", "gamma")
        if miss:
            raise ModelError(f"{name} has no 8-band Kane parameters ({', '.join(miss)}); "
                             "Kane's model suits direct-gap III-V materials")
        g = p["gamma"]
        return [kane8(Eg, p["ep"], p["delta_so"], p["me"], *g, name=f"{name} Kane 8-band")]
    if carrier == "electron":
        if model != "effective_mass":
            raise ModelError(f"electrons use 'effective_mass' or 'kane8', not {model!r}")
        if p.get("ml") is not None and p.get("mt") is not None:
            return valleys(p["ml"], p["mt"], p.get("valleys", "delta"), edge=Eg, name=name)
        if p.get("me") is None:
            raise ModelError(f"{name}: no electron effective mass (add me, or ml and mt)")
        t = effective_mass(p["me"], Eg, "conduction", 2.0, f"{name} Γ valley")
        return [t]
    if carrier == "hole":
        if model in ("lk4", "lk6"):
            if p.get("gamma") is None:
                raise ModelError(f"{name}: no Luttinger parameters gamma1..3")
            g = p["gamma"]
            if model == "lk6":
                if p.get("delta_so") is None:
                    raise ModelError(f"{name}: no spin-orbit splitting delta_so")
                return [luttinger_kohn6(*g, p["delta_so"], name=f"{name} LK 6-band")]
            return [luttinger_kohn4(*g, name=f"{name} LK 4-band")]
        if model != "effective_mass":
            raise ModelError(f"holes use 'effective_mass', 'lk4', 'lk6' or 'kane8', not {model!r}")
        mh = p.get("mh")
        if mh is None and p.get("gamma") is not None:
            g1, g2, _ = p["gamma"]
            mh = 1.0 / (g1 - 2 * g2)   # heavy-hole mass along [001]
        if mh is None:
            raise ModelError(f"{name}: no hole effective mass (add mh)")
        return [effective_mass(mh, 0.0, "valence", 2.0, f"{name} heavy hole")]
    raise ModelError(f"unknown carrier {carrier!r}")


def dos_mass(params, carrier):
    """Density-of-states mass for the semiclassical starting guess."""
    key = "mdos_e" if carrier == "electron" else "mdos_h"
    if params.get(key):
        return params[key]
    if carrier == "electron":
        if params.get("ml") and params.get("mt"):
            n = len(params.get("valleys", "delta")) if not isinstance(params.get("valleys"), str) else \
                {"delta": 6, "l": 4, "gamma": 1}[params.get("valleys", "delta")]
            return n ** (2 / 3) * (params["ml"] * params["mt"] ** 2) ** (1 / 3)
        return params.get("me", 1.0)
    return params.get("mh", 0.5)


def barrier_table(table, Eg_host, Eg_barrier, offset, mass=0.5):
    """A barrier (oxide) version of a host table: same basis, band edges moved.

    The barrier's conduction edge sits at `offset + Eg_barrier` and valence edge at `offset`
    on the host's scale (offset = Ev_barrier - Ev_host). Effective-mass tables take the
    barrier mass; multi-band tables keep the host's couplings.
    """
    c = table.coeff.copy()
    nb = table.nb
    from .table import CONST, QUAD

    if nb == 1:
        sign = 1.0 if table.carriers == "electron" else -1.0
        c[0, 0, :] = 0
        c[0, 0, CONST] = offset + (Eg_barrier if sign > 0 else 0.0)
        from ..constants import HB2M
        for a in range(3):
            c[0, 0, QUAD[a][a]] = sign * HB2M / mass
    else:
        # conduction-like bands (S) get the barrier gap, everything moves by the offset
        diag = np.real(np.diag(c[:, :, CONST]))
        cond = diag > Eg_host / 2
        c[:, :, CONST] += offset * np.eye(nb)
        c[cond, cond, CONST] += Eg_barrier - Eg_host
    from dataclasses import replace
    return replace(table, coeff=c, name=table.name + " (barrier)")
