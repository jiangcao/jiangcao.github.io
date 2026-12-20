// Material databases: read material descriptors from JSON or CSV files.
//
// JSON: { "materials": [ { "id": "InAs", "name": "Indium arsenide", "category": "semiconductor",
//         "color": "#c48a5a", "epsr": 15.15, "Eg": 0.354, ... }, ... ] }   (a bare array also works)
//   Properties may also sit in "props" / "properties". A value can be a number or
//   { "value": 0.023, "unit": "m0" }; "units": { "m_eff": "m0" } gives units for a material
//   (or, at the top level, for the whole file).
// CSV:  one row per material, one column per field; units may follow a column name in
//   brackets, e.g. "m_eff [m0]" or "Eg (eV)". Comma, semicolon and tab separators work.
//
// Known properties (any of the listed spellings): see PROPERTY_ALIASES. Other numeric
// columns are kept as extra descriptors and shown with the material.
// The Python package (web/py/nanostudio/materials.py) reads the same files the same way.

export const CATEGORIES = ['semiconductor', 'dielectric', 'conductor', 'gas'];

const CATEGORY_ALIASES = {
  semiconductor: ['semiconductor', 'semi', 'sc', 'semiconductors'],
  dielectric: ['dielectric', 'insulator', 'oxide', 'nitride', 'dielectrics', 'insulators'],
  conductor: ['conductor', 'metal', 'metals', 'conductors', 'electrode'],
  gas: ['gas', 'vacuum', 'air', 'other'],
};

export const PROPERTY_ALIASES = {
  epsr: ['epsr', 'eps_r', 'epsilon_r', 'epsilon', 'eps', 'permittivity', 'relative_permittivity', 'dielectric_constant', 'er'],
  Eg: ['eg', 'bandgap', 'band_gap', 'gap', 'eg_ev', 'energy_gap'],
  chi: ['chi', 'affinity', 'electron_affinity', 'ea'],
  mun: ['mun', 'mu_n', 'electron_mobility', 'mobility_n', 'mobility_e', 'un'],
  mup: ['mup', 'mu_p', 'hole_mobility', 'mobility_p', 'mobility_h', 'up'],
  wf: ['wf', 'work_function', 'workfunction', 'phi_m', 'phim', 'phi'],
  rho: ['rho', 'resistivity'],
  k: ['k', 'kappa', 'thermal_conductivity', 'k_th', 'kth'],
};

const FIELD_ALIASES = {
  id: ['id', 'key', 'symbol', 'material_id'],
  name: ['name', 'material', 'full_name', 'material_name'],
  formula: ['formula', 'chemical_formula', 'composition'],
  category: ['category', 'type', 'class', 'kind', 'group'],
  color: ['color', 'colour', 'hex', 'display_color'],
  about: ['about', 'description', 'notes', 'note', 'comment', 'comments'],
};

const lookup = (aliases) => {
  const out = new Map();
  for (const [key, names] of Object.entries(aliases)) for (const n of names) out.set(n, key);
  return out;
};
const PROP_OF = lookup(PROPERTY_ALIASES);
const FIELD_OF = lookup(FIELD_ALIASES);
const CAT_OF = lookup(CATEGORY_ALIASES);

