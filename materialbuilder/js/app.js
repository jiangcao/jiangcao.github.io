// MaterialBuilder application: state, UI wiring, editing tools.
import { LOCKED } from './auth.js'; // first: takes the access token out of the address
import { isTouchUI, setTouch, touchSetting } from './touch.js'; // the touch layout on an iPad, and the offline copy
import { initAccount } from './account.js'; // sign-in and administration of the multi-user server
import { Viewer } from './viewer.js';
import { Structure, v, cellFromParams, cellParams, suggestPosition, saturateWithHydrogen, openValence, angle, dihedral } from './structure.js';
import { element, ELEMENTS, normalizeSymbol } from './elements.js';
import { parseStructureFile, toXYZ, toExtXYZ, toPOSCAR, toCIF } from './parsers.js';
import { createPeriodicTable, elementCardHTML, legendHTML } from './periodic.js';
import { MOLECULES, CRYSTALS } from './templates.js';
import { initCalc } from './calc.js';
import { initAnalyse } from './analyse.js';
import { initWorkflow } from './workflow.js';
import { structureToPlain, structureFromPlain } from './results.js';
import { PROVIDERS, optimadeSearch, pubchemSearch, pubchemStructure, detectProxy, providerUsable } from './database.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 4) => (Math.abs(x) < 5e-12 ? 0 : x).toFixed(d);

const EXAMPLES = [
  { file: 'water_vibration.extxyz', label: 'Water vibration (trajectory)' },
  { file: 'si_md.extxyz', label: 'Silicon MD at 800 K (trajectory)' },
  { file: 'rutile.cif', label: 'Rutile TiO₂ (CIF with symmetry)' },
  { file: 'POSCAR_GaAs', label: 'GaAs (POSCAR)' },
];

// ======================================================================
// state
// ======================================================================
const state = {
  frames: [new Structure({ name: 'Untitled' })],
  frame: 0,
  selection: [],
  mode: 'select',
  element: 'C',
  focusElement: 'C',
  undo: [],
  redo: [],
  version: 0,
  playing: null,
  shiftHeld: false,
  touchMulti: false, // touch layout: taps add to the selection and a drag draws a box, as ⇧ does with a mouse
  hoverAtom: -1,
  drag: null,
  box: null,
  proposal: null,
  lastPick: { atom: -1, t: 0 },
  appMode: 'build', // build | calc | analyse | workflow: only Build changes the structure
  preview: null, // what Calcul/Analyse show in the viewer instead of the structure
};
const cur = () => state.frames[state.frame];

const viewer = new Viewer($('#viewport'));
const ptable = createPeriodicTable($('#ptable'), { onPick: (sym) => { setElement(sym); setFocusElement(sym); } });
$('#pt-legend').innerHTML = legendHTML();

// ======================================================================
// document & history
// ======================================================================
function snapshot() {
  return { frames: state.frames, frame: state.frame, selection: [...state.selection] };
}

function restore(snap) {
  state.frames = snap.frames;
  state.frame = snap.frame;
  state.version++;
  viewer.setStructure(cur());
  setSelection(snap.selection.filter((i) => i < cur().n));
  updateAll();
}

/** Every change of the structure goes through commit, loadFrames, undo or redo: outside Build they refuse. */
function editable() {
  if (state.appMode === 'build') return true;
  toast(`The structure is read-only in ${{ calc: 'Calcul', analyse: 'Analyse', workflow: 'Workflow' }[state.appMode]}: switch back to Build to change it.`);
  return false;
}

/** Replace the current structure with an edited copy (undoable). */
function commit(structure, message) {
  if (!editable()) return;
  state.undo.push(snapshot());
  if (state.undo.length > 200) state.undo.shift();
  state.redo = [];
  const wasTraj = state.frames.length > 1;
  if (wasTraj) toast(`Edited frame ${state.frame + 1}; the trajectory was reduced to this frame (undo to restore).`);
  stopPlayback();
  state.frames = [structure];
  state.frame = 0;
  state.version++;
  viewer.setStructure(structure);
  setSelection(state.selection.filter((i) => i < structure.n));
  updateAll();
  if (message) setStatus(message);
  persist();
}

function loadFrames(frames, { name, message } = {}) {
  if (state.appMode !== 'build') setAppMode('build'); // picking another structure (template, file, database) goes back to Build
  state.undo.push(snapshot());
  state.redo = [];
  stopPlayback();
  state.frames = frames;
  state.frame = 0;
  state.version++;
  if (name) frames.forEach((f) => { f.name = f.name || name; });
  state.selection = [];
  viewer.setStructure(cur(), { fit: true });
  setSelection([]);
  setFocusElement(state.element, false);
  updateAll();
  persist();
  if (message) toast(message, 'ok');
}

function undo() {
  if (!state.undo.length || !editable()) return;
  state.redo.push(snapshot());
  restore(state.undo.pop());
  setStatus('Undo');
  persist();
}

function redo() {
  if (!state.redo.length || !editable()) return;
  state.undo.push(snapshot());
  restore(state.redo.pop());
  setStatus('Redo');
  persist();
}

function persist() {
  try {
    const s = cur();
    if (s.n > 4000) return;
    localStorage.setItem('mb-structure', JSON.stringify({ name: s.name, text: toExtXYZ([s]) }));
  } catch { /* storage full or disabled */ }
}

// ======================================================================
// selection, mode, element
// ======================================================================
function setSelection(indices) {
  const n = cur().n;
  const seen = new Set();
  state.selection = indices.filter((i) => i >= 0 && i < n && !seen.has(i) && seen.add(i));
  viewer.setSelection(state.selection);
  const els = [...new Set(state.selection.map((i) => cur().elements[i]))];
  ptable.setMarked(els.slice(0, 6));
  if (state.selection.length) setFocusElement(cur().elements[state.selection[state.selection.length - 1]], false);
  renderSelectionCard();
  renderAtomTableSelection();
  renderMeasureStatus();
}

const MODE_INFO = {
  select: ['Select', 'Drag to rotate · right-drag to pan · scroll to zoom · <b>⇧-drag</b> box select · <b>double-click</b> selects a fragment',
    'One finger rotates · <b>two fingers</b> pinch and pan · <b>double-tap</b> selects a fragment · <b>press and hold</b> an atom for its actions'],
  add: ['Add atom', 'Click an atom to bond a new <b>{el}</b> to it · click empty space to attach to the closest open atom',
    'Tap an atom to bond a new <b>{el}</b> to it · tap empty space to attach to the closest open atom'],
  delete: ['Delete', 'Click atoms to delete them · <b>⇧-click</b> also removes bonded hydrogens', 'Tap atoms to delete them'],
  move: ['Move', 'Drag an atom (or the selection) in the screen plane', 'Drag an atom (or the selection) with one finger · two fingers move the camera'],
};

function setMode(mode) {
  state.mode = mode;
  $$('#toolrail .tool[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  const vp = $('#viewport');
  vp.classList.remove('mode-select', 'mode-add', 'mode-delete', 'mode-move');
  vp.classList.add(`mode-${mode}`);
  $('#status-mode').textContent = MODE_INFO[mode][0];
  showHint();
  state.proposal = null;
  viewer.setPreview(null);
  updateControls();
}

function showHint() {
  const h = $('#mode-hint');
  const info = MODE_INFO[state.mode];
  h.innerHTML = (isTouchUI() && info[2] ? info[2] : info[1]).replace('{el}', `${element(state.element).name}`);
  h.classList.add('show');
  clearTimeout(showHint.t);
  showHint.t = setTimeout(() => h.classList.remove('show'), 5000);
}

const QUICK = ['H', 'C', 'N', 'O', 'F', 'Si', 'P', 'S', 'Cl', 'Ti', 'Fe', 'Cu'];
function renderElementBar() {
  const bar = $('#element-bar');
  const items = [...QUICK];
  if (!items.includes(state.element)) items.push(state.element);
  bar.innerHTML = items.map((e) => `<button data-el="${e}" class="${e === state.element ? 'active' : ''}" title="${element(e).name} — click to add ${element(e).name} atoms">${e}<span class="sw" style="background:${element(e).color}"></span></button>`).join('')
    + '<span class="vsep"></span><button class="more" data-more title="More elements (periodic table)">⋯</button>';
}

$('#element-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.more) { switchTab('atom'); $('#ptable').scrollIntoView({ behavior: 'smooth' }); flash($('#ptable').parentElement); return; }
  setElement(b.dataset.el);
  setFocusElement(b.dataset.el);
  if (state.mode !== 'add') setMode('add');
});

function setElement(sym) {
  state.element = sym;
  ptable.setCurrent(sym);
  renderElementBar();
  if (state.mode === 'add') showHint();
  renderSelectionCard();
}

function setFocusElement(sym, render = true) {
  state.focusElement = sym;
  $('#element-card').innerHTML = `<div class="card-head"><h3>Element</h3>${sym === state.element ? '<span class="hint">current element to add</span>' : `<button class="btn" data-use-el="${sym}">Use for adding</button>`}</div>` + elementCardHTML(sym);
  if (render) ptable.setMarked([sym]);
}

$('#element-card').addEventListener('click', (e) => {
  const b = e.target.closest('[data-use-el]');
  if (b) { setElement(b.dataset.useEl); setFocusElement(b.dataset.useEl, false); setMode('add'); }
});

function flash(el) {
  el.animate([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 900 });
}

