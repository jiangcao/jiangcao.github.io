"""Starter devices, identical to the NanoStudio app's templates (web/js/templates.js).

All lengths in nanometres. Axes: x = transport direction (source -> drain),
y = width, z = vertical.
"""
import math


def _n(conc):
    return {"type": "n", "conc": conc}


def _p(conc):
    return {"type": "p", "conc": conc}


def _part(name, type_, params, material, doping=None):
    return {"name": name, "type": type_, "params": params, "material": material,
            "doping": doping, "visible": True}


def _block(name, c, s, material, doping=None, rc=0):
    cx, cy, cz = c
    sx, sy, sz = s
    return _part(name, "block", {"cx": cx, "cy": cy, "cz": cz, "sx": sx, "sy": sy, "sz": sz,
                                 "rc": rc, "axis": "x"}, material, doping)


def _cylinder(name, c, r, L, material, doping=None):
    cx, cy, cz = c
    return _part(name, "cylinder", {"cx": cx, "cy": cy, "cz": cz, "r": r, "L": L, "axis": "x"},
                 material, doping)


def _tube(name, c, ri, ro, L, material):
    cx, cy, cz = c
    return _part(name, "tube", {"cx": cx, "cy": cy, "cz": cz, "ri": ri, "ro": ro, "L": L,
                                "axis": "x"}, material)


def _wrap(name, c, wi, hi, t, L, material):
    cx, cy, cz = c
    return _part(name, "wrap", {"cx": cx, "cy": cy, "cz": cz, "wi": wi, "hi": hi, "t": t,
                                "tt": t, "L": L, "axis": "x"}, material)


def _frame(name, c, wi, hi, t, tt, L, material, rci=0, rco=0):
    cx, cy, cz = c
    return _part(name, "frame", {"cx": cx, "cy": cy, "cz": cz, "wi": wi, "hi": hi, "t": t,
                                 "tt": tt, "L": L, "rci": rci, "rco": rco, "axis": "x"}, material)


def _profile(name, c, L, outer, holes, material, doping=None):
    cx, cy, cz = c
    return _part(name, "profile", {"cx": cx, "cy": cy, "cz": cz, "L": L, "axis": "x",
                                   "outer": outer, "holes": holes}, material, doping)


def _hexagon(R):
    """Regular hexagon with corner radius R (corners on the y axis, flat top and bottom), to 1e-4 nm
    as saved."""
    return [[round(R * math.cos(k * math.pi / 3), 4) + 0.0, round(R * math.sin(k * math.pi / 3), 4) + 0.0]
            for k in range(6)]


def _planar(_):
    return [
        _block("Substrate", (0, 0, -19), (80, 40, 22), "Si", _p(1e17)),
        _block("Source", (-25, 0, -4), (30, 40, 8), "Si", _n(1e20)),
        _block("Channel", (0, 0, -4), (20, 40, 8), "Si", _p(1e17)),
        _block("Drain", (25, 0, -4), (30, 40, 8), "Si", _n(1e20)),
        _block("Gate oxide", (0, 0, 0.75), (20, 40, 1.5), "HfO2"),
        _block("Gate", (0, 0, 9), (20, 40, 15), "TiN"),
        _block("Spacer (source)", (-14, 0, 8.25), (8, 40, 16.5), "Si3N4"),
        _block("Spacer (drain)", (14, 0, 8.25), (8, 40, 16.5), "Si3N4"),
        _block("Source contact", (-31, 0, 5), (14, 26, 10), "W"),
        _block("Drain contact", (31, 0, 5), (14, 26, 10), "W"),
    ]


def _finfet(_):
    return [
        _block("Buried oxide", (0, 0, -7.5), (80, 50, 15), "SiO2"),
        _block("Source", (-25, 0, 10), (30, 8, 20), "Si", _n(1e20)),
        _block("Channel", (0, 0, 10), (20, 8, 20), "Si", _p(1e15)),
        _block("Drain", (25, 0, 10), (30, 8, 20), "Si", _n(1e20)),
        _wrap("Gate oxide", (0, 0, 10.75), 8, 20, 1.5, 20, "HfO2"),
        _wrap("Gate", (0, 0, 13.75), 11, 21.5, 6, 20, "TiN"),
        _wrap("Spacer (source)", (-13, 0, 13.75), 8, 20, 7.5, 6, "Si3N4"),
        _wrap("Spacer (drain)", (13, 0, 13.75), 8, 20, 7.5, 6, "Si3N4"),
        _wrap("Source contact", (-31, 0, 13), 8, 20, 6, 12, "W"),
        _wrap("Drain contact", (31, 0, 13), 8, 20, 6, 12, "W"),
    ]


