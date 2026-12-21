// k·p Hamiltonian of a physics interface: the coefficient table the solver builds from the material
// parameters, shown as a matrix of polynomials in kx, ky, kz, and edited element by element.
//
// Table layout (KP_schroedinger, nanosolve/kp/table.py): re[t][i][j] + i·im[t][i][j] for the 13 terms
//   const, x, y, z, xy, xz, yz, xx, yy, zz, yx, zx, zy;  term "ab" is the operator  k_a C k_b,
// so  H(k) = C⁰ + Σ_a C^a k_a + Σ_ab k_a C^ab k_b.  Hermitian: C⁰, C^a Hermitian, C^ba = (C^ab)†.
import { h, download } from '../util.js';
import { ICONS } from './icons.js';
import { MATERIAL_MAP } from '../materials.js';
import { carrierModels, kpKey, ELECTRON_MODELS, HOLE_MODELS } from '../study.js';

export const TERMS = ['const', 'x', 'y', 'z', 'xy', 'xz', 'yz', 'xx', 'yy', 'zz', 'yx', 'zx', 'zy'];
const ORDER = (t) => (t === 'const' ? 0 : t.length);
/** Term whose coefficient is tied to this one by Hermiticity: C^ba(j,i) = conj(C^ab(i,j)). */
const PARTNER = Object.fromEntries(TERMS.map((t) => [t, t.length === 2 ? t[1] + t[0] : t]));
const UNIT = ['eV', 'eV·nm', 'eV·nm²'];
const TERM_LABEL = (t) => (t === 'const' ? '1' : t.length === 1 ? `k${t}` : t[0] === t[1] ? `k${t[0]}²` : `k${t[0]} C k${t[1]}`);
const MODEL_LABEL = Object.fromEntries([...ELECTRON_MODELS, ...HOLE_MODELS]);
const TINY = 1e-12;

const fmt = (v) => {
  const a = Math.abs(v);
  if (a < TINY) return '0';
  return (a >= 1e4 || a < 1e-3 ? v.toExponential(3).replace(/\.?0+e/, 'e') : String(+v.toPrecision(4))).replace('-', '−');
};
/** A complex coefficient as text: 1.2, −0.5·i, (0.1 + 0.2·i). */
function fmtC(re, im) {
  const r = Math.abs(re) >= TINY;
  const i = Math.abs(im) >= TINY;
  if (!i) return fmt(re);
  if (!r) return `${fmt(im)}·i`;
  return `(${fmt(re)} ${im < 0 ? '−' : '+'} ${fmt(Math.abs(im))}·i)`;
}
/** Band label: X+ → X↑, S- → S↓; |J, mJ⟩ labels stay. */
const bandLabel = (b) => (/^[A-Za-z]+[+-]$/.test(b) ? b.slice(0, -1) + (b.endsWith('+') ? '↑' : '↓') : b);

const clone = (o) => JSON.parse(JSON.stringify(o));

/** Bulk polynomial of element (i, j): [[re, im, monomial]] with k_a k_b and k_b k_a terms combined. */
function polynomial(T, i, j) {
  const c = (t) => {
    const k = TERMS.indexOf(t);
    return [T.re[k][i][j], T.im[k][i][j]];
  };
  const out = [];
  const add = ([re, im], mono) => { if (Math.abs(re) >= TINY || Math.abs(im) >= TINY) out.push([re, im, mono]); };
  add(c('const'), '');
  for (const a of 'xyz') add(c(a), `k${a}`);
  for (const a of 'xyz') add(c(a + a), `k${a}²`);
  for (const [a, b] of [['x', 'y'], ['x', 'z'], ['y', 'z']]) {
    const p = c(a + b);
    const q = c(b + a);
    add([p[0] + q[0], p[1] + q[1]], `k${a} k${b}`);
  }
  return out;
}

function polyText(terms) {
  if (!terms.length) return '0';
  return terms.map(([re, im, mono], n) => {
    let coef;
    let sign = '+';
    if (Math.abs(im) < TINY) {
      sign = re < 0 ? '−' : '+';
      coef = fmt(Math.abs(re));
      if (mono && coef === '1') coef = '';
    } else if (Math.abs(re) < TINY) {
      sign = im < 0 ? '−' : '+';
      coef = `${fmt(Math.abs(im))}·i`;
    } else coef = fmtC(re, im);
    const body = `${coef}${coef && mono ? ' ' : ''}${mono}`;
    return n === 0 ? (sign === '−' ? `−${body}` : body) : ` ${sign} ${body}`;
  }).join('');
}