// ======================================================================
// panels
// ======================================================================
function updateAll() {
  const s = cur();
  $('#doc-name').textContent = s.name || 'Untitled';
  $('#doc-formula').textContent = s.n ? s.formula() : '';
  $('#status-info').textContent = `${s.n} atoms${s.cell ? ` · pbc ${s.pbc.map((p) => (p ? 'T' : 'F')).join('')}` : ''}`;
  ptable.setPresent(new Set(s.elements));
  $$('.view-buttons [data-cmd^="view-"]').forEach((b) => { if (/view-[abc]/.test(b.dataset.cmd)) b.disabled = !s.cell; });
  $$('[data-cmd="undo"]').forEach((b) => (b.disabled = !state.undo.length));
  $$('[data-cmd="redo"]').forEach((b) => (b.disabled = !state.redo.length));
  renderSummary();
  renderCell();
  renderAtomTable();
  renderSelectionCard();
  renderMeasureStatus();
  renderTrajectoryBar();
  document.dispatchEvent(new Event('mb:structure'));
}

function renderSummary() {
  const s = cur();
  const mass = s.elements.reduce((a, e) => a + element(e).mass, 0);
  const counts = {};
  s.elements.forEach((e) => (counts[e] = (counts[e] || 0) + 1));
  const kv = (k, val) => `<div class="kv"><span>${k}</span><b>${val}</b></div>`;
  let extra = '';
  if (s.cell) {
    const p = cellParams(s.cell);
    extra = kv('Volume', `${fmt(p.volume, 2)} Å³`) + kv('Density', `${fmt((mass * 1.66054) / p.volume, 3)} g/cm³`);
  }
  const src = s.info?.source ? `<div class="muted" style="margin-top:8px;font-size:12px">Source: ${esc(s.info.source)}${s.info.id ? ` · <span class="mono">${esc(s.info.id)}</span>` : ''}${s.info.cid ? ` · CID ${s.info.cid}` : ''}</div>` : '';
  $('#summary-card').innerHTML = `
    <div class="card-head"><h3>Structure</h3><span class="hint">${s.periodic ? 'crystal / periodic' : 'molecule'}</span></div>
    <label class="form-row" style="grid-template-columns:60px 1fr;margin-top:0"><span>Name</span><input type="text" id="struct-name" value="${esc(s.name || '')}" /></label>
    <div class="stat-grid">
      ${kv('Formula', s.n ? s.formula() : '—')}
      ${kv('Atoms', s.n)}
      ${kv('Mass', `${fmt(mass, 3)} u`)}
      ${kv('Elements', Object.keys(counts).length)}
      ${extra}
    </div>
    <div class="chips">${Object.entries(counts).map(([e, c]) => `<button class="chip" data-sel-el="${e}" title="Select all ${element(e).name} atoms"><i style="background:${element(e).color}"></i>${e} × ${c}</button>`).join('')}</div>
    ${src}`;
}

$('#summary-card').addEventListener('change', (e) => {
  if (e.target.id === 'struct-name') {
    const s = cur().clone();
    s.name = e.target.value.trim();
    commit(s, 'Renamed');
  }
});
$('#summary-card').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sel-el]');
  if (b) setSelection(cur().elements.map((x, i) => (x === b.dataset.selEl ? i : -1)).filter((i) => i >= 0));
});

function renderCell() {
  const s = cur();
  const card = $('#cell-card');
  if (!s.cell) {
    card.innerHTML = `
      <div class="card-head"><h3>Unit cell</h3><span class="hint">none — this is a molecule</span></div>
      <div class="muted" style="font-size:12px;margin-bottom:8px">Put the molecule in a periodic box (needed for POSCAR/CIF export and plane-wave codes).</div>
      <div class="form-row" style="grid-template-columns:1fr 90px"><span>Vacuum padding (Å)</span><input type="number" id="box-pad" value="6" step="0.5" min="0" /></div>
      <div class="btn-row"><button class="btn primary" data-cell="box">Add box cell</button></div>`;
    return;
  }
  const p = cellParams(s.cell);
  const inp = (id, val, step) => `<label>${id}<input type="number" data-param="${id}" value="${fmt(val, 4)}" step="${step}" /></label>`;
  card.innerHTML = `
    <div class="card-head"><h3>Unit cell</h3><span class="hint">Å and degrees</span></div>
    <div class="triple">${inp('a', p.a, 0.01)}${inp('b', p.b, 0.01)}${inp('c', p.c, 0.01)}</div>
    <div class="triple" style="margin-top:6px">${inp('α', p.alpha, 0.5)}${inp('β', p.beta, 0.5)}${inp('γ', p.gamma, 0.5)}</div>
    <div class="checks"><label><input type="checkbox" id="scale-atoms" checked /> Scale atoms with cell</label></div>
    <div class="coord-grid" style="margin-top:8px">${s.cell.map((r, k) => `<span>${'abc'[k]}</span>${r.map((x) => `<span class="mono" style="text-align:right;color:var(--text)">${fmt(x, 3)}</span>`).join('')}`).join('')}</div>
    <div class="checks">Periodic:${[0, 1, 2].map((k) => `<label><input type="checkbox" data-pbc="${k}" ${s.pbc[k] ? 'checked' : ''}/> ${'abc'[k]}</label>`).join('')}</div>
    <div class="btn-row">
      <button class="btn primary" data-cell="apply">Apply cell</button>
      <button class="btn" data-cell="wrap">Wrap atoms</button>
      <button class="btn" data-cell="center">Center</button>
      <button class="btn danger" data-cell="remove">Remove cell</button>
    </div>
    <div class="card-head" style="margin-top:14px"><h3>Supercell</h3><span class="hint">creates new atoms</span></div>
    <div class="triple" id="super-inputs"><label>a<input type="number" value="2" min="1" max="10" /></label><label>b<input type="number" value="2" min="1" max="10" /></label><label>c<input type="number" value="2" min="1" max="10" /></label></div>
    <div class="btn-row"><button class="btn" data-cell="supercell">Build supercell</button></div>`;
}

$('#cell-card').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cell]');
  if (!b) return;
  const s = cur().clone();
  switch (b.dataset.cell) {
    case 'box': {
      const pad = parseFloat($('#box-pad').value) || 0;
      if (!s.n) { s.cell = cellFromParams(10, 10, 10, 90, 90, 90); s.pbc = [true, true, true]; commit(s, 'Added cell'); return; }
      const min = [0, 1, 2].map((k) => Math.min(...s.positions.map((p) => p[k])));
      const max = [0, 1, 2].map((k) => Math.max(...s.positions.map((p) => p[k])));
      const L = [0, 1, 2].map((k) => Math.max(max[k] - min[k] + 2 * pad, 1));
      s.cell = cellFromParams(L[0], L[1], L[2], 90, 90, 90);
      s.pbc = [true, true, true];
      s.translate([0, 1, 2].map((k) => pad - min[k]));
      commit(s, 'Added box cell');
      viewer.fit();
      break;
    }
    case 'apply': {
      const get = (id) => parseFloat($(`#cell-card [data-param="${id}"]`).value);
      const vals = ['a', 'b', 'c', 'α', 'β', 'γ'].map(get);
      if (vals.some((x) => !(x > 0))) return toast('Cell parameters must be positive numbers', 'error');
      const newCell = cellFromParams(...vals);
      const frac = s.positions.map((p) => s.toFractional(p));
      s.cell = newCell;
      if ($('#scale-atoms').checked) s.positions = frac.map((f) => s.toCartesian(f));
      s.pbc = [0, 1, 2].map((k) => $(`#cell-card [data-pbc="${k}"]`).checked);
      s.invalidate();
      commit(s, 'Cell updated');
      break;
    }
    case 'wrap': s.wrap(); commit(s, 'Atoms wrapped into the cell'); break;
    case 'center': {
      const c = s.centroid();
      s.translate(v.sub(s.toCartesian([0.5, 0.5, 0.5]), c));
      commit(s, 'Centered in cell');
      break;
    }
    case 'remove': s.cell = null; s.pbc = [false, false, false]; s.invalidate(); commit(s, 'Cell removed'); break;
    case 'supercell': {
      const [nx, ny, nz] = $$('#super-inputs input').map((i) => Math.max(1, parseInt(i.value, 10) || 1));
      if (s.n * nx * ny * nz > 20000) return toast('That supercell would be larger than 20 000 atoms', 'error');
      const sc = s.supercell(nx, ny, nz);
      sc.name = `${s.name || s.formula()} ${nx}×${ny}×${nz}`;
      commit(sc, `Supercell ${nx}×${ny}×${nz}`);
      viewer.fit();
      break;
    }
  }
});
$('#cell-card').addEventListener('change', (e) => {
  if (e.target.dataset.pbc !== undefined) {
    const s = cur().clone();
    s.pbc[+e.target.dataset.pbc] = e.target.checked;
    s.invalidate();
    commit(s, 'Periodicity changed');
  }
});

function renderAtomTable() {
  const s = cur();
  $('#atom-count').textContent = s.n > 1500 ? `showing 1500 of ${s.n}` : `${s.n}`;
  const rows = [];
  for (let i = 0; i < Math.min(s.n, 1500); i++) {
    const p = s.positions[i];
    rows.push(`<tr data-i="${i}"><td>${i + 1}</td><td><span class="dot" style="--c:${element(s.elements[i]).color}"></span> ${s.elements[i]}</td><td>${fmt(p[0], 3)}</td><td>${fmt(p[1], 3)}</td><td>${fmt(p[2], 3)}</td></tr>`);
  }
  $('#atom-table tbody').innerHTML = rows.join('');
  renderAtomTableSelection();
}

function renderAtomTableSelection() {
  const sel = new Set(state.selection);
  $$('#atom-table tbody tr').forEach((tr) => tr.classList.toggle('sel', sel.has(+tr.dataset.i)));
}

