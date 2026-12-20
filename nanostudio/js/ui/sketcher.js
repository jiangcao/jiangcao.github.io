// Cross-section editor for Profile parts: draw and edit the outline and holes of a 2-D
// section (points with optional corner radii), see neighbouring parts in the same plane,
// and apply it to the part.
import { h, fmtNum, round, parseNum, fmtInput } from '../util.js';
import { ICONS } from './icons.js';
import {
  loopPieces, samplePieces, validateProfile, profileArea, profileBox, PROFILE_PRESETS, sectionOutlines,
  signedArea, tidyLoop,
} from '../profile.js';
import { frameOf, localHalf } from '../geometry.js';

const AXIS_NAME = (v) => (v[0] ? (v[0] > 0 ? 'x' : '−x') : v[1] ? (v[1] > 0 ? 'y' : '−y') : v[2] > 0 ? 'z' : '−z');
const worldAxis = (v) => v.findIndex((x) => x !== 0);
const clone = (x) => JSON.parse(JSON.stringify(x));
const HANDLE = 6; // px

export class Sketcher {
  constructor(store) {
    this.store = store;
    this.el = null;
  }

  // ------------------------------------------------------------------ open / close

  open(partId) {
    const part = this.store.part(partId);
    if (!part || part.type !== 'profile') return;
    this.partId = partId;
    this.loops = [clone(part.params.outer), ...clone(part.params.holes || [])].map((l) => l.map(([a, b, r]) => [a, b, r || 0]));
    this.history = [];
    this.future = [];
    this.sel = null; // { loop, index }
    this.tool = 'select';
    this.drawAs = 'outline';
    this.draft = null;
    this.snap = true;
    this.showOthers = true;
    this.hover = null;
    this.build(part);
    this.fit();
    this.refresh();
  }

  close() {
    if (!this.el) return;
    window.removeEventListener('keydown', this.onKey, true);
    this.ro?.disconnect();
    this.el.remove();
    this.el = null;
  }

  apply() {
    const err = this.error();
    if (err) return;
    const [outer, ...holes] = this.loops.map((l) => tidyLoop(l));
    this.store.setProfile(this.partId, outer, holes);
    this.close();
  }

  // ------------------------------------------------------------------ editing helpers

  checkpoint() {
    this.history.push(JSON.stringify(this.loops));
    if (this.history.length > 200) this.history.shift();
    this.future = [];
  }

  undo() {
    if (!this.history.length) return;
    this.future.push(JSON.stringify(this.loops));
    this.loops = JSON.parse(this.history.pop());
    this.sel = null;
    this.refresh();
  }

  redo() {
    if (!this.future.length) return;
    this.history.push(JSON.stringify(this.loops));
    this.loops = JSON.parse(this.future.pop());
    this.sel = null;
    this.refresh();
  }

  profile() {
    return { outer: this.loops[0] || [], holes: this.loops.slice(1) };
  }

  error() {
    return this.loops.length ? validateProfile(this.profile()) : 'Draw an outline first';
  }

  setLoops(loops) {
    this.checkpoint();
    this.loops = loops;
    this.sel = null;
    this.refresh();
  }

  transform(fn) {
    this.setLoops(this.loops.map((l) => {
      const out = l.map(([a, b, r]) => [...fn(a, b), r]);
      return signedArea(out) * signedArea(l) < 0 ? out.reverse() : out; // keep the winding
    }));
  }

  // ------------------------------------------------------------------ DOM

