// Schrödinger–Poisson physics: its settings (stored with the model), the solve request, and the
// client for the solver server (serve.py, Python package nanosolve).
import { MATERIAL_MAP } from './materials.js';

export const CARRIERS = [['electron', 'Electrons'], ['hole', 'Holes'], ['both', 'Both']];
export const ELECTRON_MODELS = [['effective_mass', 'Effective mass'], ['kane8', '8-band Kane']];
export const HOLE_MODELS = [['effective_mass', 'Effective mass'], ['lk4', 'Luttinger–Kohn 4-band'],
  ['lk6', 'Luttinger–Kohn 6-band'], ['kane8', '8-band Kane']];
export const ORIENTATIONS = [
  ['100', 'x ∥ [100], z ∥ [001]', { x: [1, 0, 0], z: [0, 0, 1] }],
  ['110', 'x ∥ [110], z ∥ [001]', { x: [1, 1, 0], z: [0, 0, 1] }],
  ['111', 'x ∥ [111], z ∥ [1-10]', { x: [1, 1, 1], z: [1, -1, 0] }],
];

export const STUDY_DEFAULTS = {
  plane: 'yz',          // 'yz': cross-section x = const; 'xz': longitudinal cut y = const, source to drain
  cut: 'auto',          // 'auto' (through the channel) or a number: position of the plane along its normal
  vg: 0.5,              // gate voltage
  sweep: false,         // solve a gate-voltage sweep from vgStart to vg
  vgStart: 0,
  vgSteps: 6,
  carriers: 'electron',
  electronModel: 'effective_mass',
  holeModel: 'lk6',
  orientation: '100',
  temperature: 300,
  hq: 'auto',           // largest element in the semiconductors (nm), or 'auto'
  states: 'auto',
  penetration: 0,       // nm of dielectric included in the quantum region
  symmetry: true,       // mesh and solve symmetric cuts on their fundamental domain
};

const num = (v, d, lo = -Infinity, hi = Infinity) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : d);

export function normalizeStudy(s) {
  const d = STUDY_DEFAULTS;
  s = s && typeof s === 'object' ? s : {};
  const pick = (v, list, def) => (list.some(([k]) => k === v) ? v : def);
  return {
    plane: s.plane === 'xz' ? 'xz' : 'yz',
    cut: s.cut === 'auto' || s.cut == null ? 'auto' : num(s.cut, 'auto'),
    vg: num(s.vg, d.vg, -10, 10),
    sweep: !!s.sweep,
    vgStart: num(s.vgStart, d.vgStart, -10, 10),
    vgSteps: Math.round(num(s.vgSteps, d.vgSteps, 2, 41)),
    carriers: pick(s.carriers, CARRIERS, d.carriers),
    electronModel: pick(s.electronModel, ELECTRON_MODELS, d.electronModel),
    holeModel: pick(s.holeModel, HOLE_MODELS, d.holeModel),
    orientation: pick(s.orientation, ORIENTATIONS, d.orientation),
    temperature: num(s.temperature, d.temperature, 1, 1000),
    hq: (s.hq ?? s.h) === 'auto' || (s.hq ?? s.h) == null ? 'auto' : num(s.hq ?? s.h, 'auto', 0.05, 2),
    states: s.states === 'auto' || s.states == null ? 'auto' : Math.round(num(s.states, 'auto', 1, 64)),
    penetration: num(s.penetration, d.penetration, 0, 5),
    symmetry: s.symmetry !== false,
  };
}

export function sweepVoltages(s) {
  if (!s.sweep) return null;
  const n = s.vgSteps;
  return Array.from({ length: n }, (_, i) => +(s.vgStart + ((s.vg - s.vgStart) * i) / (n - 1)).toFixed(6));
}

/** Names of a cut plane: its normal, its two axes and the free direction's wave number. */
export function planeNames(plane) {
  return plane === 'xz'
    ? { normal: 'y', axes: ['x', 'z'], k: 'k_y', title: 'source-to-drain cut', per: 'per nm of width' }
    : { normal: 'x', axes: ['y', 'z'], k: 'kₓ', title: 'cross-section', per: 'per nm' };
}

