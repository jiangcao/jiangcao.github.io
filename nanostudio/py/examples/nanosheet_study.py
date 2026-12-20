# Nanosheet device: start from a template, edit it, mesh it and read the statistics.
# Runs in the NanoStudio Python panel (Run, or Ctrl/Cmd + Enter) and locally with
#   uv run python web/py/examples/nanosheet_study.py
import nanostudio as ns

m = ns.Model.from_template("sheet", sheets=3, corner_radius=2)
m.name = "NanosheetStudy"

# Thicker middle sheet, and a tungsten gate around it
m["Nanosheet 2"].size = (32, 24, 8)
m["Gate 2"].material = "W"

# Germanium channels, lightly p-doped
for part in m:
    if part.name.startswith("Nanosheet"):
        part.material = "Ge"
        part.doping = ns.p_type(1e16)

print(m.summary())

m.mesh.preset = "finer"
stats = m.mesh.build()          # inside the app; locally this warns and returns None
if stats:
    print(f"\n{stats['tetrahedra']:,} tetrahedra, minimum quality {stats['min_quality']:.2f}")

ns.show(m)                      # display this model in the app
