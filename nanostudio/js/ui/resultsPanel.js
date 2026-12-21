// Results panel: Schrödinger–Poisson results on the device cross-section.
// Left: a map of the selected quantity; right: subband dispersion E(k_x) and, for a gate
// sweep, capacitance and carrier density against gate voltage.
import { h } from '../util.js';
import { MATERIAL_MAP } from '../materials.js';
import { decodeArray, planeNames } from '../study.js';
import { drawMesh, drawLines, tooltip, SERIES, fmtTick } from './charts.js';

const QUANTITIES = [
  ['mat', 'Materials'],
  ['mesh', 'Mesh'],
  ['Ec', 'Conduction-band edge E_c − E_F'],
  ['Ev', 'Valence-band edge E_v − E_F'],
  ['potential', 'Electrostatic potential φ'],
  ['electron_density', 'Electron density n'],
  ['hole_density', 'Hole density p'],
  ['psi', 'Subband probability |ψ|²'],
];
const CARRIER_LABEL = { electron: 'Electrons', hole: 'Holes' };

export class ResultsPanel {
  constructor(host, { store, compute, stop, exportMatrices }) {
    this.store = store;
    this.host = host;
    this.quantity = 'Ec';
    this.point = -1;      // bias point index (-1: last)
    this.state = '';      // 'carrier/valley/n' for |psi|^2
    this.zoom = 'channel'; // 'channel' (semiconductor and its surroundings) or 'all'
    this.cache = new Map();

    const sel = (cls, onchange) => h('select', { class: `inp rsel ${cls}`, onchange });
    this.qSel = sel('q', () => { this.quantity = this.qSel.value; this.draw(); });
    this.bSel = sel('b', () => { this.point = +this.bSel.value; this.fillStates(); this.draw(); });
    this.sSel = sel('s', () => { this.state = this.sSel.value; this.quantity = 'psi'; this.qSel.value = 'psi'; this.draw(); });
    this.summary = h('span', { class: 'res-summary' });
    this.zoomSel = sel('z', () => { this.zoom = this.zoomSel.value; this.draw(); });
    this.zoomSel.append(h('option', { value: 'channel' }, 'Channel'), h('option', { value: 'all' }, 'Whole cut'));
    const tb = (label, cls, title, onclick) => h('button', { class: `pybtn ${cls}`, type: 'button', title, onclick }, label);
    this.runBtn = tb('Compute', 'run', 'Solve the selected physics interface', compute);
    this.stopBtn = tb('Stop', '', 'Stop the running computation', stop);
    this.stopBtn.disabled = true;
    this.npzBtn = tb('Export H, S', '', 'Save the sparse Hamiltonian and overlap matrices of this bias point (.npz)',
      () => exportMatrices(this.point));
    this.maxBtn = tb('Expand', '', 'Use the whole column for the results (hide the Graphics window)', () => this.toggleMax());
    const toolbar = h('div', { class: 'py-toolbar res-toolbar' }, this.runBtn, this.stopBtn, this.maxBtn, this.npzBtn, h('span', { class: 'tsep' }),
      h('label', { class: 'res-lab' }, 'Plot'), this.qSel, h('label', { class: 'res-lab' }, 'V_g'), this.bSel,
      h('label', { class: 'res-lab' }, 'State'), this.sSel, h('label', { class: 'res-lab' }, 'View'), this.zoomSel,
      h('span', { class: 'tsep' }), this.summary);

    this.mapCanvas = h('canvas', { class: 'res-canvas' });
    this.dispCanvas = h('canvas', { class: 'res-canvas' });
    this.cvCanvas = h('canvas', { class: 'res-canvas' });
    this.nCanvas = h('canvas', { class: 'res-canvas' });
    this.mapBox = h('div', { class: 'res-map' }, this.mapCanvas);
    this.dispView = null;    // zoomed window of the subband plot {x, y}, or null for all data
    const zb = (label, title, onclick) => h('button', { class: 'zbtn', type: 'button', title, onclick }, label);
    this.zoomReset = zb('Reset', 'Show all (double-click the plot)', () => this.setDispView(null));
    this.band = h('div', { class: 'zoom-band', hidden: true });
    this.dispTitle = h('span', null, 'Subbands E(kₓ)');
    this.dispBox = h('div', { class: 'res-plot' }, h('div', { class: 'res-title' }, this.dispTitle,
      h('span', { class: 'zoom-tools' },
        zb('+', 'Zoom in', () => this.zoomBy(1 / 1.5)), zb('−', 'Zoom out', () => this.zoomBy(1.5)), this.zoomReset,
        h('span', { class: 'zoom-hint' }, 'scroll: zoom (Shift: energy only) · drag: box · Shift-drag: pan · double-click: all'))),
    this.dispCanvas, this.band);
    this.cvBox = h('div', { class: 'res-plot' }, h('div', { class: 'res-title' }, 'Gate capacitance'), this.cvCanvas);
    this.nBox = h('div', { class: 'res-plot' }, h('div', { class: 'res-title' }, 'Carriers per length'), this.nCanvas);
    this.empty = h('div', { class: 'res-empty' });
    this.body = h('div', { class: 'res-body' }, this.mapBox, h('div', { class: 'res-side' }, this.dispBox, this.cvBox, this.nBox));
    host.append(toolbar, this.empty, this.body);
    this.mapTip = tooltip(this.mapBox);
    this.dispTip = tooltip(this.dispBox);
    this.cvTip = tooltip(this.cvBox);
    this.nTip = tooltip(this.nBox);
    for (const [cv, tip, key] of [[this.mapCanvas, this.mapTip, 'map'], [this.dispCanvas, this.dispTip, 'disp'],
      [this.cvCanvas, this.cvTip, 'cv'], [this.nCanvas, this.nTip, 'n']]) {
      cv.addEventListener('mousemove', (e) => this.hover(key, e, tip));
      cv.addEventListener('mouseleave', () => tip.hide());
    }
    this.zoomEvents();
    new ResizeObserver(() => {
      // narrow panels: map on top, plots side by side underneath
      this.body.classList.toggle('narrow', this.body.clientWidth < 760);
      this.draw();
    }).observe(this.body);
    store.on('results', () => { this.cache.clear(); this.geo = null; this.point = -1; this.dispView = null; this.refresh(); });
    store.on('cutmesh', () => { if (!this.result) { this.geo = null; this.refresh(); } });
    this.refresh();
  }