/** Largest element in the semiconductors (nm): k.p models need fewer, larger elements. */
export function semiconductorSize(study) {
  if (study.hq !== 'auto') return study.hq;
  const kp = (study.carriers !== 'hole' && study.electronModel !== 'effective_mass')
    || (study.carriers !== 'electron' && study.holeModel !== 'effective_mass');
  return kp ? 0.45 : 0.3;
}

/** Material records the solver needs: {id: {id, category, props, extra}}. */
export function materialRecords(ids) {
  const materials = {};
  for (const id of ids) {
    const m = MATERIAL_MAP[id];
    if (m) materials[id] = { id, category: m.category, props: m.props || {}, extra: m.extra || {} };
  }
  return materials;
}

/** Carriers solved and their band models: [['electron', 'effective_mass'], ...]. */
export function carrierModels(s) {
  const out = [];
  if (s.carriers !== 'hole') out.push(['electron', s.electronModel]);
  if (s.carriers !== 'electron') out.push(['hole', s.holeModel]);
  return out;
}

/** Key of an edited k·p table set: one 8-band Kane table serves electrons and holes. */
export const kpKey = (carrier, model) => (model === 'kane8' ? 'kane8' : `${carrier}:${model}`);

/** The edited k·p tables of a physics interface that this solve uses: {material: {carrier: [tables]}}. */
export function editedTables(model, physics) {
  const out = {};
  const used = new Set(model.parts.map((p) => p.material));
  for (const [mat, per] of Object.entries(physics.kp || {})) {
    if (!used.has(mat)) continue;
    for (const [carrier, bandModel] of carrierModels(physics.settings)) {
      const t = per[kpKey(carrier, bandModel)];
      if (t) (out[mat] ||= {})[carrier] = t;
    }
  }
  return out;
}

/** The request body for POST /api/solve (mesh: the cut mesh from meshClient.cut). */
export function solveRequest(model, physics, mesh) {
  const materials = materialRecords(new Set(model.parts.map((p) => p.material)));
  const s = physics.settings;
  const kp = editedTables(model, physics);
  return {
    model,
    materials,
    settings: {
      plane: s.plane,
      x: s.cut === 'auto' ? null : s.cut,
      gate_voltage: s.vg,
      sweep: sweepVoltages(s),
      carriers: s.carriers,
      electron_model: s.electronModel,
      hole_model: s.holeModel,
      orientation: ORIENTATIONS.find(([k]) => k === s.orientation)[2],
      temperature: s.temperature,
      states: s.states === 'auto' ? null : s.states,
      penetration: s.penetration,
      symmetry: s.symmetry,
      ...(Object.keys(kp).length ? { kp_tables: kp } : {}),
    },
    mesh: mesh ? {
      x0: mesh.x0, plane: mesh.plane || 'yz', pts: mesh.pts, tris: mesh.tris, part: mesh.part, parts: mesh.parts,
      qmin: mesh.qmin, h: mesh.h, hq: mesh.hq,
    } : undefined,
  };
}

/** Decode a {shape, f32 | i32} array from the server into {shape, data: Float32Array | Int32Array}. */
export function decodeArray(a) {
  if (!a) return null;
  const bin = atob(a.f32 ?? a.i32);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { shape: a.shape, data: a.f32 != null ? new Float32Array(bytes.buffer) : new Int32Array(bytes.buffer) };
}

// ---------------------------------------------------------------- server connection

const SERVER_KEY = 'nanostudio.solver.v1';

/** Where the solver runs: {url: '' (automatic) or 'http://127.0.0.1:8766', token}. Kept in this browser only. */
export function loadServerConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(SERVER_KEY)) || {};
    return { url: typeof c.url === 'string' ? c.url : '', token: typeof c.token === 'string' ? c.token : '' };
  } catch {
    return { url: '', token: '' };
  }
}

function saveServerConfig(c) {
  try { localStorage.setItem(SERVER_KEY, JSON.stringify(c)); } catch { /* storage unavailable */ }
}

