// Starter devices. All lengths in nanometres.
// Axes: x = transport direction (source → drain), y = width, z = vertical.

const N = (conc) => ({ type: 'n', conc });
const P = (conc) => ({ type: 'p', conc });

const block = (name, [cx, cy, cz], [sx, sy, sz], material, doping = null, rc = 0) =>
  ({ name, type: 'block', params: { cx, cy, cz, sx, sy, sz, rc, axis: 'x' }, material, doping, visible: true });
const cylinder = (name, [cx, cy, cz], r, L, material, doping = null) =>
  ({ name, type: 'cylinder', params: { cx, cy, cz, r, L, axis: 'x' }, material, doping, visible: true });
const tube = (name, [cx, cy, cz], ri, ro, L, material) =>
  ({ name, type: 'tube', params: { cx, cy, cz, ri, ro, L, axis: 'x' }, material, doping: null, visible: true });
const wrap = (name, [cx, cy, cz], wi, hi, t, L, material) =>
  ({ name, type: 'wrap', params: { cx, cy, cz, wi, hi, t, tt: t, L, axis: 'x' }, material, doping: null, visible: true });
const frame = (name, [cx, cy, cz], wi, hi, t, tt, L, material, rci = 0, rco = 0) =>
  ({ name, type: 'frame', params: { cx, cy, cz, wi, hi, t, tt, L, rci, rco, axis: 'x' }, material, doping: null, visible: true });
const profile = (name, [cx, cy, cz], L, outer, holes, material, doping = null) =>
  ({ name, type: 'profile', params: { cx, cy, cz, L, axis: 'x', outer, holes }, material, doping, visible: true });
/** Regular hexagon with corner radius R (corners on the y axis, flat top and bottom), to 1e-4 nm as saved. */
const hexagon = (R) => [0, 1, 2, 3, 4, 5].map((k) => [R * Math.cos((k * Math.PI) / 3), R * Math.sin((k * Math.PI) / 3)]
  .map((v) => Math.round(v * 1e4) / 1e4 + 0));

/**
 * Stacked nanosheets: each sheet has its own oxide and gate sleeve; stacked gate sleeves form one gate.
 * rc rounds the sheet corners; the oxide follows them conformally (its outer corner is always rounded
 * by its thickness, as a deposited film is) and the gate fills up to a square outline so the stacked
 * gate pieces meet without gaps.
 */