  build(part) {
    const f = frameOf(part);
    this.axisA = AXIS_NAME(f.a);
    this.axisB = AXIS_NAME(f.b);
    this.axisC = AXIS_NAME(f.c);

    const tool = (key, label, icon, title) => h('button', {
      class: 'sk-tool', type: 'button', title, 'data-tool': key,
      onclick: () => { this.tool = key; this.draft = null; this.refresh(); },
    }, h('span', { class: 'sk-tool-icon', html: icon }), label);
    this.toolBtns = [
      tool('select', 'Select', SK_ICONS.select, 'Select and drag points; click + on an edge to add a point (V)'),
      tool('polygon', 'Polygon', SK_ICONS.polygon, 'Click points; click the first point or press Enter to close (P)'),
      tool('rect', 'Rectangle', SK_ICONS.rect, 'Drag from corner to corner (R)'),
      tool('circle', 'Circle', SK_ICONS.circle, 'Drag from the centre out (C)'),
    ];
    this.drawAsSeg = h('div', { class: 'seg' }, [['outline', 'Outline'], ['hole', 'Hole']].map(([k, l]) =>
      h('button', { type: 'button', 'data-as': k, onclick: () => { this.drawAs = k; this.refresh(); } }, l)));

    this.canvas = h('canvas', { class: 'sk-canvas' });
    this.coords = h('div', { class: 'sk-coords' });
    this.side = h('div', { class: 'sk-side' });
    this.status = h('div', { class: 'sk-status' });
    this.applyBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => this.apply() }, 'Apply');

    const dialog = h('div', { class: 'sk-dialog', role: 'dialog', 'aria-label': 'Cross-section editor' },
      h('div', { class: 'sk-head' },
        h('span', { class: 'sk-head-icon', html: ICONS.profile }),
        h('div', null, h('b', null, `Cross-section of “${part.name}”`),
          h('div', { class: 'sk-sub' }, `Plane ${this.axisA}–${this.axisB}, swept along ${this.axisC} for ${fmtNum(part.params.L)} nm. Lengths in nm, origin at the part centre.`)),
        h('div', { class: 'sk-head-tools' },
          h('button', { class: 'tbtn', type: 'button', title: 'Undo (Ctrl/⌘ Z)', html: ICONS.undo, onclick: () => this.undo() }),
          h('button', { class: 'tbtn', type: 'button', title: 'Redo (Ctrl/⌘ Shift Z)', html: ICONS.redo, onclick: () => this.redo() }),
          h('button', { class: 'tbtn', type: 'button', title: 'Fit the view (F)', html: ICONS.zoomExtents, onclick: () => { this.fit(); this.draw(); } }))),
      h('div', { class: 'sk-body' },
        h('div', { class: 'sk-toolbar' }, ...this.toolBtns, h('div', { class: 'sk-draw-as' }, h('span', null, 'New shape is'), this.drawAsSeg)),
        h('div', { class: 'sk-canvas-wrap' }, this.canvas, this.coords),
        this.side),
      h('div', { class: 'sk-foot' }, this.status,
        h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'), this.applyBtn));
    this.el = h('div', { class: 'sk-overlay' }, dialog);
    document.body.append(this.el);

    this.ctx = this.canvas.getContext('2d');
    this.context = this.neighbours(part);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas.parentElement);
    this.resize();

    this.canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.pointerUp(e));
    this.canvas.addEventListener('dblclick', (e) => this.dblClick(e));
    this.canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.onKey = (e) => this.key(e);
    window.addEventListener('keydown', this.onKey, true);
  }

  /** Cross-sections of the other parts that this profile's plane passes through. */
  neighbours(part) {
    const f = frameOf(part);
    const ka = worldAxis(f.a), kb = worldAxis(f.b), kc = worldAxis(f.c);
    const c0 = [part.params.cx, part.params.cy, part.params.cz];
    const half = localHalf(part)[2];
    const out = [];
    for (const q of this.store.parts) {
      if (q.id === part.id || q.visible === false) continue;
      const qc = [q.params.cx, q.params.cy, q.params.cz];
      let ab;
      if (q.type === 'block') {
        const S = [q.params.sx, q.params.sy, q.params.sz];
        if (Math.abs(qc[kc] - c0[kc]) > S[kc] / 2 + half) continue;
        ab = [S[ka] / 2, S[kb] / 2];
      } else {
        const g = frameOf(q);
        if (worldAxis(g.c) !== kc || worldAxis(g.a) !== ka) continue;
        const qh = localHalf(q);
        if (Math.abs(qc[kc] - c0[kc]) > qh[2] + half) continue;
        ab = [qh[0], qh[1]];
      }
      const oa = (qc[ka] - c0[ka]) * f.a[ka];
      const ob = (qc[kb] - c0[kb]) * f.b[kb];
      const lines = sectionOutlines(q, oa, ob, ab);
      if (lines.length) out.push({ name: q.name, lines, at: [oa, ob + ab[1]] });
    }
    return out;
  }

  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = Math.max(50, r.width);
    this.H = Math.max(50, r.height);
    this.canvas.width = this.W * dpr;
    this.canvas.height = this.H * dpr;
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.scale) this.fit();
    this.draw();
  }

  fit() {
    const pts = this.loops.flat();
    for (const c of this.showOthers ? this.context || [] : []) for (const l of c.lines) pts.push(...l);
    if (!pts.length) { this.scale = 20; this.center = [0, 0]; return; }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs) || 10, hgt = Math.max(...ys) - Math.min(...ys) || 10;
    this.center = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2];
    this.scale = Math.min((this.W || 600) / (w * 1.25), (this.H || 400) / (hgt * 1.25));
  }

  // world (nm) <-> screen (px)
  toScreen([a, b]) { return [this.W / 2 + (a - this.center[0]) * this.scale, this.H / 2 - (b - this.center[1]) * this.scale]; }
  toWorld(x, y) { return [this.center[0] + (x - this.W / 2) / this.scale, this.center[1] - (y - this.H / 2) / this.scale]; }

  gridStep() {
    const target = 60 / this.scale; // ~60 px between major lines
    const p = 10 ** Math.floor(Math.log10(target));
    const m = target / p;
    return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
  }

  snapStep() { return this.gridStep() / 5; }

  snapPoint([a, b], free) {
    if (!this.snap || free) return [round(a, 4), round(b, 4)];
    const s = this.snapStep();
    return [round(Math.round(a / s) * s, 4), round(Math.round(b / s) * s, 4)];
  }

  // ------------------------------------------------------------------ hit testing

  hit(x, y) {
    for (let li = this.loops.length - 1; li >= 0; li--) {
      const l = this.loops[li];
      for (let i = 0; i < l.length; i++) {
        const [sx, sy] = this.toScreen(l[i]);
        if (Math.abs(sx - x) <= HANDLE + 2 && Math.abs(sy - y) <= HANDLE + 2) return { kind: 'vertex', loop: li, index: i };
      }
    }
    if (this.tool === 'select') {
      for (let li = this.loops.length - 1; li >= 0; li--) {
        const l = this.loops[li];
        for (let i = 0; i < l.length; i++) {
          const m = this.toScreen([(l[i][0] + l[(i + 1) % l.length][0]) / 2, (l[i][1] + l[(i + 1) % l.length][1]) / 2]);
          if (Math.hypot(m[0] - x, m[1] - y) <= HANDLE + 2) return { kind: 'mid', loop: li, index: i };
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ pointer

  pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  pointerDown(e) {
    const [x, y] = this.pos(e);
    this.canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey && this.tool === 'select')) {
      this.drag = { kind: 'pan', x, y, center: [...this.center] };
      return;
    }
    const w = this.snapPoint(this.toWorld(x, y), e.altKey);
    if (this.tool === 'select') {
      const hit = this.hit(x, y);
      if (hit?.kind === 'vertex') {
        this.checkpoint();
        this.sel = { loop: hit.loop, index: hit.index };
        this.drag = { kind: 'vertex', moved: false };
      } else if (hit?.kind === 'mid') {
        this.checkpoint();
        const l = this.loops[hit.loop];
        const a = l[hit.index], b = l[(hit.index + 1) % l.length];
        l.splice(hit.index + 1, 0, [round((a[0] + b[0]) / 2, 4), round((a[1] + b[1]) / 2, 4), 0]);
        this.sel = { loop: hit.loop, index: hit.index + 1 };
        this.drag = { kind: 'vertex', moved: true };
      } else {
        this.sel = null;
        this.drag = { kind: 'pan', x, y, center: [...this.center] };
      }
      this.refresh();
    } else if (this.tool === 'polygon') {
      if (!this.draft) this.draft = { kind: 'polygon', pts: [w] };
      else {
        const first = this.toScreen(this.draft.pts[0]);
        if (this.draft.pts.length >= 3 && Math.hypot(first[0] - x, first[1] - y) <= HANDLE + 3) this.finishDraft();
        else this.draft.pts.push(w);
      }
      this.draw();
    } else {
      this.draft = { kind: this.tool, start: w, end: w };
      this.draw();
    }
  }

  pointerMove(e) {
    const [x, y] = this.pos(e);
    const raw = this.toWorld(x, y);
    const w = this.snapPoint(raw, e.altKey);
    this.cursor = w;
    this.coords.textContent = `${this.axisA} ${fmtNum(w[0])}   ${this.axisB} ${fmtNum(w[1])} nm${this.snap && !e.altKey ? `   (snap ${fmtNum(this.snapStep())})` : ''}`;
    const d = this.drag;
    if (d?.kind === 'pan') {
      this.center = [d.center[0] - (x - d.x) / this.scale, d.center[1] + (y - d.y) / this.scale];
    } else if (d?.kind === 'vertex' && this.sel) {
      const v = this.loops[this.sel.loop][this.sel.index];
      v[0] = w[0];
      v[1] = w[1];
      d.moved = true;
      this.refreshSide();
    } else if (this.draft && this.draft.kind !== 'polygon') {
      this.draft.end = w;
    } else if (!d) {
      const hit = this.hit(x, y);
      this.canvas.style.cursor = this.tool !== 'select' ? 'crosshair' : hit ? (hit.kind === 'mid' ? 'copy' : 'move') : 'grab';
    }
    this.draw();
  }

  pointerUp() {
    const d = this.drag;
    this.drag = null;
    if (d?.kind === 'vertex' && !d.moved) this.history.pop(); // a click, not a change
    if (this.draft && this.draft.kind !== 'polygon') this.finishDraft();
    this.refresh();
  }

  dblClick(e) {
    if (this.tool === 'polygon' && this.draft?.pts.length >= 3) {
      this.draft.pts.pop(); // the second click of the double-click added a duplicate point
      this.finishDraft();
    }
  }

  wheel(e) {
    e.preventDefault();
    const [x, y] = this.pos(e);
    const before = this.toWorld(x, y);
    this.scale = Math.min(5000, Math.max(0.5, this.scale * Math.exp(-e.deltaY * 0.0015)));
    const after = this.toWorld(x, y);
    this.center = [this.center[0] + before[0] - after[0], this.center[1] + before[1] - after[1]];
    this.draw();
  }

  finishDraft() {
    const d = this.draft;
    this.draft = null;
    let loop = null;
    if (d.kind === 'polygon') {
      const pts = d.pts.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-9);
      if (pts.length >= 3) loop = pts.map(([a, b]) => [a, b, 0]);
    } else {
      const [a0, b0] = d.start, [a1, b1] = d.end;
      if (d.kind === 'rect' && Math.abs(a1 - a0) > 1e-6 && Math.abs(b1 - b0) > 1e-6) {
        const [l, r] = [Math.min(a0, a1), Math.max(a0, a1)];
        const [lo, hi] = [Math.min(b0, b1), Math.max(b0, b1)];
        loop = [[l, lo, 0], [r, lo, 0], [r, hi, 0], [l, hi, 0]];
      } else if (d.kind === 'circle') {
        const R = round(Math.hypot(a1 - a0, b1 - b0), 4);
        if (R > 1e-6) loop = [[a0 - R, b0 - R, R], [a0 + R, b0 - R, R], [a0 + R, b0 + R, R], [a0 - R, b0 + R, R]];
      }
    }
    if (!loop) { this.refresh(); return; }
    if (signedArea(loop) < 0) loop.reverse();
    this.checkpoint();
    if (this.drawAs === 'hole' && this.loops.length) {
      this.loops.push(loop);
      this.sel = { loop: this.loops.length - 1, index: 0 };
    } else {
      this.loops[0] = loop;
      this.sel = { loop: 0, index: 0 };
    }
    this.tool = 'select';
    this.refresh();
  }

  key(e) {
    if (!this.el) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName);
    e.stopPropagation(); // the app's shortcuts stay off while the editor is open
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (k === 'escape') {
      e.preventDefault();
      if (this.draft) { this.draft = null; this.draw(); } else this.close();
      return;
    }
    if (typing) return;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); this.redo(); return; }
    if (mod && k === 'enter') { e.preventDefault(); this.apply(); return; }
    if (k === 'enter' && this.draft?.kind === 'polygon') { e.preventDefault(); this.finishDraft(); return; }
    if ((k === 'delete' || k === 'backspace') && this.sel) { e.preventDefault(); this.deletePoint(); return; }
    const tools = { v: 'select', p: 'polygon', r: 'rect', c: 'circle' };
    if (!mod && tools[k]) { this.tool = tools[k]; this.draft = null; this.refresh(); return; }
    if (!mod && k === 'f') { this.fit(); this.draw(); }
  }

  deletePoint() {
    const { loop, index } = this.sel;
    const l = this.loops[loop];
    if (l.length <= 3) {
      if (loop > 0) { this.checkpoint(); this.loops.splice(loop, 1); this.sel = null; this.refresh(); }
      return;
    }
    this.checkpoint();
    l.splice(index, 1);
    this.sel = { loop, index: Math.min(index, l.length - 1) };
    this.refresh();
  }

  // ------------------------------------------------------------------ drawing

  draw() {
    const c = this.ctx;
    if (!c) return;
    const W = this.W, H = this.H;
    c.clearRect(0, 0, W, H);
    c.fillStyle = '#fbfcfe';
    c.fillRect(0, 0, W, H);
    // grid
    const step = this.gridStep();
    const minor = step / 5;
    const [a0, b1] = this.toWorld(0, 0);
    const [a1, b0] = this.toWorld(W, H);
    const lines = (s, color) => {
      c.strokeStyle = color;
      c.lineWidth = 1;
      c.beginPath();
      for (let a = Math.ceil(a0 / s) * s; a <= a1; a += s) { const x = Math.round(this.toScreen([a, 0])[0]) + 0.5; c.moveTo(x, 0); c.lineTo(x, H); }
      for (let b = Math.ceil(b0 / s) * s; b <= b1; b += s) { const y = Math.round(this.toScreen([0, b])[1]) + 0.5; c.moveTo(0, y); c.lineTo(W, y); }
      c.stroke();
    };
    if (minor * this.scale > 6) lines(minor, '#eef2f7');
    lines(step, '#dde4ee');
    // axes
    const [ox, oy] = this.toScreen([0, 0]);
    c.strokeStyle = '#9aa8bb';
    c.beginPath(); c.moveTo(0, oy); c.lineTo(W, oy); c.moveTo(ox, 0); c.lineTo(ox, H); c.stroke();
    c.fillStyle = '#7b8798';
    c.font = '11px ui-monospace, Menlo, monospace';
    c.fillText(`${this.axisA} →`, W - 44, Math.min(H - 6, Math.max(14, oy - 6)));
    c.fillText(`${this.axisB} ↑`, Math.min(W - 40, Math.max(6, ox + 6)), 14);
    for (let a = Math.ceil(a0 / step) * step; a <= a1; a += step) {
      if (Math.abs(a) < step / 2) continue;
      const [x] = this.toScreen([a, 0]);
      if (x > W - 56) continue; // keep clear of the axis name
      c.fillText(fmtNum(round(a, 6)), x + 3, Math.min(H - 4, Math.max(12, oy + 12)));
    }
    for (let b = Math.ceil(b0 / step) * step; b <= b1; b += step) {
      if (Math.abs(b) < step / 2) continue;
      const [, y] = this.toScreen([0, b]);
      if (y < 26) continue; // keep clear of the axis name
      c.fillText(fmtNum(round(b, 6)), Math.min(W - 30, Math.max(4, ox + 4)), y - 3);
    }
    // neighbouring parts
    if (this.showOthers) {
      c.setLineDash([4, 4]);
      c.strokeStyle = '#94a3b8';
      for (const n of this.context) {
        for (const l of n.lines) {
          c.beginPath();
          l.forEach((p, i) => { const [x, y] = this.toScreen(p); i ? c.lineTo(x, y) : c.moveTo(x, y); });
          c.closePath();
          c.stroke();
        }
      }
      c.setLineDash([]);
      c.fillStyle = '#94a3b8';
      c.font = '11px -apple-system, "Segoe UI", sans-serif';
      // one label per place: parts at the same spot (e.g. source and drain spacers) share it
      const labels = new Map();
      for (const n of this.context) {
        const [x, y] = this.toScreen(n.at);
        const key = `${Math.round(x / 24)},${Math.round(y / 14)}`;
        if (labels.has(key)) labels.get(key).names.push(n.name);
        else labels.set(key, { x, y, names: [n.name] });
      }
      for (const { x, y, names } of labels.values()) {
        const t = names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0];
        c.fillText(t, x - c.measureText(t).width / 2, y - 4);
      }
    }
    // the section (filled, holes cut out)
    const err = this.error();
    if (this.loops.length) {
      c.beginPath();
      for (const l of this.loops) {
        const pts = samplePieces(loopPieces(l));
        pts.forEach((p, i) => { const [x, y] = this.toScreen(p); i ? c.lineTo(x, y) : c.moveTo(x, y); });
        c.closePath();
      }
      c.fillStyle = err ? 'rgba(220, 38, 38, .10)' : 'rgba(37, 99, 235, .16)';
      c.fill('evenodd');
      c.strokeStyle = err ? '#dc2626' : '#1d4ed8';
      c.lineWidth = 2;
      c.stroke();
      // control polygons and handles
      this.loops.forEach((l, li) => {
        c.setLineDash([3, 3]);
        c.lineWidth = 1;
        c.strokeStyle = 'rgba(29, 78, 216, .45)';
        c.beginPath();
        l.forEach((p, i) => { const [x, y] = this.toScreen(p); i ? c.lineTo(x, y) : c.moveTo(x, y); });
        c.closePath();
        c.stroke();
        c.setLineDash([]);
        if (this.tool === 'select') {
          for (let i = 0; i < l.length; i++) {
            const [x, y] = this.toScreen([(l[i][0] + l[(i + 1) % l.length][0]) / 2, (l[i][1] + l[(i + 1) % l.length][1]) / 2]);
            c.fillStyle = '#fff';
            c.strokeStyle = '#93b4ea';
            c.beginPath(); c.arc(x, y, 4, 0, 2 * Math.PI); c.fill(); c.stroke();
            c.strokeStyle = '#2563eb';
            c.beginPath(); c.moveTo(x - 2.5, y); c.lineTo(x + 2.5, y); c.moveTo(x, y - 2.5); c.lineTo(x, y + 2.5); c.stroke();
          }
        }
        l.forEach((p, i) => {
          const [x, y] = this.toScreen(p);
          const selected = this.sel && this.sel.loop === li && this.sel.index === i;
          c.fillStyle = selected ? '#2563eb' : '#fff';
          c.strokeStyle = li ? '#b45309' : '#1d4ed8';
          c.lineWidth = 1.5;
          if (p[2] > 0) { c.beginPath(); c.arc(x, y, HANDLE - 1, 0, 2 * Math.PI); c.fill(); c.stroke(); } else {
            c.fillRect(x - HANDLE + 1, y - HANDLE + 1, 2 * HANDLE - 2, 2 * HANDLE - 2);
            c.strokeRect(x - HANDLE + 1, y - HANDLE + 1, 2 * HANDLE - 2, 2 * HANDLE - 2);
          }
        });
      });
      // lengths of the edges at the selected point
      if (this.sel) {
        const l = this.loops[this.sel.loop];
        const i = this.sel.index;
        c.font = '11px ui-monospace, Menlo, monospace';
        for (const [p, q] of [[l[(i + l.length - 1) % l.length], l[i]], [l[i], l[(i + 1) % l.length]]]) {
          const [x, y] = this.toScreen([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
          const t = `${fmtNum(round(Math.hypot(q[0] - p[0], q[1] - p[1]), 4))} nm`;
          const w = c.measureText(t).width + 8;
          c.fillStyle = 'rgba(17, 24, 39, .85)';
          c.fillRect(x - w / 2, y - 18, w, 15);
          c.fillStyle = '#fff';
          c.fillText(t, x - w / 2 + 4, y - 7);
        }
      }
    }
    // shape being drawn
    const d = this.draft;
    if (d) {
      c.strokeStyle = this.drawAs === 'hole' ? '#b45309' : '#16a34a';
      c.fillStyle = this.drawAs === 'hole' ? 'rgba(180, 83, 9, .08)' : 'rgba(22, 163, 74, .10)';
      c.lineWidth = 1.5;
      c.beginPath();
      if (d.kind === 'polygon') {
        const pts = [...d.pts, this.cursor || d.pts[d.pts.length - 1]];
        pts.forEach((p, i) => { const [x, y] = this.toScreen(p); i ? c.lineTo(x, y) : c.moveTo(x, y); });
        c.stroke();
        for (const p of d.pts) { const [x, y] = this.toScreen(p); c.fillRect(x - 3, y - 3, 6, 6); }
      } else if (d.kind === 'rect') {
        const [x0, y0] = this.toScreen(d.start), [x1, y1] = this.toScreen(d.end);
        c.rect(x0, y0, x1 - x0, y1 - y0); c.fill(); c.stroke();
      } else {
        const [x0, y0] = this.toScreen(d.start);
        const R = Math.hypot(d.end[0] - d.start[0], d.end[1] - d.start[1]) * this.scale;
        c.arc(x0, y0, R, 0, 2 * Math.PI); c.fill(); c.stroke();
      }
    }
  }

  // ------------------------------------------------------------------ side panel and status

  refresh() {
    if (!this.el) return;
    for (const b of this.toolBtns) b.classList.toggle('on', b.dataset.tool === this.tool);
    for (const b of this.drawAsSeg.children) b.classList.toggle('on', b.dataset.as === this.drawAs);
    this.refreshSide();
    this.draw();
  }

  refreshSide() {
    const err = this.error();
    const p = this.profile();
    if (err) this.status.replaceChildren(h('span', { class: 'sk-bad' }, '✕ ', err));
    else {
      const b = profileBox(p);
      this.status.replaceChildren(h('span', { class: 'sk-good' }, '✓ Valid'),
        ` · area ${fmtNum(profileArea(p), 5)} nm² · ${fmtNum(round(b.max[0] - b.min[0], 4))} × ${fmtNum(round(b.max[1] - b.min[1], 4))} nm`
        + ` · ${p.outer.length} points${p.holes.length ? `, ${p.holes.length} hole${p.holes.length > 1 ? 's' : ''}` : ''}`);
    }
    this.applyBtn.disabled = !!err;
    if (this.sideKey === this.sideState()) return this.updatePointFields();
    this.sideKey = this.sideState();
    const sec = (title, ...body) => h('section', { class: 'sk-sec' }, h('h4', null, title), ...body);
    const num = (value, onCommit, key) => {
      const inp = h('input', { class: 'inp num', type: 'text', value: fmtInput(value), 'data-k': key });
      inp.addEventListener('change', () => {
        const v = parseNum(inp.value);
        if (Number.isFinite(v)) onCommit(v);
        else inp.classList.add('err');
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
      return inp;
    };
    const presetBtn = (pr) => h('button', {
      class: 'sk-preset', type: 'button', title: pr.hint || pr.label,
      onclick: () => this.setLoops([pr.outer, ...(pr.holes || [])].map((l) => l.map(([a, b, r]) => [a, b, r || 0]))),
    }, h('span', { class: 'sk-preset-svg', html: previewSvg({ outer: pr.outer, holes: pr.holes || [] }, 40) }), pr.label);
    const loopsList = this.loops.map((l, i) => h('div', { class: 'sk-loop' + (this.sel?.loop === i ? ' sel' : '') },
      h('span', { class: 'sk-loop-dot' + (i ? ' hole' : '') }),
      h('span', null, i ? `Hole ${i}` : 'Outline', h('em', null, ` · ${l.length} points`)),
      i ? h('button', { class: 'link', type: 'button', onclick: () => { this.checkpoint(); this.loops.splice(i, 1); this.sel = null; this.refresh(); } }, 'Remove') : null));
    const sel = this.sel && this.loops[this.sel.loop]?.[this.sel.index];
    const setV = (k) => (v) => {
      this.checkpoint();
      const pt = this.loops[this.sel.loop][this.sel.index];
      pt[k] = k === 2 ? Math.max(0, v) : v;
      this.refresh();
    };
    this.side.replaceChildren(
      sec('Selected Point', sel
        ? h('div', null,
          h('div', { class: 'sk-field' }, h('label', null, this.axisA), num(sel[0], setV(0), 'a'), h('span', null, 'nm')),
          h('div', { class: 'sk-field' }, h('label', null, this.axisB), num(sel[1], setV(1), 'b'), h('span', null, 'nm')),
          h('div', { class: 'sk-field' }, h('label', null, 'Corner radius'), num(sel[2] || 0, setV(2), 'r'), h('span', null, 'nm')),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => this.deletePoint() }, 'Delete point')))
        : h('p', { class: 'note' }, 'Click a point to edit its position and corner radius. Click + on an edge to add a point; Delete removes the selected one.')),
      sec('Shapes', ...loopsList,
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn small', type: 'button', title: 'Mirror left–right', onclick: () => this.transform((a, b) => [-a, b]) }, '⇋ Mirror'),
          h('button', { class: 'btn small', type: 'button', title: 'Mirror top–bottom', onclick: () => this.transform((a, b) => [a, -b]) }, '⇅ Flip'),
          h('button', { class: 'btn small', type: 'button', title: 'Rotate 90° counter-clockwise', onclick: () => this.transform((a, b) => [-b, a]) }, '⟲ 90°'),
          h('button', { class: 'btn small', type: 'button', title: 'Scale everything', onclick: () => this.scaleBy() }, 'Scale…'))),
      sec('Start From', h('div', { class: 'sk-presets' }, PROFILE_PRESETS.map(presetBtn))),
      sec('Options',
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: this.snap, onchange: (e) => { this.snap = e.target.checked; this.draw(); } }), 'Snap to grid (hold Alt to place freely)'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: this.showOthers, onchange: (e) => { this.showOthers = e.target.checked; this.draw(); } }),
          `Show other parts in this plane (${this.context.length})`)),
      h('p', { class: 'note' }, 'Wheel: zoom · drag empty space or right-drag: pan · V P R C: tools · Ctrl/⌘ Enter: apply · Esc: cancel'));
  }

  sideState() {
    return JSON.stringify([this.sel, this.loops.map((l) => l.length), this.snap, this.showOthers]);
  }

  updatePointFields() {
    const sel = this.sel && this.loops[this.sel.loop]?.[this.sel.index];
    if (!sel) return;
    for (const [k, v] of [['a', sel[0]], ['b', sel[1]], ['r', sel[2] || 0]]) {
      const inp = this.side.querySelector(`[data-k="${k}"]`);
      if (inp && document.activeElement !== inp) inp.value = fmtInput(v);
    }
  }

  scaleBy() {
    const v = parseNum(window.prompt('Scale the cross-section by (e.g. 1.5, or 50% as 0.5):', '1') || '');
    if (!(v > 0)) return;
    this.setLoops(this.loops.map((l) => l.map(([a, b, r]) => [round(a * v, 4), round(b * v, 4), round((r || 0) * v, 4)])));
  }
}

