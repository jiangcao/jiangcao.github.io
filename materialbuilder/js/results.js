// Calculation results, kept apart from the structure that is being built: the input structure of each job, its settings and
// resources, the result, the frames of a relaxation and the log. Stored in IndexedDB (this browser profile), so they are still
// there after a reload; Analyse reads them.
import { Structure } from './structure.js';

const DB = 'materialbuilder', STORE = 'results', KEEP = 200;
let dbp = null;
const listeners = new Set();

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
    t.onerror = () => reject(t.error);
  });
}

export const structureToPlain = (s) => ({ elements: [...s.elements], positions: s.positions.map((p) => [...p]), cell: s.cell, pbc: [...s.pbc], name: s.name });
export const structureFromPlain = (p) => new Structure({ elements: p.elements, positions: p.positions, cell: p.cell, pbc: p.pbc, name: p.name });

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = (id) => listeners.forEach((fn) => fn(id));

export async function save(rec) {
  rec.updated = Date.now();
  await tx('readwrite', (st) => st.put(rec));
  changed(rec.id);
  return rec;
}

export async function list() {
  const all = await tx('readonly', (st) => st.getAll());
  return (all || []).sort((a, b) => b.created - a.created);
}

export async function get(id) { return tx('readonly', (st) => st.get(id)); }

export async function remove(id) {
  await tx('readwrite', (st) => st.delete(id));
  changed(id);
}

export async function prune() {
  const all = await list();
  for (const r of all.slice(KEEP)) await tx('readwrite', (st) => st.delete(r.id));
}

/** A short label: task, code, formula. */
export function label(r) {
  const task = { scf: r.orbitals || r.result?.orbitals ? 'Orbitals' : r.forces ? 'Energy + forces' : 'Energy', relax: 'Relaxation', md: `MD${r.request?.md ? ` ${r.request.md.ensemble} ${r.request.md.temperature} K` : ''}`, bands: 'Band structure', nscf: 'NSCF' }[r.task] || r.task;
  return `${task} · ${r.formula || ''} · ${r.backend || ''}${r.host ? ` @ ${r.host}` : ''}`;
}
