// Calcul mode: compute resources, the Solver (code, boundary conditions, k-points, settings), jobs and their progress.
// The structure being built is never changed here: boundary conditions and vacuum make a separate input structure for the
// job (shown in the viewer), and results go to the results store (results.js), which Analyse reads.
import { apiFetch, hasToken, LOCKED, SESSION } from './auth.js';
import { cellFromParams, cellParams, det3, v } from './structure.js';
import * as store from './results.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PREFERRED = ['silicon', 'si_sio2', 'carbon_nanotube', 'silicon_vacancy'];

// Settings of the established codes: [key, label, kind, default, options]
export const CODE_FIELDS = {
  qe: [['library', 'Pseudopotentials', 'library', null], ['ecut', 'ecutwfc (Ry)', 'number', ''], ['ecutrho', 'ecutrho (Ry)', 'number', ''],
    ['smearing', 'Gaussian smearing (Ry)', 'number', 0.01]],
  cp2k: [['ecut', 'Cutoff (Ry)', 'number', 400], ['basis', 'Basis set', 'select', 'DZVP-MOLOPT-SR-GTH', ['SZV-MOLOPT-SR-GTH', 'DZVP-MOLOPT-SR-GTH', 'TZVP-MOLOPT-GTH', 'TZV2P-MOLOPT-GTH']]],
  pyscf: [['basis', 'Basis set', 'select', '', ['', 'gth-szv', 'gth-dzv', 'gth-dzvp', 'gth-tzv2p', 'sto-3g', '6-31g*', 'def2-svp', 'def2-tzvp', 'cc-pvdz']],
    ['xc', 'Functional', 'select', 'PBE', ['PBE', 'LDA', 'PBE0', 'B3LYP']]],
  abinit: [['ecut', 'ecut (Ha)', 'number', 20]],
  vasp: [['ecut', 'ENCUT (eV)', 'number', 400]],
  lammps: [['library', 'Potential', 'library', null], ['lj_epsilon', 'LJ ε (eV)', 'number', 0.0104], ['lj_sigma', 'LJ σ (Å)', 'number', 3.4],
    ['cutoff', 'LJ cutoff (Å)', 'number', 8.5]],
  mace: [['model', 'Model', 'select', 'mp-small', ['mp-small', 'mp-medium', 'mp-large', 'mpa-medium', 'omat-medium', 'matpes-pbe', 'off-small', 'off-medium', 'off-large']],
    ['dtype', 'Precision', 'select', 'float64', ['float64', 'float32']]],
  chgnet: [['model', 'Model', 'select', '0.3.0', ['0.3.0', '0.2.0']]],
  sevennet: [['model', 'Model', 'select', '7net-0', ['7net-0', '7net-l3i5', '7net-mf-ompa']]],
};
// force fields (solver/lammps_worker.py, solver/mlip_worker.py): no electrons, one process, long MD; what their models are for
export const FORCE_FIELDS = new Set(['lammps', 'mace', 'chgnet', 'sevennet']);
const MODEL_NOTES = {
  'mp-small': 'MACE-MP-0 small: trained on the Materials Project (PBE), most elements; fast',
  'mp-medium': 'MACE-MP-0 medium: Materials Project (PBE)', 'mp-large': 'MACE-MP-0 large: Materials Project (PBE); slow',
  'mpa-medium': 'MACE-MPA-0: Materials Project + Alexandria (PBE)', 'omat-medium': 'MACE-OMAT-0: OMat24, also far from equilibrium (PBE)',
  'matpes-pbe': 'MACE-MATPES-PBE-0: MatPES (PBE)',
  'off-small': 'MACE-OFF23 small: organic molecules (H C N O F P S Cl Br I), ωB97M-D3', 'off-medium': 'MACE-OFF23 medium: organic molecules',
  'off-large': 'MACE-OFF23 large: organic molecules; slow',
  '0.3.0': 'CHGNet 0.3.0: Materials Project trajectories (PBE), with magnetic moments', '0.2.0': 'CHGNet 0.2.0',
  '7net-0': 'SevenNet-0: MPtrj (PBE)', '7net-l3i5': 'SevenNet-l3i5: MPtrj, higher order; slower', '7net-mf-ompa': 'SevenNet-MF-ompa: OMat24 + MPtrj + Alexandria (MPA fidelity)',
};
export const ENSEMBLES = { nve: 'NVE (velocity Verlet)', 'nvt-langevin': 'NVT Langevin', 'nvt-bussi': 'NVT Bussi (CSVR)', 'nvt-nh': 'NVT Nosé–Hoover', npt: 'NPT (isotropic)' };
const LIB_ORDER = ['sssp-1.3-pbe-efficiency', 'sssp-1.3-pbe-precision', 'dojo-nc-sr-0.5-pbe-standard', 'dojo-nc-sr-0.4-pbe-standard',
  'pslibrary-1.0.0-pbe-paw-high', 'gbrv-1.5-pbe', 'sg15-1.2'];
const LIB_FORMAT = { qe: 'upf', abinit: 'psp8', lammps: 'lammps' };
const BOUNDARY_NOTES = {
  mlbasis: 'the cell stays periodic for the electrostatics, with vacuum at the faces and one k-point',
  qe: 'pw.x uses assume_isolated = "2D" for a slab open along c, "mt" (Martyna–Tuckerman) for a molecule; otherwise the vacuum separates the images',
  cp2k: 'CP2K uses PERIODIC with only the periodic axes and a matching Poisson solver',
  pyscf: 'PySCF runs a molecule when no axis is periodic (all-electron basis), else a cell of that dimension (periodic axes first)',
  abinit: 'Abinit has no open boundaries here: the vacuum separates the images',
  vasp: 'VASP has no open boundaries here: the vacuum separates the images',
};
const TASKS = { energy: 'Energy', forces: 'Energy + forces', relax: 'Relax atoms', md: 'Molecular dynamics', nscf: 'NSCF (DOS)', bands: 'Band structure', orbitals: 'Orbitals (HOMO/LUMO)' };
const ORB_CODES = new Set(['qe', 'pyscf']); // codes that put orbitals on a grid (solver/codes_worker.py)
const BAND_CODES = new Set(['mlbasis', 'qe', 'pyscf']); // codes with NSCF and band structures (solver/*_worker.py)
const PATH_RE = /^[A-Z][A-Za-z0-9]*(?:,[A-Z][A-Za-z0-9]*)*$/; // ASE notation, as solver/schema.py checks it
const BAND_TASKS = new Set(['nscf', 'bands']);
/** What a job was, for lists and messages. */
export function taskLabel(task, forces, orbitals = false) {
  return { relax: 'Relax atoms', md: 'Molecular dynamics', nscf: 'NSCF (DOS)', bands: 'Band structure' }[task] || (orbitals ? 'Orbitals' : forces ? 'Energy + forces' : 'Energy');
}
const AXES = ['a', 'b', 'c'];

// ---------------------------------------------------------------- cell geometry
export function perpWidth(cell, k) {
  return Math.abs(det3(cell)) / v.len(v.cross(cell[(k + 1) % 3], cell[(k + 2) % 3]));
}

export function vacuumAlong(s, k) {
  if (!s.cell || !s.n) return null;
  const f = s.positions.map((p) => s.toFractional(p)[k]);
  const span = (Math.max(...f) - Math.min(...f)) * perpWidth(s.cell, k);
  return perpWidth(s.cell, k) - span;
}

export function autoKpt(s, dk) {
  if (!s.cell) return [1, 1, 1];
  return [0, 1, 2].map((k) => (s.pbc[k] ? Math.max(1, Math.ceil((2 * Math.PI / perpWidth(s.cell, k)) / dk - 1e-9)) : 1));
}

