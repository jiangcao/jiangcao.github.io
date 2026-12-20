# A FinFET built part by part (no template). All lengths in nm.
# x: source -> drain, y: width, z: vertical.
import nanostudio as ns

Lg = 18        # gate length
W_fin = 7      # fin width
H_fin = 22     # fin height
t_ox = 1.2     # gate oxide (HfO2) thickness
t_gate = 6     # metal gate thickness
L_sd = 25      # source / drain length

m = ns.Model("CustomFinFET")
m.add_block("Buried oxide", center=(0, 0, -7.5), size=(Lg + 2 * L_sd, 50, 15), material="SiO2")

x_sd = Lg / 2 + L_sd / 2
m.add_block("Source", center=(-x_sd, 0, H_fin / 2), size=(L_sd, W_fin, H_fin), material="Si", doping=ns.n_type(1e20))
m.add_block("Channel", center=(0, 0, H_fin / 2), size=(Lg, W_fin, H_fin), material="Si", doping=ns.p_type(1e15))
m.add_block("Drain", center=(x_sd, 0, H_fin / 2), size=(L_sd, W_fin, H_fin), material="Si", doping=ns.n_type(1e20))

# Wrap gates: inner opening = what they wrap; centre z = half their total height.
m.add_wrap("Gate oxide", center=(0, 0, (H_fin + t_ox) / 2), inner_width=W_fin, inner_height=H_fin,
           thickness=t_ox, length=Lg, material="HfO2")
m.add_wrap("Gate", center=(0, 0, (H_fin + t_ox + t_gate) / 2), inner_width=W_fin + 2 * t_ox,
           inner_height=H_fin + t_ox, thickness=t_gate, length=Lg, material="TiN")

m.mesh.preset = "fine"
print(m.summary())
ns.show(m)