/** Orders present in an element: 'E', 'k', 'k²'. */
function orders(T, i, j) {
  const has = [false, false, false];
  TERMS.forEach((t, k) => {
    if (Math.abs(T.re[k][i][j]) >= TINY || Math.abs(T.im[k][i][j]) >= TINY) has[ORDER(t)] = true;
  });
  return has;
}

function differs(A, B, i, j) {
  if (!A || !B) return false;
  for (let k = 0; k < 13; k++) {
    if (Math.abs(A.re[k][i][j] - B.re[k][i][j]) > 1e-12 || Math.abs(A.im[k][i][j] - B.im[k][i][j]) > 1e-12) return true;
  }
  return false;
}

/** Set C^t(i, j) = re + i·im and its Hermitian partner C^t'(j, i) = conj. */
function setElement(T, t, i, j, re, im) {
  const k = TERMS.indexOf(t);
  const kp = TERMS.indexOf(PARTNER[t]);
  if (i === j && kp === k) im = 0;                // diagonal of a Hermitian term: real
  T.re[k][i][j] = re;
  T.im[k][i][j] = im;
  T.re[kp][j][i] = re;
  T.im[kp][j][i] = -im;
}

function state(ctx) {
  ctx.kpState ||= { cache: new Map(), loading: new Set(), mat: null, key: null, valley: 0, cell: [0, 0] };
  return ctx.kpState;
}

/** Load the solver's tables for (material, carrier, model) once; re-renders when they arrive. */
function defaults(ctx, solver, mat, carrier, model) {
  const st = state(ctx);
  const rec = MATERIAL_MAP[mat];
  const id = JSON.stringify([mat, carrier, model, rec?.props, rec?.extra, solver?.base]);
  if (st.cache.has(id)) return st.cache.get(id);
  if (!solver?.status || !solver.has('kp_tables') || st.loading.has(id)) return null;
  st.loading.add(id);
  solver.kpTables([mat], { [carrier]: model }).then((r) => {
    st.cache.set(id, r[mat][carrier]);
  }).catch((err) => {
    st.cache.set(id, { error: err.message });
  }).finally(() => {
    st.loading.delete(id);
    ctx.schedule();
  });
  return null;
}