function withVacuum(s, k, vac) {
  const t = s.clone();
  const frac = t.positions.map((p) => t.toFractional(p));
  const w = perpWidth(t.cell, k);
  const fk = frac.map((f) => f[k]);
  const lo = Math.min(...fk), span = (Math.max(...fk) - lo) * w;
  const w2 = Math.max(span + vac, 1);
  t.cell[k] = v.scale(t.cell[k], w2 / w);
  frac.forEach((f) => { f[k] = ((f[k] - lo) * w + vac / 2) / w2; });
  t.positions = frac.map((f) => t.toCartesian(f));
  t.pbc[k] = false;
  t.invalidate();
  return t;
}

function boxed(s, vac) {
  const t = s.clone();
  const min = [0, 1, 2].map((k) => Math.min(...t.positions.map((p) => p[k])));
  const max = [0, 1, 2].map((k) => Math.max(...t.positions.map((p) => p[k])));
  const L = [0, 1, 2].map((k) => Math.max(max[k] - min[k] + vac, 2));
  t.cell = cellFromParams(L[0], L[1], L[2], 90, 90, 90);
  t.pbc = [false, false, false];
  t.translate([0, 1, 2].map((k) => vac / 2 - min[k]));
  return t;
}

const fmtTime = (s) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/**
 * app: { cur, viewer, toast, setSelection, preview(structure|null), openAnalyse(resultId), mode() }
 */
