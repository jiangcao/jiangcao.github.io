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
    if material_id not in MATERIALS and material_id not in CUSTOM:
        raise ValueError(
            f"Unknown material {material_id!r}. Choose one of: {', '.join([*MATERIALS, *CUSTOM])} "
            "(or add it with ns.load_materials(file) / ns.define_material(...))"
        )
    return material_id


def is_semiconductor(material_id):
    if material_id in CUSTOM:
        return CUSTOM[material_id]["category"] == "semiconductor"
    return MATERIALS.get(material_id, ("", ""))[1] == "semiconductor"


# ---------------------------------------------------------------- material databases
# Custom materials read from JSON / CSV databases (same rules as the app's materialDb.js).

import csv
import io
import json
import math
import re
import warnings

CATEGORIES = ("semiconductor", "dielectric", "conductor", "gas")
PROPERTY_KEYS = ("epsr", "Eg", "chi", "mun", "mup", "wf", "rho", "k")

_CATEGORY_ALIASES = {
    "semiconductor": ["semiconductor", "semi", "sc", "semiconductors"],
    "dielectric": ["dielectric", "insulator", "oxide", "nitride", "dielectrics", "insulators"],
    "conductor": ["conductor", "metal", "metals", "conductors", "electrode"],
    "gas": ["gas", "vacuum", "air", "other"],
}
_PROPERTY_ALIASES = {
    "epsr": ["epsr", "eps_r", "epsilon_r", "epsilon", "eps", "permittivity", "relative_permittivity", "dielectric_constant", "er"],
    "Eg": ["eg", "bandgap", "band_gap", "gap", "eg_ev", "energy_gap"],
    "chi": ["chi", "affinity", "electron_affinity", "ea"],
    "mun": ["mun", "mu_n", "electron_mobility", "mobility_n", "mobility_e", "un"],
    "mup": ["mup", "mu_p", "hole_mobility", "mobility_p", "mobility_h", "up"],
    "wf": ["wf", "work_function", "workfunction", "phi_m", "phim", "phi"],
    "rho": ["rho", "resistivity"],
    "k": ["k", "kappa", "thermal_conductivity", "k_th", "kth"],
}
_FIELD_ALIASES = {
    "id": ["id", "key", "symbol", "material_id"],
    "name": ["name", "material", "full_name", "material_name"],
    "formula": ["formula", "chemical_formula", "composition"],
    "category": ["category", "type", "class", "kind", "group"],
    "color": ["color", "colour", "hex", "display_color"],
    "about": ["about", "description", "notes", "note", "comment", "comments"],
}
_PROP_OF = {a: k for k, names in _PROPERTY_ALIASES.items() for a in names}
_FIELD_OF = {a: k for k, names in _FIELD_ALIASES.items() for a in names}
_CAT_OF = {a: k for k, names in _CATEGORY_ALIASES.items() for a in names}
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+\-()]{0,39}$")
_HEX_RE = re.compile(r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
_NUM_RE = re.compile(r"^[-]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$")

CUSTOM = {}  # id -> material dict (same shape as the app: props, extra, color, ...)


def split_header(raw):
    """'Eg (eV)' -> ('eg', 'Eg', 'eV'); the unit may contain brackets: 'k (W/(m K))'."""
    name, unit = str(raw).strip(), ""
    if name[-1:] in (")", "]"):
        close = name[-1]
        open_ = "(" if close == ")" else "["
        depth = 0
        for i in range(len(name) - 1, 0, -1):
            if name[i] == close:
                depth += 1
            elif name[i] == open_:
                depth -= 1
                if depth == 0:
                    name, unit = name[:i].strip(), name[i + 1:-1].strip()
                    break
    key = re.sub(r"[^0-9a-z]+", "_", name.lower()).strip("_")
    return key, name, unit


def _auto_color(mid, category):
    h = 0
    for c in mid:
        h = (h * 31 + ord(c)) & 0xFFFFFFFF
    hue = {"semiconductor": 210, "dielectric": 40, "conductor": 30, "gas": 200}.get(category, 0)
    H = (hue + (h % 70) - 35 + 360) % 360
    S, L = {"semiconductor": (32, 62), "dielectric": (55, 72), "conductor": (18, 64), "gas": (60, 86)}.get(category, (40, 65))

    def f(n):
        k = (n + H / 30) % 12
        a = (S / 100) * min(L / 100, 1 - L / 100)
        v = L / 100 - a * max(-1, min(k - 3, 9 - k, 1))
        return f"{int(math.floor(255 * v + 0.5)):02x}"
    return f"#{f(0)}{f(8)}{f(4)}"


def pretty_formula(f):
    sub = "₀₁₂₃₄₅₆₇₈₉"
    return re.sub(r"([A-Za-z)])(\d+(?:\.\d+)?)",
                  lambda m: m.group(1) + re.sub(r"\d", lambda d: sub[int(d.group(0))], m.group(2)), str(f))


def _number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, str) and _NUM_RE.match(v.strip().lstrip("+")):
        return float(v.strip())
    return None


