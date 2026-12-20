# Compare designs: how does the sheet corner radius change the mesh?
# Builds one model per radius, meshes it (inside the app) and prints a table.
import nanostudio as ns

rows = []
for rc in [0, 1, 2, 3]:
    m = ns.Model.from_template("sheet", sheets=2, corner_radius=rc)
    m.name = f"Sheet_rc{rc}"
    m.mesh.preset = "fine"
    stats = m.mesh.build()
    if stats is None:            # running locally: no mesher here
        print(f"corner radius {rc} nm: built ({len(m)} parts); mesh it in the app")
        continue
    rows.append((rc, stats["tetrahedra"], stats["min_quality"], stats["mean_quality"]))

if rows:
    print("radius  tetrahedra  min q  mean q")
    for rc, n, qmin, qavg in rows:
        print(f"{rc:>4} nm  {n:>10,}  {qmin:5.2f}  {qavg:6.2f}")

ns.show(m)   # show the last design