export function kpView(ctx, ph) {
  const s = ctx.store;
  const solver = ctx.actions.solver?.();
  const st = state(ctx);
  const head = ctx.head(ICONS.matrix, 'k·p Hamiltonian', ph.name);
  const intro = h('p', { class: 'note' },
    'H(k) = C⁰ + Σ C^a k_a + Σ k_a C^ab k_b, a matrix in the band basis below. Crystal axes x ∥ [100], y ∥ [010], z ∥ [001]; '
    + 'energies from the valence-band top (E_v = 0); k in nm⁻¹. For the device the solver rotates the table to the chosen '
    + 'crystal orientation, shifts it by the band offsets and puts kₓ along the wire; ky and kz become derivatives on the mesh.');

  const semis = [...new Set(s.parts.map((p) => p.material))].filter((m) => MATERIAL_MAP[m]?.category === 'semiconductor');
  if (!semis.length) {
    return [head, h('div', { class: 'pad' }, h('div', { class: 'callout' }, 'The model has no semiconductor, so there is no k·p Hamiltonian.'))];
  }
  // one choice per distinct table set: an 8-band Kane table serves electrons and holes
  const choices = [];
  for (const [carrier, model] of carrierModels(ph.settings)) {
    const key = kpKey(carrier, model);
    if (!choices.some((c) => c.key === key)) {
      choices.push({ key, carrier, model, label: model === 'kane8' && ph.settings.carriers === 'both' && ph.settings.electronModel === ph.settings.holeModel
        ? 'Electrons and holes' : carrier === 'electron' ? 'Electrons' : 'Holes' });
    }
  }
  if (!semis.includes(st.mat)) st.mat = semis[0];
  if (!choices.some((c) => c.key === st.key)) { st.key = choices[0].key; st.valley = 0; }
  const ch = choices.find((c) => c.key === st.key);
  const mat = st.mat;

  const pick = h('div', null,
    ctx.field('Material', h('select', {
      class: 'inp', onchange: (e) => { st.mat = e.target.value; st.valley = 0; st.cell = [0, 0]; ctx.render(); },
    }, semis.map((m) => h('option', { value: m, selected: m === mat }, `${MATERIAL_MAP[m].name} (${MATERIAL_MAP[m].formula})`)))),
    choices.length > 1 ? ctx.field('Carriers', ctx.seg(choices.map((c) => [c.key, c.label]), st.key,
      (k) => { st.key = k; st.valley = 0; st.cell = [0, 0]; ctx.render(); })) : null,
    ctx.field('Band model', h('span', { class: 'kp-model' }, `${MODEL_LABEL[ch.model] || ch.model}`)));

  const def = defaults(ctx, solver, mat, ch.carrier, ch.model);
  const edited = ph.kp?.[mat]?.[st.key] || null;
  if (!def && !edited) {
    const why = !solver?.status
      ? 'Connect to a solver to load the k·p Hamiltonian: the solver builds it from the material parameters.'
      : !solver.has('kp_tables')
        ? 'This solver is too old to send k·p tables: update it (./remote.sh deploy, then ./remote.sh stop and start).'
        : solver.inBrowser && !solver.browser.loaded
          ? 'Loading the solver in this browser to build the k·p Hamiltonian (the first time downloads about 40 MB)…'
          : 'Loading the k·p Hamiltonian from the solver…';
    return [head, h('div', { class: 'pad' }, ctx.solverCallout()), ctx.sec('Model', pick, intro),
      h('div', { class: 'pad' }, h('div', { class: 'callout' }, why)), !solver?.status ? ctx.serverSection() : null];
  }
  if (def?.error && !edited) {
    return [head, ctx.sec('Model', pick, intro), h('div', { class: 'pad' }, h('div', { class: 'callout warn' }, def.error))];
  }
  const base = def?.tables || null;
  const tables = edited || base;
  if (st.valley >= tables.length) st.valley = 0;
  const T = tables[st.valley];
  const B = base?.[st.valley] || null;
  const nb = T.re[0].length;
  let [ci, cj] = st.cell;
  if (ci >= nb || cj >= nb) { ci = 0; cj = 0; st.cell = [0, 0]; }
  const labels = (T.bands || []).map(bandLabel);

  /** Write a changed copy of the tables (the first edit copies the material's tables). */
  const commit = (fn) => {
    const next = clone(tables);
    fn(next[st.valley], next);
    s.setKpTables(ph.id, mat, st.key, next);
  };

  // ---- matrix overview
  const grid = h('table', { class: 'kp-grid' },
    h('thead', null, h('tr', null, h('th'), labels.map((b) => h('th', null, b)))),
    h('tbody', null, labels.map((rb, i) => h('tr', null, h('th', null, rb), labels.map((_, j) => {
      const [e0, e1, e2] = orders(T, i, j);
      const text = [e0 ? 'E' : '', e1 ? 'k' : '', e2 ? 'k²' : ''].filter(Boolean).join(' ');
      const cls = ['kp-cell', i === j ? 'diag' : '', text ? '' : 'zero', ci === i && cj === j ? 'sel' : '',
        differs(T, B, i, j) ? 'edited' : ''].filter(Boolean).join(' ');
      return h('td', {
        class: cls, title: `H[${labels[i]}, ${labels[j]}] = ${polyText(polynomial(T, i, j))}`,
        onclick: () => { st.cell = [i, j]; ctx.render(); },
      }, text || '·');
    })))));

  // ---- the selected element
  const termRows = TERMS.map((t, k) => {
    const diagReal = ci === cj && PARTNER[t] === t;
    const re = ctx.num(T.re[k][ci][cj], (v) => commit((X) => setElement(X, t, ci, cj, v, X.im[k][ci][cj])), `kp-re-${t}`, { nudge: false });
    const im = ctx.num(T.im[k][ci][cj], (v) => commit((X) => setElement(X, t, ci, cj, X.re[k][ci][cj], v)), `kp-im-${t}`,
      { nudge: false, disabled: diagReal });
    if (diagReal) im.title = 'A diagonal element of a Hermitian term is real';
    const changed = B && (Math.abs(T.re[k][ci][cj] - B.re[k][ci][cj]) > 1e-12 || Math.abs(T.im[k][ci][cj] - B.im[k][ci][cj]) > 1e-12);
    return h('tr', { class: changed ? 'edited' : '' }, h('td', { class: 'kp-term' }, TERM_LABEL(t)), h('td', null, re), h('td', null, im),
      h('td', { class: 'kp-unit' }, UNIT[ORDER(t)]));
  });
  const partner = ci === cj ? 'Its kx C ky and ky C kx terms are complex conjugates of each other.'
    : `H[${labels[cj]}, ${labels[ci]}] is kept equal to the Hermitian conjugate.`;

  // ---- all elements as text
  const lines = [];
  for (let i = 0; i < nb; i++) {
    for (let j = i; j < nb; j++) {
      const p = polynomial(T, i, j);
      if (p.length) lines.push(`H[${labels[i]}, ${labels[j]}] = ${polyText(p)}`);
    }
  }

  const nEdited = B ? labels.reduce((n, _, i) => n + labels.filter((__, j) => j >= i && differs(T, B, i, j)).length, 0) : 0;
  const info = def?.tables?.[st.valley]?.info || {};
  const infoRows = Object.entries(info).filter(([k, v]) => k !== 'model' && (typeof v === 'number' || Array.isArray(v)))
    .map(([k, v]) => h('tr', null, h('td', null, k), h('td', null, Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? fmt(x) : x)).join(', ') : fmt(v))));

  const fileInput = h('input', {
    type: 'file', accept: '.json,application/json', hidden: true,
    onchange: async () => {
      const f = fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      try {
        let data = JSON.parse(await f.text());
        if (!Array.isArray(data)) data = data.tables || [data];
        const ok = data.length === tables.length && data.every((d, v) => Array.isArray(d.re) && d.re.length === 13
          && d.re[0].length === tables[v].re[0].length && (!d.im || d.im.length === 13));
        if (!ok) throw new Error(`expected ${tables.length} table${tables.length > 1 ? 's' : ''} of ${nb}×${nb} bands (re, im: [13][nb][nb])`);
        const next = data.map((d, v) => ({ ...clone(tables[v]), re: d.re, im: d.im || d.re.map((m) => m.map((r) => r.map(() => 0))) }));
        s.setKpTables(ph.id, mat, st.key, next);
        s.log(`Loaded the k·p Hamiltonian of ${MATERIAL_MAP[mat].name} from ${f.name}. The solver checks that it is Hermitian.`, 'ok');
      } catch (err) {
        s.log(`Could not read ${f.name}: ${err.message}`, 'error');
      }
    },
  });

  return [
    head,
    ctx.sec('Model', pick,
      tables.length > 1 ? ctx.field('Valley', h('select', {
        class: 'inp', onchange: (e) => { st.valley = +e.target.value; ctx.render(); },
      }, tables.map((t, v) => h('option', { value: v, selected: v === st.valley }, `${t.name || `valley ${v + 1}`} (×${t.degeneracy})`)))) : null,
      h('div', { class: 'kp-status' + (edited ? ' edited' : '') },
        edited ? `Edited: ${nEdited === 1 ? '1 element differs' : `${nEdited || 'some'} elements differ`} from the material’s values. The solver uses this table.`
          : 'Built from the material parameters.',
        edited ? ctx.btn('Restore material values', () => s.setKpTables(ph.id, mat, st.key, null), { cls: 'link' }) : null),
      intro),
    ctx.sec(`Matrix (${nb} × ${nb})`,
      h('div', { class: 'kp-wrap' }, grid),
      h('p', { class: 'note' }, 'Each cell shows which orders it contains: E (constant), k (linear), k² (quadratic). '
        + 'Click a cell to see and edit it; edited cells are marked.')),
    ctx.sec(`Element H[${labels[ci]}, ${labels[cj]}]`,
      h('div', { class: 'kp-expr' }, polyText(polynomial(T, ci, cj))),
      ctx.table(['Term', 'Re', 'Im', ''], termRows, 'kp-terms'),
      h('p', { class: 'note' }, `kₐ C k_b: the left k acts on the bra, the right one on the ket, as needed at material interfaces. ${partner}`),
      B && differs(T, B, ci, cj) ? h('div', { class: 'btn-row' }, ctx.btn('Restore this element', () => commit((X) => {
        for (let k = 0; k < 13; k++) setElement(X, TERMS[k], ci, cj, B.re[k][ci][cj], B.im[k][ci][cj]);
      }))) : null),
    ctx.sec('All Elements', h('pre', { class: 'kp-text' }, lines.join('\n') || '0'),
      h('p', { class: 'note' }, 'Upper triangle; the lower one is its Hermitian conjugate. kx ky stands for the sum of both orderings.')),
    infoRows.length ? ctx.sec('Parameters', ctx.table(null, infoRows)) : null,
    ctx.sec('File', h('div', { class: 'btn-row' },
      ctx.btn('Export JSON', () => download(`${mat}_${st.key.replace(':', '_')}_kp.json`,
        new Blob([JSON.stringify({ terms: TERMS, units: UNIT, tables }, null, 1)], { type: 'application/json' })), { icon: 'export' }),
      ctx.btn('Import JSON', () => fileInput.click(), { icon: 'open' }), fileInput),
    h('p', { class: 'note' }, 'The file holds re and im as [13][nb][nb] arrays in the term order const, x, y, z, xy, xz, yz, xx, yy, zz, yx, zx, zy '
      + '(nanosolve KPTable.to_dict, the layout of KP_schroedinger).')),
  ];
}

