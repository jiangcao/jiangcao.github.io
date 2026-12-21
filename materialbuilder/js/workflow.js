// Workflow mode: a graph editor for workflows (nodes with typed sockets, links from outputs to inputs) and a tracker of their
// progress. The workflows live in the server (workflow/engine.py), which runs them, keeps their data and state on disk
// (checkpoints), and resumes them after a restart; this page edits the graph and shows what the engine reports.
import { apiFetch, hasToken, LOCKED } from './auth.js';
import { chart, download } from './plot.js';
import { CODE_FIELDS, FORCE_FIELDS, ENSEMBLES } from './calc.js';
import * as store from './results.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clone = (x) => JSON.parse(JSON.stringify(x));
const NODE_W = 206;

const TYPE_COLOR = { structure: 'var(--series-1)', number: 'var(--series-3)', forces: 'var(--series-2)', bands: 'var(--series-7)',
  dos: 'var(--series-5)', table: 'var(--series-4)', trajectory: 'var(--series-6)' };
const GROUP_COLOR = { Input: 'var(--faint)', Structure: 'var(--accent-2)', Calculation: 'var(--accent)', Analysis: 'var(--sel)' };
const STATUS = {
  pending: ['○', 'Pending'], running: ['●', 'Running'], done: ['✓', 'Done'], cached: ['↺', 'Reused'], error: ['✕', 'Failed'],
  blocked: ['!', 'Blocked'], interrupted: ['‖', 'Interrupted'], cancelled: ['–', 'Cancelled'],
};
const WF_STATUS = { draft: ['○', 'Draft', 'pending'], running: ['●', 'Running', 'running'], paused: ['‖', 'Paused', 'interrupted'],
  interrupted: ['‖', 'Interrupted', 'interrupted'], finished: ['✓', 'Finished', 'done'], failed: ['✕', 'Failed', 'error'], cancelled: ['–', 'Cancelled', 'cancelled'] };
const ITEM_STATUS = { queued: ['○', 'Waiting', 'pending'], running: ['●', 'Running', 'running'], done: ['✓', 'Done', 'done'], error: ['✕', 'Failed', 'error'],
  cancelled: ['–', 'Cancelled', 'cancelled'], interrupted: ['‖', 'Interrupted', 'interrupted'] };
const KSPACINGS = [1.0, 0.8, 0.6, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15];