/** "Eg (eV)" -> { key: "eg", unit: "eV" }; "Electron mobility" -> "electron_mobility". */
export function splitHeader(raw) {
  let name = String(raw).trim();
  let unit = '';
  const close = name.at(-1);
  if (close === ')' || close === ']') {
    // the unit is the last bracketed group; it may contain brackets itself: "k (W/(m K))"
    const open = close === ')' ? '(' : '[';
    let depth = 0;
    for (let i = name.length - 1; i > 0; i--) {
      if (name[i] === close) depth++;
      else if (name[i] === open && --depth === 0) {
        unit = name.slice(i + 1, -1).trim();
        name = name.slice(0, i).trim();
        break;
      }
    }
  }
  return { key: name.toLowerCase().replace(/[^0-9a-z]+/g, '_').replace(/^_+|_+$/g, ''), label: name, unit };
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.+\-()]{0,39}$/;
const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A pleasant colour from the id, tinted by category. */
export function autoColor(id, category) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = { semiconductor: 210, dielectric: 40, conductor: 30, gas: 200 }[category] ?? 0;
  const H = (hue + (h % 70) - 35 + 360) % 360;
  const [S, L] = { semiconductor: [32, 62], dielectric: [55, 72], conductor: [18, 64], gas: [60, 86] }[category] || [40, 65];
  const f = (n) => {
    const k = (n + H / 30) % 12;
    const a = (S / 100) * Math.min(L / 100, 1 - L / 100);
    return Math.round(255 * (L / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Unicode subscripts for the digits of a chemical formula: "Al2O3" -> "Al₂O₃". */
export function prettyFormula(f) {
  const sub = '₀₁₂₃₄₅₆₇₈₉';
  return String(f).replace(/([A-Za-z)])(\d+(?:\.\d+)?)/g, (_, a, d) => a + d.replace(/\d/g, (x) => sub[x]));
}

const toNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^\+/, '');
  if (!s || !/^[-]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return null;
  return parseFloat(s);
};

/**
 * One material from a flat record (keys already header-split), or a reason it was skipped.
 * units: { key: unit } for extra descriptors.
 */
export function materialFromRecord(rec, { units = {}, source = '' } = {}) {
  const fields = {};
  const props = {};
  const extra = {};
  const unknownText = [];
  for (const [rawKey, rawVal] of Object.entries(rec)) {
    if (rawVal == null || rawVal === '') continue;
    const { key, label, unit } = splitHeader(rawKey);
    const field = FIELD_OF.get(key);
    if (field) { fields[field] = String(rawVal).trim(); continue; }
    let value = rawVal;
    let u = unit || units[key] || units[label] || '';
    if (value && typeof value === 'object' && 'value' in value) {
      u = value.unit || u;
      value = value.value;
    }
    const num = toNumber(value);
    const prop = PROP_OF.get(key);
    if (prop) {
      if (num == null) return { error: `${label} is not a number (${JSON.stringify(rawVal)})` };
      props[prop] = num;
    } else if (num != null) extra[key] = { label, value: num, unit: u };
    else unknownText.push(label);
  }
  const id = fields.id || fields.formula || '';
  if (!id) return { error: 'no id (add an "id" column / field)' };
  if (!ID_RE.test(id)) return { error: `id "${id}" may only use letters, digits and _ . + - ( )` };
  let category = fields.category ? CAT_OF.get(fields.category.toLowerCase().trim()) : null;
  if (fields.category && !category) return { error: `unknown category "${fields.category}" (use ${CATEGORIES.join(', ')})` };
  if (!category) {
    category = props.wf != null || props.rho != null ? 'conductor'
      : props.mun != null || props.mup != null ? 'semiconductor' : 'dielectric';
  }
  const color = fields.color && HEX_RE.test(fields.color) ? normalizeHex(fields.color) : autoColor(id, category);
  return {
    material: {
      id, name: fields.name || id, formula: prettyFormula(fields.formula || id), category, color,
      props, extra, about: fields.about || '', source, custom: true,
    },
  };
}

function normalizeHex(c) {
  const h = c.slice(1);
  return '#' + (h.length === 3 ? h.split('').map((x) => x + x).join('') : h).toLowerCase();
}

/** Parse CSV text (quoted fields, "" escapes, comma / semicolon / tab separators). */
export function parseCsv(text) {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() && !/^\s*#/.test(l)) || '';
  const sep = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== '') && !/^\s*#/.test(r[0] || ''));
}

/**
 * Read a material database. Returns { materials, warnings } — rows that cannot be read are
 * skipped with a warning naming the row and the reason.
 */
export function parseMaterialDb(text, filename = 'materials') {
  const source = filename.replace(/^.*[\\/]/, '');
  const materials = [];
  const warnings = [];
  const ids = new Set();
  const add = (rec, where, units) => {
    const r = materialFromRecord(rec, { units, source });
    if (r.error) { warnings.push(`${where}: ${r.error}`); return; }
    if (ids.has(r.material.id)) { warnings.push(`${where}: id "${r.material.id}" appears twice; the later one is used`); }
    ids.add(r.material.id);
    const i = materials.findIndex((m) => m.id === r.material.id);
    if (i >= 0) materials[i] = r.material; else materials.push(r.material);
  };
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (/\.json$/i.test(filename) || /^[[{]/.test(trimmed)) {
    let data;
    try { data = JSON.parse(trimmed); } catch (e) { throw new Error(`${source} is not valid JSON: ${e.message}`); }
    const list = Array.isArray(data) ? data : Array.isArray(data?.materials) ? data.materials : null;
    if (!list) throw new Error(`${source}: expected a list of materials, or { "materials": [ ... ] }`);
    const topUnits = (!Array.isArray(data) && data.units) || {};
    list.forEach((m, i) => {
      if (!m || typeof m !== 'object') { warnings.push(`entry ${i + 1}: not an object`); return; }
      const { props, properties, units, ...rest } = m;
      add({ ...rest, ...(props || {}), ...(properties || {}) }, `entry ${i + 1}${m.id ? ` (${m.id})` : ''}`, { ...topUnits, ...(units || {}) });
    });
  } else {
    const rows = parseCsv(trimmed);
    if (rows.length < 2) throw new Error(`${source}: needs a header row and at least one material row`);
    const header = rows[0].map((h) => h.trim());
    rows.slice(1).forEach((r, i) => {
      const rec = {};
      header.forEach((col, j) => { if (col) rec[col] = (r[j] ?? '').trim(); });
      add(rec, `row ${i + 2}${rec[header[0]] ? ` (${rec[header[0]]})` : ''}`, {});
    });
  }
  if (!materials.length && !warnings.length) warnings.push('no materials found');
  return { materials, warnings };
}

/** Materials as a JSON database (the format above), e.g. to export the custom library. */
export function toDbJson(materials) {
  return JSON.stringify({
    materials: materials.map((m) => ({
      id: m.id, name: m.name, formula: m.formula, category: m.category, color: m.color,
      ...(m.about ? { about: m.about } : {}),
      ...m.props,
      ...Object.fromEntries(Object.entries(m.extra || {}).map(([k, e]) => [e.label || k, e.unit ? { value: e.value, unit: e.unit } : e.value])),
    })),
  }, null, 2);
}