/** Servers to try, in order: the configured one, then a solver on this computer (uv run serve.py). */
const CANDIDATES = (cfg) => {
  const own = location.protocol.startsWith('http') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)
    ? [location.origin] : [];
  const configured = cfg.url ? [cfg.url.replace(/\/+$/, '')] : [];
  return [...configured, ...own, 'http://127.0.0.1:8765', 'http://localhost:8765'].filter((v, i, a) => a.indexOf(v) === i);
};

/** Base of the in-browser solver (results remember which solver made them). */
export const BROWSER = 'browser';

/** The solver run in this browser (Pyodide worker, solver.worker.js), used when no server answers. */
class BrowserSolver {
  constructor(onStatus) {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.onStatus = onStatus;
    this.loaded = false;
  }

  start() {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./solver.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'status') { this.loaded = /ready/.test(m.text); this.onStatus?.(m.text); return; }
      const job = this.pending.get(m.id);
      if (!job) return;
      if (m.type === 'log') { job.onLog?.(m.line); return; }
      this.pending.delete(m.id);
      if (m.type === 'error') job.reject(new Error(m.message));
      else job.resolve(m);
    };
    w.onerror = (e) => {
      e.preventDefault();
      this.fail(new Error(e.message || 'The in-browser solver failed to start.'));
    };
    this.worker = w;
    return w;
  }

  fail(err) {
    for (const job of this.pending.values()) job.reject(err);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.loaded = false;
  }

  call(msg, onLog) {
    const w = this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onLog });
      w.postMessage({ ...msg, id });
    });
  }

  /** Stop a running solve: Python cannot be interrupted, so the worker is replaced. */
  stop() {
    const err = new Error('cancelled');
    err.cancelled = true;
    this.fail(err);
  }
}

const BROWSER_STATUS = {
  ok: true, browser: true, version: 'in this browser', host: 'this browser', jax: 'none (NumPy)',
  backend: 'NumPy/SciPy in WebAssembly (Pyodide)', features: ['kp_tables', 'export_npz'],
};

export class SolverClient {
  constructor() {
    this.config = loadServerConfig();
    this.base = null;
    this.status = null;    // /api/status reply when connected (and authorised)
    this.problem = '';     // why the last connection attempt failed
    this.job = null;
    this.listeners = new Set();
    this.browser = new BrowserSolver((text) => this.emit({ type: 'log', lines: [text] }));
    this.jobs = 0;
  }

  get inBrowser() { return this.base === BROWSER; }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(evt) { for (const fn of this.listeners) fn(evt); }

  /** Change the server address / token and reconnect. */
  async configure(patch) {
    this.config = { ...this.config, ...patch };
    saveServerConfig(this.config);
    return this.connect();
  }

  headers(extra = {}) {
    return this.config.token ? { ...extra, 'X-Solver-Token': this.config.token } : extra;
  }

  async connect() {
    this.problem = '';
    for (const base of CANDIDATES(this.config)) {
      try {
        const r = await fetch(`${base}/api/status`, { cache: 'no-store', headers: this.headers() });
        if (!r.ok) continue;
        const st = await r.json();
        if (!st.ok) continue;
        if (st.auth && !st.authorized) {
          this.problem = this.config.token
            ? `The solver at ${base} rejected the access token.`
            : `The solver at ${base} needs an access token.`;
          continue;
        }
        this.base = base;
        this.status = st;
        this.emit({ type: 'status' });
        return st;
      } catch { /* not running there */ }
    }
    if (!this.problem) {
      this.problem = this.config.url
        ? `No solver answers at ${this.config.url}. Is the server running and the SSH tunnel open?`
        : 'No solver server is running on this computer (uv run serve.py).';
    }
    // no server: compute in this browser
    this.base = BROWSER;
    this.status = BROWSER_STATUS;
    this.emit({ type: 'status' });
    return this.status;
  }

  get busy() { return !!this.job; }

  /** Does the connected solver offer a feature ('kp_tables', 'export_npz')? */
  has(feature) { return !!this.status?.features?.includes(feature); }