def material_from_record(rec, units=None, source=""):
    """One material from a flat record; returns (material, None) or (None, reason)."""
    units = units or {}
    fields, props, extra = {}, {}, {}
    for raw_key, raw in rec.items():
        if raw is None or raw == "":
            continue
        key, label, unit = split_header(raw_key)
        if key in _FIELD_OF:
            fields[_FIELD_OF[key]] = str(raw).strip()
            continue
        value, u = raw, unit or units.get(key) or units.get(label) or ""
        if isinstance(value, dict) and "value" in value:
            u = value.get("unit") or u
            value = value["value"]
        elif isinstance(value, (tuple, list)) and len(value) == 2:
            value, u = value[0], value[1] or u
        num = _number(value)
        if key in _PROP_OF:
            if num is None:
                return None, f"{label} is not a number ({raw!r})"
            props[_PROP_OF[key]] = num
        elif num is not None:
            extra[key] = {"label": label, "value": num, "unit": str(u)}
    mid = fields.get("id") or fields.get("formula") or ""
    if not mid:
        return None, 'no id (add an "id" column / field)'
    if not _ID_RE.match(mid):
        return None, f'id "{mid}" may only use letters, digits and _ . + - ( )'
    category = None
    if fields.get("category"):
        category = _CAT_OF.get(fields["category"].lower().strip())
        if category is None:
            return None, f'unknown category "{fields["category"]}" (use {", ".join(CATEGORIES)})'
    if category is None:
        category = ("conductor" if "wf" in props or "rho" in props
                    else "semiconductor" if "mun" in props or "mup" in props else "dielectric")
    color = fields.get("color", "")
    if _HEX_RE.match(color):
        h = color[1:]
        color = "#" + ("".join(c * 2 for c in h) if len(h) == 3 else h).lower()
    else:
        color = _auto_color(mid, category)
    return {"id": mid, "name": fields.get("name") or mid, "formula": pretty_formula(fields.get("formula") or mid),
            "category": category, "color": color, "props": props, "extra": extra,
            "about": fields.get("about", ""), "source": source}, None


def parse_material_db(text, filename="materials"):
    """Read a JSON or CSV material database. Returns (materials, warnings)."""
    source = re.split(r"[\\/]", filename)[-1]
    found, notes = {}, []

    def add(rec, where, units):
        mat, err = material_from_record(rec, units, source)
        if err:
            notes.append(f"{where}: {err}")
            return
        if mat["id"] in found:
            notes.append(f'{where}: id "{mat["id"]}" appears twice; the later one is used')
        found[mat["id"]] = mat

    body = text.lstrip("\ufeff").strip()
    if filename.lower().endswith(".json") or body[:1] in "[{":
        try:
            data = json.loads(body)
        except json.JSONDecodeError as e:
            raise ValueError(f"{source} is not valid JSON: {e}") from None
        items = data if isinstance(data, list) else data.get("materials") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise ValueError(f'{source}: expected a list of materials, or {{"materials": [...]}}')
        top_units = data.get("units", {}) if isinstance(data, dict) else {}
        for i, m in enumerate(items, 1):
            if not isinstance(m, dict):
                notes.append(f"entry {i}: not an object")
                continue
            m = dict(m)
            nested = {**(m.pop("props", None) or {}), **(m.pop("properties", None) or {})}
            units = {**top_units, **(m.pop("units", None) or {})}
            add({**m, **nested}, f"entry {i}" + (f" ({m['id']})" if m.get("id") else ""), units)
    else:
        lines = [ln for ln in body.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
        if len(lines) < 2:
            raise ValueError(f"{source}: needs a header row and at least one material row")
        dialect = max([",", ";", "\t"], key=lambda s: lines[0].count(s))
        rows = list(csv.reader(io.StringIO("\n".join(lines)), delimiter=dialect))
        header = [h.strip() for h in rows[0]]
        for i, r in enumerate(rows[1:], 2):
            rec = {col: (r[j].strip() if j < len(r) else "") for j, col in enumerate(header) if col}
            first = rec.get(header[0], "")
            add(rec, f"row {i}" + (f" ({first})" if first else ""), {})
    if not found and not notes:
        notes.append("no materials found")
    return list(found.values()), notes


def register(materials, quiet=False):
    """Add custom materials (dicts as produced by parse_material_db). Returns their ids."""
    ids = []
    for m in materials:
        if m["id"] in MATERIALS:
            if not quiet:
                warnings.warn(f'{m["id"]}: same id as a built-in material; skipped', stacklevel=3)
            continue
        CUSTOM[m["id"]] = {**m, "props": dict(m.get("props") or {}), "extra": dict(m.get("extra") or {})}
        ids.append(m["id"])
    return ids


def load_materials(path):
    """Load a JSON or CSV material database into the library; returns the ids added."""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    mats, notes = parse_material_db(text, path)
    for n in notes:
        warnings.warn(f"{path}: {n}", stacklevel=2)
    return register(mats)


def define_material(id, name=None, category=None, color=None, formula=None, about="", **properties):
    """Add one material. Properties by name (epsr=, Eg=, chi=, mun=, mup=, wf=, rho=, k= or their
    long names, e.g. bandgap=); other descriptors are kept too, optionally as (value, "unit")."""
    rec = {"id": id, "name": name, "category": category, "color": color, "formula": formula, "about": about}
    rec.update(properties)
    mat, err = material_from_record({k: v for k, v in rec.items() if v is not None}, source="script")
    if err:
        raise ValueError(err)
    register([mat])
    return mat["id"]


def all_materials():
    """Every material id -> (name, category): built-in and loaded."""
    return {**MATERIALS, **{k: (m["name"], m["category"]) for k, m in CUSTOM.items()}}
