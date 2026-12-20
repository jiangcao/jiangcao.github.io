"""nanostudio: build nanoscale transistor models with Python.

The same scripts run in the NanoStudio app (Python panel) and locally::

    import nanostudio as ns

    m = ns.Model.from_template("sheet", sheets=4, corner_radius=2)
    m["Gate 1"].material = "W"
    m.add_block("Cap", center=(0, 0, 70), size=(20, 37, 4), material="SiO2")
    m.mesh.preset = "finer"
    print(m.mesh.build())   # mesh statistics in the app; locally meshing is done in the app
    ns.show(m)              # display in the app when the script ends

Save and load: ``m.save("device.nano.json")``, ``ns.load("device.nano.json")``,
``m.save_script("device.py")``.
"""
from .materials import MATERIALS, all_materials, define_material, load_materials
from .model import (
    Mesh, Model, Part, SIZE_PRESETS, current, in_app, intrinsic, load, n_type, p_type, show,
    validate_params, _app_result, _reset_app_state,
)
from .templates import TEMPLATES

__version__ = "0.1.0"
__all__ = [
    "MATERIALS", "all_materials", "define_material", "load_materials", "Mesh", "Model", "Part", "SIZE_PRESETS", "TEMPLATES", "current", "in_app",
    "intrinsic", "load", "n_type", "p_type", "show", "validate_params",
]
