// Physics interfaces of a model (COMSOL style): each is added under Physics in the Model
// Builder, has its own solver settings, and is computed on its own. More types (NEGF transport,
// thermal, defects) plug in here.
import { normalizeStudy } from './study.js';

export const PHYSICS_TYPES = {
  sp: {
    label: 'Schrödinger–Poisson',
    tag: 'sp',
    icon: 'compute',
    description: 'Quantised subbands of a cross-section (effective mass or k·p), self-consistent with Poisson’s equation.',
    settings: normalizeStudy,
  },
};

export { kpKey } from './study.js';

const TABLE_KEYS = ['re', 'im', 'bands', 'carriers', 'degeneracy', 'name'];

function cleanTables(list) {
  if (!Array.isArray(list) || !list.length || list.length > 8) return null;
  const out = [];
  for (const t of list) {
    if (!t || !Array.isArray(t.re) || t.re.length !== 13) return null;
    const nb = t.re[0]?.length;
    if (!(nb >= 1 && nb <= 8)) return null;
    const ok = (a) => Array.isArray(a) && a.length === 13
      && a.every((m) => Array.isArray(m) && m.length === nb && m.every((r) => Array.isArray(r) && r.length === nb && r.every(Number.isFinite)));
    if (!ok(t.re) || (t.im && !ok(t.im))) return null;
    const c = {};
    for (const k of TABLE_KEYS) if (t[k] !== undefined) c[k] = JSON.parse(JSON.stringify(t[k]));
    c.im ||= t.re.map((m) => m.map((r) => r.map(() => 0)));
    out.push(c);
  }
  return out;
}

/** Edited k·p tables: {material id: {kpKey: [tables]}}. */
function cleanKp(kp) {
  const out = {};
  if (!kp || typeof kp !== 'object') return out;
  for (const [mat, per] of Object.entries(kp)) {
    if (!per || typeof per !== 'object') continue;
    for (const [key, list] of Object.entries(per)) {
      const t = cleanTables(list);
      if (t) (out[String(mat).slice(0, 40)] ||= {})[String(key).slice(0, 40)] = t;
    }
  }
  return out;
}

export function normalizePhysicsItem(p, i = 0) {
  const def = PHYSICS_TYPES[p?.type];
  if (!def) return null;
  return {
    id: /^[\w-]{1,20}$/.test(p.id) ? p.id : `${def.tag}${i + 1}`,
    type: p.type,
    name: String(p.name || `${def.label} ${i + 1}`).slice(0, 80),
    settings: def.settings(p.settings),
    kp: cleanKp(p.kp),
  };
}

/** The physics list of a model; files saved before Physics existed carry one Schrödinger–Poisson study. */
export function normalizePhysics(m) {
  let list = Array.isArray(m.physics) ? m.physics : null;
  if (!list && m.study && typeof m.study === 'object') {
    list = [{ id: 'sp1', type: 'sp', name: 'Schrödinger–Poisson 1', settings: m.study }];
  }
  const out = [];
  for (const p of list || []) {
    const q = normalizePhysicsItem(p, out.length);
    if (q && !out.some((o) => o.id === q.id)) out.push(q);
  }
  return out;
}

export function newPhysics(type, existing) {
  const def = PHYSICS_TYPES[type];
  let n = 1;
  while (existing.some((p) => p.id === `${def.tag}${n}` || p.name === `${def.label} ${n}`)) n++;
  return { id: `${def.tag}${n}`, type, name: `${def.label} ${n}`, settings: def.settings(null), kp: {} };
}