  async api(path, body) {
    if (!this.base && !(await this.connect())) throw new Error(this.problem);
    if (this.inBrowser) {
      if (path === '/api/kp') return (await this.browser.call({ type: 'kp', body })).result;
      throw new Error(`${path} is not available in the browser`);
    }
    const r = await fetch(`${this.base}${path}`, {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
    });
    const reply = await r.json();
    if (!r.ok) throw new Error(reply.error || `server error ${r.status}`);
    return reply;
  }

  /** The k·p tables the solver builds from material parameters (POST /api/kp). */
  kpTables(ids, models) {
    return this.api('/api/kp', { ids, models, materials: materialRecords(ids) });
  }

  /** Download the Hamiltonian and overlap matrices of a finished job's bias point as a Blob (.npz). */
  async exportNpz(job, point) {
    if (!this.base && !(await this.connect())) throw new Error(this.problem);
    if (this.inBrowser) {
      const m = await this.browser.call({ type: 'export', job, point: point | 0 });
      return new Blob([m.bytes], { type: 'application/octet-stream' });
    }
    const r = await fetch(`${this.base}/api/jobs/${encodeURIComponent(job)}/export?point=${point | 0}`,
      { cache: 'no-store', headers: this.headers() });
    if (!r.ok) {
      let msg = `server error ${r.status}`;
      try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    return r.blob();
  }

  /** Submit a study; calls emit({type:'log'|'done'|'error'|'cancelled'}) as it runs. */
  async solve(body) {
    if (!this.base && !(await this.connect())) throw new Error(this.problem);
    if (this.inBrowser) return this.solveInBrowser(body);
    const r = await fetch(`${this.base}/api/solve`, {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
    });
    const reply = await r.json();
    if (!r.ok) throw new Error(reply.error || `server error ${r.status}`);
    this.job = { id: reply.job, since: 0, started: performance.now() };
    this.emit({ type: 'started', id: reply.job });
    this.poll();
    return reply.job;
  }

  async poll() {
    const job = this.job;
    if (!job) return;
    let v;
    try {
      const r = await fetch(`${this.base}/api/jobs/${job.id}?since=${job.since}`, { cache: 'no-store', headers: this.headers() });
      v = await r.json();
    } catch (err) {
      this.job = null;
      this.emit({ type: 'error', error: `Lost the solver server (${err.message}).` });
      return;
    }
    if (this.job !== job) return;
    if (v.log?.length) {
      job.since = v.log_size;
      this.emit({ type: 'log', lines: v.log, progress: v.progress });
    }
    if (v.state === 'done' || v.state === 'error' || v.state === 'cancelled') {
      this.job = null;
      if (v.state === 'done') this.emit({ type: 'done', id: job.id, base: this.base, result: v.result, seconds: (performance.now() - job.started) / 1000 });
      else if (v.state === 'error') this.emit({ type: 'error', error: v.error });
      else this.emit({ type: 'cancelled' });
      return;
    }
    setTimeout(() => this.poll(), 400);
  }

  /** Solve in the Pyodide worker; the same events as a server job. */
  solveInBrowser(body) {
    const id = `browser-${++this.jobs}`;
    const job = { id, browser: true, started: performance.now() };
    this.job = job;
    this.emit({ type: 'started', id });
    this.browser.call({ type: 'solve', body, job: id }, (line) => this.emit({ type: 'log', lines: [line] }))
      .then((m) => {
        if (this.job !== job) return;
        this.job = null;
        this.emit({ type: 'done', id, base: BROWSER, result: m.result, seconds: (performance.now() - job.started) / 1000 });
      })
      .catch((err) => {
        if (this.job !== job) return;
        this.job = null;
        this.emit(err.cancelled ? { type: 'cancelled' } : { type: 'error', error: err.message });
      });
    return id;
  }

  async cancel() {
    if (!this.job) return;
    if (this.job.browser) {
      this.browser.stop();
      return;
    }
    try {
      await fetch(`${this.base}/api/jobs/${this.job.id}/cancel`, { method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: '{}' });
    } catch { /* the poll loop reports a lost server */ }
  }
}