  toggleMax(on) {
    const center = this.host.closest('.center');
    if (!center) return;
    const max = center.classList.toggle('results-max', on);
    this.maxBtn.classList.toggle('on', max);
    this.maxBtn.textContent = max ? 'Restore' : 'Expand';
    requestAnimationFrame(() => this.draw());
  }

  setBusy(busy) {
    this.runBtn.disabled = busy;
    this.stopBtn.disabled = !busy;
  }

  // ------------------------------------------------------------ zooming the subband plot

  setDispView(v) {
    this.dispView = v;
    this.zoomReset.disabled = !v;
    this.draw();
  }

  /** Zoom the subband plot by factor f (< 1: in) about a data point (default: the centre). */
  zoomBy(f, at = null, energyOnly = false) {
    const fr = this.dispHover?.frame;
    if (!fr) return;
    const v = this.dispView || { x: fr.x, y: fr.y };
    const cx = at ? at[0] : (v.x[0] + v.x[1]) / 2;
    const cy = at ? at[1] : (v.y[0] + v.y[1]) / 2;
    const sx = energyOnly ? 1 : f;
    const nv = {
      x: [cx + (v.x[0] - cx) * sx, cx + (v.x[1] - cx) * sx],
      y: [cy + (v.y[0] - cy) * f, cy + (v.y[1] - cy) * f],
    };
    // zooming out past all data returns to the automatic view
    const a = fr.auto;
    if (nv.x[0] <= a.x[0] && nv.x[1] >= a.x[1] && nv.y[0] <= a.y[0] && nv.y[1] >= a.y[1]) this.setDispView(null);
    else if (nv.x[1] - nv.x[0] > 1e-9 && nv.y[1] - nv.y[0] > 1e-7) this.setDispView(nv);
  }