const fmtTime = (s) => (s == null ? '—' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const fmtNum = (v, d = 4) => (v == null || !Number.isFinite(v) ? '—' : Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(3) : v.toFixed(d));
const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const formulaOf = (s) => { const c = {}; (s?.elements || []).forEach((e) => { c[e] = (c[e] || 0) + 1; }); return Object.entries(c).map(([e, n]) => e + (n > 1 ? n : '')).join(''); };
const statusChip = (code, map = STATUS, cls = 'wf-st') => { const [ic, lab, st] = map[code] || ['○', code || '?', 'pending']; return `<span class="st-${st || code}"><span class="${cls}"><i>${ic}</i>${esc(lab)}</span></span>`; };

/**
 * app: { cur, toast, preview(structure|null), mode(), calcSettings(), openAnalyse(id), applyStructure(s), structureFromPlain, structureToPlain }
 */
export function initWorkflow(panel, editor, app) {
  const W = {
    types: null, list: [], id: localStorage.getItem('mb-wf') || null, wf: null, graph: null, sel: null, selLink: null,
    view: { x: 60, y: 80, z: 1 }, fitted: false, detail: null, openItem: null, itemData: null, show3d: false,
    saveTimer: null, saving: false, editSeq: 0, savedSeq: 0, drag: null, menu: null, charts: [], solver: { hosts: null, info: {} },
    error: null, pollTimer: null, listAt: 0, typingAt: 0, panelRetry: null, listIndex: 0,
    slurm: { open: false, profiles: null, profile: localStorage.getItem('mb-slurm-profile') || 'euler', settings: JSON.parse(localStorage.getItem('mb-slurm') || '{}'), files: null, file: null, error: null },
  };
  const back = document.createElement('button');
  back.className = 'wf-tb wf-back';
  back.innerHTML = '← Back to the workflow graph';
  editor.after(back);
  back.addEventListener('click', () => { W.show3d = false; editor.classList.remove('show3d'); app.preview(null); });

  // ------------------------------------------------------------------ server
  async function call(path, body, raw = false) {
    if (!hasToken()) throw new Error(LOCKED);
    const r = await apiFetch(`api/workflows${path}`, body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    if (r.status === 401) throw new Error(LOCKED);
    if (raw && r.ok) return r.blob();
    if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('No workflow engine on this site: run MaterialBuilder locally with python3 server.py');
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  async function loadList() {
    try {
      const d = await call('');
      W.types = d.types;
      W.list = d.workflows;
      W.error = null;
      W.listAt = Date.now();
    } catch (err) { W.error = err.message; }
  }

  async function loadSolverHosts() {
    if (W.solver.hosts || !hasToken()) return;
    try {
      const r = await apiFetch('api/solver/status');
      const d = await r.json();
      if (r.ok) W.solver.hosts = d.hosts || [];
    } catch { /* the inspector shows what it has */ }
  }

  async function solverInfo(host, backend) {
    const key = `${host || ''}/${backend}`;
    if (W.solver.info[key] !== undefined) return W.solver.info[key];
    W.solver.info[key] = null;
    try {
      const r = await apiFetch(`api/solver/status?backend=${encodeURIComponent(backend)}${host ? `&host=${encodeURIComponent(host)}` : ''}`);
      const d = await r.json();
      if (r.ok) {
        if (d.starting) { delete W.solver.info[key]; setTimeout(() => { if (W.sel) renderPanel(); }, 3000); return null; }
        W.solver.info[key] = d.info || {};
        if (!W.solver.hosts) W.solver.hosts = d.hosts;
        renderPanel();
      }
    } catch { /* not reachable */ }
    return W.solver.info[key];
  }

  async function open(id) {
    W.id = id;
    W.sel = null; W.selLink = null; W.detail = null; W.openItem = null; W.itemData = null;
    W.fitted = false;
    if (id) localStorage.setItem('mb-wf', id); else localStorage.removeItem('mb-wf');
    W.wf = null; W.graph = null;
    if (id) {
      try {
        W.wf = await call(`/${id}`);
        W.graph = clone(W.wf.graph);
      } catch (err) {
        app.toast(err.message, 'error');
        W.id = null;
        if (/no such workflow/.test(err.message)) localStorage.removeItem('mb-wf'); // not after a passing network error
      }
    }
    render();
    if (W.graph) requestAnimationFrame(fit);
    schedulePoll(50);
  }

  // ------------------------------------------------------------------ polling (the tracker)
  const busy = () => W.wf && (W.wf.status === 'running' || (W.wf.jobs?.running || 0) + (W.wf.jobs?.queued || 0) > 0);
  function schedulePoll(ms) {
    clearTimeout(W.pollTimer);
    W.pollTimer = setTimeout(poll, ms ?? (busy() ? 1000 : 4000));
  }
  async function poll() {
    if (app.mode() !== 'workflow') return schedulePoll(busy() ? 3000 : 8000);
    try {
      if (Date.now() - W.listAt > 8000) { await loadList(); if (!W.id) render(); }
      if (W.id) {
        const d = await call(`/${W.id}?rev=${W.wf?.rev ?? ''}`);
        if (!d.unchanged) {
          W.wf = d;
          if (!W.drag && W.editSeq === W.savedSeq && !W.saving) W.graph = clone(d.graph);
          if (!W.drag) renderGraph();
          if (W.sel) await loadDetail(); else renderPanel();
        } else if (W.openItem && W.detail?.items?.[W.openItem.k]?.status === 'running') {
          await loadItem();
          renderPanel();
        }
      }
    } catch (err) {
      if (W.id && /no such workflow/.test(err.message)) { W.id = null; localStorage.removeItem('mb-wf'); render(); }
    }
    schedulePoll();
  }

  async function loadDetail() {
    if (!W.id || !W.sel || !W.graph?.nodes[W.sel]) { W.detail = null; renderPanel(); return; }
    try { W.detail = await call(`/${W.id}/nodes/${W.sel}`); } catch { W.detail = null; }
    if (W.openItem && W.detail?.items?.[W.openItem.k]) await loadItem();
    renderPanel();
  }

  async function loadItem() {
    if (!W.openItem) return;
    try { W.itemData = await call(`/${W.id}/nodes/${W.openItem.nid}/items/${W.openItem.k}`); } catch { W.itemData = null; }
  }

  // ------------------------------------------------------------------ editing
  function scheduleSave() {
    W.editSeq++;
    clearTimeout(W.saveTimer);
    W.saveTimer = setTimeout(save, 350);
  }
  async function save() {
    if (!W.id || !W.graph) return;
    if (W.saving) { W.saveTimer = setTimeout(save, 200); return; }
    W.saving = true;
    const seq = W.editSeq;
    try {
      const d = await call(`/${W.id}`, { graph: W.graph });
      W.wf = d;
      W.savedSeq = seq;
      if (seq === W.editSeq) W.graph = clone(d.graph); // the checked graph (defaults filled in)
      renderGraph();
      if (W.sel) loadDetail(); else renderPanel();
      loadList().then(() => renderPanel());
    } catch (err) {
      app.toast(err.message, 'error');
      W.savedSeq = W.editSeq;
      try { W.wf = await call(`/${W.id}`); W.graph = clone(W.wf.graph); } catch { /* keep */ }
      render();
    } finally { W.saving = false; }
  }
  function mutate(fn) {
    if (!W.graph) return;
    fn(W.graph);
    renderGraph();
    renderPanel();
    scheduleSave();
  }

  const running = () => W.wf?.status === 'running' || (W.wf?.jobs?.running || 0) > 0;
  function guard() {
    if (running()) { app.toast('Pause the workflow and let its jobs finish before changing nodes or links (moving them is fine).', 'error'); return false; }
    return true;
  }

  function nextId() {
    const used = new Set(Object.keys(W.graph.nodes));
    for (let i = 1; ; i++) if (!used.has(`n${i}`)) return `n${i}`;
  }

  function defaultParams(kind) {
    const t = W.types[kind];
    if (kind === 'structure') return { structure: app.structureToPlain(app.cur()) };
    if (t.calc) {
      const c = app.calcSettings();
      if (kind === 'relax') Object.assign(c, { fmax: 0.05, steps: 30 });
      if (kind === 'bands') Object.assign(c, { path_density: 20 });
      if (kind === 'nscf') Object.assign(c, { nscf_factor: 2 });
      if (kind === 'md') c.md = mdDefaults(c, true);
      else delete c.md;
      return { calc: c };
    }
    return {};
  }

  /** MD settings for a node: Calcul's, fitted to the code (no Nosé–Hoover or NPT where the code has none; fresh: short DFT runs). */
  function mdDefaults(c, fresh = false) {
    const m = { ensemble: 'nvt-langevin', temperature: 300, timestep: 1, steps: 1000, interval: 10, tau_t: 100, pressure: 0, tau_p: 1000, ...(c.md || {}) };
    const ff = FORCE_FIELDS.has(c.backend);
    if ((m.ensemble === 'nvt-nh' && c.backend !== 'lammps') || (m.ensemble === 'npt' && !ff)) m.ensemble = 'nvt-langevin';
    if (fresh) {
      if (!ff) m.steps = Math.min(m.steps, 200);
      m.interval = Math.max(m.interval, Math.ceil(m.steps / 4998));
    }
    return m;
  }

  function addNode(kind, pos) {
    if (!W.graph) return;
    if (!guard()) return;
    const nid = nextId();
    mutate((g) => { g.nodes[nid] = { type: kind, label: '', pos: [Math.round(pos[0]), Math.round(pos[1])], params: defaultParams(kind) }; });
    select(nid);
  }

  function deleteSelection() {
    if (!W.graph) return;
    if (W.selLink != null) {
      if (!guard()) return;
      const i = W.selLink;
      W.selLink = null;
      mutate((g) => { g.links.splice(i, 1); });
    } else if (W.sel) {
      if (!guard()) return;
      const nid = W.sel;
      W.sel = null; W.detail = null;
      mutate((g) => { delete g.nodes[nid]; g.links = g.links.filter((l) => l.from !== nid && l.to !== nid); });
    }
  }

  function downstreamOf(nid) {
    const seen = new Set([nid]), todo = [nid];
    while (todo.length) { const n = todo.pop(); for (const l of W.graph.links) if (l.from === n && !seen.has(l.to)) { seen.add(l.to); todo.push(l.to); } }
    return seen;
  }

  function connect(from, out, to, inp) {
    if (!guard()) return false;
    const ot = W.types[W.graph.nodes[from].type].outputs.find((o) => o.name === out);
    const it = W.types[W.graph.nodes[to].type].inputs.find((i) => i.name === inp);
    if (!ot || !it) return false;
    if (from === to) return false;
    if (ot.type !== it.type) { app.toast(`${out} is ${ot.type}, but ${inp} takes ${it.type}`, 'error'); return false; }
    if (downstreamOf(to).has(from)) { app.toast('That link would make a loop: data only flows forward', 'error'); return false; }
    mutate((g) => {
      g.links = g.links.filter((l) => !(l.to === to && l.in === inp));
      g.links.push({ from, out, to, in: inp });
    });
    return true;
  }

  function select(nid) {
    W.sel = nid; W.selLink = null;
    W.openItem = null; W.itemData = null;
    W.detail = null;
    renderGraph();
    renderPanel();
    if (nid) loadDetail();
  }

  // ------------------------------------------------------------------ templates
  function templates() {
    const s = app.cur();
    const periodic = s.cell && s.pbc.some(Boolean);
    const calc = (extra = {}) => { const c = { ...app.calcSettings(), ...extra }; delete c.md; return { calc: c }; };
    const mdCalc = (md) => { const c = app.calcSettings(); return { calc: { ...c, md: mdDefaults({ ...c, md: { ...c.md, ...md } }, true) } }; };
    const st = { structure: app.structureToPlain(s) };
    const ml = app.calcSettings().backend === 'mlbasis';
    return [
      { id: 'eos', name: 'Equation of state → band structure', desc: 'Scale the cell, SCF at each volume, fit Birch–Murnaghan (V₀, B₀), then the bands at V₀.', needs: periodic,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 60], params: st }, n2: { type: 'scale', pos: [270, 60], params: { quantity: 'volume', min: 0.94, max: 1.06, n: 7 } },
          n3: { type: 'scf', pos: [540, 0], params: calc() }, n4: { type: 'eos', pos: [810, 60], params: {} }, n5: { type: 'bands', pos: [1080, 60], params: calc({ path_density: 20 }) } },
        links: [['n1', 'structure', 'n2', 'structure'], ['n2', 'structures', 'n3', 'structure'], ['n2', 'structures', 'n4', 'structures'], ['n3', 'energy', 'n4', 'energies'], ['n4', 'structure', 'n5', 'structure']] } },
      { id: 'relax-bands', name: 'Relax → bands + DOS', desc: 'Relax the atoms, then the band structure and an NSCF density of states of the relaxed structure.', needs: periodic,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 80], params: st }, n2: { type: 'relax', pos: [270, 80], params: calc({ fmax: 0.05, steps: 30 }) },
          n3: { type: 'bands', pos: [560, 0], params: calc({ path_density: 20 }) }, n4: { type: 'nscf', pos: [560, 200], params: calc({ nscf_factor: 2 }) } },
        links: [['n1', 'structure', 'n2', 'structure'], ['n2', 'structure', 'n3', 'structure'], ['n2', 'structure', 'n4', 'structure']] } },
      { id: 'kconv', name: 'k-point convergence', desc: 'SCF for a series of k-point spacings; the plot shows where the energy per atom settles within 1 meV.', needs: periodic,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 0], params: st }, n2: { type: 'values', label: 'k-spacing (Å⁻¹)', pos: [0, 200], params: { values: [0.8, 0.6, 0.5, 0.4, 0.3, 0.25] } },
          n3: { type: 'scf', pos: [290, 60], params: calc() }, n4: { type: 'plot', label: 'E per atom vs Δk', pos: [580, 100], params: { tolerance: 0.001, per_atom: 'yes' } } },
        links: [['n1', 'structure', 'n3', 'structure'], ['n2', 'values', 'n3', 'kspacing'], ['n2', 'values', 'n4', 'x'], ['n3', 'energy', 'n4', 'y']] } },
      { id: 'ecut', name: 'Cutoff convergence', desc: 'SCF for a series of plane-wave cutoffs (Ry); the plot shows where the energy per atom settles.', needs: s.n > 0,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 0], params: st }, n2: { type: 'values', label: 'cutoff (Ry)', pos: [0, 200], params: { values: ml ? [60, 80, 100, 120, 150, 200] : [25, 30, 40, 50, 60, 80] } },
          n3: { type: 'scf', pos: [290, 60], params: calc() }, n4: { type: 'plot', label: 'E per atom vs cutoff', pos: [580, 100], params: { tolerance: 0.001, per_atom: 'yes' } } },
        links: [['n1', 'structure', 'n3', 'structure'], ['n2', 'values', 'n3', 'ecut'], ['n2', 'values', 'n4', 'x'], ['n3', 'energy', 'n4', 'y']] } },
      { id: 'md-temps', name: 'MD at several temperatures', desc: 'A 2×2×2 supercell, one MD per temperature (NVT Bussi), and ⟨E_pot⟩ per atom against T: its slope is the heat capacity. With LAMMPS or an ML potential, switch the MD node to NPT and plot volume for the thermal expansion.', needs: periodic,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 0], params: st }, n2: { type: 'supercell', pos: [260, 0], params: { na: 2, nb: 2, nc: 2 } },
          n3: { type: 'values', label: 'T (K)', pos: [260, 200], params: { values: [300, 600, 900, 1200] } },
          n4: { type: 'md', pos: [540, 60], params: mdCalc({ ensemble: 'nvt-bussi', steps: FORCE_FIELDS.has(app.calcSettings().backend) ? 5000 : 200, interval: FORCE_FIELDS.has(app.calcSettings().backend) ? 50 : 5 }) },
          n5: { type: 'plot', label: '⟨E_pot⟩ per atom vs T', pos: [830, 100], params: { tolerance: 0, per_atom: 'yes' } } },
        links: [['n1', 'structure', 'n2', 'structure'], ['n2', 'structure', 'n4', 'structure'], ['n3', 'values', 'n4', 'temperature'], ['n3', 'values', 'n5', 'x'], ['n4', 'energy', 'n5', 'y']] } },
      { id: 'blank', name: 'Empty workflow', desc: 'Start from the structure in Build and add nodes yourself.', needs: true,
        graph: { nodes: { n1: { type: 'structure', pos: [0, 0], params: st } }, links: [] } },
    ];
  }

  async function createFrom(tpl) {
    const s = app.cur();
    if (!s.n) { app.toast('Build or open a structure first: the workflow starts from it.', 'error'); return; }
    const g = clone(tpl.graph);
    g.name = `${tpl.id === 'blank' ? 'Workflow' : tpl.name.split(' →')[0]} · ${formulaOf(app.structureToPlain(s))}`;
    g.links = g.links.map(([from, out, to, inp]) => ({ from, out, to, in: inp }));
    try {
      const { id } = await call('', { graph: g });
      await loadList();
      await open(id);
      app.toast(`Created “${g.name}”. Press Run to start it.`, 'ok');
    } catch (err) { app.toast(err.message, 'error'); }
  }

  async function importGraph(file) {
    try {
      const g = JSON.parse(await file.text());
      const { id } = await call('', { graph: g.graph || g });
      await loadList();
      await open(id);
    } catch (err) { app.toast(`Import failed: ${err.message}`, 'error'); }
  }

  // ------------------------------------------------------------------ graph view
  const stageEl = () => $('.wf-stage', editor);
  function applyView() {
    const st = stageEl();
    if (st) st.style.transform = `translate(${W.view.x}px, ${W.view.y}px) scale(${W.view.z})`;
    const z = $('#wf-zoomv', editor);
    if (z) z.textContent = `${Math.round(W.view.z * 100)}%`;
  }

  function fit() {
    if (!W.graph) return;
    const ids = Object.keys(W.graph.nodes);
    if (!ids.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const nid of ids) {
      const n = W.graph.nodes[nid];
      const h = editor.querySelector(`.wf-node[data-node="${nid}"]`)?.offsetHeight || 150;
      x0 = Math.min(x0, n.pos[0]); y0 = Math.min(y0, n.pos[1]); x1 = Math.max(x1, n.pos[0] + NODE_W); y1 = Math.max(y1, n.pos[1] + h);
    }
    const w = editor.clientWidth, h = editor.clientHeight;
    const z = Math.max(0.35, Math.min(1.15, (w - 80) / (x1 - x0 || 1), (h - 150) / (y1 - y0 || 1)));
    W.view = { z, x: (w - (x1 - x0) * z) / 2 - x0 * z, y: 60 + (h - 110 - (y1 - y0) * z) / 2 - y0 * z };
    applyView();
  }

  function tidy() {
    if (!W.graph) return;
    const level = {};
    const ids = Object.keys(W.graph.nodes);
    const lv = (n, seen = new Set()) => {
      if (level[n] != null) return level[n];
      if (seen.has(n)) return 0;
      seen.add(n);
      const ups = W.graph.links.filter((l) => l.to === n).map((l) => lv(l.from, seen) + 1);
      level[n] = ups.length ? Math.max(...ups) : 0;
      return level[n];
    };
    ids.forEach((n) => lv(n));
    const cols = {};
    ids.sort((a, b) => W.graph.nodes[a].pos[1] - W.graph.nodes[b].pos[1]).forEach((n) => (cols[level[n]] = cols[level[n]] || []).push(n));
    mutate((g) => {
      for (const [c, list] of Object.entries(cols)) list.forEach((n, i) => { g.nodes[n].pos = [c * 280, i * 190 - (list.length - 1) * 95]; });
    });
    requestAnimationFrame(fit);
  }

  function nodeValue(kind, sm, ns, n) {
    if (!sm || !Object.keys(sm).length) { // not run yet: what it will do
      const p = n?.params || {};
      if (kind === 'structure' && p.structure) return `${formulaOf(p.structure)} · ${p.structure.elements.length} atoms`;
      if (p.calc && kind === 'md' && p.calc.md) return `${p.calc.backend} @ ${p.calc.host || 'default host'} · ${p.calc.md.ensemble} · ${p.calc.md.steps} × ${p.calc.md.timestep} fs`;
      if (p.calc) return `${p.calc.backend} @ ${p.calc.host || 'default host'}${FORCE_FIELDS.has(p.calc.backend) ? '' : ` · Δk ${p.calc.kspacing}`}`;
      if (kind === 'values' && p.values) return p.values.join(', ');
      if (kind === 'scale' && p.n) return `${p.n} × ${p.quantity} ${p.min}–${p.max}`;
      if (kind === 'supercell' && p.na) return `${p.na}×${p.nb}×${p.nc}`;
      return '';
    }
    const num = (v, unit, d = 4) => (Array.isArray(v) ? `${v.length} values` : `${fmtNum(v, d)}${unit}`);
    if (kind === 'eos') return `V₀ ${fmtNum(sm.v0, 2)} Å³ · B₀ ${fmtNum(sm.b0, 1)} GPa`;
    if (kind === 'plot') return sm.table?.converged_at != null ? `converged at ${fmtNum(sm.table.converged_at, 3)}` : sm.table ? `${sm.table.rows} points${sm.table.tolerance === 0 ? '' : ', not converged'}` : '';
    if (kind === 'md' && sm.temperature != null) return Array.isArray(sm.temperature) ? `${sm.temperature.length} runs · ⟨T⟩ ${sm.temperature.map((x) => Math.round(x)).join(', ')} K` : `⟨T⟩ ${Math.round(sm.temperature)} K · ⟨E⟩ ${fmtNum(sm.energy, 4)} eV`;
    if (kind === 'pick') return `#${sm.index} · ${num(sm.energy, ' eV')}`;
    if (kind === 'bands' && sm.bands) return sm.bands.metal ? 'metallic' : sm.bands.valence_only ? 'valence bands only' : `gap ${fmtNum(sm.bands.gap, 3)} eV ${sm.bands.direct ? 'direct' : 'indirect'}`;
    if (kind === 'nscf' && sm.dos) return sm.dos.metal ? 'metallic' : `gap ${fmtNum(sm.dos.gap, 3)} eV`;
    if (kind === 'values') return `${sm.values?.length ?? 0} values`;
    if (kind === 'scale') return `${sm.structures}`;
    if (sm.energy != null) return Array.isArray(sm.energy) ? `${sm.energy.length} energies, min ${fmtNum(Math.min(...sm.energy.filter(Number.isFinite)), 4)} eV` : `E = ${fmtNum(sm.energy, 5)} eV`;
    if (typeof sm.structure === 'string') return sm.structure;
    return ns?.mapped ? 'mapped' : '';
  }

  function nodeHtml(nid, n) {
    const t = W.types[n.type];
    if (!t) return '';
    const ns = W.wf?.nodes?.[nid] || { status: 'pending', items: { total: 0 } };
    const linkedIn = new Set(W.graph.links.filter((l) => l.to === nid).map((l) => l.in));
    const port = (p, dir) => `<span class="port ${dir}" data-node="${nid}" data-port="${esc(p.name)}" data-type="${esc(p.type)}" style="background:${TYPE_COLOR[p.type] || 'var(--faint)'}" title="${esc(p.name)}: ${esc(p.type)}${p.how === 'list' ? ' (a whole list)' : p.how === 'opt' ? ' (optional; a list here runs the node once per value)' : ''}"></span>`;
    const ins = t.inputs.map((p) => `<div class="wf-p ${p.how === 'opt' && !linkedIn.has(p.name) ? 'opt' : ''}">${port(p, 'in')}${esc(p.name)}${p.how === 'list' ? ' [ ]' : ''}</div>`).join('');
    const outs = t.outputs.map((p) => `<div class="wf-p">${esc(p.name)}${ns.mapped ? ' [ ]' : ''}${port(p, 'out')}</div>`).join('');
    const it = ns.items || { total: 0 };
    const bar = it.total ? `<div class="wf-bar" title="${it.done} of ${it.total} jobs done${it.running ? `, ${it.running} running` : ''}${it.error ? `, ${it.error} failed` : ''}">
      <i class="d" style="width:${(100 * it.done) / it.total}%"></i><i class="r" style="width:${(100 * it.running) / it.total}%"></i><i class="e" style="width:${(100 * it.error) / it.total}%"></i></div>` : '';
    const val = ns.status === 'error' ? `<span class="wf-val" style="color:var(--danger)" title="${esc(ns.error)}">${esc(ns.error)}</span>`
      : ns.status === 'running' || ns.status === 'blocked' || ns.status === 'interrupted' ? `<span class="wf-val" title="${esc(ns.stage)}">${esc(ns.stage || '')}</span>`
        : `<span class="wf-val" style="${ns.status === 'pending' ? 'color:var(--muted)' : ''}">${esc(nodeValue(n.type, ns.summary, ns, n))}</span>`;
    const jobs = it.total ? `<span class="muted" style="margin-left:auto;font:10.5px var(--mono)">${it.done}/${it.total}</span>` : '';
    return `<div class="wf-node st-${ns.status} ${W.sel === nid ? 'sel' : ''}" data-node="${nid}" style="left:${n.pos[0]}px;top:${n.pos[1]}px">
      <div class="wf-nh" title="${esc(t.group)} · ${esc(t.doc)}"><span class="grp" style="background:${GROUP_COLOR[t.group] || 'var(--faint)'}"></span><b>${esc(t.label)}</b><span class="lab">${esc(n.label || '')}</span><span class="muted mono" style="font-size:10px">${nid}</span></div>
      <div class="wf-ports"><div class="wf-col in">${ins}</div><div class="wf-col out">${outs}</div></div>
      <div class="wf-nf"><div style="display:flex;align-items:center;gap:6px">${statusChip(ns.status)}${ns.cached_from ? '<span class="wf-tag" style="background:var(--panel-3)">cache</span>' : ''}${jobs}</div>${val}${bar}</div></div>`;
  }

  function toolbar() {
    const st = W.wf?.status;
    return `<div class="wf-toolbar">
      <button class="wf-tb" data-w="add-menu"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Add node</button>
      <button class="wf-tb" data-w="tpl-menu"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 6.5h4v11"/></svg>Templates</button>
      <button class="wf-tb" data-w="tidy" title="Arrange the nodes in columns, inputs on the left">Tidy</button>
      <button class="wf-tb" data-w="fit" title="Fit the graph (F)">Fit</button>
      <span class="grow"></span>
      ${W.wf ? `<span class="wf-chip">${statusChip(st, WF_STATUS)}<span class="muted">${esc(W.graph?.name || '')}</span></span>
      ${st === 'running' ? '<button class="wf-tb" data-w="pause">‖ Pause</button>' : `<button class="wf-tb primary" data-w="run">▶ ${st === 'draft' ? 'Run' : st === 'finished' ? 'Run again' : 'Resume'}</button>`}
      ${st === 'running' || busy() ? '<button class="wf-tb" data-w="cancel">■ Cancel</button>' : ''}` : ''}
    </div>`;
  }

  function renderGraph() {
    if (app.mode() !== 'workflow') return;
    closeMenu();
    if (!W.graph || !W.types) {
      const tpls = W.types ? templates() : [];
      editor.innerHTML = `<div class="wf-empty"><div><h2>Workflows</h2>
        <div>Chain calculations and analyses as a graph: each node runs when its inputs are ready, a list (of volumes, of k-spacings) runs a node once per item, and everything is saved as it goes, so a workflow can be stopped and resumed.</div>
        ${W.error ? `<div class="sv-problems" style="margin-top:14px">${esc(W.error)}</div>` : ''}
        <div class="wf-tpl-grid">${tpls.map((t) => `<div class="wf-tpl" data-tpl="${t.id}" ${t.needs ? '' : 'style="opacity:.5" title="Needs a periodic structure in Build"'}><b>${esc(t.name)}</b><span>${esc(t.desc)}</span></div>`).join('')}</div>
        ${W.list.length ? `<div style="margin-top:14px">or open one of your ${W.list.length} workflows in the side panel</div>` : ''}</div></div>`;
      return;
    }
    const nodes = Object.entries(W.graph.nodes).map(([nid, n]) => nodeHtml(nid, n)).join('');
    const legend = Object.entries(TYPE_COLOR).map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
    editor.innerHTML = `${toolbar()}<div class="wf-stage"><svg class="wf-links"></svg>${nodes}</div>
      <div class="wf-legend" title="Socket types: an output links only to an input of the same type">${legend}</div>
      <div class="wf-zoom"><button class="wf-tb" data-w="zoom-out">−</button><span class="wf-tb" id="wf-zoomv" style="pointer-events:none">100%</span><button class="wf-tb" data-w="zoom-in">+</button><button class="wf-tb" data-w="show3d" title="Show the selected structure in 3-D">3-D</button></div>`;
    applyView();
    drawLinks();
  }

  function portXY(nid, name, dir) {
    const node = editor.querySelector(`.wf-node[data-node="${nid}"]`);
    const el = node?.querySelector(`.port.${dir}[data-port="${CSS.escape(name)}"]`);
    if (!el) return null;
    const n = W.graph.nodes[nid];
    let x = el.offsetWidth / 2, y = el.offsetHeight / 2;
    for (let e = el; e && e !== node; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
    return [n.pos[0] + x, n.pos[1] + y];
  }
  const curve = (a, b) => { const dx = Math.max(40, Math.abs(b[0] - a[0]) / 2); return `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`; };

  function drawLinks(temp) {
    const svg = $('.wf-links', editor);
    if (!svg || !W.graph) return;
    const parts = [];
    W.graph.links.forEach((l, i) => {
      const a = portXY(l.from, l.out, 'out'), b = portXY(l.to, l.in, 'in');
      if (!a || !b) return;
      const type = W.types[W.graph.nodes[l.from].type].outputs.find((o) => o.name === l.out)?.type;
      const live = W.wf?.nodes?.[l.to]?.status === 'running';
      const d = curve(a, b);
      parts.push(`<path d="${d}" stroke="${TYPE_COLOR[type] || 'var(--faint)'}" class="${live ? 'live' : ''} ${W.selLink === i ? 'sel' : ''}"/><path class="hit" data-link="${i}" d="${d}"/>`);
    });
    if (temp) parts.push(`<path class="temp" d="${curve(temp[0], temp[1])}"/>`);
    svg.innerHTML = parts.join('');
  }

  const toGraph = (e) => {
    const r = editor.getBoundingClientRect();
    return [(e.clientX - r.left - W.view.x) / W.view.z, (e.clientY - r.top - W.view.y) / W.view.z];
  };

  // ---- menus
  function closeMenu() { W.menu?.remove(); W.menu = null; }
  function showMenu(html, x, y) {
    closeMenu();
    const m = document.createElement('div');
    m.className = 'wf-menu';
    m.innerHTML = html;
    editor.appendChild(m);
    const r = editor.getBoundingClientRect();
    m.style.left = `${Math.min(x, r.width - m.offsetWidth - 10)}px`;
    m.style.top = `${Math.min(y, r.height - m.offsetHeight - 10)}px`;
    W.menu = m;
  }
  function addMenu(x, y, at) {
    const groups = {};
    for (const [k, t] of Object.entries(W.types)) (groups[t.group] = groups[t.group] || []).push([k, t]);
    W.addAt = at;
    showMenu(Object.entries(groups).map(([g, list]) => `<div class="mh">${esc(g)}</div>${list.map(([k, t]) => `<button data-add="${k}"><span class="grp" style="background:${GROUP_COLOR[g]}"></span><span>${esc(t.label)}<small>${esc(t.doc.split('. ')[0])}</small></span></button>`).join('')}`).join(''), x, y);
  }
  function tplMenu(x, y) {
    showMenu(`<div class="mh">New workflow from a template</div>${templates().map((t) => `<button data-tpl="${t.id}" ${t.needs ? '' : 'disabled style="opacity:.5"'}><span>${esc(t.name)}<small>${esc(t.desc)}</small></span></button>`).join('')}`, x, y);
  }

  // ---- touch: two fingers pinch and pan the graph; a double tap or a long press on empty space opens the node menu
  const fingers = new Map();
  let pinch = null, lastTap = null, hold = null;
  const holdOff = () => { clearTimeout(hold); hold = null; };
  const emptySpot = (e) => !e.target.closest('.wf-node, .wf-toolbar, .wf-legend, .wf-zoom, .wf-menu, .wf-empty, .port, path.hit');
  editor.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !W.graph) return;
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 2) {
      holdOff();
      if (W.drag?.kind === 'link') { W.drag = null; renderGraph(); } else W.drag = null; // the gesture replaces a one-finger drag
      const [a, b] = [...fingers.values()];
      const r = editor.getBoundingClientRect();
      pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, z0: W.view.z, vx: W.view.x, vy: W.view.y,
        mx: (a[0] + b[0]) / 2 - r.left, my: (a[1] + b[1]) / 2 - r.top };
      e.stopImmediatePropagation();
      return;
    }
    if (fingers.size > 2) { e.stopImmediatePropagation(); return; }
    if (emptySpot(e)) {
      const x = e.clientX, y = e.clientY;
      hold = setTimeout(() => {
        hold = null;
        if (fingers.size !== 1 || (W.drag && W.drag.moved)) return;
        W.drag = null;
        const r = editor.getBoundingClientRect();
        addMenu(x - r.left, y - r.top, toGraph({ clientX: x, clientY: y }));
      }, 600);
    }
  }, { capture: true });
  editor.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    const [x0, y0] = fingers.get(e.pointerId);
    if (Math.hypot(e.clientX - x0, e.clientY - y0) > 8) holdOff();
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (!pinch || fingers.size < 2) return;
    e.stopImmediatePropagation();
    const [a, b] = [...fingers.values()];
    const r = editor.getBoundingClientRect();
    const mx = (a[0] + b[0]) / 2 - r.left, my = (a[1] + b[1]) / 2 - r.top;
    const z = Math.max(0.3, Math.min(2, pinch.z0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d0));
    const gx = (pinch.mx - pinch.vx) / pinch.z0, gy = (pinch.my - pinch.vy) / pinch.z0; // the graph point under the fingers stays under them
    W.view.x = mx - gx * z; W.view.y = my - gy * z; W.view.z = z;
    applyView();
  }, { capture: true });
  const fingerUp = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    holdOff();
    if (pinch) {
      e.stopImmediatePropagation();
      if (fingers.size < 2) { pinch = null; W.drag = null; }
      return;
    }
    if (e.type === 'pointerup' && emptySpot(e) && W.graph) { // a double tap on empty space: the node menu, as a double click
      const now = performance.now();
      if (lastTap && now - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        lastTap = null;
        const r = editor.getBoundingClientRect();
        setTimeout(() => addMenu(e.clientX - r.left, e.clientY - r.top, toGraph(e)), 0);
      } else lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  editor.addEventListener('pointerup', fingerUp, { capture: true });
  editor.addEventListener('pointercancel', fingerUp, { capture: true });

  // ---- pointer interactions
  editor.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (W.menu && !e.target.closest('.wf-menu')) closeMenu();
    if (e.target.closest('.wf-toolbar, .wf-legend, .wf-zoom, .wf-menu, .wf-empty')) return;
    if (!W.graph) return;
    const port = e.target.closest('.port');
    if (port) {
      e.preventDefault();
      const nid = port.dataset.node, name = port.dataset.port;
      if (port.classList.contains('out')) {
        W.drag = { kind: 'link', from: nid, out: name, type: port.dataset.type };
      } else {
        const i = W.graph.links.findIndex((l) => l.to === nid && l.in === name);
        if (i < 0) return;
        if (!guard()) return;
        const l = W.graph.links[i];
        W.graph.links.splice(i, 1); // picked up: drop it on another input, or on empty space to remove it
        W.drag = { kind: 'link', from: l.from, out: l.out, type: port.dataset.type, picked: true };
      }
      editor.setPointerCapture(e.pointerId);
      drawLinks([portXY(W.drag.from, W.drag.out, 'out'), toGraph(e)]);
      return;
    }
    const hit = e.target.closest('path.hit');
    if (hit) { W.selLink = +hit.dataset.link; W.sel = null; W.detail = null; drawLinks(); renderGraph(); renderPanel(); return; }
    const node = e.target.closest('.wf-node');
    if (node) {
      const nid = node.dataset.node;
      if (W.sel !== nid) select(nid);
      if (e.target.closest('.wf-nh')) {
        const n = W.graph.nodes[nid];
        W.drag = { kind: 'node', nid, sx: e.clientX, sy: e.clientY, ox: n.pos[0], oy: n.pos[1], moved: false };
        editor.setPointerCapture(e.pointerId);
      }
      return;
    }
    W.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: W.view.x, oy: W.view.y, moved: false };
    editor.setPointerCapture(e.pointerId);
  });

  editor.addEventListener('pointermove', (e) => {
    const d = W.drag;
    if (!d) return;
    if (d.kind === 'pan') {
      d.moved = d.moved || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3;
      W.view.x = d.ox + e.clientX - d.sx; W.view.y = d.oy + e.clientY - d.sy;
      applyView();
    } else if (d.kind === 'node') {
      d.moved = d.moved || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3;
      const n = W.graph.nodes[d.nid];
      n.pos = [Math.round(d.ox + (e.clientX - d.sx) / W.view.z), Math.round(d.oy + (e.clientY - d.sy) / W.view.z)];
      const el = editor.querySelector(`.wf-node[data-node="${d.nid}"]`);
      if (el) { el.style.left = `${n.pos[0]}px`; el.style.top = `${n.pos[1]}px`; }
      drawLinks();
    } else if (d.kind === 'link') {
      editor.querySelectorAll('.port.target').forEach((p) => p.classList.remove('target'));
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.port.in');
      if (t && t.dataset.type === d.type && t.dataset.node !== d.from) t.classList.add('target');
      drawLinks([portXY(d.from, d.out, 'out'), toGraph(e)]);
    }
  });

  editor.addEventListener('pointerup', (e) => {
    const d = W.drag;
    W.drag = null;
    if (!d) return;
    if (d.kind === 'pan' && !d.moved) { if (W.sel || W.selLink != null) { W.sel = null; W.selLink = null; W.detail = null; renderGraph(); renderPanel(); } }
    else if (d.kind === 'node' && d.moved) scheduleSave();
    else if (d.kind === 'link') {
      const under = document.elementFromPoint(e.clientX, e.clientY);
      let target = under?.closest('.port.in');
      let to = target?.dataset.node, inp = target?.dataset.port;
      if (!target) { // dropped on a node: its first free input of that type
        const nodeEl = under?.closest('.wf-node');
        if (nodeEl) {
          to = nodeEl.dataset.node;
          const ins = W.types[W.graph.nodes[to].type].inputs.filter((i) => i.type === d.type);
          const taken = new Set(W.graph.links.filter((l) => l.to === to).map((l) => l.in));
          inp = (ins.find((i) => !taken.has(i.name)) || ins[0])?.name;
        }
      }
      if (to && inp && to !== d.from) {
        if (!connect(d.from, d.out, to, inp) && d.picked) scheduleSave();
      } else if (d.picked) {
        renderGraph(); scheduleSave(); // the link was dropped on empty space: removed
      } else drawLinks();
    }
  });

  // a drag that lost its pointer (the window lost focus, the graph was redrawn under it) must not block redraws
  const dropDrag = () => setTimeout(() => { if (W.drag) { W.drag = null; renderGraph(); } }, 0);
  window.addEventListener('pointerup', dropDrag);
  window.addEventListener('pointercancel', dropDrag);
  window.addEventListener('blur', dropDrag);

  editor.addEventListener('wheel', (e) => {
    if (!W.graph || e.target.closest('.wf-menu')) return;
    e.preventDefault();
    const r = editor.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const z = Math.max(0.3, Math.min(2, W.view.z * Math.exp(-e.deltaY * 0.0015)));
    W.view.x = px - ((px - W.view.x) * z) / W.view.z;
    W.view.y = py - ((py - W.view.y) * z) / W.view.z;
    W.view.z = z;
    applyView();
  }, { passive: false });

  editor.addEventListener('dblclick', (e) => {
    if (!W.graph || e.target.closest('.wf-node, .wf-toolbar, .wf-menu, .wf-legend, .wf-zoom')) return;
    const r = editor.getBoundingClientRect();
    addMenu(e.clientX - r.left, e.clientY - r.top, toGraph(e));
  });

  editor.addEventListener('click', (e) => {
    const tpl = e.target.closest('[data-tpl]');
    if (tpl) { const t = templates().find((x) => x.id === tpl.dataset.tpl); closeMenu(); if (t && t.needs) createFrom(t); else if (t) app.toast('This template needs a periodic structure in Build.', 'error'); return; }
    const add = e.target.closest('[data-add]');
    if (add) {
      const at = W.addAt || toGraph({ clientX: editor.getBoundingClientRect().left + editor.clientWidth / 2, clientY: editor.getBoundingClientRect().top + editor.clientHeight / 2 });
      closeMenu();
      addNode(add.dataset.add, [at[0] - NODE_W / 2, at[1] - 40]);
      W.addAt = null;
      return;
    }
    const b = e.target.closest('[data-w]');
    if (!b) return;
    const r = editor.getBoundingClientRect(), br = b.getBoundingClientRect();
    const act = b.dataset.w;
    if (act === 'add-menu') { W.addAt = null; addMenu(br.left - r.left, br.bottom - r.top + 6); }
    if (act === 'tpl-menu') tplMenu(br.left - r.left, br.bottom - r.top + 6);
    if (act === 'fit') fit();
    if (act === 'tidy') tidy();
    if (act === 'zoom-in' || act === 'zoom-out') {
      const z = Math.max(0.3, Math.min(2, W.view.z * (act === 'zoom-in' ? 1.2 : 1 / 1.2)));
      const cx = editor.clientWidth / 2, cy = editor.clientHeight / 2;
      W.view.x = cx - ((cx - W.view.x) * z) / W.view.z; W.view.y = cy - ((cy - W.view.y) * z) / W.view.z; W.view.z = z;
      applyView();
    }
    if (act === 'show3d') show3d();
    if (act === 'run' || act === 'pause' || act === 'cancel') control(act);
  });

  async function control(act) {
    if (!W.id) return;
    if (act === 'cancel' && !window.confirm('Cancel the workflow? Running jobs are stopped; finished results are kept and Resume continues later.')) return;
    if (act === 'run' && (W.editSeq !== W.savedSeq || W.saving)) await save();
    try {
      W.wf = await call(`/${W.id}/${act}`, {});
      renderGraph(); renderPanel();
      schedulePoll(300);
    } catch (err) { app.toast(err.message, 'error'); }
  }

  // ------------------------------------------------------------------ 3-D
  function structureOf() {
    const out = W.detail?.outputs;
    const n = W.sel && W.graph?.nodes[W.sel];
    if (out) {
      const v = out.structure ?? out.structures;
      if (v) return Array.isArray(v) ? v[Math.min(W.listIndex || 0, v.length - 1)] : v;
    }
    if (n?.type === 'structure') return n.params.structure;
    return null;
  }
  function show3d(s) {
    s = s || structureOf();
    if (!s) { app.toast('Select a node with a structure (a finished one, or a Structure node).', 'error'); return; }
    W.show3d = true;
    editor.classList.add('show3d');
    app.preview(app.structureFromPlain(s));
  }

  // ------------------------------------------------------------------ side panel
  function headerCard() {
    if (!W.wf) return '';
    const wf = W.wf;
    const nodes = Object.values(wf.nodes);
    const total = nodes.length;
    const cnt = (s) => nodes.filter((n) => n.status === s).length;
    const done = cnt('done'), cached = cnt('cached'), run = cnt('running'), err = cnt('error') + cnt('blocked');
    const j = wf.jobs || {};
    const elapsed = wf.started ? ((wf.finished || Date.now() / 1000) - wf.started) : null;
    const hosts = Object.entries(wf.hosts || {});
    const st = wf.status;
    return `<section class="card"><div class="card-head"><h3>Workflow</h3>${statusChip(st, WF_STATUS, 'wf-st wf-status-big')}</div>
      <label class="form-row"><span>Name</span><input id="wf-name" value="${esc(W.graph?.name || '')}" maxlength="80" /></label>
      <div class="wf-summary">
        <div class="kv"><span>Nodes done</span><b>${done + cached}/${total}</b></div>
        <div class="kv"><span>Jobs running</span><b style="color:${j.running ? 'var(--accent)' : ''}">${j.running || 0}</b></div>
        <div class="kv"><span>Queued · waiting</span><b>${j.queued || 0} · ${j.waiting || 0}</b></div>
        <div class="kv"><span>Jobs done</span><b>${j.done || 0}/${j.total || 0}${j.error ? ` <span style="color:var(--danger)">✕${j.error}</span>` : ''}</b></div>
      </div>
      <div class="wf-progress" title="Nodes">${total ? `<i class="d" style="width:${(100 * done) / total}%"></i><i class="c" style="width:${(100 * cached) / total}%"></i><i class="r" style="width:${(100 * run) / total}%"></i><i class="e" style="width:${(100 * err) / total}%"></i>` : ''}</div>
      <div class="wf-plegend"><span><i style="background:var(--ok)"></i>done ${done}</span>${cached ? `<span><i style="background:var(--series-3)"></i>reused ${cached}</span>` : ''}<span><i style="background:var(--accent)"></i>running ${run}</span>${err ? `<span><i style="background:var(--danger)"></i>failed or blocked ${err}</span>` : ''}<span style="margin-left:auto">${wf.started ? `started ${clock(wf.started)} · <span id="wf-elapsed" data-since="${wf.finished ? '' : wf.started}">${fmtTime(elapsed)}</span>` : 'not started'}</span></div>
      ${hosts.length ? `<div class="wf-hosts">${hosts.map(([h, c]) => `<span>${esc(h)}: <b>${c.running}</b> running${c.queued ? `, <b>${c.queued}</b> queued` : ''}</span>`).join('')}</div>` : ''}
      <div class="btn-row" style="margin-top:10px">
        ${st === 'running' ? '<button class="btn" data-p="pause">‖ Pause</button>' : `<button class="btn primary" data-p="run">▶ ${st === 'draft' ? 'Run' : st === 'finished' ? 'Run again' : 'Resume'}</button>`}
        ${st === 'running' || busy() ? '<button class="btn" data-p="cancel">■ Cancel</button>' : ''}
        <span style="flex:1"></span>
        <button class="btn small" data-p="export-npz" title="All data as NumPy arrays: node/output/...">NPZ</button>
        <button class="btn small" data-p="export-h5" title="HDF5 with the provenance graph (inputs link to the outputs they came from)">HDF5</button>
        <button class="btn small" data-p="export-json" title="The graph, to share or import">Graph</button>
        <button class="btn small ${W.slurm.open ? 'primary' : ''}" data-p="slurm" title="sbatch scripts to run this workflow on a supercomputer (Daint, Euler, any Slurm cluster)">Slurm…</button>
      </div>
      <div class="checks" style="margin-top:8px"><label title="A calculation with the same settings and inputs as a finished one (in any workflow) reuses its results"><input type="checkbox" id="wf-cache" ${W.graph?.options?.cache !== false ? 'checked' : ''}/> Reuse identical calculations</label>
        <label>Retries after a crash <select id="wf-retries">${[0, 1, 2, 3].map((n) => `<option ${n === (W.graph?.options?.retries ?? 1) ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
      <div class="muted small mono" style="margin-top:6px;word-break:break-all" title="Where the engine keeps this workflow: state.json (checkpoint), nodes/*/outputs.npz, jobs">${esc(wf.folder || '')}</div>
    </section>`;
  }

  function paramsForm(nid, n) {
    const t = W.types[n.type];
    const p = n.params || {};
    const lock = running() ? 'disabled' : '';
    if (n.type === 'structure') {
      const s = p.structure;
      return `${s ? `<div class="wf-out"><div class="kv"><span>Formula</span><b>${esc(formulaOf(s))}</b></div><div class="kv"><span>Atoms</span><b>${s.elements.length}</b></div>
        <div class="kv"><span>Cell</span><b>${s.cell ? (s.pbc.every(Boolean) ? 'periodic 3D' : `periodic ${s.pbc.filter(Boolean).length}D`) : 'none (molecule)'}</b></div><div class="kv"><span>Name</span><b>${esc(s.name || '—')}</b></div></div>` : '<div class="sv-problems">No structure yet.</div>'}
        <div class="btn-row"><button class="btn small" data-p="take-structure" ${lock}>Take the structure from Build</button>${s ? '<button class="btn small" data-p="show3d">Show in 3-D</button>' : ''}</div>`;
    }
    if (t.calc) return calcForm(n, lock);
    const rows = Object.entries(t.params).map(([key, sp]) => {
      const v = p[key];
      if (sp[0] === 'enum') return `<label class="form-row"><span>${esc(key.replace('_', ' '))}</span><select data-pk="${key}" ${lock}>${sp[1].map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
      if (sp[0] === 'floats') return `<label class="form-row"><span>${esc(key)}</span><input data-pk="${key}" data-kind="floats" value="${esc((v || sp[4]).join(', '))}" ${lock} spellcheck="false" /></label>`;
      return `<label class="form-row"><span>${esc(key.replace('_', ' '))}</span><input type="number" data-pk="${key}" data-kind="${sp[0]}" value="${v ?? sp[3]}" min="${sp[1]}" max="${sp[2]}" step="${sp[0] === 'int' ? 1 : 'any'}" ${lock} /></label>`;
    }).join('');
    const hint = { values: 'Separate the numbers with commas, from cheap to accurate: a node fed with this list runs once per value.',
      scale: 'Factors of the volume (or of the lattice constants) from min to max in n steps; 5–9 points around the minimum give a good fit.',
      plot: 'The last value of x is the reference; the plot marks the first x from which y stays within the tolerance (eV, per atom if chosen).',
      supercell: 'Repeats along periodic axes only.' }[n.type];
    return `<div class="wf-params">${rows}</div>${hint ? `<div class="muted small">${esc(hint)}</div>` : ''}`;
  }

  function calcForm(n, lock) {
    const c = n.params.calc || {};
    const hosts = W.solver.hosts || [];
    const host = hosts.find((h) => h.name === c.host) || hosts[0];
    const backends = host?.backends || [{ name: c.backend, label: c.backend }];
    const info = solverInfoCached(c.host || host?.name, c.backend);
    const sel = (attr, key, opts, v) => `<select ${attr}="${key}" ${lock}>${opts.map(([o, l]) => `<option value="${esc(o)}" ${String(o) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const row = (label, html) => `<label class="form-row"><span>${esc(label)}</span>${html}</label>`;
    let code = '';
    if (c.backend === 'mlbasis') {
      const nets = (info?.networks || []).filter((x) => !x.error);
      code = row('Network', sel('data-ck', 'network', [['auto', 'auto (covers the elements)'], ...nets.map((x) => [x.name, `${x.name} (${x.species.join(', ')})`])], c.network || 'auto'))
        + row('Method', sel('data-ck', 'method', [['pw', 'plane waves'], ['realspace', 'real space']], c.method))
        + row('Basis', sel('data-ck', 'basis', [['bond', 'bond functions'], ['per-atom', 's and p on every atom']], c.basis))
        + row('Cutoff (Ry)', `<input type="number" data-ck="ecut" data-kind="float" value="${c.ecut ?? 100}" min="20" max="400" ${lock} />`);
    } else {
      const lj = c.backend === 'lammps' && !(c.settings || {}).library; // Lennard-Jones: its ε, σ and cutoff
      code = (CODE_FIELDS[c.backend] || []).filter(([key]) => lj || c.backend !== 'lammps' || !/^(lj_|cutoff)/.test(key)).map(([key, lab, kind, , opts]) => {
        const v = (c.settings || {})[key];
        if (kind === 'library') {
          const fmt = { abinit: 'psp8', lammps: 'lammps' }[c.backend] || 'upf';
          const libs = Object.entries(info?.libraries || {}).filter(([, l]) => (l.formats || []).includes(fmt));
          if (c.backend === 'lammps') {
            return row(lab, sel('data-cs', key, [['auto', 'auto (a potential with every element)'], ['', 'Lennard-Jones (ε, σ below)'],
              ...libs.map(([id, l]) => [id, `${l.name} · ${(l.elements || []).join(' ')}`])], v ?? ''));
          }
          return row(lab, sel('data-cs', key, [['auto', 'auto (SSSP first)'], ...libs.map(([id, l]) => [id, `${l.name} · ${l.functional}`])], v || 'auto'));
        }
        if (kind === 'select') return row(lab, sel('data-cs', key, opts.map((o) => [o, o === '' ? 'default' : o]), v ?? ''));
        return row(lab, `<input type="number" data-cs="${key}" data-kind="float" value="${v ?? ''}" placeholder="auto" step="any" ${lock} />`);
      }).join('');
    }
    const r = c.resources || {};
    const task = n.type === 'relax' ? row('Stop at fmax (eV/Å)', `<input type="number" data-ck="fmax" data-kind="float" value="${c.fmax ?? 0.05}" step="0.01" min="0.0001" ${lock} />`)
        + row('Max. steps', `<input type="number" data-ck="steps" data-kind="int" value="${c.steps ?? 30}" min="1" max="500" ${lock} />`)
      : n.type === 'bands' ? row('k-path', `<input data-ck="path" data-kind="text" value="${esc(c.path || '')}" placeholder="auto (from the lattice)" maxlength="64" spellcheck="false" ${lock} />`)
        + row('Points along it', sel('data-ck', 'path_density', [[10, 'coarse'], [20, 'normal'], [40, 'fine']], c.path_density ?? 20))
        : n.type === 'nscf' ? row('NSCF mesh', sel('data-ck', 'nscf_factor', [2, 3, 4, 6].map((f) => [f, `${f} × the SCF mesh`]), c.nscf_factor ?? 2))
          : n.type === 'md' ? mdRows(c, lock, sel, row) : '';
    const ff = FORCE_FIELDS.has(c.backend);
    return `<div class="wf-params">
      ${row('Host', sel('data-ck', 'host', [['', `default${hosts.length ? '' : ''}`], ...hosts.map((h) => [h.name, `${h.label}${h.state === 'error' ? ' — not reachable' : ''}`])], c.host || ''))}
      ${row('Code', sel('data-ck', 'backend', backends.map((b) => [b.name, b.label]), c.backend))}
      ${ff ? '' : row('k-spacing Δk (Å⁻¹)', sel('data-ck', 'kspacing', KSPACINGS.map((k) => [k, k.toFixed(2)]).concat(KSPACINGS.includes(c.kspacing) ? [] : [[c.kspacing, String(c.kspacing)]]), c.kspacing))}
      ${ff ? '' : row('SCF threshold', sel('data-ck', 'thr', [1e-5, 1e-6, 1e-7, 1e-8, 1e-9].map((x) => [x, x.toExponential(0)]).concat([1e-5, 1e-6, 1e-7, 1e-8, 1e-9].includes(c.thr) ? [] : [[c.thr, String(c.thr)]]), c.thr))}
      ${code}${task}
      ${row('Processes × threads', `<div class="triple" style="grid-template-columns:1fr 1fr 1fr"><input type="number" data-cr="mpi" min="1" max="1024" value="${ff ? 1 : (r.mpi ?? 1)}" ${c.backend === 'mlbasis' || ff ? 'disabled' : lock} title="${ff ? 'force fields run as one process: use threads or a GPU' : 'MPI processes'}" /><input type="number" data-cr="threads" min="1" max="256" value="${r.threads ?? ''}" placeholder="host" ${lock} title="threads per process" />${sel('data-cr', 'accelerator', [['cpu', 'CPU'], ['gpu', 'GPU']], r.accelerator || 'cpu')}</div>`)}
      <div class="btn-row"><button class="btn small" data-p="from-calcul" ${lock}>Copy the settings from Calcul</button></div>
      <div class="muted small">Optional inputs ${n.type === 'md' ? '<i>temperature</i>, ' : ''}<i>kspacing</i> and <i>ecut</i>${ff ? ' (not used by force fields)' : ''} override these settings; linked to a list of values they run this node once per value. Compute resources do not count for reusing results.</div></div>`;
  }

  function mdRows(c, lock, sel, row) {
    const m = mdDefaults({ ...c, md: c.md });
    const ff = FORCE_FIELDS.has(c.backend);
    const linkedT = W.graph.links.some((l) => l.to === W.sel && l.in === 'temperature');
    const ok = (e) => (e !== 'nvt-nh' || c.backend === 'lammps') && (e !== 'npt' || ff);
    const num = (key, lab, attrs, kind = 'float') => row(lab, `<input type="number" data-md="${key}" data-kind="${kind}" value="${m[key]}" ${attrs} ${lock} />`);
    const ps = (m.steps * m.timestep) / 1000;
    return `${row('Ensemble', `<select data-md="ensemble" ${lock}>${Object.entries(ENSEMBLES).map(([k, l]) => `<option value="${k}" ${k === m.ensemble ? 'selected' : ''} ${ok(k) ? '' : 'disabled'}>${esc(l)}</option>`).join('')}</select>`)}
      ${linkedT ? row('Temperature (K)', '<input disabled value="from the temperature input" />') : num('temperature', 'Temperature (K)', 'min="0" max="10000" step="10"')}
      ${num('timestep', 'Time step (fs)', 'min="0.05" max="10" step="0.25"')}
      ${num('steps', 'Steps', `min="1" max="${ff ? 2000000 : 5000}" step="100"`, 'int')}
      ${num('interval', 'Frame every (steps)', 'min="1" step="1"', 'int')}
      ${m.ensemble !== 'nve' ? num('tau_t', 'Thermostat time (fs)', 'min="1" step="10"') : ''}
      ${m.ensemble === 'npt' ? num('pressure', 'Pressure (GPa)', 'step="0.1"') + num('tau_p', 'Barostat time (fs)', 'min="10" step="100"') : ''}
      <div class="muted small">${ps < 1 ? `${(ps * 1000).toFixed(0)} fs` : `${ps.toFixed(ps < 10 ? 2 : 0)} ps`}, ${Math.floor(m.steps / m.interval) + 1} frames${ff ? '' : '; every step is a full SCF'}. NPT needs a cell periodic along a, b and c.</div>`;
  }
  function solverInfoCached(host, backend) {
    const key = `${host || ''}/${backend}`;
    if (W.solver.info[key] === undefined) solverInfo(host, backend);
    return W.solver.info[key];
  }

  function outputsHtml(nid, n, d) {
    const out = d.outputs;
    if (!out) return '';
    const t = W.types[n.type];
    const parts = [];
    const kvs = [];
    for (const o of t.outputs) {
      const v = out[o.name];
      if (v == null) continue;
      if (o.type === 'number' && out.table?.summary) continue; // the fit summary below has them
      if (o.type === 'number') {
        if (Array.isArray(v)) kvs.push(`<div class="kv" style="grid-column:span 2"><span>${esc(o.name)} (${v.length})</span><b title="${esc(v.join(', '))}">${v.map((x) => fmtNum(x, 4)).join(', ')}</b></div>`);
        else kvs.push(`<div class="kv"><span>${esc(o.name)}${{ energy: n.type === 'md' ? ' ⟨E_pot⟩ (eV)' : ' (eV)', e0: ' (eV)', v0: ' (Å³)', b0: ' (GPa)', gap: ' (eV)', temperature: ' ⟨T⟩ (K)', pressure: ' ⟨P⟩ (GPa)', volume: ' (Å³)' }[o.name] || ''}</span><b>${fmtNum(v, o.name === 'b0' || o.name === 'temperature' ? 1 : 4)}</b></div>`);
      } else if (o.type === 'structure') {
        const list = Array.isArray(v) ? v : null;
        kvs.push(`<div class="kv"><span>${esc(o.name)}</span><b>${list ? `${list.length} structures` : `${esc(formulaOf(v))}, ${v.elements.length} atoms`}</b></div>`);
      }
    }
    if (kvs.length) parts.push(`<div class="wf-out">${kvs.join('')}</div>`);
    const st = out.structure ?? out.structures;
    if (st) {
      const list = Array.isArray(st) ? st : null;
      parts.push(`<div class="btn-row">${list ? `<select id="wf-sidx">${list.map((s, i) => `<option value="${i}" ${i === (W.listIndex || 0) ? 'selected' : ''}>${i + 1}: ${esc(s.name || formulaOf(s))}</option>`).join('')}</select>` : ''}
        <button class="btn small" data-p="show3d">Show in 3-D</button><button class="btn small" data-p="to-build" title="Replace the structure in Build with this one (undo works)">Open in Build</button></div>`);
    }
    if (out.table?.summary) parts.push(`<div class="wf-out">${Object.entries(out.table.summary).map(([k, x]) => `<div class="kv"><span>${esc(k)}</span><b>${fmtNum(x, /GPa/.test(k) ? 1 : 4)}</b></div>`).join('')}</div>`);
    if (out.table) parts.push('<div id="wf-chart"></div>');
    if (out.trajectory && !Array.isArray(out.trajectory)) parts.push('<div id="wf-chart"></div>');
    return `<div class="card-sub" style="margin-top:10px"><b>Results</b></div>${parts.join('')}`;
  }

  function jobsHtml(nid, d) {
    if (!d.items?.length) return '';
    const now = Date.now() / 1000;
    const mapped = d.items.some((it) => it.label);
    const rows = d.items.map((it) => {
      const secs = it.started ? ((it.finished || now) - it.started) : null;
      const val = it.summary?.energy != null ? `${fmtNum(it.summary.energy, 4)}` : it.error ? `<span style="color:var(--danger)" title="${esc(it.error)}">${esc(it.error.slice(0, 40))}</span>` : esc((it.stage || '').slice(0, 40));
      const open = W.openItem?.nid === nid && W.openItem?.k === it.k;
      return `<tr data-item="${it.k}" class="${open ? 'open' : ''}" style="cursor:pointer"><td>${it.k + 1}</td>${mapped ? `<td class="mono">${esc(it.label || '')}</td>` : ''}<td>${statusChip(it.status, ITEM_STATUS)}</td>
        <td class="mono">${it.started ? `<span ${it.status === 'running' ? `data-since="${it.started}"` : ''}>${fmtTime(secs)}</span>` : '—'}</td>
        <td class="mono" style="max-width:120px;overflow:hidden;text-overflow:ellipsis">${val}</td>
        <td>${it.attempts > 1 ? `<span class="wf-tag rt" title="sent ${it.attempts} times">×${it.attempts}</span> ` : ''}${it.checkpoint ? '<span class="wf-tag ck" title="relaxation checkpoint: a restart continues from the last step">ckpt</span>' : ''}${it.reused ? '<span class="wf-tag" style="background:var(--panel-3)" title="the same calculation was done before: its result is reused">reused</span>' : ''}</td>
        <td>${it.status === 'done' ? `<button class="chip-btn" data-analyse="${it.k}">Analyse</button>` : ''}</td></tr>`;
    }).join('');
    let log = '';
    if (W.openItem?.nid === nid && W.itemData) {
      const x = W.itemData;
      log = `<div class="muted small" style="margin-top:8px">Job ${esc(x.job || '—')}${x.request ? ` · ${esc(x.request.backend)} @ ${esc(x.request.host)} · k ${esc((x.request.kpt || []).join('×'))}` : ''}${x.stage ? ` · ${esc(x.stage)}` : ''}</div>
        ${x.error ? `<div class="sv-problems">${esc(x.error)}</div>` : ''}<pre class="solver-log wf-log" id="wf-log">${esc((x.log || []).slice(-300).join('\n') || 'No output yet.')}</pre>`;
    }
    return `<div class="card-sub" style="margin-top:10px"><b>Jobs</b> <span class="muted small">click a row for its log</span></div>
      <table class="wf-jobs"><thead><tr><th>#</th>${mapped ? '<th>Input</th>' : ''}<th>Status</th><th>Time</th><th>E (eV)</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>${log}`;
  }

  function inspectorCard() {
    if (W.selLink != null && W.graph?.links[W.selLink]) {
      const l = W.graph.links[W.selLink];
      return `<section class="card"><div class="card-head"><h3>Link</h3></div><div class="muted">${esc(l.from)}.${esc(l.out)} → ${esc(l.to)}.${esc(l.in)}</div>
        <div class="btn-row" style="margin-top:8px"><button class="btn small" data-p="del-link">Remove the link</button><span class="muted small" style="align-self:center">or press Delete</span></div></section>`;
    }
    const nid = W.sel;
    const n = nid && W.graph?.nodes[nid];
    if (!n) return '';
    const t = W.types[n.type];
    const d = W.detail?.id === nid ? W.detail : null;
    const ns = W.wf?.nodes?.[nid] || { status: 'pending' };
    const took = ns.started ? ((ns.finished || Date.now() / 1000) - ns.started) : null;
    return `<section class="card"><div class="card-head"><h3>${esc(t.label)} <span class="muted mono" style="font-weight:400">${nid}</span></h3>${statusChip(ns.status)}</div>
      <div class="wf-doc">${esc(t.doc)}</div>
      <label class="form-row"><span>Label</span><input id="wf-label" value="${esc(n.label || '')}" maxlength="60" placeholder="optional" /></label>
      ${ns.error ? `<div class="sv-problems">${esc(ns.error)}</div>` : ''}
      ${ns.status === 'running' && ns.stage ? `<div class="sv-stage"><span class="spinner"></span>${esc(ns.stage)}</div>` : ''}
      ${ns.cached_from ? `<div class="muted small">Reused from ${esc(ns.cached_from.node)} of “${esc(ns.cached_from.name)}”: the same calculation had already been done.</div>` : ''}
      <div class="muted small mono" style="margin:4px 0 8px">${ns.started ? `started ${clock(ns.started)} · ${fmtTime(took)}` : 'not run yet'}${ns.hash ? ` · hash ${ns.hash.slice(0, 10)}` : ''}</div>
      ${paramsForm(nid, n)}
      ${d ? outputsHtml(nid, n, d) : ''}
      ${d ? jobsHtml(nid, d) : ''}
      <div class="btn-row" style="margin-top:10px"><button class="btn small" data-p="reset" ${ns.status === 'pending' ? 'disabled' : ''} title="Drop the results of this node and of what follows, so they run again">Run again from here</button><button class="btn small" data-p="del-node">Delete node</button></div>
    </section>`;
  }

  const SLURM_FIELDS = [['account', 'Account (-A)', 'project, e.g. s1234'], ['partition', 'Partition', 'default'], ['constraint', 'Constraint', 'none'],
    ['qos', 'QOS', 'default'], ['time', 'Time limit (min)', '', 'number'], ['max_parallel', 'Array jobs at once', '', 'number'], ['uenv', 'uenv (CSCS)', 'none'],
    ['view', 'uenv view', 'default'], ['modules', 'Modules', 'none; separate with commas'], ['mem_per_cpu', 'Memory per CPU', 'e.g. 4G'],
    ['python', 'Python on the cluster', ''], ['pseudo_root', 'Pseudopotential libraries', 'pseudo_root'], ['mlbasis_dir', 'mlbasis checkout', '']];
  function slurmCard() {
    const S = W.slurm;
    if (!S.open || !W.wf) return '';
    const profs = S.profiles || {};
    const p = profs[S.profile];
    const val = (k) => { const v = S.settings[S.profile]?.[k]; return v !== undefined ? v : p?.[k]; };
    const fields = p ? SLURM_FIELDS.map(([k, lab, ph, kind]) => {
      let v = val(k);
      if (Array.isArray(v)) v = v.join(', ');
      return `<label class="form-row"><span>${esc(lab)}${(p.needs || []).includes(k) ? ' *' : ''}</span><input data-sl="${k}" ${kind === 'number' ? 'type="number" min="1"' : 'spellcheck="false"'} value="${esc(v ?? '')}" placeholder="${esc(ph)}" /></label>`;
    }).join('') : '<div class="muted">Loading the profiles…</div>';
    const files = S.files ? Object.keys(S.files).filter((f) => /\.(sh|sbatch|txt)$/.test(f)).sort((a, b) => (a === 'submit.sh' ? -1 : b === 'submit.sh' ? 1 : a.localeCompare(b))) : [];
    const cur = S.file && S.files?.[S.file] != null ? S.file : files[0];
    return `<section class="card"><div class="card-head"><h3>Run on a supercomputer</h3><span class="hint">Slurm · sbatch</span></div>
      <div class="wf-doc">One sbatch script per calculation node, a job array where a node runs once per item, <span class="mono">--dependency=afterok</span> between stages, all started by <span class="mono">bash submit.sh</span> on the cluster. Running it again resumes. Analysis nodes run inside the next job.</div>
      <label class="form-row"><span>Cluster</span><select id="wf-sl-profile">${Object.entries(profs).map(([k, x]) => `<option value="${esc(k)}" ${k === S.profile ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      ${p?.notes ? `<div class="muted small" style="margin-bottom:6px">${esc(p.notes)}</div>` : ''}
      <div class="wf-params">${fields}</div>
      ${S.error ? `<div class="sv-problems">${esc(S.error)}</div>` : ''}
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-p="slurm-preview">Preview the scripts</button><button class="btn small primary" data-p="slurm-download">Download the bundle (.tar.gz)</button></div>
      ${files.length ? `<div class="an-tabs" style="flex-wrap:wrap">${files.map((f) => `<button data-slf="${esc(f)}" class="${f === cur ? 'active' : ''}">${esc(f.replace('jobs/', ''))}</button>`).join('')}</div>
        <pre class="solver-log" style="max-height:340px;white-space:pre">${esc(S.files[cur])}</pre>` : ''}
    </section>`;
  }
  function slurmOverrides() {
    const S = W.slurm;
    const p = S.profiles?.[S.profile] || {};
    const out = {};
    for (const [k, , , kind] of SLURM_FIELDS) {
      const v = S.settings[S.profile]?.[k];
      if (v === undefined) continue;
      if (k === 'modules') out[k] = String(v).split(/[\s,]+/).filter(Boolean);
      else if (kind === 'number') out[k] = v === '' ? null : parseInt(v, 10);
      else out[k] = v === '' ? null : v;
      if (JSON.stringify(out[k]) === JSON.stringify(p[k])) delete out[k];
    }
    return out;
  }
  async function slurm(kind) {
    const S = W.slurm;
    S.error = null;
    try {
      if (kind === 'preview') {
        const d = await call(`/${W.id}/slurm`, { profile: S.profile, overrides: slurmOverrides(), preview: true });
        S.files = d.files;
        S.file = S.file && d.files[S.file] ? S.file : 'submit.sh';
      } else {
        const blob = await call(`/${W.id}/slurm`, { profile: S.profile, overrides: slurmOverrides() }, true);
        if (!(blob instanceof Blob)) throw new Error('no file');
        const base = (W.graph?.name || 'workflow').replace(/[^\w.-]+/g, '_').slice(0, 50);
        download(`mb-${base}-${S.profile}.tar.gz`, blob);
        app.toast('Bundle saved. On the cluster: tar xzf it, cd into the folder, bash submit.sh', 'ok');
      }
    } catch (err) { S.error = err.message; }
    renderPanel();
  }

  function timelineCard() {
    const ev = (W.wf?.events || []).slice().reverse().slice(0, 60);
    if (!ev.length) return '';
    return `<section class="card"><div class="card-head"><h3>Timeline</h3><span class="hint">${W.wf.events.length} events</span></div>
      <div class="wf-timeline">${ev.map((e) => `<div class="wf-ev ${esc(e.level)}"><i></i><div><span class="t">${clock(e.t)}</span>${e.node ? `<span class="nd" data-goto="${esc(e.node)}">${esc(W.graph?.nodes[e.node]?.label || W.types?.[W.graph?.nodes[e.node]?.type]?.label || e.node)}</span>` : ''}${esc(e.text)}</div></div>`).join('')}</div></section>`;
  }

  function listCard() {
    return `<section class="card"><div class="card-head"><h3>Your workflows</h3><span class="hint">${W.list.length}</span></div>
      ${W.error ? `<div class="sv-problems">${esc(W.error)}</div>` : ''}
      <div class="wf-list">${W.list.map((w) => `<div class="wf-row ${w.id === W.id ? 'sel' : ''}" data-open="${esc(w.id)}">${statusChip(w.status, WF_STATUS)}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.name)}</span><span class="m">${w.nodes} nodes · ${w.updated ? new Date(w.updated * 1000).toLocaleDateString() : ''}</span></div>`).join('') || '<div class="muted small">None yet: start from a template.</div>'}</div>
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-p="new">New from a template…</button><button class="btn small" data-p="import">Import graph…</button>
        ${W.id ? '<button class="btn small" data-p="duplicate">Duplicate</button><button class="btn small" data-p="delete" style="color:var(--danger)">Delete</button>' : ''}</div>
    </section>`;
  }

  function renderPanel() {
    if (app.mode() !== 'workflow') return;
    W.charts.forEach((c) => c.destroy());
    W.charts = [];
    const keep = document.activeElement && panel.contains(document.activeElement) ? document.activeElement : null;
    const keepKey = keep && (keep.id || keep.dataset.pk || keep.dataset.ck || keep.dataset.cs || keep.dataset.cr);
    if (keep && keep.tagName === 'INPUT' && keep.type !== 'checkbox' && Date.now() - W.typingAt < 2500) { // do not disturb typing
      clearTimeout(W.panelRetry);
      W.panelRetry = setTimeout(renderPanel, 1200);
      return;
    }
    const scroll = panel.scrollTop;
    const logEl = $('#wf-log', panel);
    const logAtEnd = !logEl || logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 8;
    panel.innerHTML = `${headerCard()}${slurmCard()}${inspectorCard()}${timelineCard()}${listCard()}`;
    panel.scrollTop = scroll;
    if (keepKey) panel.querySelector(`#${CSS.escape(keepKey)}, [data-pk="${keepKey}"], [data-ck="${keepKey}"], [data-cs="${keepKey}"], [data-cr="${keepKey}"]`)?.focus();
    const log = $('#wf-log', panel);
    if (log && logAtEnd) log.scrollTop = log.scrollHeight;
    drawCharts();
  }

  function drawCharts() {
    const host = $('#wf-chart', panel);
    const out = W.detail?.outputs;
    if (!host || !out) return;
    const n = W.graph.nodes[W.sel];
    if (out.table && n.type === 'eos') {
      const rows = out.table.rows;
      W.charts.push(chart(host, { title: 'Equation of state', subtitle: `Birch–Murnaghan: V₀ = ${fmtNum(out.v0, 2)} Å³, B₀ = ${fmtNum(out.b0, 1)} GPa`,
        x: { label: 'Volume (Å³)' }, y: { label: 'Energy (eV)' }, markers: true, csvName: 'eos',
        series: [{ name: 'computed', x: rows.map((r) => r[0]), y: rows.map((r) => r[1]) }, { name: 'fit', x: out.table.curve.x, y: out.table.curve.y }],
        vlines: [{ x: out.v0, label: 'V₀' }] }));
    } else if (out.table) {
      const rows = out.table.rows;
      const per = out.table.units?.[1] || '';
      const src = (sock) => { const l = W.graph.links.find((x) => x.to === W.sel && x.in === sock); if (!l) return sock; const m = W.graph.nodes[l.from]; return m.label || `${l.out} (${W.types[m.type].label})`; };
      const xl = src('x'), yl = src('y');
      const t = out.table;
      const conv = t.tolerance > 0; // tolerance 0: a plain plot of y against x
      W.charts.push(chart(host, { title: n.label || `${yl} against ${xl}`, subtitle: !conv ? `${rows.length} points` : t.converged_at != null ? `within ${t.tolerance} ${per} of the last point from x = ${fmtNum(t.converged_at, 3)}` : 'not converged within the tolerance',
        x: { label: xl }, y: { label: `${yl}${per.endsWith('/atom') ? ' per atom' : ''}${per ? ` (${per})` : ''}` }, markers: true, csvName: conv ? 'convergence' : 'plot', series: [{ name: yl, x: rows.map((r) => r[0]), y: rows.map((r) => r[1]) }],
        vlines: t.converged_at != null ? [{ x: t.converged_at, label: 'converged' }] : [] }));
      const d = (t.deltas || []).map((v, i) => [rows[i][0], Math.abs(v ?? NaN) * 1000]).filter((r, i) => i < rows.length - 1 && r[1] > 0);
      if (conv && per.startsWith('eV') && d.length > 1) {
        W.charts.push(chart(host, { title: 'Distance to the last point', subtitle: `|Δ| in meV${per === 'eV/atom' ? ' per atom' : ''}, log scale; the dashed line is the tolerance`,
          x: { label: xl }, y: { label: `|Δ| (meV${per === 'eV/atom' ? '/atom' : ''})`, log: true }, markers: true, csvName: 'convergence-delta',
          series: [{ name: '|Δ|', x: d.map((r) => r[0]), y: d.map((r) => r[1]) }], hlines: [{ y: t.tolerance * 1000, label: 'tolerance' }] }));
      }
    } else if (out.trajectory?.time?.length) { // MD: temperature and energies against time
      const tr = out.trajectory, ps = tr.time.map((x) => x / 1000);
      const nAt = out._meta?.atoms || 1;
      W.charts.push(chart(host, { title: 'Temperature', subtitle: `${ENSEMBLES[tr.ensemble] || tr.ensemble || 'MD'}, target ${Math.round(tr.target_T)} K; ⟨T⟩ ${fmtNum(out.temperature, 1)} ± ${fmtNum(tr.T_std, 1)} K over the second half`,
        x: { label: 'Time (ps)' }, y: { label: 'T (K)' }, csvName: 'md-temperature', series: [{ name: 'T', x: ps, y: tr.temperature || [] }],
        hlines: tr.target_T != null && tr.ensemble !== 'nve' ? [{ y: tr.target_T, label: 'target' }] : [] }));
      if (tr.energy?.length) {
        const e0 = tr.etot?.[0] ?? tr.energy[0];
        const series = [{ name: 'E_pot', x: ps, y: tr.energy.map((v) => 1000 * (v - e0) / nAt) }];
        if (tr.etot?.length) series.push({ name: 'E_tot', x: ps, y: tr.etot.map((v) => 1000 * (v - e0) / nAt) });
        W.charts.push(chart(host, { title: 'Energies', subtitle: `per atom, from the first total energy${tr.drift != null ? `; drift ${fmtNum(tr.drift * 1000, 3)} meV/atom/ps` : ''}`,
          x: { label: 'Time (ps)' }, y: { label: 'E (meV/atom)' }, csvName: 'md-energies', series }));
      }
      if (tr.volume?.length && tr.ensemble === 'npt') {
        W.charts.push(chart(host, { title: 'Volume', subtitle: `⟨V⟩ ${fmtNum(out.volume, 5)} Å³, ⟨P⟩ ${fmtNum(out.pressure, 3)} GPa`, x: { label: 'Time (ps)' }, y: { label: 'V (Å³)' },
          csvName: 'md-volume', series: [{ name: 'V', x: ps, y: tr.volume }] }));
      }
    } else if (out.trajectory?.energy?.length) {
      const e = out.trajectory.energy;
      W.charts.push(chart(host, { title: 'Relaxation', subtitle: `${e.length} steps${out.trajectory.relaxed ? ', converged' : ''}`, x: { label: 'Step' }, y: { label: 'E − E_last (meV)' },
        markers: true, csvName: 'relaxation', series: [{ name: 'energy', x: e.map((_, i) => i), y: e.map((v) => 1000 * (v - e[e.length - 1])) }] }));
    }
  }

  function render() { renderGraph(); renderPanel(); }

  // ------------------------------------------------------------------ panel events
  panel.addEventListener('click', async (e) => {
    const openRow = e.target.closest('[data-open]');
    if (openRow) { open(openRow.dataset.open); return; }
    const slf = e.target.closest('[data-slf]');
    if (slf) { W.slurm.file = slf.dataset.slf; renderPanel(); return; }
    const go = e.target.closest('[data-goto]');
    if (go && W.graph?.nodes[go.dataset.goto]) { select(go.dataset.goto); return; }
    const an = e.target.closest('[data-analyse]');
    if (an) { e.stopPropagation(); analyseItem(W.sel, +an.dataset.analyse); return; }
    const row = e.target.closest('[data-item]');
    if (row) {
      const k = +row.dataset.item;
      if (W.openItem?.nid === W.sel && W.openItem.k === k) { W.openItem = null; W.itemData = null; renderPanel(); return; }
      W.openItem = { nid: W.sel, k };
      W.itemData = null;
      await loadItem();
      renderPanel();
      return;
    }
    const b = e.target.closest('[data-p]');
    if (!b) return;
    const act = b.dataset.p;
    if (act === 'run' || act === 'pause' || act === 'cancel') return control(act);
    if (act === 'new') { const r = editor.getBoundingClientRect(); tplMenu(r.width / 2 - 140, 60); return; }
    if (act === 'import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json,application/json';
      inp.onchange = () => inp.files[0] && importGraph(inp.files[0]);
      inp.click();
      return;
    }
    if (act === 'duplicate' && W.graph) {
      try { const { id } = await call('', { graph: { ...clone(W.graph), name: `${W.graph.name} (copy)` } }); await loadList(); await open(id); } catch (err) { app.toast(err.message, 'error'); }
      return;
    }
    if (act === 'delete' && W.id) {
      if (!window.confirm(`Delete the workflow “${W.graph?.name}” and all its data (results, logs, checkpoints)? This cannot be undone.`)) return;
      try { await call(`/${W.id}/delete`, {}); await loadList(); open(null); app.toast('Workflow deleted.', 'ok'); } catch (err) { app.toast(err.message, 'error'); }
      return;
    }
    if (act.startsWith('export-')) return exportAs(act.slice(7));
    if (act === 'slurm') {
      W.slurm.open = !W.slurm.open;
      if (W.slurm.open && !W.slurm.profiles) {
        try { W.slurm.profiles = (await call('/slurm-profiles')).profiles; if (!W.slurm.profiles[W.slurm.profile]) W.slurm.profile = Object.keys(W.slurm.profiles)[0]; } catch (err) { W.slurm.error = err.message; }
      }
      renderPanel();
      return;
    }
    if (act === 'slurm-preview') return slurm('preview');
    if (act === 'slurm-download') return slurm('download');
    if (act === 'del-link' || act === 'del-node') return deleteSelection();
    if (act === 'reset' && W.sel) {
      try { W.wf = await call(`/${W.id}/reset`, { node: W.sel }); render(); loadDetail(); } catch (err) { app.toast(err.message, 'error'); }
      return;
    }
    if (act === 'take-structure' && W.sel) { mutate((g) => { g.nodes[W.sel].params.structure = app.structureToPlain(app.cur()); }); return; }
    if (act === 'from-calcul' && W.sel) {
      const kind = W.graph.nodes[W.sel].type;
      mutate((g) => {
        const old = g.nodes[W.sel].params.calc || {};
        const keep = Object.fromEntries(['fmax', 'steps', 'path', 'path_density', 'nscf_factor'].filter((k) => old[k] != null).map((k) => [k, old[k]]));
        const c = { ...app.calcSettings(), ...(kind === 'relax' || kind === 'bands' || kind === 'nscf' ? keep : {}) };
        if (kind === 'md') c.md = mdDefaults(c, true); else delete c.md;
        g.nodes[W.sel].params.calc = c;
      });
      return;
    }
    if (act === 'show3d') return show3d();
    if (act === 'to-build') { const s = structureOf(); if (s) app.applyStructure(app.structureFromPlain(s)); }
  });

  panel.addEventListener('input', () => { W.typingAt = Date.now(); });
  panel.addEventListener('change', (e) => {
    W.typingAt = 0;
    const el = e.target;
    if (el.id === 'wf-name') { const v = el.value.trim().slice(0, 80) || 'Workflow'; mutate((g) => { g.name = v; }); return; }
    if (el.id === 'wf-cache') { if (!guard()) return renderPanel(); mutate((g) => { g.options = { ...g.options, cache: el.checked }; }); return; }
    if (el.id === 'wf-retries') { if (!guard()) return renderPanel(); mutate((g) => { g.options = { ...g.options, retries: +el.value }; }); return; }
    if (el.id === 'wf-sidx') { W.listIndex = +el.value; return; }
    if (el.id === 'wf-sl-profile') { W.slurm.profile = el.value; W.slurm.files = null; localStorage.setItem('mb-slurm-profile', el.value); renderPanel(); return; }
    if (el.dataset.sl) {
      const S = W.slurm;
      (S.settings[S.profile] = S.settings[S.profile] || {})[el.dataset.sl] = el.value.trim();
      localStorage.setItem('mb-slurm', JSON.stringify(S.settings));
      if (S.files) slurm('preview');
      return;
    }
    if (!W.sel || !W.graph?.nodes[W.sel]) return;
    if (el.id === 'wf-label') { const v = el.value.trim().slice(0, 60); mutate((g) => { g.nodes[W.sel].label = v; }); return; }
    const parse = (kind) => {
      const v = el.value.trim();
      if (kind === 'floats') return v.split(/[\s,;]+/).filter(Boolean).map(Number).filter(Number.isFinite);
      if (kind === 'int') return parseInt(v, 10);
      if (kind === 'float') return v === '' ? null : parseFloat(v);
      if (kind === 'text') return v;
      return /^-?[0-9.]+(e-?[0-9]+)?$/i.test(v) ? Number(v) : v;
    };
    if (!guard()) { renderPanel(); return; }
    const node = W.graph.nodes[W.sel];
    if (el.dataset.pk) { const v = parse(el.dataset.kind); mutate((g) => { g.nodes[W.sel].params[el.dataset.pk] = v; }); return; }
    const c = node.params.calc;
    if (!c) return;
    if (el.dataset.ck) {
      const key = el.dataset.ck;
      let v = parse(el.dataset.kind);
      if (key === 'host') v = v || null;
      mutate((g) => {
        const cc = g.nodes[W.sel].params.calc;
        if (v === null || v === '') delete cc[key]; else cc[key] = v;
        if (key === 'backend' || key === 'host') { // settings of another code do not carry over
          delete cc.settings; delete cc.network; delete cc.basis; delete cc.method; delete cc.ecut;
          if (cc.backend !== 'mlbasis') cc.settings = CODE_FIELDS[cc.backend]?.some((f) => f[2] === 'library') ? { library: 'auto' } : {};
          if ((cc.backend === 'mlbasis' || FORCE_FIELDS.has(cc.backend)) && cc.resources) cc.resources.mpi = 1;
          if (g.nodes[W.sel].type === 'md') cc.md = mdDefaults(cc, true);
        }
      });
      return;
    }
    if (el.dataset.md) {
      const key = el.dataset.md;
      const v = key === 'ensemble' ? el.value : parse(el.dataset.kind);
      if (v == null || (typeof v === 'number' && !Number.isFinite(v))) { renderPanel(); return; }
      mutate((g) => { const cc = g.nodes[W.sel].params.calc; cc.md = { ...mdDefaults(cc), [key]: v }; });
      return;
    }
    if (el.dataset.cs) {
      const v = parse(el.dataset.kind);
      mutate((g) => { const s = g.nodes[W.sel].params.calc.settings = { ...(g.nodes[W.sel].params.calc.settings || {}) }; if (v === null || v === '') delete s[el.dataset.cs]; else s[el.dataset.cs] = v; });
      return;
    }
    if (el.dataset.cr) {
      const key = el.dataset.cr;
      const v = key === 'accelerator' ? el.value : (el.value === '' ? null : parseInt(el.value, 10));
      mutate((g) => { const r = g.nodes[W.sel].params.calc.resources = { ...(g.nodes[W.sel].params.calc.resources || {}) }; if (v == null || Number.isNaN(v)) delete r[key]; else r[key] = v; if (key === 'accelerator') r.gpus = v === 'gpu' ? Math.max(1, r.gpus || 1) : 0; });
    }
  });

  async function exportAs(kind) {
    if (!W.id) return;
    const base = (W.graph?.name || 'workflow').replace(/[^\w.-]+/g, '_').slice(0, 60);
    try {
      if (kind === 'json') { download(`${base}.workflow.json`, JSON.stringify({ format: 'MaterialBuilder workflow', graph: W.graph }, null, 1), 'application/json'); return; }
      app.toast(kind === 'h5' ? 'Writing the HDF5 file…' : 'Collecting the data…');
      const blob = await call(`/${W.id}/export.${kind === 'h5' ? 'h5' : 'npz'}`, undefined, true);
      if (!(blob instanceof Blob)) throw new Error('no file');
      download(`${base}.${kind === 'h5' ? 'h5' : 'npz'}`, blob);
    } catch (err) { app.toast(err.message, 'error'); }
  }

  async function analyseItem(nid, k) {
    try {
      const x = await call(`/${W.id}/nodes/${nid}/items/${k}`);
      if (!x.result) throw new Error('this job has no result yet');
      const n = W.graph.nodes[nid];
      const req = x.request || {};
      const rec = {
        id: x.job || `${W.id}-${nid}-${k}`, created: (x.created || Date.now() / 1000) * 1000, finished: (x.finished || Date.now() / 1000) * 1000,
        host: req.host, backend: req.backend, task: req.task || n.type, forces: !!req.forces, formula: formulaOf(x.structure), name: x.structure?.name,
        structure: x.structure, request: req, resources: req.resources, result: x.result, frames: x.frames || [], log: x.log || [],
        what: `workflow “${W.graph.name}” · ${W.types[n.type].label}${n.label ? ` (${n.label})` : ''} · job ${k + 1}`,
      };
      await store.save(rec);
      app.openAnalyse(rec.id);
    } catch (err) { app.toast(err.message, 'error'); }
  }

  // live clocks
  setInterval(() => {
    if (app.mode() !== 'workflow') return;
    panel.querySelectorAll('[data-since]').forEach((el) => { if (el.dataset.since) el.textContent = fmtTime(Date.now() / 1000 - +el.dataset.since); });
  }, 1000);

  // keys (from app.js while in Workflow mode): true when handled here
  function key(e) {
    if (W.show3d) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return true; }
    if (e.key === 'Escape') {
      if (W.menu) { closeMenu(); return true; }
      if (W.sel || W.selLink != null) { select(null); return true; }
      return false;
    }
    if (e.key === 'f' || e.key === 'F') { fit(); return true; }
    return !['?'].includes(e.key);
  }

  return {
    async enter() {
      await Promise.all([loadList(), loadSolverHosts()]);
      if (W.id && !W.wf) await open(W.id); else render();
      if (W.graph && !W.fitted) { W.fitted = true; requestAnimationFrame(fit); }
      if (W.show3d) { const s = structureOf(); if (s) app.preview(app.structureFromPlain(s)); }
      schedulePoll(100);
    },
    leave() { closeMenu(); },
    open(id) { open(id); },
    key,
  };
}