$('#atom-table').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-i]');
  if (!tr) return;
  const i = +tr.dataset.i;
  if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelect(i); else setSelection([i]);
});

function toggleSelect(i) {
  const k = state.selection.indexOf(i);
  if (k >= 0) setSelection(state.selection.filter((x) => x !== i));
  else setSelection([...state.selection, i]);
}

// ---------- selection card ----------
function measurement() {
  const s = cur();
  const sel = state.selection;
  if (sel.length < 2 || sel.length > 4) return null;
  const pts = [s.positions[sel[0]]];
  for (let k = 1; k < sel.length; k++) pts.push(v.add(pts[k - 1], s.mic(sel[k - 1], sel[k])));
  if (sel.length === 2) return { kind: 'Distance', value: v.dist(pts[0], pts[1]), unit: 'Å' };
  if (sel.length === 3) return { kind: 'Angle', value: angle(pts[0], pts[1], pts[2]), unit: '°' };
  return { kind: 'Dihedral', value: dihedral(...pts), unit: '°' };
}

function renderMeasureStatus() {
  const m = measurement();
  const s = cur();
  const lbl = state.selection.map((i) => `${s.elements[i]}${i + 1}`).join('–');
  $('#status-measure').textContent = m ? `${m.kind} ${lbl}: ${m.value.toFixed(m.unit === 'Å' ? 4 : 2)} ${m.unit}` : state.selection.length ? `${state.selection.length} selected` : '';
}

function atomChip(i, extra = '') {
  const s = cur();
  return `<button class="chip" data-atom="${i}"><i style="background:${element(s.elements[i]).color}"></i>${s.elements[i]}${i + 1}${extra}</button>`;
}

function renderSelectionCard() {
  const s = cur();
  const sel = state.selection;
  const card = $('#selection-card');
  const el = state.element;
  if (!sel.length) {
    card.innerHTML = `<div class="card-head"><h3>Selection</h3></div>
      <div class="empty-sel">Click an atom to see its element, position and neighbours.<br>
      Select <b>2</b>, <b>3</b> or <b>4</b> atoms to measure a distance, angle or dihedral.<br>
      Press <b>A</b> to add atoms, <b>D</b> to delete, <b>H</b> to add hydrogens.</div>`;
    return;
  }
  if (sel.length === 1) {
    const i = sel[0];
    const p = s.positions[i];
    const nb = s.neighbors(i, viewer.settings.bondTol).sort((a, b) => a.d - b.d);
    const frac = s.cell ? s.toFractional(p) : null;
    const ov = openValence(s, i, viewer.settings.bondTol);
    card.innerHTML = `
      <div class="card-head"><h3>Atom ${i + 1} · ${element(s.elements[i]).name}</h3><span class="hint">${nb.length} neighbour${nb.length === 1 ? '' : 's'}${element(s.elements[i]).category !== 'transition' ? ` · ${ov} open` : ''}</span></div>
      <div class="coord-grid"><span></span><span>x</span><span>y</span><span>z</span>
        <span>Å</span>${p.map((x, k) => `<input type="number" step="0.01" data-cart="${k}" value="${fmt(x, 4)}" />`).join('')}
        ${frac ? `<span>frac</span>${frac.map((x, k) => `<input type="number" step="0.01" data-frac="${k}" value="${fmt(x, 4)}" />`).join('')}` : ''}
      </div>
      ${nb.length ? `<div class="muted" style="font-size:11px;margin-top:8px">Bonded to</div><div class="chips">${nb.map((n) => atomChip(n.j, ` · ${n.d.toFixed(3)} Å`)).join('')}</div>` : ''}
      <div class="btn-row">
        ${s.elements[i] !== el ? `<button class="btn" data-act="change">Change to ${el}</button>` : ''}
        <button class="btn" data-act="attach">Attach ${el}</button>
        <button class="btn" data-act="saturate">Add H</button>
        <button class="btn danger" data-act="delete">Delete</button>
      </div>`;
    return;
  }
  const m = measurement();
  const counts = {};
  sel.forEach((i) => (counts[s.elements[i]] = (counts[s.elements[i]] || 0) + 1));
  card.innerHTML = `
    <div class="card-head"><h3>${sel.length} atoms selected</h3><span class="hint">${Object.entries(counts).map(([e, c]) => `${e}${c > 1 ? c : ''}`).join(' ')}</span></div>
    ${m ? `<div class="muted" style="font-size:11px">${m.kind}</div><div class="big-measure">${m.value.toFixed(m.unit === 'Å' ? 4 : 2)}<small>${m.unit}</small></div>` : ''}
    <div class="chips">${sel.slice(0, 40).map((i) => atomChip(i)).join('')}${sel.length > 40 ? '<span class="muted">…</span>' : ''}</div>
    <div class="muted" style="font-size:11px;margin-top:10px">Translate selection (Å)</div>
    <div class="coord-grid"><span>Δ</span><input type="number" step="0.1" value="0" data-dt="0"/><input type="number" step="0.1" value="0" data-dt="1"/><input type="number" step="0.1" value="0" data-dt="2"/></div>
    <div class="btn-row">
      <button class="btn" data-act="translate">Move</button>
      <button class="btn" data-act="change">Change all to ${el}</button>
      <button class="btn" data-act="saturate">Add H</button>
      <button class="btn danger" data-act="delete">Delete</button>
    </div>`;
}

$('#selection-card').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-atom]');
  if (chip) { const i = +chip.dataset.atom; if (e.shiftKey) toggleSelect(i); else setSelection([i]); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'delete') return deleteAtoms(state.selection);
  if (act === 'saturate') return saturate(state.selection);
  if (act === 'change') return changeElement(state.selection, state.element);
  if (act === 'attach') return attachTo(state.selection[0], null);
  if (act === 'translate') {
    const d = $$('#selection-card [data-dt]').map((i) => parseFloat(i.value) || 0);
    const s = cur().clone();
    state.selection.forEach((i) => (s.positions[i] = v.add(s.positions[i], d)));
    s.invalidate();
    commit(s, 'Moved selection');
  }
});

$('#selection-card').addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.cart === undefined && t.dataset.frac === undefined) return;
  const i = state.selection[0];
  const s = cur().clone();
  if (t.dataset.cart !== undefined) s.positions[i][+t.dataset.cart] = parseFloat(t.value) || 0;
  else {
    const f = s.toFractional(s.positions[i]);
    f[+t.dataset.frac] = parseFloat(t.value) || 0;
    s.positions[i] = s.toCartesian(f);
  }
  s.invalidate();
  commit(s, `Moved atom ${i + 1}`);
});

// ======================================================================
// editing operations
// ======================================================================
function deleteAtoms(indices, withH = false) {
  if (!indices.length) return;
  const s = cur().clone();
  const kill = new Set(indices);
  if (withH) for (const i of indices) for (const n of s.neighbors(i, viewer.settings.bondTol)) if (s.elements[n.j] === 'H') kill.add(n.j);
  s.removeAtoms([...kill]);
  state.selection = [];
  commit(s, `Deleted ${kill.size} atom${kill.size > 1 ? 's' : ''}`);
}

function changeElement(indices, sym) {
  if (!indices.length) return;
  const s = cur().clone();
  indices.forEach((i) => (s.elements[i] = sym));
  s.invalidate();
  commit(s, `Changed ${indices.length} atom${indices.length > 1 ? 's' : ''} to ${sym}`);
}

function saturate(indices) {
  const s = cur().clone();
  const targets = indices && indices.length ? indices : null;
  const added = saturateWithHydrogen(s, targets, viewer.settings.bondTol);
  if (!added) return toast('No open valences found — nothing to add');
  commit(s, `Added ${added} hydrogen${added > 1 ? 's' : ''}`);
}

function addAtom(sym, pos, message) {
  const s = cur().clone();
  const i = s.addAtom(sym, pos);
  state.selection = [i];
  commit(s, message || `Added ${sym}${i + 1}`);
  return i;
}

function attachTo(i, pref) {
  if (i == null) return;
  const pos = suggestPosition(cur(), i, state.element, pref, { tol: viewer.settings.bondTol });
  addAtom(state.element, pos, `Added ${state.element} bonded to ${cur().elements[i]}${i + 1}`);
}

function selectFragment(seed) {
  const s = cur();
  const seen = new Set([seed]);
  const stack = [seed];
  while (stack.length) {
    const i = stack.pop();
    for (const n of s.neighbors(i, viewer.settings.bondTol)) if (!seen.has(n.j)) { seen.add(n.j); stack.push(n.j); }
  }
  setSelection([...seen]);
  setStatus(`Selected fragment of ${seen.size} atoms`);
}

// ---------- add-atom proposal (the "smart attach") ----------
let openCache = { version: -1, map: new Map() };
function openOf(i) {
  if (openCache.version !== state.version) openCache = { version: state.version, map: new Map() };
  if (!openCache.map.has(i)) openCache.map.set(i, openValence(cur(), i, viewer.settings.bondTol));
  return openCache.map.get(i);
}

function imageShift(d) {
  return v.sub(d.pos, cur().positions[d.atom]);
}

