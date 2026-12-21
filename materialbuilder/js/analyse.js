// Analyse mode: results of calculations (results.js) and trajectories of the structure: overview, plots, playback, movies
// (WebM from the viewer's canvas) and exports.
import { element } from './elements.js';
import { toExtXYZ } from './parsers.js';
import * as store from './results.js';
import { chart, download } from './plot.js';
import { decode, isosurface, toCube } from './isosurface.js';
import { dos, scfHistory, rdf, rdfLimit, msd, bondLengths, histogram, frameSeries, bandSeries, pathPlace } from './analysis.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (x, d = 4) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
const fmtTime = (s) => (s == null ? '—' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const TASK = { scf: 'Single point', relax: 'Relaxation', traj: 'Trajectory', bands: 'Band structure', nscf: 'NSCF', md: 'Molecular dynamics' };
const ENSEMBLE = { nve: 'NVE', 'nvt-langevin': 'NVT Langevin', 'nvt-bussi': 'NVT Bussi', 'nvt-nh': 'NVT Nosé–Hoover', npt: 'NPT' };
// the two signs of an orbital: blue and amber stay apart for every kind of colour vision, and from the element colours
const LOBE = { plus: '#3b78e7', minus: '#f2a33a' };
const ISO_MIN = 0.002, ISO_MAX = 0.3;
const isoToSlider = (v) => Math.round((1000 * Math.log(v / ISO_MIN)) / Math.log(ISO_MAX / ISO_MIN));
const sliderToIso = (x) => ISO_MIN * (ISO_MAX / ISO_MIN) ** (x / 1000);
const pretty = (label) => label.replace('-', '−');
const signed = (item, O) => (item.kind || O.kind) !== 'abs'; // psi with its sign, or |psi| (a Bloch state away from Γ from pp.x)

/** Energy zero of a band structure or NSCF: the valence-band maximum of an insulator, else the Fermi level. */
function bandRef(edges, r) {
  if (edges && !edges.metal && edges.vbm != null) return { e: edges.vbm, name: 'VBM' };
  const ef = edges?.efermi ?? r.efermi ?? r.homo;
  return ef != null ? { e: ef, name: 'E_F' } : { e: 0, name: '0' };
}

/** A result or trajectory as Analyse sees it. */
function normalize(rec) {
  if (rec.kind === 'traj') return rec;
  const base = store.structureFromPlain(rec.structure);
  const frames = (rec.frames || []).map((f) => {
    const s = store.structureFromPlain({ ...rec.structure, positions: f.pos, ...(f.cell ? { cell: f.cell } : {}) });
    s.info = f.info ? { step: f.step, ...f.info } : { energy: f.energy, fmax: f.fmax, step: f.step };
    s.forces = f.forces;
    return s;
  });
  if (!frames.length) { base.forces = rec.result?.forces; base.info = { energy: rec.result?.energy }; }
  return { id: rec.id, kind: ['relax', 'bands', 'nscf', 'md'].includes(rec.task) ? rec.task : 'scf', label: store.label(rec), rec, frames: frames.length ? frames : [base], base,
    result: rec.result || {}, log: rec.log || [], backend: rec.backend };
}

/**
 * app: { viewer, toast, preview(structure|null), frames() (the trajectory of the model), applyStructure(structure), mode() }
 */
export function initAnalyse(root, app) {
  const A = { list: [], selected: null, tab: 'overview', charts: [], frame: 0, playing: null, fps: 10, recording: false, src: null,
    orb: { label: null, iso: null, opacity: 0.85, src: null }, orbCache: new Map() };

  async function load() {
    try { A.list = await store.list(); } catch (err) { A.list = []; app.toast(`Results could not be read: ${err.message}`, 'error'); }
  }

  function sources() {
    const out = [];
    const traj = app.frames();
    if (traj.length > 1 || frameSeries(traj).length) {
      out.push({ id: 'model', kind: 'traj', label: `Structure in Build: ${traj.length} frame${traj.length > 1 ? 's' : ''} · ${traj[0].formula()}`, frames: traj, base: traj[0], result: {}, log: [] });
    }
    for (const r of A.list) out.push({ id: r.id, lazy: r, label: store.label(r), when: r.finished || r.created });
    return out;
  }

  function current() {
    const list = sources();
    let s = list.find((x) => x.id === A.selected) || list[0] || null;
    if (s?.lazy) s = normalize(s.lazy);
    if (s && (!A.src || A.src.id !== s.id || A.src.kind === 'traj')) { A.src = s; A.frame = Math.min(A.frame, s.frames.length - 1); }
    return A.src = s;
  }

  function showFrame() {
    const s = A.src;
    if (!s || app.mode() !== 'analyse') return;
    const f = s.frames[Math.max(0, Math.min(A.frame, s.frames.length - 1))];
    if (s.kind === 'relax' && f.forces && s.frames[0].forces) f.forceScale = 1.6 / Math.max(...s.frames[0].forces.map((x) => Math.hypot(...x)), 1e-6);
    app.preview(f);
    const lab = $('#an-frame-label', root);
    const e = f.info?.energy ?? f.info?.Epot;
    if (lab) lab.textContent = `${A.frame + 1} / ${s.frames.length}${f.info?.time != null ? ` · ${n(f.info.time / 1000, 3)} ps` : ''}${f.info?.T != null ? ` · ${n(f.info.T, 0)} K` : ''}${e != null ? ` · E = ${n(e, 4)} eV` : ''}`;
    const sl = $('#an-slider', root);
    if (sl) sl.value = A.frame;
  }

  // ------------------------------------------------------------------ rendering
  function render() {
    if (app.mode() !== 'analyse') return;
    A.charts.forEach((c) => c.destroy());
    A.charts = [];
    const list = sources();
    const s = current();
    if (!s) {
      root.innerHTML = `<div class="viz-root"><section class="card"><div class="empty-an">No results yet.<br>Run a calculation in <b>Calcul</b>, or open a trajectory (extxyz, XDATCAR) in Build.</div>
        <div class="btn-row" style="justify-content:center"><button class="btn" data-a="import">Import results (JSON)</button></div></section></div>`;
      app.preview(null);
      return;
    }
    root.innerHTML = `<div class="viz-root">
      <section class="card"><div class="card-head"><h3>Source</h3><span class="hint">${A.list.length} saved result${A.list.length === 1 ? '' : 's'}</span></div>
        <div class="an-source"><select id="an-src">${list.map((x) => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(x.label)}${x.when ? ` · ${new Date(x.when).toLocaleString()}` : ''}</option>`).join('')}</select>
        ${s.kind !== 'traj' ? '<button class="btn small danger" data-a="delete" title="Delete this result">Delete</button>' : '<span></span>'}</div>
      </section>
      <div class="an-tabs">${[['overview', 'Overview'], ['plots', 'Plots'], ...(s.result?.orbitals ? [['orbitals', 'Orbitals']] : []), ['traj', s.frames.length > 1 ? 'Trajectory & movie' : 'Structure & movie'], ['export', 'Export']].map(([k, l]) => `<button data-tab="${k}" class="${A.tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>
      <div id="an-body"></div></div>`;
    const body = $('#an-body', root);
    if (A.tab === 'orbitals' && !s.result?.orbitals) A.tab = 'overview';
    if (A.tab !== 'orbitals') app.viewer.setSurfaces(null);
    if (A.tab === 'overview') overview(body, s);
    if (A.tab === 'orbitals') orbitalsTab(body, s);
    if (A.tab === 'plots') plots(body, s);
    if (A.tab === 'traj') trajectory(body, s);
    if (A.tab === 'export') exportsTab(body, s);
    showFrame();
  }

  function overview(body, s) {
    const r = s.result;
    const tiles = [];
    const tile = (k, val, small = '') => tiles.push(`<div class="tile"><span>${k}</span><b>${val}${small ? ` <small>${small}</small>` : ''}</b></div>`);
    if (s.kind === 'traj') {
      tile('Frames', s.frames.length);
      tile('Atoms', s.base.n);
      for (const ser of frameSeries(s.frames).slice(0, 6)) {
        const ys = ser.y.filter(Number.isFinite);
        tile(`${ser.name} (mean)`, n(ys.reduce((a, b) => a + b, 0) / ys.length, 3), `± ${n(Math.sqrt(ys.reduce((a, b) => a + (b - ys.reduce((x, y) => x + y, 0) / ys.length) ** 2, 0) / ys.length), 3)}`);
      }
    } else {
      if (r.md) {
        const m = r.md;
        tile('Run', `${m.time_ps < 10 ? n(m.time_ps, 2) : n(m.time_ps, 0)} ps`, `${m.steps} steps of ${m.timestep} fs, ${ENSEMBLE[m.ensemble] || m.ensemble}`);
        tile('⟨T⟩', n(m.T_mean, 0), `± ${n(m.T_std, 0)} K (target ${m.target_T} K)`);
        tile('⟨E_pot⟩', n(m.Epot_mean, 4), 'eV');
        if (m.drift != null) tile('Energy drift', n(m.drift * 1000, 3), 'meV/atom/ps');
        if (m.P_mean != null) tile('⟨P⟩', n(m.P_mean, 2), `GPa${m.pressure != null ? ` (target ${m.pressure})` : ''}`);
        if (m.V_mean != null) tile('⟨V⟩', n(m.V_mean, 1), 'Å³');
        tile('Speed', m.seconds_per_step < 1 ? n(1 / m.seconds_per_step, 1) : n(m.seconds_per_step, 1), m.seconds_per_step < 1 ? 'steps/s' : 's/step');
      }
      tile(r.md ? 'Last E_pot' : 'Energy', n(r.energy, 5), 'eV');
      tile('Per atom', n(r.energy_per_atom, 5), 'eV');
      if (r.pressure != null && !r.md) tile('Pressure', n(r.pressure, 3), 'GPa');
      if (r.fmax != null) tile('Max. force', n(r.fmax, 4), 'eV/Å');
      const bs = r.bands, ns = r.nscf;
      if (bs) {
        if (bs.metal) tile('Band structure', 'metallic', `${(bs.crossing || []).length} band${(bs.crossing || []).length === 1 ? '' : 's'} cross E_F`);
        else if (bs.valence_only) {
          tile('VBM', n(bs.vbm, 3), `eV at ${pathPlace(bs, bs.x[bs.k_vbm]) || '—'}`);
          tile('Bands', 'valence only', `${bs.nbands}: the basis has no empty states`);
        } else {
          tile('Gap on the path', n(bs.gap, 3), `eV, ${bs.direct ? 'direct' : 'indirect'}`);
          tile('VBM', n(bs.vbm, 3), `eV at ${pathPlace(bs, bs.x[bs.k_vbm]) || '—'}`);
          tile('CBM', n(bs.cbm, 3), `eV at ${pathPlace(bs, bs.x[bs.k_cbm]) || '—'}`);
        }
        tile('Path', esc(bs.labels.join('–')), `${bs.x.length} k-points`);
      }
      if (ns) {
        if (ns.metal) tile(`NSCF ${ns.kpt.join('×')}`, 'metallic', ns.efermi != null ? `E_F ${n(ns.efermi, 3)} eV` : '');
        else if (ns.valence_only) tile(`VBM on ${ns.kpt.join('×')}`, n(ns.vbm, 3), 'eV, valence bands only');
        else tile(`Gap on ${ns.kpt.join('×')}`, n(ns.gap, 3), 'eV');
      }
      if (r.gap != null) tile(bs || ns ? 'Gap on the SCF mesh' : 'Gap', n(r.gap, 3), 'eV');
      if (r.homo != null) tile('HOMO', n(r.homo, 3), 'eV');
      if (r.lumo != null) tile('LUMO', n(r.lumo, 3), 'eV');
      if (r.efermi != null && r.lumo == null) tile('Fermi level', n(r.efermi, 3), 'eV');
      if (r.orbitals) tile('Orbitals', r.orbitals.items.map((o) => pretty(o.label)).join(' · '), 'see the Orbitals tab');
      if (s.kind === 'relax') tile('Steps', r.steps, r.relaxed ? 'converged' : 'not converged');
      tile('Time', fmtTime(r.seconds));
    }
    const rec = s.rec || {};
    const meta = s.kind === 'traj' ? [] : [
      ['Task', `${TASK[s.kind]}${rec.forces && s.kind !== 'md' ? ' with forces' : ''}`], ['Code', `${rec.backend || ''}${r.method ? ` · ${r.method === 'realspace' ? 'real space' : 'plane waves'}` : ''}`],
      ['Settings', r.settings || rec.what || ''], ['Host', rec.host || ''],
      ['Resources', rec.resources ? `${rec.resources.mpi} × ${rec.resources.threads} threads${rec.resources.gpus ? `, ${rec.resources.gpus} GPU` : ''}` : ''],
      ['k-points', `${(r.kpt || []).join('×')}${r.nscf ? ` (SCF), ${r.nscf.kpt.join('×')} (NSCF, ${r.nscf.nkpt} irreducible)` : ''}`],
      ['Band path', r.bands ? `${r.bands.lattice_name || r.bands.lattice}: ${r.bands.path}` : ''], ['Boundaries', (r.pbc || []).map((p, k) => `${'abc'[k]}:${p ? 'periodic' : 'open'}`).join(' ')],
      ['Pseudopotentials', r.setup?.pseudopotentials ? Object.values(r.setup.pseudopotentials).join(', ') : ''],
      ['Cutoffs', r.setup?.cutoffs ? `${n(r.setup.cutoffs.ecutwfc, 0)} / ${n(r.setup.cutoffs.ecutrho, 0)} Ry` : r.ecut ? `${r.ecut} Ry` : ''],
      ['Files', r.job_dir || ''],
    ].filter(([, val]) => val);
    const f = s.frames[s.frames.length - 1].forces;
    body.innerHTML = `<div class="tiles">${tiles.join('')}</div>
      ${meta.length ? `<section class="card"><div class="stat-grid">${meta.map(([k, val]) => `<div class="kv"><span>${esc(k)}</span><b title="${esc(val)}">${esc(val)}</b></div>`).join('')}</div></section>` : ''}
      ${f ? `<section class="card"><div class="card-head"><h3>Forces${s.kind === 'relax' ? ' (last step)' : ''}</h3><span class="hint">eV/Å</span></div>
        <div class="atom-table-wrap" style="max-height:260px"><table class="atom-table"><thead><tr><th>#</th><th>El</th><th>Fx</th><th>Fy</th><th>Fz</th><th>|F|</th></tr></thead><tbody>
        ${f.map((x, i) => `<tr><td>${i + 1}</td><td><span class="dot" style="--c:${element(s.base.elements[i]).color}"></span> ${esc(s.base.elements[i])}</td>${x.map((y) => `<td>${y.toFixed(3)}</td>`).join('')}<td><b>${Math.hypot(...x).toFixed(3)}</b></td></tr>`).join('')}
        </tbody></table></div></section>` : ''}`;
  }

  function plots(body, s) {
    body.innerHTML = '<div class="chart-grid" id="an-charts"></div>';
    const grid = $('#an-charts', body);
    const add = (opts) => { const c = chart(grid, opts); A.charts.push(c); return c; };
    const name = (s.rec?.formula || s.base.formula()).replace(/[^\w.-]+/g, '_');
    if (s.kind === 'relax') {
      const steps = s.frames.map((f) => f.info.step);
      const eLast = s.frames[s.frames.length - 1].info.energy;
      add({ title: 'Energy', subtitle: `per relaxation step, relative to the last: ${n(eLast, 5)} eV`, x: { label: 'step' }, y: { label: 'E − E_last (meV)' },
        markers: true, xDigits: 0, series: [{ name: 'E − E_last', x: steps, y: s.frames.map((f) => (f.info.energy - eLast) * 1000) }], csvName: `${name}_energy` });
      add({ title: 'Largest force', subtitle: 'per step; dashed: the target', x: { label: 'step' }, y: { label: 'fmax (eV/Å)', min: 0 }, markers: true, xDigits: 0,
        series: [{ name: 'fmax', x: steps, y: s.frames.map((f) => f.info.fmax) }], hlines: s.rec?.request?.fmax ? [{ y: s.rec.request.fmax, label: `target ${s.rec.request.fmax}` }] : [],
        csvName: `${name}_fmax` });
    }
    const isMD = s.kind === 'md';
    if (isMD) {
      // time series of the run against time (ps); one quantity per chart
      const t = s.frames.map((f) => f.info.time / 1000);
      const col = (k) => s.frames.map((f) => (typeof f.info[k] === 'number' ? f.info[k] : NaN));
      const m = s.result.md || {};
      const ens = `${ENSEMBLE[m.ensemble] || m.ensemble || ''}, ${m.timestep} fs`;
      add({ title: 'Temperature', subtitle: `${ens}; dashed: the target`, x: { label: 'time (ps)' }, y: { label: 'T (K)', min: 0 }, series: [{ name: 'T', x: t, y: col('T') }],
        hlines: m.ensemble !== 'nve' ? [{ y: m.target_T, label: `${m.target_T} K` }] : [], csvName: `${name}_temperature` });
      const e0 = col('Etot')[0];
      add({ title: 'Energies', subtitle: `relative to the total energy at the start, ${n(e0, 4)} eV${m.drift != null ? ` · drift ${n(m.drift * 1000, 3)} meV/atom/ps` : ''}`,
        x: { label: 'time (ps)' }, y: { label: 'E − E_tot(0) (eV)' }, series: [{ name: 'E_tot', x: t, y: col('Etot').map((e) => e - e0) }, { name: 'E_pot', x: t, y: col('Epot').map((e) => e - e0) }],
        csvName: `${name}_energies` });
      if (col('P').some(Number.isFinite)) add({ title: 'Pressure', subtitle: m.pressure != null ? `target ${m.pressure} GPa` : 'kinetic + virial', x: { label: 'time (ps)' }, y: { label: 'P (GPa)' },
        series: [{ name: 'P', x: t, y: col('P') }], hlines: m.pressure != null ? [{ y: m.pressure, label: `${m.pressure} GPa` }] : [], csvName: `${name}_pressure` });
      if (m.ensemble === 'npt') add({ title: 'Volume', subtitle: 'of the cell', x: { label: 'time (ps)' }, y: { label: 'V (Å³)' }, series: [{ name: 'V', x: t, y: col('V') }], csvName: `${name}_volume` });
    }
    if (s.kind === 'traj' || isMD) {
      if (!isMD) {
        for (const ser of frameSeries(s.frames)) {
          add({ title: ser.name, subtitle: 'per frame', x: { label: 'frame' }, y: { label: ser.name }, xDigits: 0, series: [ser], csvName: `${name}_${ser.name}` });
        }
      }
      const m = s.frames.length > 1 ? msd(s.frames) : null;
      const dtf = isMD && s.frames.length > 1 ? (s.frames[1].info.time - s.frames[0].info.time) / 1000 : null; // ps per frame
      if (m) add({ title: 'Mean-square displacement', subtitle: 'per species, positions unwrapped across the cell', x: { label: dtf ? 'time (ps)' : 'frame' }, y: { label: 'MSD (Å²)', min: 0 },
        xDigits: dtf ? undefined : 0, series: m.slice(0, 8).map((ser) => (dtf ? { ...ser, x: ser.x.map((x) => x * dtf) } : ser)), csvName: `${name}_msd` });
      const pool = isMD ? s.frames.slice(Math.floor(s.frames.length / 2)) : s.frames; // MD: the second half, after equilibration
      const frames = pool.length > 200 ? pool.filter((_, i) => i % Math.ceil(pool.length / 200) === 0) : pool;
      const sp = [...new Set(s.base.elements)];
      const pairs = [];
      for (let i = 0; i < sp.length; i++) for (let j = i; j < sp.length; j++) pairs.push([sp[i], sp[j]]);
      const rmax = Math.min(rdfLimit(s.base), 10);
      if (s.base.cell) {
        const shown = pairs.slice(0, 3);
        add({ title: 'Radial distribution g(r)', subtitle: `${frames.length} frame${frames.length > 1 ? 's' : ''}${isMD ? ' of the second half' : ''}, minimum image, up to ${rmax.toFixed(1)} Å${pairs.length > 3 ? '; first 3 pairs' : ''}`,
          x: { label: 'r (Å)' }, y: { label: 'g(r)', min: 0 }, series: shown.map(([a, b]) => ({ name: `${a}–${b}`, ...rdf(frames, a, b, rmax) })), csvName: `${name}_rdf` });
      }
    }
    if (s.kind !== 'traj' && !isMD) {
      const hist = scfHistory(s.log, s.backend);
      if (hist.points.length > 1) {
        add({ title: 'SCF convergence', subtitle: `${hist.points.length} iterations${s.kind === 'relax' ? ' (last step)' : ''}`, x: { label: 'iteration' }, y: { label: hist.measure, log: true },
          markers: true, xDigits: 0, series: [{ name: hist.measure, x: hist.points.map((p) => p.iter), y: hist.points.map((p) => p.error) }], csvName: `${name}_scf` });
      }
      const r = s.result;
      if (r.bands?.energies?.length) {
        const bs = r.bands, ref = bandRef(bs, r);
        const lim = A.bandsAll ? null : [-8, 6];
        const pts = bs.metal ? [] : [{ x: bs.x[bs.k_vbm], y: bs.vbm - ref.e, label: 'VBM' }, ...(bs.cbm != null ? [{ x: bs.x[bs.k_cbm], y: bs.cbm - ref.e, label: 'CBM' }] : [])];
        const c = add({ title: 'Band structure', subtitle: `${bs.lattice_name || bs.lattice} · ${bs.path} · ${bs.x.length} k-points · energies relative to the ${ref.name}${bs.metal ? '' : bs.valence_only ? ' · valence bands only (the basis has no empty states)' : ` · gap ${n(bs.gap, 3)} eV (${bs.direct ? 'direct' : 'indirect'})`}`,
          x: { label: 'wave vector' }, y: { label: `E − ${ref.name} (eV)`, unit: 'eV' }, series: bandSeries(bs, ref.e), groups: ['bands'], thin: true, nearest: true,
          xticks: bs.ticks.map((x, i) => ({ x, label: bs.labels[i] })), ylim: lim || undefined, points: pts, height: 340,
          hlines: [{ y: 0, label: bs.metal ? 'E_F' : '' }], xName: (xv) => esc(pathPlace(bs, xv) || 'k'), csvName: `${name}_bands` });
        c.card.querySelector('.tools')?.insertAdjacentHTML('afterbegin', `<button class="chip-btn" data-a="bands-range">${A.bandsAll ? '−8 to +6 eV' : 'All bands'}</button>`);
      }
      const dsrc = r.nscf?.eigenvalues?.length
        ? { eig: r.nscf.eigenvalues, w: r.nscf.kweights, edges: r.nscf, sigma: 0.05, what: `NSCF mesh ${r.nscf.kpt.join('×')}, ${r.nscf.nkpt} k-points` }
        : r.eigenvalues?.length ? { eig: r.eigenvalues, w: r.kweights, edges: r.lumo != null ? { vbm: r.homo, cbm: r.lumo, metal: false } : { metal: true, efermi: r.efermi }, sigma: 0.1,
          what: `${r.eigenvalues.length} k-point${r.eigenvalues.length > 1 ? 's' : ''}${r.bands ? ' of the SCF mesh' : ''}` } : null;
      if (dsrc) {
        const ins = !dsrc.edges.metal && dsrc.edges.vbm != null;
        const ref = ins ? dsrc.edges.vbm : (dsrc.edges.efermi ?? r.efermi);
        const lumo = ins ? dsrc.edges.cbm : null;
        const range = ref != null && !A.dosAll ? [ref - 10, ref + 6] : null;
        const d = dos(dsrc.eig, dsrc.w, dsrc.sigma, 800, range);
        if (d) {
          const c = add({ title: 'Density of states', subtitle: `${dsrc.what}, Gaussian broadening ${dsrc.sigma} eV${range ? `, ${ins ? 'VBM' : 'E_F'} −10 to +6 eV` : ', all states'}`,
            x: { label: 'E (eV)' }, y: { label: 'states / eV', min: 0 }, fill: true, series: [{ name: 'DOS', ...d }],
            vlines: [ref != null ? { x: ref, label: ins ? 'VBM' : 'E_F', side: ins ? 'left' : 'right' } : null, lumo != null ? { x: lumo, label: 'CBM' } : null].filter(Boolean),
            csvName: `${name}_dos` });
          if (ref != null) {
            const tools = c.card.querySelector('.tools');
            if (tools) tools.insertAdjacentHTML('afterbegin', `<button class="chip-btn" data-a="dos-range">${A.dosAll ? 'Near the gap' : 'All states'}</button>`);
          }
        }
      }
      const f = s.frames[s.frames.length - 1].forces;
      if (f) add({ type: 'bar', title: 'Force on each atom', subtitle: s.kind === 'relax' ? 'last step' : '', x: { label: 'atom' }, y: { label: '|F| (eV/Å)', unit: 'eV/Å' },
        series: [{ name: '|F|', y: f.map((x) => Math.hypot(...x)) }], categories: f.map((_, i) => `${s.base.elements[i]}${i + 1}`), csvName: `${name}_forces` });
    }
    const last = s.frames[s.frames.length - 1];
    const bl = bondLengths(last, app.viewer.settings.bondTol);
    const allB = [...bl.values()].flat();
    if (allB.length) {
      const h = histogram(allB, 24, null, null, 0.2);
      add({ type: 'bar', title: 'Bond lengths', subtitle: `${allB.length} bonds · ${[...bl.entries()].map(([k, d]) => `${k} ${(d.reduce((a, b) => a + b, 0) / d.length).toFixed(3)} Å`).join(', ')}`,
        x: { label: 'length (Å)' }, y: { label: 'bonds' }, series: [{ name: 'bonds', y: h.y }], categories: h.x.map((x) => x.toFixed(3)), csvName: `${name}_bonds` });
    }
    if (!A.charts.length) grid.innerHTML = '<div class="empty-an">Nothing to plot for this result.</div>';
  }

  // ------------------------------------------------------------------ orbitals
  /** The values of one orbital of the source, decoded once. */
  function orbValues(s, item) {
    const key = `${s.id}/${item.label}`;
    if (!A.orbCache.has(key)) {
      if (A.orbCache.size > 8) A.orbCache.delete(A.orbCache.keys().next().value);
      A.orbCache.set(key, decode(item, s.result.orbitals.grid.shape));
    }
    return A.orbCache.get(key);
  }

  /** Fraction of the orbital's weight (sum of psi²) where |psi| > iso: what the surface encloses. */
  function enclosed(vals, iso) {
    let inside = 0, all = 0;
    for (let k = 0; k < vals.length; k++) { const q = vals[k] * vals[k]; all += q; if (q > iso * iso) inside += q; }
    return all > 0 ? inside / all : 0;
  }

  /** The isovalue whose surface holds `target` of the orbital's weight (the default: 85 %). */
  function isoFor(vals, target = 0.85) {
    const sq = Float32Array.from(vals, (v) => v * v).sort().reverse();
    const total = sq.reduce((a, b) => a + b, 0);
    let acc = 0;
    for (let k = 0; k < sq.length; k++) { acc += sq[k]; if (acc >= target * total) return Math.min(ISO_MAX, Math.max(ISO_MIN, Math.sqrt(sq[k]))); }
    return 0.05;
  }

  function orbItem(s) {
    const O = s.result.orbitals;
    if (A.orb.src !== s.id) { A.orb = { ...A.orb, src: s.id, label: (O.items.find((o) => o.label === 'HOMO') || O.items[0]).label, iso: null }; }
    return O.items.find((o) => o.label === A.orb.label) || O.items[0];
  }

  /** Surfaces of the chosen orbital in the viewer, repeated like the cell. */
  function showOrbital() {
    const s = A.src;
    if (!s?.result?.orbitals || A.tab !== 'orbitals' || app.mode() !== 'analyse') { app.viewer.setSurfaces(null); return; }
    const O = s.result.orbitals, item = orbItem(s), vals = orbValues(s, item);
    if (A.orb.iso == null) A.orb.iso = isoFor(vals);
    const iso = A.orb.iso;
    const plus = isosurface(vals, O.grid, iso);
    const surfaces = [{ ...plus, color: LOBE.plus, opacity: A.orb.opacity }];
    if (signed(item, O)) {
      const neg = vals.map((v) => -v);
      surfaces.push({ ...isosurface(neg, O.grid, iso), color: LOBE.minus, opacity: A.orb.opacity });
    }
    const st = s.base, reps = app.viewer.settings.repeat;
    const offsets = [];
    if (st.cell && O.grid.periodic.some(Boolean)) {
      const R = reps.map((r, k) => (O.grid.periodic[k] && st.pbc[k] ? r : 1));
      for (let a = 0; a < R[0]; a++) for (let b = 0; b < R[1]; b++) for (let c = 0; c < R[2]; c++) offsets.push(st.toCartesian([a, b, c]));
    }
    app.viewer.setSurfaces(surfaces, offsets.length > 1 ? offsets : null);
    const info = $('#orb-iso-info', root);
    if (info) info.textContent = `${iso.toPrecision(2)} a.u. · ${(100 * enclosed(vals, iso)).toFixed(0)} % of the orbital inside`;
  }

  /** Molecular-orbital diagram: levels around the gap, degenerate ones side by side, electrons as arrows; plotted ones clickable. */
  function levelDiagram(s) {
    const r = s.result, O = r.orbitals;
    const eig = r.eigenvalues || [];
    const occK = O.items.find((o) => o.occupied)?.k ?? 0, empK = O.items.find((o) => !o.occupied)?.k ?? occK;
    const nocc = O.nocc;
    const lv = [];
    for (let b = Math.max(0, nocc - 6); b < nocc; b++) if (eig[occK]?.[b] != null) lv.push({ b, e: eig[occK][b], occ: true });
    for (let b = nocc; b < nocc + 5; b++) if (eig[empK]?.[b] != null) lv.push({ b, e: eig[empK][b], occ: false });
    for (const o of O.items) if (!lv.some((l) => l.b === o.band && l.occ === o.occupied)) lv.push({ b: o.band, e: o.energy, occ: o.occupied });
    if (!lv.length) return '';
    // groups of degenerate levels
    lv.sort((a, b) => a.e - b.e);
    const groups = [];
    for (const l of lv) { const g = groups[groups.length - 1]; if (g && Math.abs(g[0].e - l.e) < 2e-3 && g[0].occ === l.occ) g.push(l); else groups.push([l]); }
    // a ladder: one rung per (degenerate) level, a wider step across the gap; the energies are written beside the levels
    const W = 280, top = 22, rung = 26, gapRungs = 2.2;
    const slot = [];
    let pos = 0;
    groups.forEach((g, k) => { if (k && !g[0].occ && groups[k - 1][0].occ) pos += gapRungs - 1; slot.push(pos); pos += 1; });
    const H = top + rung * (pos - 1) + 22;
    const yOf = new Map(groups.map((g, k) => [g, top + rung * (pos - 1 - slot[k])]));
    const y = (e) => { const g = groups.find((gg) => Math.abs(gg[0].e - e) < 2e-3); return g ? yOf.get(g) : top; };
    const byBand = new Map(O.items.map((o) => [`${o.band}/${o.occupied}`, o]));
    let svg = '';
    // labels must not overlap: push them apart vertically
    const placed = [];
    for (const g of groups) {
      const yy = yOf.get(g), w = 30, gap = 6, x0 = 58 - (g.length * w + (g.length - 1) * gap) / 2;
      const sel = g.some((l) => byBand.get(`${l.b}/${l.occ}`)?.label === A.orb.label);
      g.forEach((l, k) => {
        const x = x0 + k * (w + gap);
        svg += `<line x1="${x}" x2="${x + w}" y1="${yy}" y2="${yy}" class="lv ${l.occ ? 'occ' : 'emp'}${sel ? ' sel' : ''}"/>`;
        if (l.occ) svg += `<text x="${x + w / 2 - 7}" y="${yy - 3}" class="el">↑</text><text x="${x + w / 2 + 1}" y="${yy - 3}" class="el">↓</text>`;
      });
      const items = g.map((l) => byBand.get(`${l.b}/${l.occ}`)).filter(Boolean);
      if (items.length) {
        let ly = yy + 4;
        for (const p of placed) if (Math.abs(p - ly) < 13) ly = p + (ly >= p ? 13 : -13);
        placed.push(ly);
        // the plotted orbitals of a degenerate level side by side, each its own click target
        let x = 122;
        for (const it of items) {
          const w = 7.2 * pretty(it.label).length + 8;
          svg += `<g class="lv-hit" data-orb="${esc(it.label)}"><rect x="${x - 3}" y="${ly - 11}" width="${w}" height="15" fill="transparent"/>
            <text x="${x}" y="${ly}" class="lbl${it.label === A.orb.label ? ' sel' : ''}">${esc(pretty(it.label))}</text></g>`;
          x += w;
        }
        svg += `<text x="${W - 4}" y="${ly}" class="val" text-anchor="end">${items[0].energy.toFixed(2)}</text>`;
      }
    }
    const gapMid = O.items.find((o) => o.label === 'HOMO') && O.items.find((o) => o.label === 'LUMO')
      ? [O.items.find((o) => o.label === 'HOMO'), O.items.find((o) => o.label === 'LUMO')] : null;
    if (gapMid) {
      const [h, l] = gapMid;
      svg += `<line x1="106" x2="106" y1="${y(h.energy) - 2}" y2="${y(l.energy) + 2}" class="gapbar"/><text x="111" y="${(y(h.energy) + y(l.energy)) / 2 + 4}" class="val">gap ${(l.energy - h.energy).toFixed(2)} eV</text>`;
    }
    svg += `<text x="${W - 4}" y="11" class="val" text-anchor="end">eV</text>`;
    return `<svg class="mo-diagram" viewBox="0 0 ${W} ${H}" role="img" aria-label="Orbital energy levels">${svg}</svg>`;
  }

  function orbitalsTab(body, s) {
    const O = s.result.orbitals, item = orbItem(s), g = O.grid;
    const vals = orbValues(s, item);
    if (A.orb.iso == null) A.orb.iso = isoFor(vals);
    const step = g.axes.map((a) => Math.hypot(...a));
    const periodic = g.periodic.some(Boolean);
    const notes = [];
    if (item.degenerate) notes.push(`${item.degenerate.length}-fold degenerate: bands ${item.degenerate.map((b) => b + 1).join(', ')}. One of them is drawn; any mix of them is as good.`);
    if ((item.kd && item.kd.some((x) => Math.abs(x) > 1e-6)) || !signed(item, O)) notes.push(`A Bloch state at ${item.kd ? `k = (${item.kd.map((x) => x.toFixed(3)).join(', ')})` : `k-point ${item.k + 1}`}: ${signed(item, O) ? 'drawn is Re ψ, after the global phase that makes its largest value real.' : '|ψ| is drawn: pp.x gives the sign only at Γ.'}`);
    else if (periodic) notes.push('A state at Γ, drawn over the cell (and its repeats in View).');
    body.innerHTML = `<section class="card"><div class="card-head"><h3>Orbitals</h3><span class="hint">${O.items.length} on a ${g.shape.join('×')} grid, ${step.map((x) => x.toFixed(2)).join(' / ')} Å</span></div>
        <div class="orb-pick seg">${O.items.map((o) => `<button data-orb="${esc(o.label)}" class="${o.label === item.label ? 'active' : ''}">${esc(pretty(o.label))}<small>${o.energy.toFixed(2)} eV</small></button>`).join('')}</div>
        <div class="orb-grid">${levelDiagram(s)}
          <div class="orb-controls">
            <div class="orb-title"><b>${esc(pretty(item.label))}</b> · band ${item.band + 1} · ${item.energy.toFixed(3)} eV · ${item.occupied ? 'occupied' : 'empty'}</div>
            <label class="form-row"><span>Isovalue</span><input type="range" id="orb-iso" min="0" max="1000" value="${isoToSlider(A.orb.iso)}" /></label>
            <div class="muted small" id="orb-iso-info"></div>
            <div class="btn-row"><button class="chip-btn" data-a="orb-auto" title="The surface that holds 85 % of the orbital">85 %</button><button class="chip-btn" data-a="orb-auto50">50 %</button><button class="chip-btn" data-a="orb-auto95">95 %</button></div>
            <label class="form-row"><span>Opacity</span><input type="range" id="orb-op" min="20" max="100" value="${Math.round(A.orb.opacity * 100)}" /></label>
            <div class="orb-legend"><span><i style="background:${LOBE.plus}"></i>${signed(item, O) ? 'ψ &gt; 0' : '|ψ|'}</span>${signed(item, O) ? `<span><i style="background:${LOBE.minus}"></i>ψ &lt; 0</span>` : ''}</div>
            ${notes.map((t) => `<div class="muted small orb-note">${esc(t)}</div>`).join('')}
            <div class="btn-row"><button class="btn small" data-a="orb-cube">Download ${esc(pretty(item.label))} (.cube)</button></div>
            <div class="muted small">ψ in bohr<sup>−3/2</sup>; the cube file opens in VESTA, VMD or Avogadro.</div>
          </div></div></section>`;
    requestAnimationFrame(showOrbital);
  }

  function trajectory(body, s) {
    const nf = s.frames.length;
    body.innerHTML = `<section class="card"><div class="card-head"><h3>${nf > 1 ? 'Playback' : 'Structure'}</h3><span class="hint" id="an-frame-label"></span></div>
      ${nf > 1 ? `<input type="range" id="an-slider" min="0" max="${nf - 1}" value="${A.frame}" style="width:100%" />
      <div class="btn-row"><button class="btn" data-a="first">⏮</button><button class="btn primary" data-a="play">${A.playing ? 'Pause' : 'Play'}</button><button class="btn" data-a="last">⏭</button>
        <label class="muted small" style="align-self:center">Speed <select id="an-fps">${[2, 5, 10, 20, 30].map((f) => `<option ${f === A.fps ? 'selected' : ''}>${f}</option>`).join('')}</select> frames/s</label></div>` : ''}
      <div class="btn-row"><button class="btn" data-a="apply" title="Replace the structure in Build with this frame (undoable)">Use this ${nf > 1 ? 'frame' : 'structure'} in Build</button></div></section>
      <section class="card"><div class="card-head"><h3>Movie</h3><span class="hint">WebM from the viewer</span></div>
        <div class="movie-row">
          <label class="muted small">Frames/s <select id="an-mfps">${[5, 10, 15, 24, 30].map((f) => `<option ${f === 10 ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
          <label class="muted small">${nf > 1 ? 'Frames' : 'Turntable'} <select id="an-mode">${nf > 1 ? '<option value="frames">every frame</option><option value="turn">turntable of this frame</option>' : '<option value="turn">turntable (360°)</option>'}</select></label>
          <button class="btn primary" data-a="record" ${A.recording ? 'disabled' : ''}>${A.recording ? 'Recording…' : 'Record movie'}</button>
        </div>
        <div class="muted small" style="margin-top:6px">Turn the view the way you want it first; the movie records the viewer as it is, with the theme's background.</div>
      </section>`;
  }

  function exportsTab(body, s) {
    const items = [
      ['json', 'Result (JSON)', 'everything: input structure, settings, resources, result, frames, log', s.kind !== 'traj'],
      ['extxyz', `Trajectory (extended XYZ, ${s.frames.length} frame${s.frames.length > 1 ? 's' : ''})`, 'with energies and forces per frame, for ASE, OVITO, VMD', true],
      ['energies', 'Energies per step (CSV)', '', s.frames.length > 1],
      ['forces', 'Forces (CSV)', 'last frame', !!s.frames[s.frames.length - 1].forces],
      ['bands', 'Band structure (CSV)', 'per k-point: position along the path, direct coordinates, special point, every band (eV)', !!s.result?.bands],
      ['nscf', 'NSCF eigenvalues (CSV)', 'per k-point: weight and every band (eV)', !!s.result?.nscf],
      ['cubes', 'Orbitals (cube files)', `${(s.result?.orbitals?.items || []).map((o) => pretty(o.label)).join(', ')}: one .cube each`, !!s.result?.orbitals],
      ['log', 'Log (text)', '', s.log.length > 0],
      ['png', 'Image of the viewer (PNG)', '', true],
    ].filter((x) => x[3]);
    body.innerHTML = `<section class="card"><div class="card-head"><h3>Export</h3></div>
      ${items.map(([k, l, d]) => `<div class="jobrow" style="grid-template-columns:1fr auto;cursor:default"><span><b>${esc(l)}</b>${d ? `<br><span class="muted small">${esc(d)}</span>` : ''}</span><button class="btn small" data-export="${k}">Download</button></div>`).join('')}
      <div class="btn-row" style="margin-top:10px"><button class="btn" data-a="import">Import results (JSON)</button></div>
      <div class="muted small" style="margin-top:6px">Every chart in Plots also has its own CSV and PNG buttons.</div></section>`;
  }

  // ------------------------------------------------------------------ actions
  function stopPlay() { if (A.playing) clearInterval(A.playing); A.playing = null; }
  function play() {
    stopPlay();
    A.playing = setInterval(() => { A.frame = (A.frame + 1) % A.src.frames.length; showFrame(); }, 1000 / A.fps);
  }

  async function record() {
    const s = A.src;
    const mode = $('#an-mode', root)?.value || 'turn';
    const fps = +($('#an-mfps', root)?.value || 10);
    const canvas = app.viewer.renderer.domElement;
    if (!canvas.captureStream || typeof MediaRecorder === 'undefined') return app.toast('This browser cannot record the canvas', 'error');
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) return app.toast('No video format available in this browser', 'error');
    stopPlay();
    A.recording = true; render();
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000';
    app.viewer.setCaptureBackground(bg);
    // frames are pushed one by one (captureStream(0) + requestFrame), each drawn explicitly: the movie does not depend on the
    // animation loop, which the browser pauses in a hidden tab
    const stream = canvas.captureStream(0);
    const track = stream.getVideoTracks()[0];
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => { rec.onstop = r; });
    rec.start(250);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const shoot = async () => { app.viewer.renderNow(); track.requestFrame?.(); await wait(1000 / fps); };
    try {
      if (mode === 'frames') {
        for (let i = 0; i < s.frames.length; i++) { A.frame = i; showFrame(); await shoot(); }
        await shoot(); // hold the last frame
      } else {
        const steps = Math.round(fps * 6);
        for (let i = 0; i < steps; i++) { app.viewer.orbitBy((2 * Math.PI) / steps); await shoot(); }
      }
      await wait(300);
    } finally {
      rec.stop();
      await done;
      app.viewer.setCaptureBackground(null);
      A.recording = false;
    }
    render();
    const bytes = chunks.reduce((a, c) => a + c.size, 0);
    if (bytes < 1000) return app.toast('The recording is empty: keep this window visible while a movie is recorded (browsers pause hidden pages)', 'error');
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    download(`${(s.rec?.formula || s.base.formula() || 'movie').replace(/[^\w.-]+/g, '_')}_${mode}.${ext}`, new Blob(chunks, { type: mime.split(';')[0] }));
    app.toast(`Movie saved (${bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} kB`})`, 'ok');
  }

  function exportItem(kind) {
    const s = A.src;
    const name = (s.rec?.formula || s.base.formula() || 'result').replace(/[^\w.-]+/g, '_');
    if (kind === 'json') download(`${name}_${s.id}.json`, JSON.stringify(s.rec, null, 1), 'application/json');
    if (kind === 'extxyz') {
      const frames = s.frames.map((f) => {
        const t = f.clone();
        t.info = { ...(f.info || {}) };
        return t;
      });
      // forces as an extra per-atom property
      let text = '';
      frames.forEach((t, k) => {
        const F = s.frames[k].forces;
        if (!F) { text += toExtXYZ([t]); return; }
        const kv = [];
        if (t.cell) kv.push(`Lattice="${t.cell.flat().map((x) => x.toFixed(8)).join(' ')}"`);
        kv.push('Properties=species:S:1:pos:R:3:forces:R:3');
        for (const [key, val] of Object.entries(t.info)) if (typeof val === 'number') kv.push(`${key}=${val}`);
        if (t.cell) kv.push(`pbc="${t.pbc.map((b) => (b ? 'T' : 'F')).join(' ')}"`);
        text += `${t.n}\n${kv.join(' ')}\n` + t.elements.map((e, i) => `${e.padEnd(3)} ${t.positions[i].map((x) => x.toFixed(8).padStart(14)).join(' ')} ${F[i].map((x) => x.toFixed(6).padStart(12)).join(' ')}`).join('\n') + '\n';
      });
      download(`${name}.extxyz`, text);
    }
    if (kind === 'energies') download(`${name}_energies.csv`, 'frame,' + Object.keys(s.frames[0].info || {}).join(',') + '\n' + s.frames.map((f, i) => [i, ...Object.values(f.info || {})].join(',')).join('\n') + '\n', 'text/csv');
    if (kind === 'forces') {
      const f = s.frames[s.frames.length - 1].forces;
      download(`${name}_forces.csv`, 'atom,element,fx,fy,fz,abs\n' + f.map((x, i) => [i + 1, s.base.elements[i], ...x, Math.hypot(...x)].join(',')).join('\n') + '\n', 'text/csv');
    }
    if (kind === 'bands') {
      const bs = s.result.bands, nb = bs.energies[0].length;
      download(`${name}_bands.csv`, ['k,x (1/Å),k1,k2,k3,point,' + Array.from({ length: nb }, (_, b) => `band ${b + 1} (eV)`).join(','),
        ...bs.energies.map((row, k) => [k, bs.x[k], ...bs.kd[k], (pathPlace(bs, bs.x[k]).includes('–') ? '' : pathPlace(bs, bs.x[k])), ...row].join(','))].join('\n') + '\n', 'text/csv');
    }
    if (kind === 'nscf') {
      const ns = s.result.nscf, nb = ns.eigenvalues[0].length;
      download(`${name}_nscf.csv`, ['k,weight,' + Array.from({ length: nb }, (_, b) => `band ${b + 1} (eV)`).join(','),
        ...ns.eigenvalues.map((row, k) => [k, ns.kweights[k], ...row].join(','))].join('\n') + '\n', 'text/csv');
    }
    if (kind === 'cubes') s.result.orbitals.items.forEach((o, k) => setTimeout(() => cube(s, o), 300 * k));
    if (kind === 'log') download(`${name}_${s.id}.log`, s.log.join('\n') + '\n');
    if (kind === 'png') download(`${name}.png`, app.viewer.screenshot(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()));
  }

  function cube(s, item) {
    const name = (s.rec?.formula || s.base.formula() || 'orbital').replace(/[^\w.-]+/g, '_');
    download(`${name}_${item.label}.cube`, toCube(orbValues(s, item), s.result.orbitals.grid, item, s.base, (el) => element(el).z));
  }

  async function importJSON() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
      try {
        const rec = JSON.parse(await inp.files[0].text());
        if (!rec || typeof rec !== 'object' || !rec.id || !rec.structure?.elements || !Array.isArray(rec.structure.positions)) throw new Error('not a MaterialBuilder result');
        rec.id = String(rec.id).replace(/[^\w.-]/g, '').slice(0, 64) || `import-${Date.now()}`;
        await store.save(rec);
        A.selected = rec.id;
        await load(); render();
        app.toast('Result imported', 'ok');
      } catch (err) { app.toast(`Import failed: ${err.message}`, 'error'); }
    };
    inp.click();
  }

  root.addEventListener('click', async (e) => {
    const tab = e.target.closest('.an-tabs [data-tab]');
    if (tab) { A.tab = tab.dataset.tab; render(); return; }
    const ex = e.target.closest('[data-export]');
    if (ex) { exportItem(ex.dataset.export); return; }
    const ob = e.target.closest('[data-orb]');
    if (ob) { A.orb.label = ob.getAttribute('data-orb'); A.orb.iso = null; render(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    const s = A.src;
    if (a === 'play') { if (A.playing) stopPlay(); else play(); render(); }
    if (a === 'first') { stopPlay(); A.frame = 0; showFrame(); }
    if (a === 'last') { stopPlay(); A.frame = s.frames.length - 1; showFrame(); }
    if (a === 'record') record();
    if (a === 'dos-range') { A.dosAll = !A.dosAll; render(); }
    if (a === 'bands-range') { A.bandsAll = !A.bandsAll; render(); }
    if (a === 'import') importJSON();
    if (a === 'orb-cube') cube(s, orbItem(s));
    if (a?.startsWith('orb-auto')) {
      A.orb.iso = isoFor(orbValues(s, orbItem(s)), { 'orb-auto': 0.85, 'orb-auto50': 0.5, 'orb-auto95': 0.95 }[a]);
      const sl = $('#orb-iso', root); if (sl) sl.value = isoToSlider(A.orb.iso);
      showOrbital();
    }
    if (a === 'apply') {
      const f = s.frames[A.frame].clone();
      f.name = `${s.base.name || s.base.formula()}${s.kind === 'relax' ? ' (relaxed)' : ''}`;
      stopPlay();
      app.applyStructure(f);
    }
    if (a === 'delete' && s.kind !== 'traj') {
      if (!confirm('Delete this result from the browser? The files on the host stay.')) return;
      await store.remove(s.id);
      A.selected = null; A.src = null;
      await load(); render();
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.id === 'an-src') { stopPlay(); A.selected = e.target.value; A.src = null; A.frame = 0; render(); }
    if (e.target.id === 'an-fps') { A.fps = +e.target.value; if (A.playing) play(); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'an-slider') { stopPlay(); A.frame = +e.target.value; showFrame(); }
    if (e.target.id === 'orb-iso' || e.target.id === 'orb-op') {
      if (e.target.id === 'orb-iso') A.orb.iso = sliderToIso(+e.target.value);
      else A.orb.opacity = +e.target.value / 100;
      if (!A.orbPending) { A.orbPending = true; requestAnimationFrame(() => { A.orbPending = false; showOrbital(); }); }
    }
  });

  store.onChange(async () => { await load(); if (app.mode() === 'analyse') render(); });

  return {
    async enter(id) { if (id) { A.selected = id; A.src = null; A.frame = 0; A.tab = 'overview'; } await load(); render(); },
    leave() { stopPlay(); A.charts.forEach((c) => c.destroy()); A.charts = []; app.viewer.setSurfaces(null); },
    render,
  };
}
