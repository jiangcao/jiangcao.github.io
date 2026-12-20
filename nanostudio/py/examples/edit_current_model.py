# Change the model that is open in the app (app only: ns.current()).
import nanostudio as ns

m = ns.current()
print(f"Editing {m.name!r} with {len(m)} parts")

# Make every gate taller-looking: thicker metal on wrap / sleeve gates
for part in m:
    if part.name.startswith("Gate") and "oxide" not in part.name and part.type in ("wrap", "sleeve"):
        part.thickness = part.thickness + 1
        print(f"  {part.name}: side thickness -> {part.thickness} nm")

ns.show(m)