function proposalAt(x, y, displayIndex) {
  const s = cur();
  const el = state.element;
  const tol = viewer.settings.bondTol;
  if (displayIndex >= 0) {
    const d = viewer.display[displayIndex];
    const hit = viewer.worldAt(x, y, d.pos);
    let pref = v.sub(hit, d.pos);
    if (v.len(pref) < d.r * 0.15) pref = null;
    const pos = v.add(suggestPosition(s, d.atom, el, pref, { tol }), imageShift(d));
    return { anchor: d.atom, anchorPos: d.pos, pos };
  }
  if (!s.n) return { anchor: -1, pos: viewer.worldAt(x, y, [0, 0, 0]) };
  // nearest atom on screen sets the depth of the click
  const scr = viewer.display.map((d) => {
    const [sx, sy, sz] = viewer.toScreen(d.pos);
    return { d, dist: Math.hypot(sx - x, sy - y), z: sz };
  }).filter((o) => o.z < 1);
  if (!scr.length) return { anchor: -1, pos: viewer.worldAt(x, y, s.center()) };
  scr.sort((a, b) => a.dist - b.dist);
  const ref = scr[0].d.pos;
  const P = viewer.worldAt(x, y, ref);
  const ppa = viewer.pixelsPerAngstrom(ref);
  const cands = [];
  const seenAtoms = new Set();
  for (const o of scr) {
    const bl = (element(s.elements[o.d.atom]).covalent + element(el).covalent) * ppa;
    if (o.dist > bl * 1.8) break;
    if (seenAtoms.has(o.d.atom)) continue;
    seenAtoms.add(o.d.atom);
    const open = openOf(o.d.atom);
    const score = o.dist / bl + (open > 0 ? 0 : 0.9) + Math.max(0, o.z - scr[0].z) * 20;
    cands.push({ d: o.d, open, score });
  }
  if (!cands.length) return { anchor: -1, pos: P, freePos: P };
  cands.sort((a, b) => a.score - b.score);
  const withPos = (c) => ({ ...c, pos: v.add(suggestPosition(s, c.d.atom, el, v.sub(P, c.d.pos), { tol }), imageShift(c.d)) });
  const best = withPos(cands[0]);
  const ambiguous = cands.length > 1 && cands[1].score - cands[0].score < 0.3;
  return { anchor: best.d.atom, anchorPos: best.d.pos, pos: best.pos, freePos: P, ambiguous, cands: cands.slice(0, 5), withPos };
}

function showProposal(p) {
  state.proposal = p;
  if (!p) return viewer.setPreview(null);
  viewer.setPreview(p.pos, p.anchor >= 0 ? p.anchorPos : null, state.element);
}

function commitProposal(p) {
  const s = cur();
  if (p.anchor >= 0) addAtom(state.element, p.pos, `Added ${state.element} bonded to ${s.elements[p.anchor]}${p.anchor + 1}`);
  else addAtom(state.element, p.pos);
  showProposal(null);
}

function openAttachChooser(p, x, y) {
  const s = cur();
  const el = state.element;
  const items = p.cands.map((c) => {
    const e = s.elements[c.d.atom];
    return { html: `<span class="ball" style="background:${element(e).color}"></span>${e}${c.d.atom + 1}<span class="sub">${c.open > 0 ? `${c.open} open` : 'saturated'}</span>`, cand: c };
  });
  items.push({ html: `<span class="ball" style="background:${element(el).color};opacity:.6"></span>Place freely here<span class="sub">no bond</span>`, free: true });
  const pop = popup(x, y, `<h4>Attach ${el} to…</h4>${items.map((it, k) => `<button class="item" data-k="${k}">${it.html}</button>`).join('')}`);
  const preview = (k) => {
    const it = items[k];
    if (it.free) viewer.setPreview(p.freePos, null, el);
    else { const wp = p.withPos(it.cand); viewer.setPreview(wp.pos, wp.d.pos, el); it.pos = wp.pos; }
  };
  pop.addEventListener('mouseover', (e) => { const b = e.target.closest('[data-k]'); if (b) preview(+b.dataset.k); });
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-k]');
    if (!b) return;
    const it = items[+b.dataset.k];
    closePopups();
    if (it.free) addAtom(el, p.freePos);
    else { const wp = p.withPos(it.cand); commitProposal({ anchor: wp.d.atom, pos: wp.pos }); }
  });
}

// ======================================================================
// viewport interaction
// ======================================================================
function updateControls() {
  const block = ((state.shiftHeld || state.touchMulti) && state.mode === 'select') || (state.mode === 'move' && state.hoverAtom >= 0) || !!state.drag;
  viewer.controls.enabled = !block;
}

viewer.addEventListener('hover', (e) => {
  state.hoverAtom = e.atom;
  updateControls();
  const tip = $('#hover-tip');
  const ev = e.originalEvent;
  if (e.atom >= 0 && ev && !state.drag) {
    const s = state.appMode === 'build' ? cur() : viewer.structure;
    const d = viewer.display[e.displayIndex];
    if (!d) { tip.style.display = 'none'; return; }
    const el = element(s.elements[e.atom]);
    tip.innerHTML = `<b>${el.symbol}${e.atom + 1}</b> · ${el.name}${d.ghost ? ' <span class="mono">(image)</span>' : ''}<br><span class="mono">${d.pos.map((x) => fmt(x, 3)).join('  ')}</span>`;
    tip.style.display = 'block';
    tip.style.left = `${ev.clientX + 16}px`;
    tip.style.top = `${ev.clientY + 14}px`;
  } else tip.style.display = 'none';
  if (state.mode === 'add' && ev && !$('.popup')) showProposal(proposalAt(ev.clientX, ev.clientY, e.displayIndex));
});

viewer.addEventListener('pick', (e) => {
  const ev = e.originalEvent;
  const atom = e.atom;
  if (performance.now() < (state.swallowPickUntil || 0)) { state.swallowPickUntil = 0; return; }
  if (state.appMode !== 'build') return; // the viewer shows a calculation or a result there
  if (state.mode === 'select') {
    const now = performance.now();
    if (atom >= 0 && state.lastPick.atom === atom && now - state.lastPick.t < 350) { selectFragment(atom); state.lastPick = { atom: -1, t: 0 }; return; }
    state.lastPick = { atom, t: now };
    const add = ev.shiftKey || ev.metaKey || ev.ctrlKey || state.touchMulti;
    if (atom < 0) { if (!add) setSelection([]); return; }
    if (add) toggleSelect(atom);
    else setSelection([atom]);
    switchTab('atom', false);
  } else if (state.mode === 'add') {
    const p = proposalAt(ev.clientX, ev.clientY, e.displayIndex);
    if (p.ambiguous && e.displayIndex < 0) { showProposal(p); openAttachChooser(p, ev.clientX, ev.clientY); }
    else commitProposal(p);
  } else if (state.mode === 'delete') {
    if (atom >= 0) deleteAtoms([atom], ev.shiftKey);
  }
});

viewer.addEventListener('atomdown', (e) => {
  const ev = e.originalEvent;
  if (ev.button !== 0 || state.appMode !== 'build') return;
  if (state.mode === 'move' && e.atom >= 0) {
    const d = viewer.display[e.displayIndex];
    const atoms = state.selection.includes(e.atom) ? [...state.selection] : [e.atom];
    state.drag = { atoms, ref: d.pos, start: viewer.worldAt(ev.clientX, ev.clientY, d.pos), base: cur(), temp: null };
    ev.target.setPointerCapture?.(ev.pointerId);
    $('#viewport').classList.add('dragging');
    updateControls();
  } else if (state.mode === 'select' && (ev.shiftKey || state.touchMulti)) {
    state.box = { x: ev.clientX, y: ev.clientY };
    ev.target.setPointerCapture?.(ev.pointerId);
  }
});

viewer.addEventListener('drag', (e) => {
  const ev = e.originalEvent;
  if (state.drag) {
    const g = state.drag;
    const delta = v.sub(viewer.worldAt(ev.clientX, ev.clientY, g.ref), g.start);
    const t = g.base.clone();
    g.atoms.forEach((i) => (t.positions[i] = v.add(g.base.positions[i], delta)));
    t.invalidate();
    g.temp = t;
    viewer.setStructure(t);
    viewer.setSelection(state.selection);
  } else if (state.box) {
    const vp = $('#viewport').getBoundingClientRect();
    const b = $('#select-box');
    const x0 = Math.min(state.box.x, ev.clientX), y0 = Math.min(state.box.y, ev.clientY);
    Object.assign(b.style, { display: 'block', left: `${x0 - vp.left}px`, top: `${y0 - vp.top}px`, width: `${Math.abs(ev.clientX - state.box.x)}px`, height: `${Math.abs(ev.clientY - state.box.y)}px` });
    state.box.x1 = ev.clientX; state.box.y1 = ev.clientY;
  }
});

// a second finger on the screen: the camera takes over; a move or a box in progress is dropped, not committed
viewer.addEventListener('multitouch', () => {
  if (state.drag) {
    const g = state.drag;
    state.drag = null;
    $('#viewport').classList.remove('dragging');
    viewer.setStructure(g.base);
    viewer.setSelection(state.selection);
  }
  if (state.box) { state.box = null; $('#select-box').style.display = 'none'; }
  viewer.controls.enabled = true; // pinch and two-finger pan work in every mode
});

viewer.addEventListener('dragend', () => {
  if (state.drag) {
    const g = state.drag;
    state.drag = null;
    $('#viewport').classList.remove('dragging');
    if (g.temp) commit(g.temp, `Moved ${g.atoms.length} atom${g.atoms.length > 1 ? 's' : ''}`);
    updateControls();
  }
  if (state.box) {
    const b = state.box;
    state.box = null;
    $('#select-box').style.display = 'none';
    if (b.x1 == null) return;
    const [x0, x1] = [Math.min(b.x, b.x1), Math.max(b.x, b.x1)], [y0, y1] = [Math.min(b.y, b.y1), Math.max(b.y, b.y1)];
    const picked = new Set(state.selection);
    for (const d of viewer.display) {
      const [sx, sy, sz] = viewer.toScreen(d.pos);
      if (sz < 1 && sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) picked.add(d.atom);
    }
    setSelection([...picked]);
  }
});