export function initCalc(root, app) {
  const saved = JSON.parse(localStorage.getItem('mb-calc') || '{}');
  const S = {
    host: saved.host || null,
    backend: saved.backend || 'mlbasis',
    code: Object.fromEntries(Object.entries(CODE_FIELDS).map(([c, fields]) => [c, Object.fromEntries(fields.map((f) => [f[0], (saved.codeSettings?.[c] ?? {})[f[0]] ?? f[3]]))])),
    res: saved.res || {}, // per host: {mpi, threads, accelerator, gpus, partition, time}
    status: null, statusError: null,
    task: saved.task || 'forces', method: saved.method || 'pw',
    network: null, basis: 'bond',
    kMode: 'auto', dk: saved.dk || 0.6, kpt: null,
    bc: { pbc: null, vacuum: saved.vacuum || 12, setVacuum: false }, // boundary conditions of the job, not of the model
    ecut: 100, thr: 1e-8, fmax: 0.05, steps: 30,
    nscfFactor: saved.nscfFactor || 2, // NSCF mesh: this many times the SCF mesh along periodic axes
    pathMode: saved.pathMode || 'auto', path: saved.path || '', pathDensity: saved.pathDensity || 20,
    orbLevels: saved.orbLevels ?? 1, orbSpacing: saved.orbSpacing || 0.2, // orbitals: HOMO-n .. LUMO+n, grid step (Å)
    md: { ensemble: 'nvt-langevin', temperature: 300, timestep: 1, steps: 1000, interval: 10, tau_t: 100, pressure: 0, tau_p: 1000, ...(saved.md || {}) },
    jobs: new Map(), // id -> job (this page)
    selected: null,
    serverJobs: [],
  };
  const remember = () => localStorage.setItem('mb-calc', JSON.stringify({ host: S.host, backend: S.backend, codeSettings: S.code, task: S.task,
    method: S.method, dk: S.dk, vacuum: S.bc.vacuum, res: S.res, nscfFactor: S.nscfFactor, pathMode: S.pathMode, path: S.path, pathDensity: S.pathDensity,
    orbLevels: S.orbLevels, orbSpacing: S.orbSpacing, md: S.md }));
  const isML = () => S.backend === 'mlbasis';

  async function call(path, body) {
    if (!hasToken()) throw new Error(LOCKED);
    const r = await apiFetch(`api/solver/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('No solver backend on this site: run MaterialBuilder locally with python3 server.py');
    const data = await r.json();
    if (r.status === 401) throw new Error(LOCKED);
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  // ------------------------------------------------------------------ host status
  let statusTimer = null;
  async function refreshStatus() {
    clearTimeout(statusTimer);
    try {
      S.status = await call(`status?backend=${encodeURIComponent(S.backend)}${S.host ? `&host=${encodeURIComponent(S.host)}` : ''}`);
      S.host = S.status.host;
      S.backend = S.status.backend;
      S.statusError = null;
      statusTimer = setTimeout(refreshStatus, S.status.starting ? 1500 : 10000); // also keeps the worker counts current
    } catch (err) {
      S.status = null;
      S.statusError = err.message;
    }
    if (app.mode() === 'calc') render();
  }

  const hostInfo = () => (S.status?.hosts || []).find((h) => h.name === S.host) || {};

  function resources() {
    const h = hostInfo();
    const d = h.defaults || { mpi: 1, threads: 1, accelerator: 'cpu', gpus: 0, partition: null, time: 60 };
    const r = { ...d, ...(S.res[S.host] || {}) };
    if (isML() || FORCE_FIELDS.has(S.backend)) r.mpi = 1;
    const ngpu = (h.resources?.gpus || []).length;
    if (r.accelerator === 'gpu' && !h.slurm && !ngpu) r.accelerator = 'cpu';
    if (r.accelerator === 'cpu') r.gpus = 0; else r.gpus = Math.max(1, r.gpus || 1);
    const lim = limits();
    if (lim) { // the account's limits on the multi-user server: the host's defaults are fitted to them
      if (!S.res[S.host]?.threads && r.mpi * r.threads > lim.max_cores) r.threads = Math.max(1, Math.floor(lim.max_cores / r.mpi));
      if (!lim.gpus) { r.accelerator = 'cpu'; r.gpus = 0; }
    }
    return r;
  }
  /** The limits of the signed-in account on the multi-user server, or null. */
  const limits = () => (SESSION.mode === 'multi' && SESSION.user ? SESSION.user.limits : null);
  const isAdmin = () => SESSION.mode !== 'multi' || SESSION.user?.role === 'admin';

  // ------------------------------------------------------------------ the job's structure (the model is never changed)
  let jsCache = { key: null, s: null };
  function jobStructure() {
    const s = app.cur();
    const key = JSON.stringify([s.n, s.positions.length && s.positions[0], s.cell, s.pbc, S.bc]) + (s._uid || (s._uid = Math.random()));
    if (jsCache.key === key) return jsCache.s;
    let t;
    if (!s.n) t = s;
    else if (!s.cell) t = boxed(s, S.bc.vacuum);
    else {
      t = s.clone();
      const want = S.bc.pbc || s.pbc;
      for (let k = 0; k < 3; k++) {
        if (want[k]) { t.pbc[k] = true; continue; }
        const vac = vacuumAlong(t, k);
        if (!s.pbc[k] && !S.bc.setVacuum && vac != null && vac >= 4) t.pbc[k] = false; // keep the structure's own vacuum
        else t = withVacuum(t, k, S.bc.vacuum);
      }
      t.invalidate();
    }
    t.name = s.name;
    jsCache = { key, s: t };
    return t;
  }

  const speciesOf = (s) => [...new Set(s.elements)];
  const compatible = (net, species) => !net.error && species.every((e) => net.species.includes(e));

  function chooseNetwork(s) {
    const nets = S.status?.info?.networks || [];
    const sp = speciesOf(s);
    const ok = nets.filter((n) => compatible(n, sp));
    if (S.network && ok.some((n) => n.name === S.network)) return S.network;
    ok.sort((a, b) => (a.species.length - b.species.length) || (PREFERRED.indexOf(a.name) - PREFERRED.indexOf(b.name)));
    return ok[0]?.name || null;
  }

  const nscfMesh = (s) => kptOf(s).map((n, i) => (s.cell && s.pbc[i] ? Math.min(48, n * S.nscfFactor) : 1));
  const kptOf = (s) => {
    const k = S.kMode === 'auto' || !S.kpt ? autoKpt(s, S.dk) : S.kpt;
    return k.map((n, i) => (s.cell && s.pbc[i] ? n : 1));
  };

  // ---- pseudopotential libraries
  function libraries() {
    const fmt = LIB_FORMAT[S.backend];
    return Object.entries(S.status?.info?.libraries || {}).filter(([, l]) => (l.formats || []).includes(fmt));
  }
  const missingIn = (lib, s) => speciesOf(s).filter((e) => !(lib.elements || []).includes(e));
  function chosenLibrary(s) {
    const libs = libraries();
    const want = S.code[S.backend]?.library;
    if (want === '') return '';
    const ok = (id) => libs.some(([k, l]) => k === id && !missingIn(l, s).length);
    if (want && ok(want)) return want;
    return LIB_ORDER.find(ok) || (libs.find(([, l]) => !missingIn(l, s).length) || [''])[0];
  }
  function autoCutoffs(id, s) {
    const lib = (S.status?.info?.libraries || {})[id];
    if (!lib) return null;
    const rows = speciesOf(s).map((e) => (lib.cutoffs || {})[e] || []);
    if (!rows.length || rows.some((r) => !r[0])) return null;
    const ecut = Math.max(...rows.map((r) => r[0]));
    const dual = rows.some((r) => r[2] === 'US' || r[2] === 'PAW') ? 8 : 4;
    return { ecut, ecutrho: Math.max(...rows.map((r) => r[1] || 0), dual * ecut) };
  }

  function problems(s) {
    const out = [];
    if (!s.n) out.push('The structure is empty: build one first.');
    if (BAND_TASKS.has(S.task)) {
      if (!BAND_CODES.has(S.backend)) out.push(`${TASKS[S.task]} is not available for this code yet: use mlbasis, Quantum ESPRESSO or PySCF.`);
      else if (!s.cell || !s.pbc.some(Boolean)) out.push(`${TASKS[S.task]} needs a cell with at least one periodic axis.`);
      if (S.task === 'bands' && S.pathMode === 'custom' && !PATH_RE.test(S.path.trim())) out.push('Write the path as special points, e.g. GXWKGLUWLK,UX (G = Γ, "," for a jump).');
    }
    if (S.task === 'orbitals' && !ORB_CODES.has(S.backend)) out.push('Orbitals on a grid are available for PySCF and Quantum ESPRESSO.');
    if (S.task === 'md') {
      const m = S.md, ff = FORCE_FIELDS.has(S.backend);
      if (m.ensemble === 'nvt-nh' && S.backend !== 'lammps') out.push('Nosé–Hoover runs in LAMMPS: use Langevin or Bussi with this code.');
      if (m.ensemble === 'npt' && !ff) out.push('NPT needs the stress: use LAMMPS or a machine-learned potential.');
      if (m.ensemble === 'npt' && (!s.cell || !s.pbc.every(Boolean))) out.push('NPT needs a cell periodic along a, b and c.');
      if (!ff && m.steps > 5000) out.push('Ab initio MD: at most 5000 steps (each is a full SCF).');
      const frames = Math.floor(m.steps / m.interval) + 2;
      if (frames > 5000) out.push(`At most 5000 frames: save every ${Math.ceil(m.steps / 4998)} steps or more.`);
      else if (frames * s.n > 2e6) out.push('Too many positions to send back: save frames less often.');
    }
    if (!isML()) {
      if (!s.cell && S.backend !== 'pyscf' && !FORCE_FIELDS.has(S.backend)) out.push('This code needs a cell.');
      if (S.backend === 'pyscf' && s.cell) {
        const dim = s.pbc.filter(Boolean).length;
        if (s.pbc.slice(0, dim).some((p) => !p)) out.push('PySCF needs the periodic axes first: a (1D), a and b (2D), or all three.');
      }
      return out;
    }
    const nets = S.status?.info?.networks || [];
    for (let k = 0; k < 3 && s.cell; k++) {
      if (s.pbc[k]) continue;
      const vac = vacuumAlong(s, k);
      if (vac != null && vac < 6) out.push(`Only ${vac.toFixed(1)} Å of vacuum along ${AXES[k]}: use at least 8–10 Å.`);
    }
    const known = [...new Set(nets.flatMap((n) => n.species || []))];
    const unknown = speciesOf(s).filter((e) => !known.includes(e));
    if (nets.length && unknown.length) out.push(`No network knows ${unknown.join(', ')}. The networks cover ${known.join(', ')}.`);
    else if (nets.length && s.n && !chooseNetwork(s)) out.push(`No single network covers ${speciesOf(s).join(' + ')}.`);
    return out;
  }

  // ------------------------------------------------------------------ jobs
  async function run() {
    const s = jobStructure();
    const model = app.cur();
    const r = resources();
    const common = {
      host: S.host, backend: S.backend, task: { relax: 'relax', md: 'md', nscf: 'nscf', bands: 'bands' }[S.task] || 'scf', forces: ['forces', 'relax', 'md'].includes(S.task),
      lat: s.cell, pbc: s.cell ? s.pbc : [false, false, false], pos: s.positions, species: s.elements, kpt: FORCE_FIELDS.has(S.backend) ? [1, 1, 1] : kptOf(s),
      thr: S.thr, fmax: S.fmax, steps: S.steps,
      ...(S.task === 'nscf' ? { kpt_nscf: nscfMesh(s) } : {}),
      ...(S.task === 'bands' ? { path_density: S.pathDensity, ...(S.pathMode === 'custom' ? { path: S.path.trim() } : {}) } : {}),
      ...(S.task === 'orbitals' ? { orbitals: { levels: S.orbLevels, spacing: S.orbSpacing } } : {}),
      ...(S.task === 'md' ? { md: { ...S.md, seed: Math.floor(Math.random() * 2 ** 31) } } : {}),
      resources: { mpi: r.mpi, threads: r.threads, accelerator: r.accelerator, gpus: r.gpus, ...(hostInfo().slurm ? { partition: r.partition || undefined, time: r.time } : {}) },
    };
    let body, what;
    if (isML()) {
      const net = S.status.info.networks.find((n) => n.name === S.network);
      body = { ...common, network: S.network, basis: S.basis, available_bases: net?.bases || [], method: S.method, ecut: S.ecut };
      what = `${S.network} (${S.basis}) · ${S.method === 'realspace' ? 'real space' : 'plane waves'}`;
    } else {
      const settings = Object.fromEntries(Object.entries(S.code[S.backend]).filter(([k, x]) => k !== 'library' && x !== '' && x != null && !Number.isNaN(x)));
      if ((CODE_FIELDS[S.backend] || []).some((f) => f[2] === 'library')) { const lib = chosenLibrary(s); if (lib) settings.library = lib; }
      body = { ...common, settings };
      what = `${S.backend} ${Object.entries(settings).map(([k, x]) => `${k}=${x}`).join(' ')}`;
    }
    if (!common.resources.partition) delete common.resources.partition;
    try {
      const { id } = await call('jobs', body);
      const job = {
        id, status: 'queued', task: body.task, forces: body.forces, orbitals: !!body.orbitals, backend: S.backend, host: S.host, what, formula: model.formula(),
        name: model.name, structure: store.structureToPlain(s), body: { ...body, pos: undefined, species: undefined, lat: undefined },
        resources: body.resources, created: Date.now(), since: 0, log: [`Job ${id} on ${S.host}: ${TASKS[S.task]} · ${what} · k ${body.kpt.join('×')}`],
        stage: 'Queued', frames: [], result: null, error: null, forceScale: null,
      };
      S.jobs.set(id, job);
      S.selected = id;
      render();
      poll();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  }

  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      while ([...S.jobs.values()].some((j) => j.status === 'queued' || j.status === 'running')) {
        for (const job of [...S.jobs.values()].filter((j) => j.status === 'queued' || j.status === 'running')) {
          let data;
          try { data = await call(`jobs/${job.id}?since=${job.since}`); }
          catch (err) { job.status = 'error'; job.error = err.message; continue; }
          job.since = data.next;
          for (const ev of data.events) {
            if (ev.type === 'log') job.log.push(ev.text);
            else if (ev.type === 'progress') { job.stage = ev.text; job.log.push(`▸ ${ev.text}`); }
            else if (ev.type === 'frame') job.frames.push({ step: ev.step, pos: ev.pos, energy: ev.energy, fmax: ev.fmax, forces: ev.forces, info: ev.info, cell: ev.cell });
          }
          if (data.status === 'queued') job.stage = `Waiting for a free slot on ${job.host} (position ${data.queue_position ?? '?'})`;
          if (data.status === 'running' && job.status === 'queued') job.started = Date.now();
          job.status = data.status;
          if (data.status === 'done') await finish(job, data.result);
          else if (data.status === 'error' || data.status === 'cancelled') { job.error = data.status === 'cancelled' ? 'Cancelled.' : data.error; job.finished = Date.now(); }
        }
        if (app.mode() === 'calc') { render(); previewSelected(); }
        await new Promise((r) => setTimeout(r, 800));
      }
    } finally {
      polling = false;
      if (app.mode() === 'calc') { render(); previewSelected(); }
    }
  }

  async function finish(job, result) {
    job.result = result;
    job.finished = Date.now();
    job.stage = '';
    const rec = {
      id: job.id, created: job.created, finished: job.finished, host: job.host, backend: job.backend, task: job.task, forces: job.forces, orbitals: job.orbitals,
      formula: job.formula, name: job.name, structure: job.structure, request: job.body, resources: result.resources || job.resources,
      result, frames: job.frames, log: job.log.slice(-4000), what: job.what,
    };
    try { await store.save(rec); await store.prune(); job.saved = true; } catch (err) { app.toast(`Result not saved: ${err.message}`, 'error'); }
    const edges = result.bands || result.nscf;
    app.toast(job.task === 'md'
      ? `MD done: ${result.md.steps} steps (${result.md.time_ps.toFixed(result.md.time_ps < 10 ? 2 : 0)} ps), ⟨T⟩ = ${result.md.T_mean.toFixed(0)} K${result.md.P_mean != null ? `, ⟨P⟩ = ${result.md.P_mean.toFixed(2)} GPa` : ''} — see Analyse`
      : job.task === 'relax'
      ? `${result.relaxed ? 'Relaxed' : 'Stopped'} after ${result.steps} steps: fmax ${result.fmax.toFixed(3)} eV/Å`
      : edges ? `${job.task === 'bands' ? `Band structure (${edges.labels.length} special points)` : `NSCF on ${edges.kpt.join('×')}`}: ${edges.metal ? 'metallic' : edges.valence_only ? `valence bands only, VBM ${edges.vbm.toFixed(3)} eV` : `gap ${edges.gap.toFixed(3)} eV${job.task === 'bands' ? (edges.direct ? ', direct' : ', indirect') : ''}`}`
        : result.orbitals ? `Orbitals ready: HOMO ${result.homo?.toFixed(2)} eV, LUMO ${result.lumo?.toFixed(2)} eV — see Analyse › Orbitals`
        : `E = ${result.energy.toFixed(4)} eV (${fmtTime(result.seconds)})`, 'ok');
  }

  async function cancel(id) {
    try { await call(`jobs/${id}/cancel`, {}); } catch (err) { app.toast(err.message, 'error'); }
  }

  /** In Calcul the viewer shows what will be (or is being) computed: the job's input, or the latest frame of the selected job. */
  function previewSelected() {
    if (app.mode() !== 'calc') return;
    const job = S.jobs.get(S.selected);
    if (job && job.frames.length && job.task === 'md') { // the latest frame of the run, live
      const f = job.frames[job.frames.length - 1];
      app.preview(store.structureFromPlain({ ...job.structure, positions: f.pos, cell: f.cell || job.structure.cell }));
    } else if (job && job.frames.length && job.task === 'relax') {
      const f = job.frames[job.frames.length - 1];
      const s = store.structureFromPlain({ ...job.structure, positions: f.pos });
      s.forces = f.forces;
      if (job.forceScale == null) job.forceScale = 1.6 / Math.max(job.frames[0].fmax, 1e-6);
      s.forceScale = job.forceScale;
      app.preview(s);
    } else if (job && job.result?.forces && job.status === 'done') {
      const s = store.structureFromPlain(job.structure);
      s.forces = job.result.forces;
      app.preview(s);
    } else app.preview(jobStructure());
  }

  async function setParallel(n) {
    try {
      await call(`hosts/${encodeURIComponent(S.host)}`, { parallel: n });
      await refreshStatus();
    } catch (err) { app.toast(err.message, 'error'); }
  }

  // ------------------------------------------------------------------ rendering
  function resourcesCard() {
    const st = S.status;
    const hosts = st?.hosts || [];
    const h = hostInfo();
    const rs = h.resources || {};
    const r = resources();
    const ngpu = (rs.gpus || []).length;
    const gpuOk = (h.gpu_codes || []).includes(S.backend) && (ngpu > 0 || h.slurm);
    let line;
    if (S.statusError) line = esc(S.statusError);
    else if (!st) line = 'Connecting…';
    else if (st.starting) line = '<span class="spinner"></span>Checking the host and its codes…';
    else if (st.problem && !st.available) line = esc(st.problem);
    else line = `${esc(h.where || '')}${h.slurm ? ' · Slurm' : ''} · ${st.running || 0} running, ${st.queue || 0} waiting`;
    const dot = st?.available ? 'ok' : st?.starting ? 'wait' : 'off';
    const cores = r.mpi * r.threads;
    return `<section class="card"><div class="card-head"><h3>Compute resources</h3><button class="btn small" data-s="refresh">Reconnect</button></div>
      ${hosts.length ? `<div class="form-row"><span>Host</span><select id="cl-host">${hosts.map((x) => `<option value="${esc(x.name)}" ${x.name === S.host ? 'selected' : ''}>${esc(x.label)}${x.state === 'error' ? ' — not reachable' : ''}</option>`).join('')}</select></div>` : ''}
      <div class="backend"><i class="sdot ${dot}"></i><span>${line}</span></div>
      ${st?.available || rs.cpus ? `<div class="res-grid">
        <div class="kv"><span>Cores</span><b>${rs.cpus ?? '—'}</b></div><div class="kv"><span>Memory</span><b>${rs.mem_gb != null ? `${rs.mem_gb} GB` : '—'}</b></div>
        <div class="kv"><span>GPUs</span><b>${ngpu}</b></div><div class="kv"><span>Parallel jobs</span><b><input type="number" id="cl-parallel" min="1" max="${Math.min(32, rs.cpus || 32)}" value="${h.parallel || 1}" style="width:54px" title="${isAdmin() ? 'Jobs that may run at the same time on this host, each in its own worker' : 'Set by the administrators'}" ${isAdmin() ? '' : 'disabled'} /></b></div></div>
        ${ngpu ? `<div class="gpu-list">${rs.gpus.map((g, i) => `GPU ${i}: ${esc(g.name)} ${esc(g.memory)}`).join('<br>')}</div>` : ''}
        <div class="res-row">
          <label>MPI processes per job<input type="number" id="cl-mpi" min="1" max="1024" value="${r.mpi}" ${isML() || FORCE_FIELDS.has(S.backend) ? `disabled title="${esc(S.backend)} runs as one process: use threads${S.backend === 'lammps' ? '' : ' or a GPU'}"` : ''} /></label>
          <label>Threads per process<input type="number" id="cl-threads" min="1" max="256" value="${r.threads}" /></label>
          <label>Accelerator<select id="cl-acc"><option value="cpu" ${r.accelerator === 'cpu' ? 'selected' : ''}>CPU</option><option value="gpu" ${r.accelerator === 'gpu' ? 'selected' : ''} ${gpuOk && (!limits() || limits().gpus) ? '' : 'disabled'}>GPU${!gpuOk ? ' (not available for this code here)' : limits() && !limits().gpus ? ' (not for your account)' : ''}</option></select></label>
          <label>GPUs per job<input type="number" id="cl-gpus" min="0" max="${h.slurm ? 16 : ngpu}" value="${r.gpus}" ${r.accelerator === 'gpu' ? '' : 'disabled'} /></label>
          ${h.slurm ? `<label>Slurm partition<select id="cl-part">${(rs.partitions || []).map((p) => `<option ${p === r.partition ? 'selected' : ''}>${esc(p)}</option>`).join('') || '<option value="">default</option>'}</select></label>
            <label>Time limit (min)<input type="number" id="cl-time" min="1" max="10080" value="${r.time}" /></label>` : ''}
        </div>
        <div class="res-total">${cores} core${cores > 1 ? 's' : ''}${r.gpus ? ` + ${r.gpus} GPU${r.gpus > 1 ? 's' : ''}` : ''} per job${rs.cpus && !h.slurm && cores <= rs.cpus ? ` · ${Math.floor(rs.cpus / cores) === 1 ? 'one such job fills' : `${Math.floor(rs.cpus / cores)} such jobs fit on`} the ${rs.cpus} cores` : ''}${rs.cpus && cores > rs.cpus && !h.slurm ? ' · <b style="color:var(--danger)">more than the host has</b>' : ''}${limits() ? ` · your limit: ${limits().max_cores} cores per job, ${limits().max_jobs} jobs at a time${cores > limits().max_cores ? ' · <b style="color:var(--danger)">above your limit</b>' : ''}` : ''}</div>` : ''}
    </section>`;
  }

  function codeCard() {
    const st = S.status;
    if (!st?.backends) return '';
    const info = st.info;
    let line = '';
    if (st.starting && isML()) line = '<span class="spinner"></span>Starting mlbasis on the host (JAX import)…';
    else if (st.problem && !st.available) line = esc(st.problem);
    else if (isML() && info?.code) line = `mlbasis ${esc(info.code.commit || '')}${info.code.modified ? ' (modified)' : ''} · ${esc(info.code.package || '')} · JAX ${esc(info.jax)}`;
    else if (!isML() && st.available) line = `${esc((st.backends.find((b) => b.name === S.backend) || {}).label || S.backend)} ready${info?.config?.command ? ` · <span class="mono">${esc(info.config.command)}</span>` : ''}`;
    return `<section class="card"><div class="card-head"><h3>Code</h3></div>
      <div class="form-row"><span>Code</span><select id="cl-backend">${st.backends.map((b) => `<option value="${esc(b.name)}" ${b.name === S.backend ? 'selected' : ''}>${esc(b.label)}${b.problem && b.problem !== 'not checked yet' ? ' — unavailable' : ''}</option>`).join('')}</select></div>
      ${line ? `<div class="backend"><i class="sdot ${st.available ? 'ok' : st.starting ? 'wait' : 'off'}"></i><span>${line}</span></div>` : ''}
    </section>`;
  }

  function boundaryCard(model, s) {
    if (!s.n) return '';
    const p = s.cell ? cellParams(s.cell) : null;
    const len = p ? [p.a, p.b, p.c] : [0, 0, 0];
    const want = S.bc.pbc || (model.cell ? model.pbc : [false, false, false]);
    const changed = !model.cell || (S.bc.pbc && S.bc.pbc.some((x, k) => x !== model.pbc[k])) || S.bc.setVacuum;
    const rows = [0, 1, 2].map((k) => {
      const vac = vacuumAlong(s, k);
      return `<div class="bc-row"><b class="mono">${AXES[k]}</b><span class="mono muted">${len[k].toFixed(2)} Å</span>
        <div class="seg mini" data-axis="${k}"><button data-pbc="1" class="${want[k] ? 'active' : ''}" ${model.cell ? '' : 'disabled'}>Periodic</button><button data-pbc="0" class="${want[k] ? '' : 'active'}">Open</button></div>
        <span class="mono small ${!want[k] && vac != null && vac < 8 ? 'warn-text' : 'muted'}">${want[k] ? '' : vac != null ? `<span title="vacuum along ${AXES[k]}">↔ ${vac.toFixed(1)} Å</span>` : ''}</span><span></span></div>`;
    }).join('');
    const kind = s.pbc.every(Boolean) ? 'bulk (3D)' : s.pbc.filter(Boolean).length === 2 ? 'slab (2D)' : s.pbc.filter(Boolean).length === 1 ? 'wire (1D)' : 'molecule (0D)';
    return `<section class="card"><div class="card-head"><h3>Boundary conditions</h3><span class="hint">${kind} · for this calculation only</span></div>
      <div class="bc-grid">${rows}</div>
      <div class="form-row"><span>Vacuum on open axes (Å)</span><input type="number" id="cl-vac" value="${S.bc.vacuum}" min="4" step="1" /></div>
      ${model.cell && model.pbc.some((x) => !x) ? `<div class="checks"><label><input type="checkbox" id="cl-setvac" ${S.bc.setVacuum ? 'checked' : ''}/> Replace the structure's own vacuum</label></div>` : ''}
      <div class="muted small">${!model.cell ? 'The structure has no cell: the calculation puts it in a box with this vacuum. ' : ''}Open axes: ${esc(BOUNDARY_NOTES[S.backend] || BOUNDARY_NOTES.mlbasis)}.${changed ? ' The viewer shows the cell that will be computed; your structure is unchanged.' : ''}</div>
      ${S.bc.pbc ? '<div class="btn-row"><button class="btn small" data-s="bc-reset">Use the structure\'s periodicity</button></div>' : ''}
    </section>`;
  }

  function kpointCard(s) {
    if (!s.cell) return '';
    const kpt = kptOf(s);
    const nk = kpt.reduce((a, b) => a * b, 1);
    return `<section class="card"><div class="card-head"><h3>k-points</h3><span class="hint">Γ-centred · ${nk} point${nk > 1 ? 's' : ''}</span></div>
      <div class="seg"><button data-kmode="auto" class="${S.kMode === 'auto' ? 'active' : ''}">From spacing</button><button data-kmode="manual" class="${S.kMode === 'manual' ? 'active' : ''}">Manual</button></div>
      ${S.kMode === 'auto' ? `<div class="form-row"><span>Spacing Δk (Å⁻¹)</span><select id="cl-dk">${[1.0, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2].map((d) => `<option value="${d}" ${d === S.dk ? 'selected' : ''}>${d.toFixed(1)}</option>`).join('')}</select></div>` : ''}
      <div class="form-row"><span>Mesh</span><div class="triple" id="cl-kpt">${kpt.map((n, i) => `<label>${AXES[i]}<input type="number" min="1" max="24" value="${n}" ${S.kMode === 'auto' || !s.pbc[i] ? 'disabled' : ''} /></label>`).join('')}</div></div>
    </section>`;
  }

  function libraryField(s, label) {
    const libs = libraries();
    const chosen = chosenLibrary(s);
    const custom = S.backend === 'lammps' ? 'Lennard-Jones (ε, σ below)' : S.status?.info?.config?.pseudo_dir;
    const fams = {};
    for (const [id, l] of libs) (fams[l.family] = fams[l.family] || []).push([id, l]);
    const opt = ([id, l]) => {
      const miss = missingIn(l, s);
      return `<option value="${esc(id)}" ${id === chosen ? 'selected' : ''} ${miss.length ? 'disabled' : ''}>${esc(l.name)} · ${esc(l.functional)}${miss.length ? ` — no ${esc(miss.slice(0, 4).join(', '))}${miss.length > 4 ? '…' : ''}` : ''}</option>`;
    };
    const lib = (S.status?.info?.libraries || {})[chosen];
    const auto = chosen ? autoCutoffs(chosen, s) : null;
    return `<label class="form-row"><span>${esc(label)}</span><select data-code="library">
        ${Object.entries(fams).map(([fam, list]) => `<optgroup label="${esc(fam)}">${list.map(opt).join('')}</optgroup>`).join('')}
        ${custom ? `<option value="" ${chosen === '' ? 'selected' : ''}>${S.backend === 'lammps' ? '' : 'Custom: '}${esc(custom)}</option>` : ''}</select></label>
      ${lib ? `<div class="muted small net-purpose">${esc(lib.kind)} · ${esc(lib.license || '')}${S.backend === 'lammps' ? ` · ${esc((lib.elements || []).join(', '))}` : auto ? ` · auto cutoffs ${auto.ecut.toFixed(0)} / ${auto.ecutrho.toFixed(0)} Ry` : ' · no recommended cutoffs: set ecutwfc'}</div>` : ''}`;
  }

  function mdForm(s) {
    const m = S.md, ff = FORCE_FIELDS.has(S.backend);
    const ok = (e) => (e !== 'nvt-nh' || S.backend === 'lammps') && (e !== 'npt' || (ff && s.cell && s.pbc.every(Boolean)));
    if (!ok(m.ensemble)) m.ensemble = 'nvt-langevin';
    const num = (id, key, lab, attrs) => `<label class="form-row"><span>${lab}</span><input type="number" id="${id}" data-md="${key}" value="${m[key]}" ${attrs} /></label>`;
    const ps = (m.steps * m.timestep) / 1000;
    return `<label class="form-row"><span>Ensemble</span><select id="cl-md-ens">${Object.entries(ENSEMBLES).map(([k, l]) => `<option value="${k}" ${k === m.ensemble ? 'selected' : ''} ${ok(k) ? '' : 'disabled'}>${l}</option>`).join('')}</select></label>
      ${num('cl-md-T', 'temperature', 'Temperature (K)', 'min="0" max="10000" step="10"')}
      ${num('cl-md-dt', 'timestep', 'Time step (fs)', 'min="0.05" max="10" step="0.25"')}
      ${num('cl-md-n', 'steps', 'Steps', `min="1" max="${ff ? 2000000 : 5000}" step="100"`)}
      ${num('cl-md-every', 'interval', 'Frame every (steps)', 'min="1" step="1"')}
      ${m.ensemble !== 'nve' ? num('cl-md-taut', 'tau_t', 'Thermostat time (fs)', 'min="1" step="10"') : ''}
      ${m.ensemble === 'npt' ? num('cl-md-P', 'pressure', 'Pressure (GPa)', 'step="0.1"') + num('cl-md-taup', 'tau_p', 'Barostat time (fs)', 'min="10" step="100"') : ''}
      <div class="muted small net-purpose">${ps < 1 ? `${(ps * 1000).toFixed(0)} fs` : `${ps.toFixed(ps < 10 ? 2 : 0)} ps`} of ${ENSEMBLES[m.ensemble]}, ${Math.floor(m.steps / m.interval) + 1} frames${ff ? '' : '; every step is a full SCF with forces'}${S.backend === 'lammps' ? '; LAMMPS integrates' : '; integrated by MaterialBuilder (solver/md.py)'}. Velocities start from a Maxwell–Boltzmann distribution at the temperature. Hydrogen needs ≤ 0.5–1 fs.</div>`;
  }

  function settingsCard(s) {
    const st = S.status;
    if (!st?.available) return '';
    const probs = problems(s);
    let inner = '';
    if (isML()) {
      const nets = (st.info?.networks || []).filter((n) => !n.error);
      if (!nets.length) return '';
      S.network = chooseNetwork(s);
      const net = nets.find((n) => n.name === S.network);
      if (net && !net.bases.includes(S.basis)) S.basis = net.bases[0];
      const sp = speciesOf(s);
      inner = `<div class="seg" id="cl-method"><button data-method="pw" class="${S.method === 'pw' ? 'active' : ''}">Plane waves</button><button data-method="realspace" class="${S.method === 'realspace' ? 'active' : ''}">Real space</button></div>
        <label class="form-row"><span>Network</span><select id="cl-net">${nets.map((n) => `<option value="${n.name}" ${n.name === S.network ? 'selected' : ''} ${compatible(n, sp) ? '' : 'disabled'}>${esc(n.name)} (${n.species.join(', ')})</option>`).join('')}</select></label>
        ${net?.purpose ? `<div class="muted small net-purpose">${esc(net.purpose)}</div>` : ''}
        <label class="form-row"><span>Basis</span><select id="cl-basis">${(net?.bases || ['bond']).map((b) => `<option value="${b}" ${b === S.basis ? 'selected' : ''}>${b === 'bond' ? 'bond functions' : 's and p on every atom'}</option>`).join('')}</select></label>
        <label class="form-row"><span>Cutoff (Ry)</span><input type="number" id="cl-ecut" value="${S.ecut}" min="20" step="10" /></label>`;
    } else {
      const fields = CODE_FIELDS[S.backend] || [];
      const vals = S.code[S.backend] || {};
      const molecule = !s.cell || s.pbc.every((p) => !p);
      const lib = fields.some((f) => f[2] === 'library') ? chosenLibrary(s) : null;
      const auto = lib ? autoCutoffs(lib, s) : null;
      if (lib != null && lib !== '' && !auto && !vals.ecut && !FORCE_FIELDS.has(S.backend)) probs.push('This library publishes no cutoffs: set ecutwfc.');
      const shown = fields.filter(([key]) => !(S.backend === 'lammps' && lib && /^(lj_|cutoff)/.test(key)));
      inner = shown.map(([key, lab, kind, , opts]) => kind === 'library' ? libraryField(s, lab) : `<label class="form-row"><span>${esc(lab)}</span>${kind === 'select'
        ? `<select data-code="${key}">${opts.map((o) => `<option value="${esc(o)}" ${String(vals[key]) === o ? 'selected' : ''}>${o === '' ? `default (${S.backend === 'pyscf' ? (molecule ? 'def2-svp' : 'gth-dzvp') : ''})` : esc(o)}</option>`).join('')}</select>`
        : `<input type="number" data-code="${key}" value="${esc(vals[key] ?? '')}" step="any" placeholder="${key === 'ecut' && auto ? `auto (${auto.ecut.toFixed(0)})` : key === 'ecutrho' && auto ? `auto (${auto.ecutrho.toFixed(0)})` : key.startsWith('ecut') ? 'auto' : ''}" />`}</label>`).join('');
      if (MODEL_NOTES[vals.model] && FORCE_FIELDS.has(S.backend)) inner += `<div class="muted small net-purpose">${esc(MODEL_NOTES[vals.model])}. Weights are downloaded on the host the first time.</div>`;
      if (S.backend === 'lammps' && !lib) inner += '<div class="muted small net-purpose">One Lennard-Jones pair for all elements (default: argon). Potentials for Si, SiC, GaN, BNC, Cu, Ni, Ag, Au, Pd, Pt, Al, AlCu, Fe, CuZr and hydrocarbons come from tools/potentials/fetch.py.</div>';
    }
    return `<section class="card"><div class="card-head"><h3>Calculation</h3><span class="hint">${FORCE_FIELDS.has(S.backend) ? esc(S.backend === 'lammps' ? 'LAMMPS' : `${S.backend} ${(S.code[S.backend] || {}).model || ''}`) : 'PBE'} · ${s.n} atoms</span></div>
      <div class="seg wrap" id="cl-task">${Object.entries(TASKS).map(([k, l]) => {
        const off = BAND_TASKS.has(k) && (!BAND_CODES.has(S.backend) || !s.cell || !s.pbc.some(Boolean));
        const offOrb = k === 'orbitals' && !ORB_CODES.has(S.backend);
        return `<button data-task="${k}" class="${S.task === k ? 'active' : ''}" ${off ? `disabled title="${!BAND_CODES.has(S.backend) ? 'Not available for this code yet: mlbasis, Quantum ESPRESSO and PySCF have it' : 'Needs a cell with a periodic axis'}"` : offOrb ? 'disabled title="Not available for this code yet: Quantum ESPRESSO and PySCF have it"' : ''}>${l}</button>`;
      }).join('')}</div>
      ${inner}
      ${FORCE_FIELDS.has(S.backend) ? '' : `<label class="form-row"><span>SCF threshold</span><select id="cl-thr">${(isML() ? [1e-6, 1e-7, 1e-8, 1e-9] : [1e-5, 1e-6, 1e-7, 1e-8]).map((t) => `<option value="${t}" ${t === S.thr ? 'selected' : ''}>${t.toExponential(0)}</option>`).join('')}</select></label>`}
      ${S.task === 'nscf' ? `<label class="form-row"><span>NSCF mesh</span><select id="cl-nscf">${[2, 3, 4, 6].map((f) => `<option value="${f}" ${f === S.nscfFactor ? 'selected' : ''}>${f} × the SCF mesh</option>`).join('')}</select></label>
        <div class="muted small net-purpose">SCF on ${kptOf(s).join('×')}, then the eigenvalues on ${nscfMesh(s).join('×')} (${nscfMesh(s).reduce((a, b) => a * b, 1)} k-points) for the density of states.</div>` : ''}
      ${S.task === 'bands' ? `<div class="form-row"><span>k-path</span><div class="seg mini" id="cl-pathmode"><button data-pathmode="auto" class="${S.pathMode === 'auto' ? 'active' : ''}">From the lattice</button><button data-pathmode="custom" class="${S.pathMode === 'custom' ? 'active' : ''}">Custom</button></div></div>
        ${S.pathMode === 'custom' ? `<label class="form-row"><span>Path (ASE notation)</span><input id="cl-path" value="${esc(S.path)}" placeholder="GXWKGLUWLK,UX" spellcheck="false" maxlength="64" /></label>` : ''}
        <label class="form-row"><span>Points along the path</span><select id="cl-pdens">${[[10, 'coarse'], [20, 'normal'], [40, 'fine']].map(([d, l]) => `<option value="${d}" ${d === S.pathDensity ? 'selected' : ''}>${l} (${d} per Å⁻¹)</option>`).join('')}</select></label>
        <div class="muted small net-purpose">SCF on ${kptOf(s).join('×')}, then the bands along ${S.pathMode === 'custom' ? 'your path' : 'the high-symmetry path of the Bravais lattice (Setyawan–Curtarolo; 2D and 1D lattices along the periodic axes), chosen on the host'}. Letters: G = Γ; "," starts a new segment.</div>` : ''}
      ${S.task === 'orbitals' ? `<label class="form-row"><span>Orbitals</span><select id="cl-orbn">${[[0, 'HOMO and LUMO'], [1, 'HOMO−1 … LUMO+1'], [2, 'HOMO−2 … LUMO+2'], [3, 'HOMO−3 … LUMO+3']].map(([v, l]) => `<option value="${v}" ${v === S.orbLevels ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="form-row"><span>Grid</span><select id="cl-orbh">${[[0.3, 'coarse (0.3 Å)'], [0.2, 'normal (0.2 Å)'], [0.12, 'fine (0.12 Å)']].map(([v, l]) => `<option value="${v}" ${v === S.orbSpacing ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="muted small net-purpose">An SCF, then the orbitals on a grid ${s.cell && s.pbc.some(Boolean) ? 'over the cell (Bloch states at the k-points of the HOMO and the LUMO)' : 'around the molecule, 4 Å beyond the atoms'}${S.backend === 'qe' ? ', from pp.x on the host' : ''}. Analyse draws them as surfaces in the viewer.</div>` : ''}
      ${S.task === 'md' ? mdForm(s) : ''}
      ${S.task === 'relax' ? `<label class="form-row"><span>Stop at fmax (eV/Å)</span><input type="number" id="cl-fmax" value="${S.fmax}" min="0.001" step="0.01" /></label>
        <label class="form-row"><span>Max. steps</span><input type="number" id="cl-steps" value="${S.steps}" min="1" max="500" /></label>` : ''}
      ${probs.length ? `<div class="sv-problems">${probs.map(esc).join('<br>')}</div>` : ''}
      <div class="btn-row"><button class="btn primary" data-s="run" ${probs.length ? 'disabled' : ''}>Run ${S.task === 'nscf' ? 'NSCF' : S.task === 'orbitals' ? 'SCF + orbitals' : S.task === 'md' ? 'MD' : TASKS[S.task].toLowerCase()}</button>
        <span class="muted small" style="align-self:center">${s.cell ? `V = ${cellParams(s.cell).volume.toFixed(1)} Å³` : ''}${FORCE_FIELDS.has(S.backend) ? '' : `${s.cell ? ' · ' : ''}k ${kptOf(s).join('×')}`}</span></div>
    </section>`;
  }

  function jobsCard() {
    const jobs = [...S.jobs.values()].sort((a, b) => b.created - a.created);
    const others = S.serverJobs.filter((j) => !S.jobs.has(j.id) && (j.status === 'running' || j.status === 'queued'));
    if (!jobs.length && !others.length) return '';
    const dot = (st) => ({ running: 'run', queued: 'queued', done: 'done', error: 'err', cancelled: 'err' }[st] || 'queued');
    const row = (j) => {
      const t = j.status === 'done' ? (j.result ? `${j.result.energy.toFixed(3)} eV` : 'done') : j.status === 'running' ? fmtTime((Date.now() - (j.started || j.created)) / 1000) : j.status;
      return `<div class="jobrow ${j.id === S.selected ? 'sel' : ''}" data-job="${esc(j.id)}"><i class="sdot ${dot(j.status)}"></i>
        <span class="jt">${esc(taskLabel(j.task, j.forces, j.orbitals))} · ${esc(j.formula || '')} · ${esc(j.backend)} @ ${esc(j.host)}</span>
        <span class="jm">${esc(t)}</span>
        <span>${j.status === 'running' || j.status === 'queued' ? `<button class="chip-btn" data-cancel="${esc(j.id)}">Cancel</button>` : j.saved ? `<button class="chip-btn" data-analyse="${esc(j.id)}">Analyse</button>` : ''}</span></div>`;
    };
    return `<section class="card"><div class="card-head"><h3>Jobs</h3><span class="hint">${jobs.filter((j) => j.status === 'running').length} running</span></div>
      <div class="jobs">${jobs.map(row).join('')}${others.map((j) => `<div class="jobrow"><i class="sdot ${dot(j.status)}"></i><span class="jt">${esc(j.task)} · ${esc(j.backend)} @ ${esc(j.host)} (${j.owner ? `workflow ${esc(j.owner)}` : 'another page'})</span><span class="jm">${esc(j.status)}</span><span><button class="chip-btn" data-cancel="${esc(j.id)}">Cancel</button></span></div>`).join('')}</div>
    </section>`;
  }

  function progressCard() {
    const job = S.jobs.get(S.selected);
    if (!job) return '';
    const end = job.finished || Date.now();
    const secs = Math.round((end - (job.started || job.created)) / 1000);
    const live = job.status === 'running' || job.status === 'queued';
    return `<section class="card"><div class="card-head"><h3>Progress · ${esc(job.id)}</h3><span class="hint" id="cl-elapsed">${fmtTime(secs)}</span></div>
      ${live ? `<div class="sv-stage"><span class="spinner"></span>${esc(job.stage || 'Running…')}</div>` : ''}
      ${job.error ? `<div class="sv-problems">${esc(job.error)}</div>` : ''}
      ${job.result ? `<div class="muted small" style="margin-bottom:6px">E = <b class="mono">${job.result.energy.toFixed(5)} eV</b>${job.result.fmax != null ? ` · fmax ${job.result.fmax.toFixed(4)} eV/Å` : ''}${job.result.gap != null ? ` · gap ${job.result.gap.toFixed(3)} eV` : ''} — <a href="#" data-analyse="${esc(job.id)}">open in Analyse</a></div>` : ''}
      <pre class="solver-log" id="cl-log">${esc(job.log.slice(-300).join('\n'))}</pre></section>`;
  }

  function render() {
    if (app.mode() !== 'calc') return;
    const model = app.cur();
    const s = jobStructure();
    const keep = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
    const scroll = root.scrollTop;
    root.innerHTML = `<div class="viz-root">${resourcesCard()}${codeCard()}${boundaryCard(model, s)}${FORCE_FIELDS.has(S.backend) ? '' : kpointCard(s)}${settingsCard(s)}${jobsCard()}${progressCard()}</div>`;
    root.scrollTop = scroll;
    if (keep) $(`#${keep}`, root)?.focus();
    const log = $('#cl-log', root);
    if (log) log.scrollTop = log.scrollHeight;
  }

  // ------------------------------------------------------------------ events
  const setRes = (patch) => { S.res[S.host] = { ...resources(), ...patch }; remember(); };
  root.addEventListener('click', (e) => {
    const model = app.cur();
    const t = e.target.closest('[data-task]');
    if (t) { S.task = t.dataset.task; remember(); render(); return; }
    const pm = e.target.closest('[data-pathmode]');
    if (pm) { S.pathMode = pm.dataset.pathmode; remember(); render(); return; }
    const m = e.target.closest('[data-method]');
    if (m) { S.method = m.dataset.method; remember(); render(); return; }
    const km = e.target.closest('[data-kmode]');
    if (km) { if (km.dataset.kmode === 'manual') S.kpt = kptOf(jobStructure()); S.kMode = km.dataset.kmode; render(); return; }
    const pb = e.target.closest('[data-pbc]');
    if (pb) {
      const k = +pb.closest('[data-axis]').dataset.axis;
      const cur = S.bc.pbc ? [...S.bc.pbc] : [...model.pbc];
      cur[k] = pb.dataset.pbc === '1';
      S.bc.pbc = cur.every((x, i) => x === model.pbc[i]) ? null : cur;
      render(); previewSelected();
      return;
    }
    const an = e.target.closest('[data-analyse]');
    if (an) { e.preventDefault(); app.openAnalyse(an.dataset.analyse); return; }
    const cn = e.target.closest('[data-cancel]');
    if (cn) { cancel(cn.dataset.cancel); return; }
    const jr = e.target.closest('[data-job]');
    if (jr) { S.selected = jr.dataset.job; render(); previewSelected(); return; }
    const b = e.target.closest('[data-s]');
    if (!b) return;
    if (b.dataset.s === 'run') run();
    if (b.dataset.s === 'refresh') { S.status = null; render(); refreshStatus(); }
    if (b.dataset.s === 'bc-reset') { S.bc.pbc = null; S.bc.setVacuum = false; render(); previewSelected(); }
  });

  root.addEventListener('change', (e) => {
    const id = e.target.id, val = e.target.value;
    if (id === 'cl-host') { S.host = val; S.status = null; remember(); render(); refreshStatus(); return; }
    if (id === 'cl-backend') { S.backend = val; S.thr = isML() ? 1e-8 : 1e-6; remember(); refreshStatus(); }
    if (id === 'cl-parallel') { setParallel(Math.max(1, parseInt(val, 10) || 1)); return; }
    if (id === 'cl-mpi') setRes({ mpi: Math.max(1, parseInt(val, 10) || 1) });
    if (id === 'cl-threads') setRes({ threads: Math.max(1, parseInt(val, 10) || 1) });
    if (id === 'cl-acc') setRes({ accelerator: val, gpus: val === 'gpu' ? Math.max(1, resources().gpus) : 0 });
    if (id === 'cl-gpus') setRes({ gpus: Math.max(0, parseInt(val, 10) || 0) });
    if (id === 'cl-part') setRes({ partition: val || null });
    if (id === 'cl-time') setRes({ time: Math.max(1, parseInt(val, 10) || 60) });
    if (e.target.dataset.code) {
      const key = e.target.dataset.code;
      S.code[S.backend][key] = e.target.type === 'number' ? (val.trim() === '' ? '' : parseFloat(val)) : val;
      remember();
    }
    if (id === 'cl-net') { S.network = val; S.basis = 'bond'; }
    if (id === 'cl-basis') S.basis = val;
    if (id === 'cl-ecut') S.ecut = parseFloat(val) || 100;
    if (id === 'cl-thr') S.thr = parseFloat(val);
    if (id === 'cl-fmax') S.fmax = parseFloat(val) || 0.05;
    if (id === 'cl-steps') S.steps = parseInt(val, 10) || 30;
    if (id === 'cl-nscf') { S.nscfFactor = parseInt(val, 10) || 2; remember(); }
    if (id === 'cl-path') { S.path = val.trim().slice(0, 64); remember(); }
    if (id === 'cl-pdens') { S.pathDensity = parseFloat(val) || 20; remember(); }
    if (id === 'cl-orbn') { S.orbLevels = parseInt(val, 10) || 0; remember(); }
    if (id === 'cl-md-ens') { S.md.ensemble = val; remember(); render(); return; }
    if (e.target.dataset.md) {
      const k = e.target.dataset.md, x = parseFloat(val);
      if (Number.isFinite(x)) S.md[k] = ['steps', 'interval'].includes(k) ? Math.max(1, Math.round(x)) : x;
      remember(); render(); return;
    }
    if (id === 'cl-orbh') { S.orbSpacing = parseFloat(val) || 0.2; remember(); }
    if (id === 'cl-vac') { S.bc.vacuum = Math.max(2, parseFloat(val) || 12); remember(); previewSelected(); }
    if (id === 'cl-setvac') { S.bc.setVacuum = e.target.checked; previewSelected(); }
    if (id === 'cl-dk') { S.dk = parseFloat(val); remember(); }
    if (e.target.closest('#cl-kpt')) S.kpt = [...root.querySelectorAll('#cl-kpt input')].map((i) => Math.max(1, parseInt(i.value, 10) || 1));
    render();
  });

  setInterval(() => {
    const el = $('#cl-elapsed', root);
    const job = S.jobs.get(S.selected);
    if (el && job && (job.status === 'running' || job.status === 'queued')) el.textContent = fmtTime((Date.now() - (job.started || job.created)) / 1000);
  }, 1000);

  async function loadServerJobs() {
    try { S.serverJobs = (await call('jobs')).jobs || []; } catch { S.serverJobs = []; }
  }

  /** The current settings as a workflow calculation node takes them (workflow.js). */
  function settings() {
    const r = resources();
    const out = { host: S.host || null, backend: S.backend, kspacing: S.dk, thr: S.thr, vacuum: S.bc.vacuum,
      resources: { mpi: r.mpi, threads: r.threads, accelerator: r.accelerator, gpus: r.gpus, ...(hostInfo().slurm ? { time: r.time, ...(r.partition ? { partition: r.partition } : {}) } : {}) } };
    if (isML()) Object.assign(out, { network: 'auto', basis: S.basis, method: S.method, ecut: S.ecut });
    else {
      const set = Object.fromEntries(Object.entries(S.code[S.backend] || {}).filter(([k, x]) => k !== 'library' && x !== '' && x != null && !Number.isNaN(x)));
      const want = S.code[S.backend]?.library;
      // '' is Lennard-Jones for LAMMPS (no library); otherwise an empty choice means the automatic one
      if ((CODE_FIELDS[S.backend] || []).some((f) => f[2] === 'library') && !(want === '' && S.backend === 'lammps')) set.library = want || 'auto';
      out.settings = set;
    }
    out.md = { ...S.md }; // used by an MD node only
    return out;
  }

  return {
    settings,
    status: () => S.status,
    enter() { if (!S.status) refreshStatus(); loadServerJobs().then(render); render(); previewSelected(); },
    render() { render(); previewSelected(); },
    refreshStatus,
  };
}
