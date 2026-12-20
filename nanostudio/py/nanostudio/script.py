"""Write a model as a Python workflow script (the reverse of running one)."""
from .materials import is_semiconductor
from .model import PART_TYPES, PUBLIC_TYPE, SIZE_PRESETS, _clean
from .templates import TEMPLATES


def _num(v):
    v = _clean(v)
    return repr(v) if isinstance(v, float) else str(v)


def _vec(t):
    return "(" + ", ".join(_num(v) for v in t) + ")"


def _doping(d):
    if not d:
        return None
    if d["type"] == "i":
        return "ns.intrinsic()"
    return f"ns.{d['type']}_type({d['conc']:.3g})".replace("e+", "e")


def _part_call(p):
    q, t = p["params"], p["type"]
    names = {v: k for k, v in PART_TYPES[t]["names"].items()}
    args = [repr(p["name"]), f"center={_vec((q['cx'], q['cy'], q['cz']))}"]
    if t == "profile":
        pts = lambda loop: "[" + ", ".join(_vec(v) for v in loop) + "]"
        args.append(f"outline={pts(q['outer'])}")
        if q.get("holes"):
            args.append("holes=[" + ", ".join(pts(h) for h in q["holes"]) + "]")
        args.append(f"length={_num(q['L'])}")
        if q.get("axis", "x") != "x":
            args.append(f"axis={q['axis']!r}")
    elif t == "block":
        args.append(f"size={_vec((q['sx'], q['sy'], q['sz']))}")
        if q.get("rc"):
            args.append(f"corner_radius={_num(q['rc'])}")
            if q.get("axis", "x") != "x":
                args.append(f"axis={q['axis']!r}")
    else:
        for key in PART_TYPES[t]["keys"]:
            if t in ("wrap", "frame") and key == "tt" and q["tt"] == q["t"]:
                continue  # top thickness defaults to the side thickness
            if t == "frame" and key in ("rci", "rco") and not q.get(key):
                continue
            args.append(f"{names[key]}={_num(q[key])}")
        if q.get("axis", "x") != "x":
            args.append(f"axis={q['axis']!r}")
    args.append(f"material={p['material']!r}")
    dop = _doping(p.get("doping")) if is_semiconductor(p["material"]) else None
    if dop:
        args.append(f"doping={dop}")
    method = {"frame": "add_sleeve"}.get(t, f"add_{PUBLIC_TYPE.get(t, t)}")
    call = f"m.{method}({', '.join(args)})"
    if len(call) <= 120:
        return [call]
    return [f"m.{method}("] + [f"    {a}," for a in args] + [")"]


def _material_call(mat):
    args = [repr(mat["id"]), f"name={mat['name']!r}", f"category={mat['category']!r}", f"color={mat['color']!r}"]
    if mat.get("formula") and mat["formula"] != mat["id"]:
        args.append(f"formula={mat['formula']!r}")
    for k, v in mat.get("props", {}).items():
        args.append(f"{k}={_num(v)}")
    odd = {}
    for k, e in mat.get("extra", {}).items():
        value = f"({_num(e['value'])}, {e['unit']!r})" if e.get("unit") else _num(e["value"])
        if k.isidentifier() and k not in ("id", "name", "category", "color", "formula", "about"):
            args.append(f"{k}={value}")
        else:
            odd[k] = value
    if odd:
        args.append("**{" + ", ".join(f"{k!r}: {v}" for k, v in odd.items()) + "}")
    if mat.get("about"):
        args.append(f"about={mat['about']!r}")
    call = f"ns.define_material({', '.join(args)})"
    return [call] if len(call) <= 120 else ["ns.define_material("] + [f"    {a}," for a in args] + [")"]


def model_to_script(model):
    d = model.to_dict()
    lines = [
        f"# NanoStudio workflow: {d['name']}",
        "# Run it in the app (Python panel) or locally:  uv run python this_file.py",
        "# All lengths in nm. x: source -> drain, y: width, z: vertical.",
        "import nanostudio as ns",
        "",
    ]
    if d.get("template"):
        names = {o[0]: o[1] for o in TEMPLATES.get(d["template"], {}).get("options", [])}
        opts = ", ".join(f"{names.get(k, k)}={v}" for k, v in (d.get("templateOptions") or {}).items())
        lines.append(f"# Started from the {d['template']!r} template{f' ({opts})' if opts else ''}.")
    if d.get("materials"):
        lines.append("# Materials from a database (loaded where this model was made)")
        for mat in d["materials"]:
            lines += _material_call(mat)
        lines.append("")
    lines += [f"m = ns.Model({d['name']!r})", ""]
    for p in d["parts"]:
        lines += _part_call(p)
        if not p.get("visible", True):
            lines.append(f"m[{p['name']!r}].visible = False")
    ms = d["mesh"]
    lines.append("")
    lines.append("# Mesh settings")
    if ms.get("custom"):
        lines.append(f"m.mesh.custom(max_size={_num(ms['hmax'])}, curvature_factor={_num(ms['cf'])}, "
                     f"growth_rate={_num(ms['growth'])})")
    else:
        lines.append(f"m.mesh.preset = {ms['preset']!r}  # {SIZE_PRESETS.get(ms['preset'], '')}")
    if ms.get("method", "graded") != "graded":
        lines.append(f"m.mesh.method = {ms['method']!r}")
    if ms.get("relax", 8) != 8:
        lines.append(f"m.mesh.relaxation = {ms['relax']}")
    lines += ["", "ns.show(m)", ""]
    return "\n".join(lines)
