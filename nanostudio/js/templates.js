// Starter devices. All lengths in nanometres.
// Axes: x = transport direction (source → drain), y = width, z = vertical.

const N = (conc) => ({ type: 'n', conc });
const P = (conc) => ({ type: 'p', conc });

const block = (name, [cx, cy, cz], [sx, sy, sz], material, doping = null) =>
  ({ name, type: 'block', params: { cx, cy, cz, sx, sy, sz }, material, doping, visible: true });
const cylinder = (name, [cx, cy, cz], r, L, material, doping = null) =>
  ({ name, type: 'cylinder', params: { cx, cy, cz, r, L, axis: 'x' }, material, doping, visible: true });
const tube = (name, [cx, cy, cz], ri, ro, L, material) =>
  ({ name, type: 'tube', params: { cx, cy, cz, ri, ro, L, axis: 'x' }, material, doping: null, visible: true });
const wrap = (name, [cx, cy, cz], wi, hi, t, L, material) =>
  ({ name, type: 'wrap', params: { cx, cy, cz, wi, hi, t, L, axis: 'x' }, material, doping: null, visible: true });

export const TEMPLATES = {
  planar: {
    label: 'Planar MOSFET',
    file: 'PlanarMOSFET',
    description: 'Bulk silicon transistor with a 20 nm gate on top of the channel. The gate controls the channel from one side only.',
    build: () => [
      block('Substrate', [0, 0, -19], [80, 40, 22], 'Si', P(1e17)),
      block('Source', [-25, 0, -4], [30, 40, 8], 'Si', N(1e20)),
      block('Channel', [0, 0, -4], [20, 40, 8], 'Si', P(1e17)),
      block('Drain', [25, 0, -4], [30, 40, 8], 'Si', N(1e20)),
      block('Gate oxide', [0, 0, 0.75], [20, 40, 1.5], 'HfO2'),
      block('Gate', [0, 0, 9], [20, 40, 15], 'TiN'),
      block('Spacer (source)', [-14, 0, 8.25], [8, 40, 16.5], 'Si3N4'),
      block('Spacer (drain)', [14, 0, 8.25], [8, 40, 16.5], 'Si3N4'),
      block('Source contact', [-31, 0, 5], [14, 26, 10], 'W'),
      block('Drain contact', [31, 0, 5], [14, 26, 10], 'W'),
    ],
  },
  finfet: {
    label: 'FinFET',
    file: 'FinFET',
    description: 'A thin silicon fin on buried oxide. The gate wraps three sides of the fin, which suppresses short-channel effects.',
    build: () => [
      block('Buried oxide', [0, 0, -7.5], [80, 50, 15], 'SiO2'),
      block('Source', [-25, 0, 10], [30, 8, 20], 'Si', N(1e20)),
      block('Channel', [0, 0, 10], [20, 8, 20], 'Si', P(1e15)),
      block('Drain', [25, 0, 10], [30, 8, 20], 'Si', N(1e20)),
      wrap('Gate oxide', [0, 0, 10.75], 8, 20, 1.5, 20, 'HfO2'),
      wrap('Gate', [0, 0, 13.75], 11, 21.5, 6, 20, 'TiN'),
      wrap('Spacer (source)', [-13, 0, 13.75], 8, 20, 7.5, 6, 'Si3N4'),
      wrap('Spacer (drain)', [13, 0, 13.75], 8, 20, 7.5, 6, 'Si3N4'),
      wrap('Source contact', [-31, 0, 13], 8, 20, 6, 12, 'W'),
      wrap('Drain contact', [31, 0, 13], 8, 20, 6, 12, 'W'),
    ],
  },
  gaa: {
    label: 'Gate-all-around nanowire',
    file: 'NanowireFET',
    description: 'A 10 nm silicon nanowire completely surrounded by the gate stack, giving the strongest electrostatic control.',
    build: () => [
      block('Buried oxide', [0, 0, -18], [92, 40, 12], 'SiO2'),
      cylinder('Source', [-25, 0, 0], 5, 30, 'Si', N(1e20)),
      cylinder('Channel', [0, 0, 0], 5, 20, 'Si', P(1e15)),
      cylinder('Drain', [25, 0, 0], 5, 30, 'Si', N(1e20)),
      tube('Gate oxide', [0, 0, 0], 5, 6.5, 20, 'HfO2'),
      tube('Gate', [0, 0, 0], 6.5, 12, 20, 'TiN'),
      tube('Spacer (source)', [-13, 0, 0], 5, 12, 6, 'Si3N4'),
      tube('Spacer (drain)', [13, 0, 0], 5, 12, 6, 'Si3N4'),
      block('Source contact', [-43, 0, 0], [6, 24, 24], 'W'),
      block('Drain contact', [43, 0, 0], [6, 24, 24], 'W'),
    ],
  },
};

export function makeModel(key) {
  const t = TEMPLATES[key] || TEMPLATES.finfet;
  const parts = t.build().map((p, i) => ({ id: 'p' + (i + 1), ...p }));
  return {
    version: 1,
    name: t.file,
    template: key,
    unit: 'nm',
    parts,
    mesh: { preset: 'normal', custom: false, hmax: 4 },
    nextId: parts.length,
  };
}