/** Small SVG picture of a profile (for presets and the Settings window). */
export function previewSvg(p, size = 64) {
  const loops = [p.outer, ...(p.holes || [])].map((l) => samplePieces(loopPieces(l.map(([a, b, r]) => [a, b, r || 0]))));
  const pts = loops.flat();
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const s = (size - 6) / Math.max(maxX - minX, maxY - minY, 1e-6);
  const ox = (size - (maxX - minX) * s) / 2, oy = (size - (maxY - minY) * s) / 2;
  const d = loops.map((l) => 'M' + l.map(([x, y]) => `${(ox + (x - minX) * s).toFixed(1)},${(size - oy - (y - minY) * s).toFixed(1)}`).join('L') + 'Z').join('');
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><path d="${d}" fill="#c9dbf7" fill-rule="evenodd" stroke="#2f5fae" stroke-width="1.2"/></svg>`;
}

const SK_ICONS = {
  select: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 3l14 8-6 1.5L10 19Z" fill="#dce9fa" stroke-linejoin="round"/></svg>',
  polygon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 18 7 5l10 3 3 10Z" fill="#dce9fa" stroke-linejoin="round"/><g fill="#fff"><rect x="2.5" y="16.5" width="3" height="3"/><rect x="5.5" y="3.5" width="3" height="3"/><rect x="15.5" y="6.5" width="3" height="3"/><rect x="18.5" y="16.5" width="3" height="3"/></g></svg>',
  rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="6" width="16" height="12" fill="#dce9fa"/></svg>',
  circle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8" fill="#dce9fa"/><path d="M12 12h8" stroke-dasharray="2 2"/></svg>',
};