viewer.addEventListener('context', (e) => {
  if (state.appMode !== 'build') return;
  const ev = e.originalEvent;
  const s = cur();
  closePopups();
  if (e.atom >= 0) {
    const i = e.atom;
    if (!state.selection.includes(i)) setSelection([i]);
    const el = element(s.elements[i]);
    const quick = ['H', 'C', 'N', 'O', 'F', 'S', 'Cl', 'Si', 'P', 'Br'];
    const pop = popup(ev.clientX, ev.clientY, `
      <h4>${el.symbol}${i + 1} · ${el.name}</h4>
      <button class="item" data-c="attach"><span class="ball" style="background:${element(state.element).color}"></span>Attach ${state.element} here</button>
      <button class="item" data-c="saturate">Add hydrogens<span class="sub">H</span></button>
      <button class="item" data-c="fragment">Select fragment</button>
      <button class="item" data-c="same">Select all ${el.symbol}</button>
      <button class="item" data-c="ptable">Show in periodic table</button>
      <button class="item" data-c="copy">Copy coordinates</button>
      <h4 style="margin-top:8px">Change element</h4>
      <div class="mini-els">${quick.map((q) => `<button data-to="${q}" style="color:${element(q).color === '#FFFFFF' ? 'inherit' : element(q).color}">${q}</button>`).join('')}</div>
      <button class="item" data-c="delete" style="color:var(--danger)">Delete${state.selection.length > 1 ? ` ${state.selection.length} atoms` : ' atom'}<span class="sub">⌫</span></button>`);
    pop.addEventListener('click', (ev2) => {
      const to = ev2.target.closest('[data-to]');
      if (to) { closePopups(); return changeElement(state.selection, to.dataset.to); }
      const b = ev2.target.closest('[data-c]');
      if (!b) return;
      closePopups();
      switch (b.dataset.c) {
        case 'attach': return attachTo(i, null);
        case 'saturate': return saturate(state.selection);
        case 'fragment': return selectFragment(i);
        case 'same': return setSelection(s.elements.map((x, k) => (x === s.elements[i] ? k : -1)).filter((k) => k >= 0));
        case 'ptable': switchTab('atom'); setFocusElement(s.elements[i]); return;
        case 'copy': navigator.clipboard?.writeText(`${s.elements[i]} ${s.positions[i].map((x) => fmt(x, 6)).join(' ')}`); return toast('Coordinates copied');
        case 'delete': return deleteAtoms(state.selection);
      }
    });
  } else {
    const pop = popup(ev.clientX, ev.clientY, `
      <h4>Viewport</h4>
      <button class="item" data-c="here"><span class="ball" style="background:${element(state.element).color}"></span>Add ${state.element} here</button>
      <button class="item" data-c="precise">Add atom at coordinates…</button>
      <button class="item" data-c="fit">Fit to window<span class="sub">F</span></button>
      <button class="item" data-c="all">Select all</button>`);
    pop.addEventListener('click', (ev2) => {
      const b = ev2.target.closest('[data-c]');
      if (!b) return;
      closePopups();
      if (b.dataset.c === 'here') commitProposal(proposalAt(ev.clientX, ev.clientY, -1));
      if (b.dataset.c === 'precise') preciseAddDialog();
      if (b.dataset.c === 'fit') viewer.fit();
      if (b.dataset.c === 'all') setSelection(s.elements.map((_, k) => k));
    });
  }
});

// ======================================================================
// popups, modals, toasts
// ======================================================================
function popup(x, y, html) {
  closePopups();
  const el = document.createElement('div');
  el.className = 'popup';
  el.innerHTML = html;
  $('#popup-layer').appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.min(x + 4, window.innerWidth - r.width - 8)}px`;
  el.style.top = `${Math.min(y + 4, window.innerHeight - r.height - 8)}px`;
  return el;
}

function closePopups() {
  $('#popup-layer').innerHTML = '';
  if (state.mode === 'add') showProposal(null);
}

document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.popup') && $('.popup')) { closePopups(); state.swallowPickUntil = performance.now() + 800; }
  if (!e.target.closest('.menu')) $$('.menu.open').forEach((m) => m.classList.remove('open'));
}, true);

function modal(title, bodyHTML, { foot = '', narrow = false, wide = false } = {}) {
  closeModal();
  const root = $('#modal-root');
  root.innerHTML = `<div class="backdrop"><div class="modal ${narrow ? 'narrow' : ''} ${wide ? 'wide' : ''}">
    <div class="modal-head"><h2>${title}</h2><button class="icon-btn" data-close><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
    <div class="modal-body">${bodyHTML}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div></div>`;
  const bd = root.firstElementChild;
  bd.addEventListener('pointerdown', (e) => { if (e.target === bd) closeModal(); });
  bd.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
  return bd.querySelector('.modal');
}

function closeModal() { $('#modal-root').innerHTML = ''; }

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, kind === 'error' ? 6000 : 3500);
}

function setStatus(msg) { $('#status-msg').textContent = msg; }

// ======================================================================
// dialogs
// ======================================================================
function preciseAddDialog() {
  const s = cur();
  const sel = state.selection;
  let start = s.n ? s.center() : [0, 0, 0];
  if (sel.length === 1) start = suggestPosition(s, sel[0], state.element, null, { tol: viewer.settings.bondTol });
  const m = modal('Add atom at coordinates', `
    <div class="form-row"><span>Element</span><input type="text" id="pa-el" value="${state.element}" list="el-list" style="width:90px" /></div>
    <datalist id="el-list">${ELEMENTS.map((e) => `<option value="${e.symbol}">${e.name}</option>`).join('')}</datalist>
    <div class="seg" id="pa-sys"><button data-sys="cart" class="active">Cartesian (Å)</button><button data-sys="frac" ${s.cell ? '' : 'disabled title="No unit cell"'}>Fractional</button></div>
    <div class="coord-grid"><span></span><span>x</span><span>y</span><span>z</span><span></span>
      ${start.map((x, k) => `<input type="number" step="0.01" id="pa-${k}" value="${fmt(x, 4)}" />`).join('')}</div>
    ${sel.length === 1 ? `<div class="muted" style="font-size:12px;margin-top:8px">Pre-filled with the ideal bonding position next to ${s.elements[sel[0]]}${sel[0] + 1}.</div>` : ''}
  `, { narrow: true, foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="pa-ok">Add atom</button>' });
  let sys = 'cart';
  m.querySelector('#pa-sys').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sys]');
    if (!b || b.disabled || b.dataset.sys === sys) return;
    const vals = [0, 1, 2].map((k) => parseFloat(m.querySelector(`#pa-${k}`).value) || 0);
    const conv = b.dataset.sys === 'frac' ? s.toFractional(vals) : s.toCartesian(vals);
    conv.forEach((x, k) => (m.querySelector(`#pa-${k}`).value = fmt(x, 4)));
    sys = b.dataset.sys;
    $$('#pa-sys button', m).forEach((x) => x.classList.toggle('active', x === b));
  });
  m.querySelector('#pa-ok').addEventListener('click', () => {
    const sym = normalizeSymbol(m.querySelector('#pa-el').value);
    if (sym === 'X') return toast('Unknown element symbol', 'error');
    let p = [0, 1, 2].map((k) => parseFloat(m.querySelector(`#pa-${k}`).value) || 0);
    if (sys === 'frac') p = s.toCartesian(p);
    closeModal();
    setElement(sym);
    addAtom(sym, p);
  });
  m.querySelector('#pa-el').select();
}

function helpDialog() {
  const k = (a, b) => `<kbd>${a}</kbd><span>${b}</span>`;
  modal('Help & keyboard shortcuts', `
    <div class="help-sec">Mouse</div>
    <div class="help-grid">
      ${k('Left drag', 'Rotate')}${k('Right drag', 'Pan')}${k('Scroll / middle drag', 'Zoom')}
      ${k('Click', 'Select an atom (shows it in the periodic table)')}${k('⇧ Click', 'Add / remove from selection')}
      ${k('⇧ Drag', 'Box select')}${k('Double-click', 'Select connected fragment')}${k('Right-click', 'Atom context menu')}
    </div>
    <div class="help-sec">Tools</div>
    <div class="help-grid">
      ${k('V', 'Select tool')}${k('A', 'Add-atom tool — hover to preview, click to place')}${k('D', 'Delete tool')}${k('M', 'Move tool')}
      ${k('⇧A', 'Add atom at exact coordinates')}${k('H', 'Add hydrogens to selection (or all)')}
      ${k('⌫ / Del', 'Delete selected atoms')}${k('Esc', 'Clear selection / back to select tool')}
    </div>
    <div class="help-sec">View</div>
    <div class="help-grid">
      ${k('F', 'Fit to window')}${k('1 · 2 · 3', 'Ball & stick · space-filling · sticks')}${k('O', 'Orthographic / perspective')}
      ${k('X · Y · Z', 'Look along an axis')}${k('P', 'Save PNG image')}${k('Space · ← →', 'Play / step a trajectory')}
    </div>
    <div class="help-sec">Files</div>
    <div class="muted">Open or drag &amp; drop <b>xyz, extxyz</b> (multi-frame trajectories), <b>POSCAR/CONTCAR</b>, <b>XDATCAR</b>, <b>CIF</b>, <b>PDB</b> and <b>SDF/MOL</b>. Export to XYZ, extended XYZ, POSCAR and CIF.</div>
  `);
}

