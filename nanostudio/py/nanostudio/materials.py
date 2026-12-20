"""Material library ids, as in the NanoStudio app (web/js/materials.js)."""

MATERIALS = {
    # id: (name, category)
    "Si": ("Silicon", "semiconductor"),
    "Ge": ("Germanium", "semiconductor"),
    "GaAs": ("Gallium arsenide", "semiconductor"),
    "InGaAs": ("Indium gallium arsenide", "semiconductor"),
    "MoS2": ("Molybdenum disulfide", "semiconductor"),
    "SiO2": ("Silicon dioxide", "dielectric"),
    "HfO2": ("Hafnium oxide", "dielectric"),
    "Al2O3": ("Aluminum oxide", "dielectric"),
    "Si3N4": ("Silicon nitride", "dielectric"),
    "TiN": ("Titanium nitride", "conductor"),
    "W": ("Tungsten", "conductor"),
    "PolySi": ("Polysilicon (n+)", "conductor"),
    "Cu": ("Copper", "conductor"),
    "Al": ("Aluminum", "conductor"),
    "Air": ("Air", "gas"),
}


def check_material(material_id):
    """Return the material id, or raise ValueError listing the valid ids."""
    if material_id not in MATERIALS:
        raise ValueError(
            f"Unknown material {material_id!r}. Choose one of: {', '.join(MATERIALS)}"
        )
    return material_id


def is_semiconductor(material_id):
    return MATERIALS.get(material_id, ("", ""))[1] == "semiconductor"