  /** Canvas pixel -> data coordinates of the subband plot. */
  dataAt(e) {
    const fr = this.dispHover?.frame;
    if (!fr) return null;
    const r = this.dispCanvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    return {
      px, py, inside: px >= fr.left && px <= fr.left + fr.width && py >= fr.top && py <= fr.top + fr.height,
      x: fr.x[0] + ((px - fr.left) / fr.width) * (fr.x[1] - fr.x[0]),
      y: fr.y[1] - ((py - fr.top) / fr.height) * (fr.y[1] - fr.y[0]),
    };
  }

  zoomEvents() {
    const cv = this.dispCanvas;
    cv.addEventListener('wheel', (e) => {
      const d = this.dataAt(e);
      if (!d?.inside) return;
      e.preventDefault();
      this.zoomBy(Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.002))), [d.x, d.y], e.shiftKey);
    }, { passive: false });
    cv.addEventListener('dblclick', () => this.setDispView(null));
    cv.addEventListener('pointerdown', (e) => {
      const d0 = this.dataAt(e);
      if (!d0?.inside || e.button !== 0) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      const fr = this.dispHover.frame;
      const v0 = this.dispView || { x: fr.x, y: fr.y };
      const pan = e.shiftKey;
      let d1 = d0;
      const move = (ev) => {
        d1 = this.dataAt(ev);
        this.dispTip.hide();
        if (pan) {
          const dx = d1.x - d0.x;
          const dy = d1.y - d0.y;
          this.dispView = { x: [v0.x[0] - dx, v0.x[1] - dx], y: [v0.y[0] - dy, v0.y[1] - dy] };
          this.zoomReset.disabled = false;
          this.draw();
          return;
        }
        const off = this.dispCanvas.offsetTop;
        Object.assign(this.band.style, {
          left: `${this.dispCanvas.offsetLeft + Math.min(d0.px, d1.px)}px`, top: `${off + Math.min(d0.py, d1.py)}px`,
          width: `${Math.abs(d1.px - d0.px)}px`, height: `${Math.abs(d1.py - d0.py)}px`,
        });
        this.band.hidden = false;
      };
      const up = () => {
        cv.removeEventListener('pointermove', move);
        cv.removeEventListener('pointerup', up);
        cv.removeEventListener('pointercancel', up);
        this.band.hidden = true;
        if (pan || !d1) return;
        if (Math.abs(d1.px - d0.px) > 6 && Math.abs(d1.py - d0.py) > 6) {
          this.setDispView({ x: [Math.min(d0.x, d1.x), Math.max(d0.x, d1.x)], y: [Math.min(d0.y, d1.y), Math.max(d0.y, d1.y)] });
        }
      };
      cv.addEventListener('pointermove', move);
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', up);
    });
  }

  get result() { return this.store.results?.result || null; }

  get pt() {
    const r = this.result;
    if (!r) return null;
    return r.points[this.point < 0 ? r.points.length - 1 : this.point];
  }

  refresh() {
    const r = this.result;
    const preview = !r && this.store.cutMesh;
    this.npzBtn.disabled = !this.store.results?.job;
    this.empty.hidden = !!(r || preview);
    this.body.hidden = !(r || preview);
    this.body.classList.toggle('preview', !!preview);
    this.geo = null;
    if (!r && !preview) {
      this.empty.replaceChildren(
        h('b', null, 'No results yet.'),
        ' Add a physics interface (Physics tab → Add Physics), set it up in the Model Builder, then press Compute. '
        + 'The solver runs on your computer (start it with ', h('code', null, 'uv run serve.py'), ') or on a group server.');
      this.summary.textContent = '';
      return;
    }
    if (preview) {
      this.quantity = this.quantity === 'mat' ? 'mat' : 'mesh';
      this.fromPreview = true;
      this.qSel.replaceChildren(...QUANTITIES.slice(0, 2).map(([k, l]) => h('option', { value: k, selected: k === this.quantity }, l)));
      this.bSel.replaceChildren();
      this.sSel.replaceChildren();
      this.bSel.disabled = this.sSel.disabled = true;
      this.draw();
      return;
    }
    if (this.fromPreview) { this.quantity = 'Ec'; this.fromPreview = false; }   // the preview chose Mesh; show a solution
    const carriers = Object.keys(r.points[0].subbands);
    this.qSel.replaceChildren(...QUANTITIES
      .filter(([k]) => !k.endsWith('_density') || carriers.includes(k.split('_')[0]))
      .map(([k, l]) => h('option', { value: k, selected: k === this.quantity }, l)));
    if (![...this.qSel.options].some((o) => o.value === this.quantity)) this.quantity = 'Ec';
    this.qSel.value = this.quantity;
    this.bSel.replaceChildren(...r.points.map((p, i) => h('option', { value: i, selected: i === (this.point < 0 ? r.points.length - 1 : this.point) },
      `${fmtTick(p.gate_voltage)} V${p.maps ? '' : ' (no maps)'}`)));
    this.bSel.disabled = r.points.length < 1;
    this.fillStates();
    this.draw();
  }

  fillStates() {
    const p = this.pt;
    const opts = [];
    if (p) {
      for (const [c, sb] of Object.entries(p.subbands)) {
        sb.valleys.forEach((v, vi) => v.wavefunctions.forEach((_, n) => {
          const E = v.E[n];
          opts.push([`${c}/${vi}/${n}`, `${c === 'electron' ? 'e' : 'h'} · ${v.name} · #${n + 1}  (${fmtMeV(E)})`]);
        }));
      }
    }
    if (!opts.some(([k]) => k === this.state)) this.state = opts[0]?.[0] || '';
    this.sSel.replaceChildren(...opts.map(([k, l]) => h('option', { value: k, selected: k === this.state }, l)));
    this.sSel.disabled = !opts.length;
  }

  meshArgs(g) {
    return { pts: g.pts, tris: g.tris, triMat: g.triMat, triPart: g.triPart, matColors: g.colors, cache: g, labels: g.names.axes,
      stretch: g.plane === 'xz' ? 6 : 1 };
  }

  decoded(key, obj) {
    if (!obj) return null;
    if (!this.cache.has(key)) this.cache.set(key, decodeArray(obj));
    return this.cache.get(key);
  }

  /** The cut mesh being shown: from the results, or the preview built before solving. */
  geometry() {
    if (this.geo) return this.geo;
    const r = this.result;
    let g;
    if (r) {
      const M = r.device.mesh;
      const pts = this.decoded('pts', M.pts).data;
      const tris = this.decoded('tris', M.tris).data;
      const triMat = this.decoded('tmat', M.tri_mat).data;
      const triPart = this.decoded('tpart', M.tri_part).data;
      g = { pts, tris, triMat, triPart, materials: M.materials, nv: pts.length / 2, nt: tris.length / 3, x0: M.x, plane: r.device.plane };
    } else {
      const m = this.store.cutMesh;
      const parts = m.parts.map((id) => this.store.part(id));
      const materials = [...new Set(parts.map((p) => p?.material || 'Air'))];
      const partMat = parts.map((p) => materials.indexOf(p?.material || 'Air'));
      const triPart = Int32Array.from(m.part);
      g = {
        pts: Float32Array.from(m.pts), tris: Int32Array.from(m.tris), triPart,
        triMat: triPart.map((k) => (k >= 0 ? partMat[k] : -1)), materials, nv: m.nv, nt: m.nt, x0: m.x0, qmin: m.qmin,
        plane: m.plane,
      };
    }
    g.names = planeNames(g.plane);
    g.colors = g.materials.map((m) => MATERIAL_MAP[m]?.color || '#bbbbbb');
    const semi = new Set(g.materials.map((m, i) => (MATERIAL_MAP[m]?.category === 'semiconductor' ? i : -1)).filter((i) => i >= 0));
    g.full = bbox(g.pts, g.tris, () => true);
    g.channel = bbox(g.pts, g.tris, (t) => semi.has(g.triMat[t]));
    if (g.channel) {
      const [a, b, c, d] = g.channel;
      const my = Math.max(3, 0.5 * (b - a)), mz = Math.max(3, 0.5 * (d - c));
      g.channel = [Math.max(g.full[0], a - my), Math.min(g.full[1], b + my), Math.max(g.full[2], c - mz), Math.min(g.full[3], d + mz)];
    }
    this.geo = g;
    return g;
  }

  draw() {
    const r = this.result;
    if (this.body.hidden) return;
    const g = (r || this.store.cutMesh) ? this.geometry() : null;
    if (!g) return;
    const view = (this.zoom === 'channel' && g.channel) || g.full;
    const q = this.quantity;
    if (!r) {
      // mesh preview: no solution yet
      this.summary.textContent = `Mesh of the ${g.names.title} at ${g.names.normal} = ${fmtTick(+g.x0.toFixed(3))} nm: ${g.nv.toLocaleString()} vertices, `
        + `${g.nt.toLocaleString()} triangles, worst quality ${g.qmin.toFixed(2)}. Press Compute to solve on it.`;
      this.summary.classList.remove('warn');
      this.cvBox.hidden = this.nBox.hidden = this.dispBox.hidden = true;
      this.hit = drawMesh(this.mapCanvas, { ...this.meshArgs(g), field: null, scale: 'mat', edges: q === 'mesh', view });
      this.mapInfo = { g, field: null, q, unit: '' };
      return;
    }
    this.dispBox.hidden = false;
    const p = this.pt;
    const bi = this.point < 0 ? r.points.length - 1 : this.point;
    const line = Object.entries(p.line_density).map(([c, v]) => `${fmtTick(+v.toPrecision(3))} ${c === 'electron' ? 'electrons' : 'holes'} ${g.names.per}`).join(', ');
    this.dispTitle.textContent = `Subbands E(${g.names.k})`;
    this.summary.textContent = `${g.names.normal} = ${fmtTick(+g.x0.toFixed(3))} nm · ${g.nv.toLocaleString()} vertices · V_g = ${fmtTick(p.gate_voltage)} V · ${line} · `
      + `${p.converged ? `converged in ${p.iterations} iterations` : `NOT converged after ${p.iterations} iterations`} · ${p.seconds} s`;
    this.summary.classList.toggle('warn', !p.converged);

    // ---- map
    let field = null;
    let scale = 'mat';
    let range = [0, 1];
    let unit = '';
    let mask = null;
    if (q !== 'mat' && q !== 'mesh' && p.maps) {
      if (q === 'psi') {
        const [c, vi, n] = this.state.split('/');
        const v = p.subbands[c]?.valleys[+vi];
        field = v ? this.decoded(`psi/${bi}/${this.state}`, v.wavefunctions[+n]) : null;
        scale = 'seq';
        unit = '|ψ|² (nm⁻²)';
        if (field) range = [0, maxOf(field.data)];
        mask = (x) => x > 1e-3 * range[1];
      } else if (p.maps[q]) {
        field = this.decoded(`${q}/${bi}`, p.maps[q]);
        if (q === 'Ec' || q === 'Ev') {
          const m = Math.max(0.05, absMax(field.data));
          scale = 'div'; range = [-m, m]; unit = 'eV';
        } else if (q === 'potential') {
          scale = 'seq'; range = minMax(field.data); unit = 'V';
        } else {
          const hi = maxOf(field.data);
          scale = 'log'; range = [Math.max(hi * 1e-4, 1e10), Math.max(hi, 1e11)]; unit = 'cm⁻³';
          mask = (x) => x > range[0];
        }
      }
    }
    this.hit = drawMesh(this.mapCanvas, { ...this.meshArgs(g), field: field?.data || null, scale, range, unit, mask, edges: q === 'mesh', view });
    this.mapInfo = { g, field, q, unit };

    // ---- dispersion
    const series = [];
    const legend = [];
    let vcount = 0;
    for (const [c, sb] of Object.entries(p.subbands)) {
      sb.valleys.forEach((v) => {
        const color = SERIES[vcount % SERIES.length];
        vcount++;
        if (!v.kx || !v.dispersion?.length) return;
        legend.push({ name: `${c === 'hole' ? 'h' : 'e'}: ${v.name}`, color });
        v.dispersion.forEach((E, n) => series.push({ name: `${v.name} #${n + 1}`, color, x: v.kx, y: E, carrier: c }));
      });
    }
    this.dispHover = drawLines(this.dispCanvas, series, {
      xlabel: `${this.geometry().names.k} (nm⁻¹)`, ylabel: 'E − E_F (eV)', hline: { y: 0, label: 'E_F' },
      legend: legend.length > 1 ? legend.slice(0, 6) : [], view: this.dispView,
    });
    this.zoomReset.disabled = !this.dispView;
    this.npzBtn.disabled = !this.store.results?.job;

    // ---- sweep plots
    const sweep = r.points.length > 1;
    this.cvBox.hidden = !sweep;
    this.nBox.hidden = !sweep;
    if (sweep && r.cv) {
      const sel = r.cv.V.map((V, i) => (i === bi ? r.cv.C[i] : NaN));
      this.cvHover = drawLines(this.cvCanvas, [
        { name: 'C', color: SERIES[0], x: r.cv.V, y: r.cv.C, markers: true },
        { name: 'selected', color: SERIES[1], x: r.cv.V, y: sel, markers: true },
      ], { xlabel: 'V_g (V)', ylabel: 'C (aF/nm)', yzero: true });
      const ns = [];
      const leg = [];
      Object.keys(p.line_density).forEach((c, k) => {
        const y = r.points.map((pp) => pp.line_density[c]);
        ns.push({ name: CARRIER_LABEL[c], color: SERIES[k], x: r.cv.V, y, markers: true });
        leg.push({ name: CARRIER_LABEL[c], color: SERIES[k] });
      });
      this.nHover = drawLines(this.nCanvas, ns, { xlabel: 'V_g (V)', ylabel: `carriers ${this.geometry().names.per}`, ylog: true, legend: leg.length > 1 ? leg : [] });
    }
  }

  hover(key, e, tip) {
    if (key === 'map') {
      const hit = this.hit?.(e.clientX, e.clientY);
      if (!hit) return tip.hide();
      const { g, field, q, unit } = this.mapInfo;
      const mat = hit.mat >= 0 ? (MATERIAL_MAP[g.materials[hit.mat]]?.name || g.materials[hit.mat]) : 'vacuum';
      let val = '';
      if (field && Number.isFinite(hit.value)) {
        val = q === 'psi' ? '' : `<br><b>${esc(fmtTick(+hit.value.toPrecision(4)))}</b> ${esc(unit)}`;
      }
      const [la, lb] = g.names.axes;
      tip.show(hit.px, hit.py, `${la} ${hit.y.toFixed(2)} nm, ${lb} ${hit.z.toFixed(2)} nm<br>${esc(mat)}${val}`);
      return;
    }
    const fn = { disp: this.dispHover, cv: this.cvHover, n: this.nHover }[key];
    const r = fn?.(e.clientX, e.clientY);
    if (!r) return tip.hide();
    const txt = key === 'disp'
      ? `${esc(r.s.name)}<br>${esc(this.geometry().names.k)} ${esc(r.x.toFixed(3))} nm⁻¹, <b>${esc(fmtMeV(r.y))}</b>`
      : key === 'cv' ? `V_g ${esc(fmtTick(r.x))} V<br><b>${esc(fmtTick(+r.y.toPrecision(3)))}</b> aF/nm`
        : `${esc(r.s.name)}, V_g ${esc(fmtTick(r.x))} V<br><b>${esc(fmtTick(+r.y.toPrecision(3)))}</b> /nm`;
    tip.show(r.px, r.py, txt);
  }
}

/** [y0, y1, z0, z1] of the triangles t with keep(t), or null. */
function bbox(P, T, keep) {
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (let t = 0; t < T.length / 3; t++) {
    if (!keep(t)) continue;
    for (let k = 0; k < 3; k++) {
      const i = T[3 * t + k];
      const y = P[2 * i], z = P[2 * i + 1];
      if (y < a) a = y; if (y > b) b = y;
      if (z < c) c = z; if (z > d) d = z;
    }
  }
  return b >= a ? [a, b, c, d] : null;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Text from the server or a material database, made safe for innerHTML. */
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ESC[c]);

function fmtMeV(E) {
  if (!Number.isFinite(E)) return '—';
  return `${E >= 0 ? '+' : '−'}${Math.abs(E * 1000).toFixed(1)} meV`;
}
function maxOf(d) { let m = 0; for (const v of d) if (v > m) m = v; return m; }
function absMax(d) { let m = 0; for (const v of d) if (Number.isFinite(v) && Math.abs(v) > m) m = Math.abs(v); return m; }
function minMax(d) {
  let lo = Infinity, hi = -Infinity;
  for (const v of d) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return hi > lo ? [lo, hi] : [lo - 1, hi + 1];
}