// ---------- database dialog ----------
function databaseDialog(tab = 'crystal') {
  const m = modal('Open materials databases', `
    <div class="seg" id="db-tabs"><button data-t="crystal">Crystals · OPTIMADE</button><button data-t="molecule">Molecules · PubChem</button><button data-t="examples">Example files</button></div>
    <div id="db-body"></div>`);
  const body = m.querySelector('#db-body');
  const show = (t) => {
    $$('#db-tabs button', m).forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    if (t === 'crystal') crystalTab(body);
    else if (t === 'molecule') moleculeTab(body);
    else examplesTab(body);
  };
  m.querySelector('#db-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) show(b.dataset.t); });
  show(tab);
}

function crystalTab(body) {
  const last = JSON.parse(localStorage.getItem('mb-db') || '{}');
  body.innerHTML = `
    <div class="search-row"><input type="text" id="db-q" placeholder="Formula (TiO2, LiFePO4) or elements (Li, Fe, O)" value="${esc(last.q || '')}" /><button class="btn primary" id="db-go">Search</button></div>
    <div class="search-opts">
      <label>Database <select id="db-prov">${PROVIDERS.map((p) => `<option value="${p.id}" ${p.id === (last.prov || 'mp') ? 'selected' : ''}>${p.name}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="db-exact" ${last.exact === false ? '' : 'checked'} /> only these elements</label>
      <label>max atoms <input type="number" id="db-max" value="${last.max ?? 60}" min="0" style="width:64px" /></label>
    </div>
    <div class="db-note" id="db-note" hidden></div>
    <div class="results" id="db-results"><div class="placeholder">Search open crystal-structure databases through the <b>OPTIMADE</b> API.<br>Try <b>SiO2</b>, <b>GaN</b>, <b>Li, Co, O</b> or <b>Fe</b>.</div></div>`;
  detectProxy().then((mode) => {
    if (mode === 'locked') {
      const note = $('#db-note');
      if (note) { note.hidden = false; note.textContent = LOCKED; }
      return;
    }
    if (mode !== 'none') return;
    const sel = $('#db-prov');
    if (!sel) return;
    for (const opt of sel.options) {
      const p = PROVIDERS.find((x) => x.id === opt.value);
      if (!providerUsable(p, mode)) { opt.disabled = true; opt.textContent += ' — local server only'; }
    }
    if (sel.selectedOptions[0]?.disabled) sel.value = PROVIDERS.find((p) => providerUsable(p, mode)).id;
    const note = $('#db-note');
    note.hidden = false;
    note.innerHTML = 'Online version: databases that block direct browser access are greyed out. Run MaterialBuilder locally with <span class="mono">python3 server.py</span> to use all of them.';
  });
  const run = async () => {
    const q = $('#db-q').value;
    const prov = PROVIDERS.find((p) => p.id === $('#db-prov').value);
    const exact = $('#db-exact').checked;
    const max = parseInt($('#db-max').value, 10) || 0;
    localStorage.setItem('mb-db', JSON.stringify({ q, prov: prov.id, exact, max }));
    const res = $('#db-results');
    res.innerHTML = `<div class="placeholder"><span class="spinner"></span>Querying ${esc(prov.name)}…</div>`;
    try {
      const { results, total, filter } = await optimadeSearch(prov, q, { exact, maxSites: max });
      if (!results.length) { res.innerHTML = `<div class="placeholder">No structures found.<br><span class="mono" style="font-size:11px">${esc(filter)}</span></div>`; return; }
      res.innerHTML = `<div class="muted" style="font-size:11px">${total} match${total === 1 ? '' : 'es'}${total > results.length ? `, showing ${results.length}` : ''} · <span class="mono">${esc(filter)}</span></div>`
        + results.map((r, k) => `<div class="result" data-k="${k}"><span class="rf">${esc(r.formula || r.structure.formula())}</span><span class="rmeta">${esc(r.id)} · ${r.structure.n} atoms${r.structure.cell ? ` · V=${cellParams(r.structure.cell).volume.toFixed(1)} Å³` : ''}</span><span class="rload">Open →</span></div>`).join('');
      res.onclick = (e) => {
        const d = e.target.closest('[data-k]');
        if (!d) return;
        const r = results[+d.dataset.k];
        closeModal();
        loadFrames([r.structure], { message: `Loaded ${r.formula} (${r.id}) from ${prov.name}` });
      };
    } catch (err) {
      res.innerHTML = `<div class="placeholder" style="color:var(--danger)">${esc(err.message)}</div>`;
    }
  };
  $('#db-go').onclick = run;
  $('#db-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  $('#db-q').focus();
}

function moleculeTab(body) {
  body.innerHTML = `
    <div class="search-row"><input type="text" id="pc-q" placeholder="Molecule name — caffeine, aspirin, glucose, C60…" /><button class="btn primary" id="pc-go">Search</button></div>
    <div class="results" id="pc-results"><div class="placeholder">Load 3D molecular structures from <b>PubChem</b> (NIH, public domain).</div></div>`;
  const run = async () => {
    const q = $('#pc-q').value.trim();
    if (!q) return;
    const res = $('#pc-results');
    res.innerHTML = '<div class="placeholder"><span class="spinner"></span>Searching PubChem…</div>';
    try {
      const hits = await pubchemSearch(q);
      if (!hits.length) { res.innerHTML = '<div class="placeholder">No compounds found.</div>'; return; }
      res.innerHTML = hits.map((h, k) => `<div class="result" data-k="${k}"><span class="rf">${esc(h.formula)}</span><span class="rmeta">${esc(h.title)} · CID ${h.cid} · ${(+h.weight).toFixed(2)} g/mol</span><span class="rload">Open →</span></div>`).join('');
      res.onclick = async (e) => {
        const d = e.target.closest('[data-k]');
        if (!d) return;
        const h = hits[+d.dataset.k];
        d.querySelector('.rload').innerHTML = '<span class="spinner"></span>';
        try {
          const { structure, flat } = await pubchemStructure(h.cid, h.title);
          closeModal();
          loadFrames([structure], { message: `Loaded ${h.title} from PubChem${flat ? ' (2D only — no 3D conformer available)' : ''}` });
        } catch (err) { toast(err.message, 'error'); d.querySelector('.rload').textContent = 'Open →'; }
      };
    } catch (err) {
      res.innerHTML = `<div class="placeholder" style="color:var(--danger)">${esc(err.message)}</div>`;
    }
  };
  $('#pc-go').onclick = run;
  $('#pc-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  $('#pc-q').focus();
}

function examplesTab(body) {
  body.innerHTML = `<div class="results">${EXAMPLES.map((x, k) => `<div class="result" data-k="${k}"><span class="rf" style="min-width:0">${esc(x.label)}</span><span class="rmeta">examples/${esc(x.file)}</span><span class="rload">Open →</span></div>`).join('')}</div>`;
  body.querySelector('.results').onclick = (e) => {
    const d = e.target.closest('[data-k]');
    if (!d) return;
    closeModal();
    loadExample(EXAMPLES[+d.dataset.k].file);
  };
}

async function loadExample(file) {
  try {
    const r = await fetch(`examples/${file}`);
    if (!r.ok) throw new Error(`Could not load examples/${file}`);
    openText(file, await r.text());
  } catch (err) { toast(err.message, 'error'); }
}

// ======================================================================
// files
// ======================================================================
function openText(name, text) {
  try {
    const { frames, format } = parseStructureFile(name, text);
    loadFrames(frames, { message: `Opened ${name} — ${frames.length > 1 ? `${frames.length} frames, ` : ''}${frames[0].n} atoms (${format.toUpperCase()})` });
  } catch (err) {
    toast(`${name}: ${err.message}`, 'error');
  }
}

async function openFiles(files) {
  const list = [...files];
  if (!list.length || !editable()) return;
  const f = list[0];
  openText(f.name, await f.text());
  if (list.length > 1) toast('Only the first file was opened');
}

$('#file-input').addEventListener('change', (e) => { openFiles(e.target.files); e.target.value = ''; });

const vp = $('#viewport');
let dragDepth = 0;
vp.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#drop-overlay').classList.add('show'); });
vp.addEventListener('dragover', (e) => e.preventDefault());
vp.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop-overlay').classList.remove('show'); } });
vp.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').classList.remove('show');
  openFiles(e.dataTransfer.files);
});

function download(name, text, type = 'text/plain') {
  const url = typeof text === 'string' && text.startsWith('data:') ? text : URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (!url.startsWith('data:')) setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function baseName() {
  return (cur().name || cur().formula() || 'structure').replace(/[^\w.-]+/g, '_').slice(0, 60);
}

function exportAs(kind) {
  const s = cur();
  if (!s.n) return toast('Nothing to export', 'error');
  try {
    if (kind === 'xyz') download(`${baseName()}.xyz`, toXYZ(s));
    if (kind === 'extxyz') download(`${baseName()}.extxyz`, toExtXYZ(state.frames));
    if (kind === 'poscar') download('POSCAR', toPOSCAR(s));
    if (kind === 'cif') download(`${baseName()}.cif`, toCIF(s));
    toast(`Exported ${kind.toUpperCase()}`, 'ok');
  } catch (err) { toast(err.message, 'error'); }
}

// ======================================================================
// trajectory playback
// ======================================================================
function renderTrajectoryBar() {
  const bar = $('#traj-bar');
  const n = state.frames.length;
  bar.hidden = n < 2;
  if (n < 2) return;
  const sl = $('#traj-slider');
  sl.max = n - 1;
  sl.value = state.frame;
  $('#traj-label').textContent = `${state.frame + 1} / ${n}`;
  const info = cur().info || {};
  const key = Object.keys(info).find((k) => /energy/i.test(k));
  $('#traj-info').textContent = key ? `${key} = ${typeof info[key] === 'number' ? info[key].toFixed(4) : info[key]}` : info.step != null ? `step ${info.step}` : '';
}

function setFrame(i) {
  const n = state.frames.length;
  state.frame = ((i % n) + n) % n;
  state.version++;
  viewer.setStructure(cur());
  viewer.setSelection(state.selection.filter((k) => k < cur().n));
  renderTrajectoryBar();
  renderMeasureStatus();
  if (state.selection.length) renderSelectionCard();
  $('#doc-formula').textContent = cur().formula();
  document.dispatchEvent(new Event('mb:structure'));
}

function play() {
  if (state.frames.length < 2) return;
  stopPlayback();
  const fps = +$('#traj-fps').value;
  $('#traj-bar').classList.add('playing');
  state.playing = setInterval(() => setFrame(state.frame + 1), 1000 / fps);
}

function stopPlayback() {
  if (state.playing) clearInterval(state.playing);
  state.playing = null;
  $('#traj-bar').classList.remove('playing');
}

$('#traj-play').onclick = () => (state.playing ? stopPlayback() : play());
$('#traj-first').onclick = () => { stopPlayback(); setFrame(0); };
$('#traj-last').onclick = () => { stopPlayback(); setFrame(state.frames.length - 1); };
$('#traj-slider').addEventListener('input', (e) => { stopPlayback(); setFrame(+e.target.value); });
$('#traj-fps').addEventListener('change', () => { if (state.playing) play(); });

// ======================================================================
// display settings
// ======================================================================
function setStyle(style) {
  viewer.settings.style = style;
  $$('#style-seg button').forEach((b) => b.classList.toggle('active', b.dataset.style === style));
  viewer.rebuild();
}

function setProjection(p) {
  viewer.setProjection(p);
  $$('#proj-seg button').forEach((b) => b.classList.toggle('active', b.dataset.proj === p));
  $('#proj-btn').textContent = p === 'orthographic' ? 'ortho' : 'persp';
  updateControls();
}

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $$('#theme-seg button').forEach((b) => b.classList.toggle('active', b.dataset.theme === t));
  localStorage.setItem('mb-theme', t);
  viewer.rebuild();
}

$('#style-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-style]'); if (b) setStyle(b.dataset.style); });
$('#proj-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-proj]'); if (b) setProjection(b.dataset.proj); });
$('#theme-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (b) setTheme(b.dataset.theme); });
$('#atom-scale').addEventListener('input', (e) => { viewer.settings.atomScale = +e.target.value; $('#atom-scale-out').textContent = (+e.target.value).toFixed(2); viewer.rebuild(); });
$('#bond-tol').addEventListener('input', (e) => {
  viewer.settings.bondTol = +e.target.value;
  $('#bond-tol-out').textContent = (+e.target.value).toFixed(2);
  state.version++;
  viewer.rebuild();
  renderSelectionCard();
});
$('#show-bonds').addEventListener('change', (e) => { viewer.settings.showBonds = e.target.checked; viewer.rebuild(); });
$('#show-cell').addEventListener('change', (e) => { viewer.settings.showCell = e.target.checked; viewer.rebuild(); });
$('#show-boundary').addEventListener('change', (e) => { viewer.settings.boundaryAtoms = e.target.checked; viewer.rebuild(); });
$('#labels-select').addEventListener('change', (e) => { viewer.settings.labels = e.target.value; viewer.updateLabels(); });
$('#repeat-inputs').addEventListener('change', () => {
  viewer.settings.repeat = $$('#repeat-inputs input').map((i) => Math.min(8, Math.max(1, parseInt(i.value, 10) || 1)));
  viewer.rebuild();
  viewer.fit();
});

function switchTab(name, force = true) {
  if (!force && $('.tab.active')?.dataset.tab === name) return;
  $$('#tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.tab-body').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
}
$('#tabs').addEventListener('click', (e) => { const t = e.target.closest('.tab'); if (t) switchTab(t.dataset.tab); });

// ======================================================================
// commands & menus
// ======================================================================
function viewAlongCell(k) {
  const s = cur();
  if (!s.cell) return;
  const dir = v.scale(s.cell[k], -1);
  const up = k === 2 ? s.cell[1] : s.cell[2];
  viewer.viewAlong(dir, up);
}

const COMMANDS = {
  new: () => loadFrames([new Structure({ name: 'Untitled' })], { message: 'New empty structure — pick an element and click to add atoms' }),
  open: () => $('#file-input').click(),
  database: () => databaseDialog(),
  'export-xyz': () => exportAs('xyz'),
  'export-extxyz': () => exportAs('extxyz'),
  'export-poscar': () => exportAs('poscar'),
  'export-cif': () => exportAs('cif'),
  screenshot: () => {
    const bg = document.documentElement.dataset.theme === 'light' ? '#eef2f7' : '#121824';
    download(`${baseName()}.png`, viewer.screenshot(bg));
  },
  undo, redo,
  'select-all': () => setSelection(cur().elements.map((_, i) => i)),
  'select-invert': () => { const sel = new Set(state.selection); setSelection(cur().elements.map((_, i) => i).filter((i) => !sel.has(i))); },
  'select-element': () => {
    const els = new Set(state.selection.map((i) => cur().elements[i]));
    if (!els.size) els.add(state.element);
    setSelection(cur().elements.map((e, i) => (els.has(e) ? i : -1)).filter((i) => i >= 0));
  },
  'select-fragment': () => { if (state.selection.length) selectFragment(state.selection[0]); },
  'add-precise': preciseAddDialog,
  saturate: () => saturate(state.selection),
  delete: () => deleteAtoms(state.selection),
  center: () => {
    const s = cur().clone();
    if (s.cell) s.translate(v.sub(s.toCartesian([0.5, 0.5, 0.5]), s.centroid()));
    else s.translate(v.scale(s.centroid(), -1));
    commit(s, 'Centered');
    viewer.fit();
  },
  wrap: () => { const s = cur().clone(); s.wrap(); commit(s, 'Wrapped'); },
  fit: () => viewer.fit(),
  'view-x': () => viewer.viewAlong([-1, 0, 0], [0, 0, 1]),
  'view-y': () => viewer.viewAlong([0, -1, 0], [0, 0, 1]),
  'view-z': () => viewer.viewAlong([0, 0, -1], [0, 1, 0]),
  'view-a': () => viewAlongCell(0),
  'view-b': () => viewAlongCell(1),
  'view-c': () => viewAlongCell(2),
  'style-ballstick': () => setStyle('ballstick'),
  'style-spacefill': () => setStyle('spacefill'),
  'style-sticks': () => setStyle('sticks'),
  'toggle-projection': () => setProjection(viewer.settings.projection === 'perspective' ? 'orthographic' : 'perspective'),
  'toggle-theme': () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
  help: helpDialog,
  'touch-layout': () => {
    const next = { auto: 'on', on: 'off', off: 'auto' }[touchSetting()];
    setTouch(next);
    toast(`Touch layout: ${next}${next === 'auto' ? (isTouchUI() ? ' (on: touch screen)' : ' (off: no touch screen)') : ''}`);
  },
  'touch-multi': () => {
    state.touchMulti = !state.touchMulti;
    $('#touch-multi').classList.toggle('active', state.touchMulti);
    if (state.touchMulti && state.mode !== 'select') setMode('select');
    updateControls();
    toast(state.touchMulti ? 'Multi-select: taps add to the selection, a drag draws a box' : 'Multi-select off');
  },
  'toggle-panel': () => {
    document.body.classList.toggle('panel-hidden');
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  },
};

function syncTouch() {
  const el = $('#touch-state');
  if (el) el.textContent = touchSetting() === 'auto' ? `auto · ${isTouchUI() ? 'on' : 'off'}` : touchSetting();
  if (!isTouchUI() && state.touchMulti) { state.touchMulti = false; $('#touch-multi')?.classList.remove('active'); updateControls(); }
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
window.addEventListener('touchui', syncTouch);
syncTouch();

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (b && COMMANDS[b.dataset.cmd]) {
    $$('.menu.open').forEach((m) => m.classList.remove('open'));
    COMMANDS[b.dataset.cmd]();
    return;
  }
  const t = e.target.closest('[data-template]');
  if (t) {
    $$('.menu.open').forEach((m) => m.classList.remove('open'));
    const [kind, id] = t.dataset.template.split(':');
    if (kind === 'example') return loadExample(id);
    const tpl = (kind === 'mol' ? MOLECULES : CRYSTALS).find((x) => x.id === id);
    const s = tpl.make();
    loadFrames([s], { message: `Built ${tpl.label}` });
    if (kind === 'xtal') switchTab('structure');
    return;
  }
  const mb = e.target.closest('.menu-btn');
  if (mb && mb.parentElement.classList.contains('menu')) {
    const menu = mb.parentElement;
    const wasOpen = menu.classList.contains('open');
    $$('.menu.open').forEach((m) => m.classList.remove('open'));
    if (!wasOpen) menu.classList.add('open');
  }
});

// hovering across the menu bar switches open menus
$$('.menu').forEach((m) => m.addEventListener('mouseenter', () => {
  if ($('.menu.open') && !m.classList.contains('open')) { $$('.menu.open').forEach((x) => x.classList.remove('open')); m.classList.add('open'); }
}));

$('#toolrail').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });

$('#build-menu').innerHTML = `
  <div><div class="menu-label">Molecules</div>${MOLECULES.map((m) => `<button data-template="mol:${m.id}"><span>${m.label}</span><span class="sub">${m.formula}</span></button>`).join('')}</div>
  <div><div class="menu-label">Crystals &amp; 2D materials</div>${CRYSTALS.map((m) => `<button data-template="xtal:${m.id}"><span>${m.label}</span><span class="sub">${m.formula}</span></button>`).join('')}
  <hr /><div class="menu-label">Example files</div>${EXAMPLES.map((x) => `<button data-template="example:${x.file}"><span>${x.label}</span></button>`).join('')}</div>`;

// ======================================================================
// keyboard
// ======================================================================
document.addEventListener('keydown', (e) => {
  if (e.key === 'Shift') { state.shiftHeld = true; updateControls(); }
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target.isContentEditable) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (state.appMode !== 'build') {
    // Calcul and Analyse: only the view keys; editing, opening files and the model's trajectory belong to Build
    if (mod || e.altKey) return;
    if (state.appMode === 'workflow' && !$('#modal-root .backdrop') && workflowPanel.key(e)) return;
    if (e.key === 'Escape') { if ($('#modal-root .backdrop')) return closeModal(); if ($('.popup')) return closePopups(); return setAppMode('build'); }
    const view = { f: () => viewer.fit(), o: COMMANDS['toggle-projection'], p: COMMANDS.screenshot, x: COMMANDS['view-x'], y: COMMANDS['view-y'], z: COMMANDS['view-z'],
      1: () => setStyle('ballstick'), 2: () => setStyle('spacefill'), 3: () => setStyle('sticks'), '?': helpDialog };
    if (view[k]) { e.preventDefault(); view[k](); }
    return;
  }
  if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k === 'y') { e.preventDefault(); return redo(); }
  if (mod && k === 'a') { e.preventDefault(); return COMMANDS['select-all'](); }
  if (mod && k === 'o') { e.preventDefault(); return COMMANDS.open(); }
  if (mod && k === 'k') { e.preventDefault(); return COMMANDS.database(); }
  if (mod || e.altKey) return;
  if ($('#modal-root .backdrop')) { if (e.key === 'Escape') closeModal(); return; }
  switch (e.key) {
    case 'Escape':
      if ($('.popup')) return closePopups();
      if (state.mode !== 'select') return setMode('select');
      return setSelection([]);
    case 'Delete': case 'Backspace': e.preventDefault(); return deleteAtoms(state.selection);
    case ' ': e.preventDefault(); return state.playing ? stopPlayback() : play();
    case 'ArrowRight': if (state.frames.length > 1) { stopPlayback(); setFrame(state.frame + 1); } return;
    case 'ArrowLeft': if (state.frames.length > 1) { stopPlayback(); setFrame(state.frame - 1); } return;
    case '?': return helpDialog();
  }
  if (e.shiftKey && k === 'a') return preciseAddDialog();
  const map = { v: () => setMode('select'), a: () => setMode('add'), d: () => setMode('delete'), m: () => setMode('move'), f: () => viewer.fit(),
    h: () => saturate(state.selection), o: COMMANDS['toggle-projection'], p: COMMANDS.screenshot,
    x: COMMANDS['view-x'], y: COMMANDS['view-y'], z: COMMANDS['view-z'], 1: () => setStyle('ballstick'), 2: () => setStyle('spacefill'), 3: () => setStyle('sticks') };
  if (map[k]) { e.preventDefault(); map[k](); }
});
document.addEventListener('keyup', (e) => { if (e.key === 'Shift') { state.shiftHeld = false; updateControls(); } });
window.addEventListener('blur', () => { state.shiftHeld = false; updateControls(); });

// ======================================================================
// start-up
// ======================================================================
viewer.controls.keys = [];
setTheme(localStorage.getItem('mb-theme') || 'dark');
renderElementBar();
setElement('C');
setFocusElement('C', false);
setMode('select');

(function boot() {
  let start = null;
  try {
    const saved = JSON.parse(localStorage.getItem('mb-structure') || 'null');
    if (saved?.text) {
      const { frames } = parseStructureFile('saved.extxyz', saved.text);
      start = frames[0];
      start.name = saved.name || start.name;
    }
  } catch { start = null; }
  if (!start || !start.n) start = MOLECULES.find((m) => m.id === 'c6h6').make();
  state.frames = [start];
  viewer.setStructure(start, { fit: true });
  updateAll();
  setStatus(isTouchUI() ? 'Ready — one finger rotates, two fingers pinch and pan; press and hold an atom for its actions.' : 'Ready — drag to rotate, scroll to zoom. Press ? for help.');
})();

// expose for debugging in the console
// ======================================================================
// Build / Calcul / Analyse
// ======================================================================
const MODE_TEXT = {
  calc: '<b>Calcul</b> · showing the cell to be computed · structure read-only',
  analyse: '<b>Analyse</b> · showing results · structure read-only',
  workflow: '<b>Workflow</b> · showing a structure of the workflow · structure read-only',
};

/** Calcul and Analyse show their own structures in the viewer; null goes back to the structure itself. */
function preview(s) {
  state.preview = s;
  if (state.appMode === 'build') return;
  const show = s || cur();
  viewer.setStructure(show, { fit: !state.previewFitted });
  state.previewFitted = true;
  viewer.setSelection([]);
}

function setAppMode(mode) {
  if (mode === state.appMode) return;
  const prev = state.appMode;
  closePopups();
  if (prev === 'analyse') analysePanel.leave();
  if (prev === 'workflow') workflowPanel.leave();
  state.appMode = mode;
  document.body.dataset.appMode = mode;
  $$('.mode-btn[data-app-mode]').forEach((b) => b.classList.toggle('active', b.dataset.appMode === mode));
  const banner = $('#mode-banner');
  banner.hidden = mode === 'build';
  banner.innerHTML = MODE_TEXT[mode] ? `<svg class="lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>${MODE_TEXT[mode]}</span><button class="chip-btn" data-app-mode="build" title="Edit this structure">Edit structure</button><button class="chip-btn" data-pick-structure title="A template, a file or a database entry: it opens in Build">Pick another…</button>` : '';
  $('#hover-tip').style.display = 'none';
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  if (mode === 'build') {
    state.preview = null;
    state.previewFitted = false;
    viewer.setStructure(cur());
    viewer.setSelection(state.selection);
    updateAll();
    setStatus('Build: edit the structure');
    return;
  }
  stopPlayback();
  setMode('select');
  setSelection([]);
  if (mode === 'calc') { setStatus('Calcul: set up and run calculations — the structure is read-only'); calcPanel.enter(); }
  if (mode === 'analyse') { setStatus('Analyse: plots, exports and movies — the structure is read-only'); analysePanel.enter(); }
  if (mode === 'workflow') { setStatus(isTouchUI() ? 'Workflow: drag from an output to an input to link nodes, double-tap or press and hold for a new node, pinch to zoom' : 'Workflow: drag from an output to an input to link nodes, double-click for a new node — the structure is read-only'); workflowPanel.enter(); }
}

/** Another structure from anywhere: templates, a file or the databases; whichever is chosen opens in Build. */
function pickStructureMenu(x, y) {
  const pop = popup(x, y, `<h4>Pick another structure</h4>
    <button class="item" data-pick="templates">Molecules and crystals<span class="sub">templates</span></button>
    <button class="item" data-pick="database">Search the databases<span class="sub">OPTIMADE, PubChem</span></button>
    <button class="item" data-pick="open">Open a file<span class="sub">xyz, extxyz, POSCAR, CIF…</span></button>
    <button class="item" data-pick="new">Start from an empty structure</button>`);
  pop.style.top = `${Math.max(8, y - pop.offsetHeight - 8)}px`; // above the button
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    closePopups();
    const what = b.dataset.pick;
    if (what === 'templates') {
      setAppMode('build');
      requestAnimationFrame(() => $('#templates-menu').classList.add('open'));
    } else if (what === 'new') COMMANDS.new();
    else COMMANDS[what]();
  });
}