def _gaa(_):
    return [
        _block("Buried oxide", (0, 0, -18), (92, 40, 12), "SiO2"),
        _cylinder("Source", (-25, 0, 0), 5, 30, "Si", _n(1e20)),
        _cylinder("Channel", (0, 0, 0), 5, 20, "Si", _p(1e15)),
        _cylinder("Drain", (25, 0, 0), 5, 30, "Si", _n(1e20)),
        _tube("Gate oxide", (0, 0, 0), 5, 6.5, 20, "HfO2"),
        _tube("Gate", (0, 0, 0), 6.5, 12, 20, "TiN"),
        _tube("Spacer (source)", (-13, 0, 0), 5, 12, 6, "Si3N4"),
        _tube("Spacer (drain)", (13, 0, 0), 5, 12, 6, "Si3N4"),
        _block("Source contact", (-43, 0, 0), (6, 24, 24), "W"),
        _block("Drain contact", (43, 0, 0), (6, 24, 24), "W"),
    ]


def _dg(_):
    return [
        _block("Source", (-25, 0, 0), (30, 20, 5), "Si", _n(1e20)),
        _block("Channel", (0, 0, 0), (20, 20, 5), "Si", _p(1e15)),
        _block("Drain", (25, 0, 0), (30, 20, 5), "Si", _n(1e20)),
        _block("Top gate oxide", (0, 0, 3.25), (20, 20, 1.5), "HfO2"),
        _block("Bottom gate oxide", (0, 0, -3.25), (20, 20, 1.5), "HfO2"),
        _block("Top gate", (0, 0, 8), (20, 20, 8), "TiN"),
        _block("Bottom gate", (0, 0, -8), (20, 20, 8), "TiN"),
        _block("Top spacer (source)", (-13, 0, 7.25), (6, 20, 9.5), "Si3N4"),
        _block("Top spacer (drain)", (13, 0, 7.25), (6, 20, 9.5), "Si3N4"),
        _block("Bottom spacer (source)", (-13, 0, -7.25), (6, 20, 9.5), "Si3N4"),
        _block("Bottom spacer (drain)", (13, 0, -7.25), (6, 20, 9.5), "Si3N4"),
        _block("Source contact", (-43, 0, 0), (6, 20, 9), "W"),
        _block("Drain contact", (43, 0, 0), (6, 20, 9), "W"),
    ]


def _hex(_):
    Rc, tox, tg = 6, 1.5, 4                   # core corner radius, oxide and gate thickness
    c30 = math.cos(math.pi / 6)
    Ro, Rg = Rc + tox / c30, Rc + (tox + tg) / c30   # even walls: corner radius grows by t / cos 30
    return [
        _profile("Source", (-25, 0, 0), 30, _hexagon(Rc), [], "GaAs", _n(5e19)),
        _profile("Channel", (0, 0, 0), 20, _hexagon(Rc), [], "GaAs", _p(1e15)),
        _profile("Drain", (25, 0, 0), 30, _hexagon(Rc), [], "GaAs", _n(5e19)),
        _profile("Gate oxide", (0, 0, 0), 20, _hexagon(Ro), [_hexagon(Rc)], "Al2O3"),
        _profile("Gate", (0, 0, 0), 20, _hexagon(Rg), [_hexagon(Ro)], "TiN"),
        _profile("Spacer (source)", (-13, 0, 0), 6, _hexagon(Rg), [_hexagon(Rc)], "Si3N4"),
        _profile("Spacer (drain)", (13, 0, 0), 6, _hexagon(Rg), [_hexagon(Rc)], "Si3N4"),
        _block("Source contact", (-43, 0, 0), (6, 2 * Rg, 2 * Rg), "W"),
        _block("Drain contact", (43, 0, 0), (6, 2 * Rg, 2 * Rg), "W"),
    ]


