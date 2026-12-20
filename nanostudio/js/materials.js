// Material library. Values are typical room-temperature textbook numbers,
// good enough for teaching; they are not a substitute for a process-calibrated database.

export const CATEGORY_LABEL = {
  semiconductor: 'Semiconductors',
  dielectric: 'Dielectrics',
  conductor: 'Conductors',
  gas: 'Other',
};

export const PROPS = [
  { key: 'epsr', label: 'Relative permittivity', sym: 'ε<sub>r</sub>', unit: '1' },
  { key: 'Eg', label: 'Band gap', sym: 'E<sub>g</sub>', unit: 'eV' },
  { key: 'chi', label: 'Electron affinity', sym: 'χ', unit: 'eV' },
  { key: 'mun', label: 'Electron mobility', sym: 'μ<sub>n</sub>', unit: 'cm²/(V·s)' },
  { key: 'mup', label: 'Hole mobility', sym: 'μ<sub>p</sub>', unit: 'cm²/(V·s)' },
  { key: 'wf', label: 'Work function', sym: 'Φ<sub>m</sub>', unit: 'eV' },
  { key: 'rho', label: 'Resistivity', sym: 'ρ', unit: 'Ω·m' },
  { key: 'k', label: 'Thermal conductivity', sym: 'κ', unit: 'W/(m·K)' },
];

export const MATERIALS = [
  {
    id: 'Si', name: 'Silicon', formula: 'Si', category: 'semiconductor', color: '#7f99c9',
    props: { epsr: 11.7, Eg: 1.12, chi: 4.05, mun: 1400, mup: 450, k: 148 },
    about: 'The workhorse semiconductor. Doped n⁺ it forms the source and drain; lightly doped or undoped it forms the channel whose conductivity the gate controls.',
  },
  {
    id: 'Ge', name: 'Germanium', formula: 'Ge', category: 'semiconductor', color: '#7fae9f',
    props: { epsr: 16.0, Eg: 0.66, chi: 4.0, mun: 3900, mup: 1900, k: 60 },
    about: 'Higher carrier mobility than silicon, especially for holes, which makes it attractive for p-channel devices. The small band gap increases leakage.',
  },
  {
    id: 'GaAs', name: 'Gallium arsenide', formula: 'GaAs', category: 'semiconductor', color: '#93ab6c',
    props: { epsr: 12.9, Eg: 1.42, chi: 4.07, mun: 8500, mup: 400, k: 55 },
    about: 'Direct-gap III–V semiconductor with very high electron mobility, used in high-frequency transistors.',
  },
  {
    id: 'InGaAs', name: 'Indium gallium arsenide', formula: 'In₀.₅₃Ga₀.₄₇As', category: 'semiconductor', color: '#a58fc9',
    props: { epsr: 13.9, Eg: 0.74, chi: 4.5, mun: 12000, mup: 300, k: 5 },
    about: 'III–V alloy with one of the highest electron mobilities; a candidate channel material for low-voltage n-FETs.',
  },
  {
    id: 'MoS2', name: 'Molybdenum disulfide', formula: 'MoS₂', category: 'semiconductor', color: '#5d7499',
    props: { epsr: 7.0, Eg: 1.8, chi: 4.2, mun: 200, mup: 50, k: 35 },
    about: 'A two-dimensional semiconductor. An atomically thin channel gives the gate excellent electrostatic control at very short gate lengths.',
  },
  {
    id: 'SiO2', name: 'Silicon dioxide', formula: 'SiO₂', category: 'dielectric', color: '#e7dcb8',
    props: { epsr: 3.9, Eg: 9.0, chi: 0.95, k: 1.4 },
    about: 'The classic gate insulator and isolation oxide. Below about 1.2 nm it leaks by direct tunnelling, which motivated high-κ dielectrics.',
  },
  {
    id: 'HfO2', name: 'Hafnium oxide', formula: 'HfO₂', category: 'dielectric', color: '#e9a23b',
    props: { epsr: 25, Eg: 5.8, chi: 2.0, k: 1.1 },
    about: 'High-κ gate dielectric used since the 45 nm node. A physically thicker film gives the same gate capacitance as much thinner SiO₂, cutting tunnelling leakage.',
  },
  {
    id: 'Al2O3', name: 'Aluminum oxide', formula: 'Al₂O₃', category: 'dielectric', color: '#d6cfc4',
    props: { epsr: 9.0, Eg: 8.8, chi: 1.0, k: 30 },
    about: 'Moderate-κ, wide-gap dielectric commonly grown by atomic layer deposition, often on III–V and 2-D channels.',
  },
  {
    id: 'Si3N4', name: 'Silicon nitride', formula: 'Si₃N₄', category: 'dielectric', color: '#5fb5a6',
    props: { epsr: 7.5, Eg: 5.1, chi: 2.1, k: 20 },
    about: 'Used for the sidewall spacers that separate the gate from the source and drain contacts.',
  },
  {
    id: 'TiN', name: 'Titanium nitride', formula: 'TiN', category: 'conductor', color: '#d8a92b',
    props: { wf: 4.6, rho: 2.5e-7, k: 29 },
    about: 'Mid-gap metal gate. Its work function sets the threshold voltage without the depletion effects of polysilicon gates.',
  },
  {
    id: 'W', name: 'Tungsten', formula: 'W', category: 'conductor', color: '#9b9fa6',
    props: { wf: 4.55, rho: 5.6e-8, k: 173 },
    about: 'Refractory metal used for contact plugs and gate fill.',
  },
  {
    id: 'PolySi', name: 'Polysilicon (n⁺)', formula: 'poly-Si', category: 'conductor', color: '#bb9158',
    props: { epsr: 11.7, wf: 4.05, rho: 1e-5, k: 30 },
    about: 'Heavily doped polycrystalline silicon, the traditional gate electrode before metal gates.',
  },
  {
    id: 'Cu', name: 'Copper', formula: 'Cu', category: 'conductor', color: '#cc7b4b',
    props: { wf: 4.65, rho: 1.68e-8, k: 401 },
    about: 'Low-resistance interconnect metal.',
  },
  {
    id: 'Al', name: 'Aluminum', formula: 'Al', category: 'conductor', color: '#c3cbd4',
    props: { wf: 4.28, rho: 2.65e-8, k: 237 },
    about: 'Classic contact and interconnect metal with a low work function.',
  },
  {
    id: 'Air', name: 'Air', formula: 'Air', category: 'gas', color: '#cfe6fb',
    props: { epsr: 1.0, k: 0.026 },
    about: 'Vacuum-like low-κ region, for example an air-gap spacer that lowers parasitic capacitance.',
  },
];