document.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-pick-structure]');
  if (pick) {
    const r = pick.getBoundingClientRect();
    pickStructureMenu(r.left, r.top);
    return;
  }
  const b = e.target.closest('button[data-app-mode]'); // not body, which carries the current mode
  if (!b) return;
  $$('.menu.open').forEach((m) => m.classList.toggle('open', false));
  const want = b.dataset.appMode;
  setAppMode(want === state.appMode ? 'build' : want);
});

const calcPanel = initCalc($('#calc-panel'), {
  cur, viewer, toast, setSelection, preview, mode: () => state.appMode,
  openAnalyse: (id) => { setAppMode('analyse'); analysePanel.enter(id); },
});
const analysePanel = initAnalyse($('#analyse-panel'), {
  viewer, toast, preview, mode: () => state.appMode, frames: () => state.frames,
  applyStructure: (s) => { setAppMode('build'); commit(s, `Applied ${s.name || 'the result'} to the structure`); viewer.fit(); },
});
const workflowPanel = initWorkflow($('#workflow-panel'), $('#wf-editor'), {
  cur, toast, preview, mode: () => state.appMode, calcSettings: () => calcPanel.settings(), structureToPlain, structureFromPlain,
  openAnalyse: (id) => { setAppMode('analyse'); analysePanel.enter(id); },
  applyStructure: (s) => { setAppMode('build'); commit(s, `Opened ${s.name || 'a structure of the workflow'} from the workflow`); viewer.fit(); },
});
document.body.dataset.appMode = 'build';
initAccount({ modal, closeModal, toast, openWorkflow: (id) => { setAppMode('workflow'); workflowPanel.open(id); } });

// expose for debugging in the console
window.mb = { state, viewer, cur, commit, calcPanel, analysePanel, workflowPanel, setAppMode };