function nanosheetStack(sheets = 3, rc = 0) {
  const W = 24, ts = 6, tox = 1.5, Lg = 20, Lsp = 6; // sheet width and thickness, oxide, gate and spacer length
  const gSide = 5, gWall = 3.5;                      // gate metal beside a sheet / above and below it
  const pitch = ts + 2 * tox + 2 * gWall;            // 16 nm from sheet to sheet
  const height = sheets * pitch;
  const width = W + 2 * tox + 2 * gSide;
  const xsp = Lg / 2 + Lsp / 2;
  const xsd = Lg / 2 + Lsp;
  const r = Math.min(rc, ts / 2);
  const parts = [
    block('Buried oxide', [0, 0, -7.5], [80, 55, 15], 'SiO2'),
    block('Source', [-(xsd + 40) / 2, 0, height / 2], [40 - xsd, width, height], 'Si', N(1e20)),
    block('Drain', [(xsd + 40) / 2, 0, height / 2], [40 - xsd, width, height], 'Si', N(1e20)),
  ];
  for (let k = 1; k <= sheets; k++) {
    const z = pitch * (k - 0.5);
    parts.push(
      block(`Nanosheet ${k}`, [0, 0, z], [2 * xsd, W, ts], 'Si', P(1e15), r),
      frame(`Gate oxide ${k}`, [0, 0, z], W, ts, tox, tox, Lg, 'HfO2', r, r + tox),
      frame(`Gate ${k}`, [0, 0, z], W + 2 * tox, ts + 2 * tox, gSide, gWall, Lg, 'TiN', r + tox, 0),
      frame(`Spacer ${k} (source)`, [-xsp, 0, z], W, ts, tox + gSide, tox + gWall, Lsp, 'Si3N4', r, 0),
      frame(`Spacer ${k} (drain)`, [xsp, 0, z], W, ts, tox + gSide, tox + gWall, Lsp, 'Si3N4', r, 0));
  }
  parts.push(
    block('Source contact', [-29, 0, height + 5], [14, 27, 10], 'W'),
    block('Drain contact', [29, 0, height + 5], [14, 27, 10], 'W'));
  return parts;
}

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
  dg: {
    label: 'Double-gate FET',
    file: 'DoubleGateFET',
    description: 'A free-standing 5 nm silicon film with a gate above and a gate below it. Two gates control the channel from both sides, and the cross-section is mirror symmetric in both directions.',
    build: () => [
      block('Source', [-25, 0, 0], [30, 20, 5], 'Si', N(1e20)),
      block('Channel', [0, 0, 0], [20, 20, 5], 'Si', P(1e15)),
      block('Drain', [25, 0, 0], [30, 20, 5], 'Si', N(1e20)),
      block('Top gate oxide', [0, 0, 3.25], [20, 20, 1.5], 'HfO2'),
      block('Bottom gate oxide', [0, 0, -3.25], [20, 20, 1.5], 'HfO2'),
      block('Top gate', [0, 0, 8], [20, 20, 8], 'TiN'),
      block('Bottom gate', [0, 0, -8], [20, 20, 8], 'TiN'),
      block('Top spacer (source)', [-13, 0, 7.25], [6, 20, 9.5], 'Si3N4'),
      block('Top spacer (drain)', [13, 0, 7.25], [6, 20, 9.5], 'Si3N4'),
      block('Bottom spacer (source)', [-13, 0, -7.25], [6, 20, 9.5], 'Si3N4'),
      block('Bottom spacer (drain)', [13, 0, -7.25], [6, 20, 9.5], 'Si3N4'),
      block('Source contact', [-43, 0, 0], [6, 20, 9], 'W'),
      block('Drain contact', [43, 0, 0], [6, 20, 9], 'W'),
    ],
  },
  hex: {
    label: 'Hexagonal nanowire',
    file: 'HexNanowireFET',
    description: 'A GaAs nanowire with the hexagonal cross-section of wires grown bottom-up, inside a hexagonal oxide and gate. Its cut looks the same after turning by 60°, so the solver splits it into angular-momentum blocks.',
    build: () => {
      const Rc = 6, tox = 1.5, tg = 4;                 // core corner radius, oxide and gate thickness
      const c30 = Math.cos(Math.PI / 6);
      const Ro = Rc + tox / c30, Rg = Ro + tg / c30;     // even walls: corner radius grows by t / cos 30°
      return [
        profile('Source', [-25, 0, 0], 30, hexagon(Rc), [], 'GaAs', N(5e19)),
        profile('Channel', [0, 0, 0], 20, hexagon(Rc), [], 'GaAs', P(1e15)),
        profile('Drain', [25, 0, 0], 30, hexagon(Rc), [], 'GaAs', N(5e19)),
        profile('Gate oxide', [0, 0, 0], 20, hexagon(Ro), [hexagon(Rc)], 'Al2O3'),
        profile('Gate', [0, 0, 0], 20, hexagon(Rg), [hexagon(Ro)], 'TiN'),
        profile('Spacer (source)', [-13, 0, 0], 6, hexagon(Rg), [hexagon(Rc)], 'Si3N4'),
        profile('Spacer (drain)', [13, 0, 0], 6, hexagon(Rg), [hexagon(Rc)], 'Si3N4'),
        block('Source contact', [-43, 0, 0], [6, 2 * Rg, 2 * Rg], 'W'),
        block('Drain contact', [43, 0, 0], [6, 2 * Rg, 2 * Rg], 'W'),
      ];
    },
  },
  sheet: {
    label: 'Nanosheet FET',
    file: 'NanosheetFET',
    description: 'Stacked silicon nanosheets, each 24 nm wide and 6 nm thick with rounded corners, fully surrounded by gate oxide and gate. Wide sheets carry more current than nanowires; more sheets add drive current in the same footprint.',
    options: [
      { key: 'sheets', label: 'Number of sheets', min: 1, max: 6, default: 3 },
      { key: 'rc', label: 'Sheet corner radius (nm)', min: 0, max: 3, default: 2 },
    ],
    build: (o) => nanosheetStack(o.sheets, o.rc),
  },
};

/** Template options as whole numbers inside their allowed range; missing ones get the default. */
export function templateOptions(key, given = {}) {
  const out = {};
  for (const o of TEMPLATES[key]?.options || []) {
    const v = Math.round(Number(given?.[o.key]));
    out[o.key] = Number.isFinite(v) ? Math.min(o.max, Math.max(o.min, v)) : o.default;
  }
  return out;
}

export function makeModel(key, given) {
  if (!TEMPLATES[key]) key = 'finfet';
  const t = TEMPLATES[key];
  const options = templateOptions(key, given);
  const parts = t.build(options).map((p, i) => ({ id: 'p' + (i + 1), ...p }));
  return {
    version: 1,
    name: t.file,
    template: key,
    templateOptions: options,
    unit: 'nm',
    parts,
    mesh: { preset: 'normal', custom: false, hmax: 4, cf: 0.4, growth: 1.5, relax: 8, method: 'graded' },
    nextId: parts.length,
  };
}