def _sheet(o):
    """Stacked nanosheets, each wrapped in its own oxide, gate and spacer sleeves."""
    sheets, rc = o["sheets"], o["rc"]
    W, ts, tox, Lg, Lsp = 24, 6, 1.5, 20, 6  # sheet width and thickness, oxide, gate and spacer length
    g_side, g_wall = 5, 3.5                   # gate metal beside a sheet / above and below it
    pitch = ts + 2 * tox + 2 * g_wall         # 16 nm from sheet to sheet
    height = sheets * pitch
    width = W + 2 * tox + 2 * g_side
    xsp = Lg / 2 + Lsp / 2
    xsd = Lg / 2 + Lsp
    r = min(rc, ts / 2)
    parts = [
        _block("Buried oxide", (0, 0, -7.5), (80, 55, 15), "SiO2"),
        _block("Source", (-(xsd + 40) / 2, 0, height / 2), (40 - xsd, width, height), "Si", _n(1e20)),
        _block("Drain", ((xsd + 40) / 2, 0, height / 2), (40 - xsd, width, height), "Si", _n(1e20)),
    ]
    for k in range(1, sheets + 1):
        z = pitch * (k - 0.5)
        parts += [
            _block(f"Nanosheet {k}", (0, 0, z), (2 * xsd, W, ts), "Si", _p(1e15), r),
            _frame(f"Gate oxide {k}", (0, 0, z), W, ts, tox, tox, Lg, "HfO2", r, r + tox),
            _frame(f"Gate {k}", (0, 0, z), W + 2 * tox, ts + 2 * tox, g_side, g_wall, Lg, "TiN", r + tox, 0),
            _frame(f"Spacer {k} (source)", (-xsp, 0, z), W, ts, tox + g_side, tox + g_wall, Lsp, "Si3N4", r, 0),
            _frame(f"Spacer {k} (drain)", (xsp, 0, z), W, ts, tox + g_side, tox + g_wall, Lsp, "Si3N4", r, 0),
        ]
    parts += [
        _block("Source contact", (-29, 0, height + 5), (14, 27, 10), "W"),
        _block("Drain contact", (29, 0, height + 5), (14, 27, 10), "W"),
    ]
    return parts


TEMPLATES = {
    "planar": {"label": "Planar MOSFET", "file": "PlanarMOSFET", "options": [], "build": _planar},
    "finfet": {"label": "FinFET", "file": "FinFET", "options": [], "build": _finfet},
    "gaa": {"label": "Gate-all-around nanowire", "file": "NanowireFET", "options": [], "build": _gaa},
    "dg": {"label": "Double-gate FET", "file": "DoubleGateFET", "options": [], "build": _dg},
    "hex": {"label": "Hexagonal nanowire", "file": "HexNanowireFET", "options": [], "build": _hex},
    "sheet": {
        "label": "Nanosheet FET", "file": "NanosheetFET",
        # (key in the model file, keyword in Python, min, max, default)
        "options": [("sheets", "sheets", 1, 6, 3), ("rc", "corner_radius", 0, 3, 2)],
        "build": _sheet,
    },
}

# Friendly names accepted by Model.from_template
TEMPLATE_ALIASES = {
    "planar": "planar", "mosfet": "planar", "planar_mosfet": "planar",
    "finfet": "finfet",
    "gaa": "gaa", "nanowire": "gaa", "nanowire_gaa": "gaa",
    "dg": "dg", "double_gate": "dg", "doublegate": "dg",
    "hex": "hex", "hexagonal": "hex", "hex_nanowire": "hex", "hexagonal_nanowire": "hex",
    "sheet": "sheet", "nanosheet": "sheet", "nanosheet_gaa": "sheet",
}


def template_options(key, given):
    """Whole-number options inside their range; missing ones take the default."""
    out = {}
    for model_key, py_key, lo, hi, default in TEMPLATES[key]["options"]:
        value = given.get(py_key, given.get(model_key, default))
        out[model_key] = min(hi, max(lo, int(round(float(value)))))
    unknown = set(given) - {o[0] for o in TEMPLATES[key]["options"]} - {o[1] for o in TEMPLATES[key]["options"]}
    if unknown:
        allowed = [o[1] for o in TEMPLATES[key]["options"]] or ["(none)"]
        raise TypeError(f"Unknown option(s) {sorted(unknown)} for template {key!r}; allowed: {', '.join(allowed)}")
    return out