export const MATERIAL_MAP = Object.fromEntries(MATERIALS.map((m) => [m.id, m]));

export const isSemiconductor = (id) => MATERIAL_MAP[id]?.category === 'semiconductor';

// ---------------------------------------------------------------- custom materials
// Materials loaded from database files join MATERIALS / MATERIAL_MAP (both updated in place,
// so every module sees them). They are kept in this browser, and a model that uses them
// carries their definitions in its file (see Store.exportModel).

export const BUILTIN_IDS = new Set(MATERIALS.map((m) => m.id));
const LS_KEY = 'nanostudio.materials.v1';
const PROP_KEYS = new Set(PROPS.map((p) => p.key));
const listeners = new Set();

/** Call fn() whenever the library changes. */
export const onMaterialsChange = (fn) => listeners.add(fn);
const changed = () => listeners.forEach((fn) => fn());

/** A stored custom material checked field by field; null if it cannot be used. */
export function sanitizeMaterial(m) {
  if (!m || typeof m !== 'object') return null;
  const id = String(m.id || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.+\-()]{0,39}$/.test(id)) return null;
  const category = ['semiconductor', 'dielectric', 'conductor', 'gas'].includes(m.category) ? m.category : 'dielectric';
  const props = {};
  for (const [k, v] of Object.entries(m.props || {})) if (PROP_KEYS.has(k) && Number.isFinite(+v)) props[k] = +v;
  const extra = {};
  for (const [k, e] of Object.entries(m.extra || {})) {
    if (e && Number.isFinite(+e.value)) extra[k] = { label: String(e.label || k), value: +e.value, unit: String(e.unit || '') };
  }
  return {
    id, name: String(m.name || id).slice(0, 80), formula: String(m.formula || id).slice(0, 40), category,
    color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#9aa4b2',
    props, extra, about: String(m.about || '').slice(0, 600), source: String(m.source || 'database'), custom: true,
  };
}

/**
 * Add custom materials to the library (same id as an earlier custom material: replaced).
 * Ids of built-in materials are refused. Returns { added, updated, skipped: [{id, reason}] }.
 */
export function registerMaterials(list, { persist = true } = {}) {
  const out = { added: [], updated: [], skipped: [] };
  for (const raw of list) {
    const m = sanitizeMaterial(raw);
    if (!m) { out.skipped.push({ id: raw?.id || '?', reason: 'invalid entry' }); continue; }
    if (BUILTIN_IDS.has(m.id)) { out.skipped.push({ id: m.id, reason: 'same id as a built-in material' }); continue; }
    const i = MATERIALS.findIndex((x) => x.id === m.id);
    if (i >= 0) {
      MATERIALS[i] = m;
      out.updated.push(m.id);
    } else {
      MATERIALS.push(m);
      out.added.push(m.id);
    }
    MATERIAL_MAP[m.id] = m;
  }
  if (out.added.length || out.updated.length) {
    if (persist) saveLibrary();
    changed();
  }
  return out;
}

/** Remove custom materials by id. */
export function removeMaterials(ids) {
  let n = 0;
  for (const id of ids) {
    const i = MATERIALS.findIndex((m) => m.id === id && m.custom);
    if (i < 0) continue;
    MATERIALS.splice(i, 1);
    delete MATERIAL_MAP[id];
    n++;
  }
  if (n) { saveLibrary(); changed(); }
  return n;
}

export const customMaterials = () => MATERIALS.filter((m) => m.custom);

/** Custom materials grouped by the file they came from: [{ source, materials }]. */
export function materialSources() {
  const groups = new Map();
  for (const m of customMaterials()) {
    if (!groups.has(m.source)) groups.set(m.source, []);
    groups.get(m.source).push(m);
  }
  return [...groups].map(([source, materials]) => ({ source, materials }));
}

function saveLibrary() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(customMaterials())); } catch { /* storage full or unavailable */ }
}

/** Restore the custom materials saved in this browser. */
export function loadLibrary() {
  try {
    const list = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    if (Array.isArray(list)) registerMaterials(list, { persist: false });
  } catch { /* ignore a damaged entry */ }
}
