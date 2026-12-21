// Small canvas charts for the Results panel: a 2-D field map with a colour bar, and line charts.
// Colours: sequential blue ramp for magnitudes, blue–grey–red for signed energies, fixed
// categorical order for series (validated reference palette).
import { h } from '../util.js';

export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const DIV_NEG = ['#0e3d7e', '#1b64be', '#519ced', '#9dc8f7'];
const DIV_MID = '#efefef';
const DIV_POS = ['#f6b3b3', '#ec6f70', '#c93436', '#8f1d1f'];
const INK = '#1c2632';
const INK2 = '#667385';
const GRID = '#e8ecf1';

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

function ramp(stops) {
  const rgb = stops.map(hex);
  return (t) => {
    if (!Number.isFinite(t)) return null;
    t = Math.min(1, Math.max(0, t)) * (rgb.length - 1);
    const i = Math.min(rgb.length - 2, Math.floor(t));
    const f = t - i;
    return rgb[i].map((a, k) => Math.round(a + (rgb[i + 1][k] - a) * f));
  };
}
export const SEQUENTIAL = ramp(SEQ);
export const DIVERGING = ramp([...DIV_NEG, DIV_MID, ...DIV_POS]);

export function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) return [lo];
  const span = hi - lo;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9 * span; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function fmtTick(v) {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e4 || a < 1e-3) {
    const e = Math.floor(Math.log10(a));
    const m = v / 10 ** e;
    return `${Math.abs(m - 1) < 1e-9 ? '' : `${+m.toFixed(1)}×`}10${String(e).replace(/-?\d+/, (d) => d.split('').map((c) => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]).join(''))}`;
  }
  return String(+v.toPrecision(4));
}

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hgt);
  ctx.font = '11px system-ui, -apple-system, Segoe UI, sans-serif';
  return { ctx, w, h: hgt };
}

// ---------------------------------------------------------------- field map on a triangle mesh

/**
 * Draw a field on the cross-section mesh. o: { pts (y, z flat), tris, triMat, triPart,
 * matColors, field (vertex values) | null, scale: 'seq'|'div'|'log'|'mat', range, unit,
 * mask(v), edges (draw every mesh edge), view: [y0, y1, z0, z1], cache (object kept per mesh),
 * labels: names of the two axes (default ['y', 'z']; the longitudinal cut: ['x', 'z']),
 * stretch: largest vertical exaggeration (default 1: true aspect; the axis label shows it) }.
 * Returns a hit test (clientX, clientY) -> { y, z, value, mat, px, py } | null.
 */
export function drawMesh(canvas, o) {
  const { ctx, w, h: H } = setupCanvas(canvas);
  const P = o.pts;
  const T = o.tris;
  const nt = T.length / 3;
  const [vy0, vy1, vz0, vz1] = o.view;
  const Ly = vy1 - vy0, Lz = vz1 - vz0;
  const pad = { l: 46, r: o.scale === 'mat' ? 12 : 78, t: 10, b: 34 };
  const sc = Math.min((w - pad.l - pad.r) / Ly, (H - pad.t - pad.b) / Lz);
  // o.stretch: largest vertical exaggeration, for long thin cuts (source to drain)
  const scz = Math.min(sc * Math.max(1, o.stretch || 1), (H - pad.t - pad.b) / Lz);
  const pw = Ly * sc, ph = Lz * scz;
  const x0 = pad.l + (w - pad.l - pad.r - pw) / 2;
  const y0 = pad.t + (H - pad.t - pad.b - ph) / 2;
  const X = (yy) => x0 + (yy - vy0) * sc;
  const Y = (zz) => y0 + ph - (zz - vz0) * scz;

  // software rasteriser: materials (flat) and the field (linear in each triangle)
  const iw = Math.max(1, Math.round(pw)), ih = Math.max(1, Math.round(ph));
  const img = new ImageData(iw, ih);
  const D = img.data;
  const cmap = o.scale === 'div' ? DIVERGING : SEQUENTIAL;
  const [lo, hi] = o.range || [0, 1];
  const tmap = o.scale === 'log'
    ? (v) => (v > 0 ? (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)) : NaN)
    : (v) => (v - lo) / (hi - lo);
  const F = o.field && o.scale !== 'mat' ? o.field : null;
  const matRGB = o.matColors.map((c) => hex(c || '#cccccc'));
  const toPx = (yy, zz) => [(yy - vy0) * sc, ph - (zz - vz0) * scz];
  for (let t = 0; t < nt; t++) {
    const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
    const [ax, ay] = toPx(P[2 * a], P[2 * a + 1]);
    const [bx, by] = toPx(P[2 * b], P[2 * b + 1]);
    const [cx, cy] = toPx(P[2 * c], P[2 * c + 1]);
    const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxx = Math.min(iw - 1, Math.ceil(Math.max(ax, bx, cx)));
    const miny = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxy = Math.min(ih - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minx > maxx || miny > maxy) continue;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-12) continue;
    const m = o.triMat[t];
    const base = m >= 0 ? matRGB[m] : null;
    const fa = F ? F[a] : 0, fb = F ? F[b] : 0, fc = F ? F[c] : 0;
    const fieldOk = F && Number.isFinite(fa) && Number.isFinite(fb) && Number.isFinite(fc);
    for (let py = miny; py <= maxy; py++) {
      for (let px = minx; px <= maxx; px++) {
        const qx = px + 0.5, qy = py + 0.5;
        const l1 = ((by - cy) * (qx - cx) + (cx - bx) * (qy - cy)) / det;
        const l2 = ((cy - ay) * (qx - cx) + (ax - cx) * (qy - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const k = (py * iw + px) * 4;
        let col = null;
        if (fieldOk) {
          const v = l1 * fa + l2 * fb + l3 * fc;
          if (!o.mask || o.mask(v)) col = cmap(tmap(v));
        }
        if (col) { D[k] = col[0]; D[k + 1] = col[1]; D[k + 2] = col[2]; D[k + 3] = 255; }
        else if (base) {
          const al = o.scale === 'mat' ? 255 : 80;
          D[k] = base[0]; D[k + 1] = base[1]; D[k + 2] = base[2]; D[k + 3] = al;
        }
      }
    }
  }
  const off = document.createElement('canvas');
  off.width = iw;
  off.height = ih;
  off.getContext('2d').putImageData(img, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, pw, ph);
  ctx.clip();
  ctx.drawImage(off, x0, y0, pw, ph);

  // mesh edges (thin) and part interfaces (darker)
  const edge = (u, v) => { ctx.moveTo(X(P[2 * u]), Y(P[2 * u + 1])); ctx.lineTo(X(P[2 * v]), Y(P[2 * v + 1])); };
  if (o.edges) {
    ctx.strokeStyle = 'rgba(28,38,50,.28)';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    for (let t = 0; t < nt; t++) {
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      if (a < b) edge(a, b);
      if (b < c) edge(b, c);
      if (c < a) edge(c, a);
    }
    ctx.stroke();
  }
  // part interfaces and the outer boundary: edges whose two sides differ (found once per mesh)
  const cache = o.cache || {};
  if (!cache.interfaces) {
    const seen = new Map();
    const out = [];
    for (let t = 0; t < nt; t++) {
      for (let e = 0; e < 3; e++) {
        const u = T[3 * t + e], v = T[3 * t + ((e + 1) % 3)];
        const key = u < v ? u * 4194304 + v : v * 4194304 + u;
        const other = seen.get(key);
        if (other === undefined) seen.set(key, o.triPart[t]);
        else {
          if (other !== o.triPart[t]) out.push(u, v);
          seen.delete(key);
        }
      }
    }
    for (const key of seen.keys()) out.push(Math.floor(key / 4194304), key % 4194304);
    cache.interfaces = out;
  }
  const iface = cache.interfaces;
  ctx.strokeStyle = 'rgba(28,38,50,.6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < iface.length; i += 2) edge(iface[i], iface[i + 1]);
  ctx.stroke();
  ctx.restore();

  // axes
  ctx.fillStyle = INK2;
  ctx.strokeStyle = '#b8c2cf';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of niceTicks(vy0, vy1, Math.max(2, Math.floor(pw / 70)))) {
    ctx.beginPath(); ctx.moveTo(X(t), y0 + ph); ctx.lineTo(X(t), y0 + ph + 4); ctx.stroke();
    ctx.fillText(fmtTick(t), X(t), y0 + ph + 6);
  }
  const [la, lb] = o.labels || ['y', 'z'];
  ctx.fillText(`${la} (nm)`, x0 + pw / 2, y0 + ph + 20);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of niceTicks(vz0, vz1, Math.max(2, Math.floor(ph / 50)))) {
    ctx.beginPath(); ctx.moveTo(x0 - 4, Y(t)); ctx.lineTo(x0, Y(t)); ctx.stroke();
    ctx.fillText(fmtTick(t), x0 - 6, Y(t));
  }
  ctx.save();
  ctx.translate(12, y0 + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText(scz > sc * 1.05 ? `${lb} (nm, ×${(scz / sc).toFixed(1)})` : `${lb} (nm)`, 0, 0);
  ctx.restore();
  ctx.strokeRect(x0 + 0.5, y0 + 0.5, pw - 1, ph - 1);

  // colour bar
  if (F) {
    const bx = w - pad.r + 18, bw = 12, by = y0, bh = Math.max(60, ph);
    for (let k = 0; k < bh; k++) {
      const c = cmap(1 - k / (bh - 1));
      ctx.fillStyle = `rgb(${c})`;
      ctx.fillRect(bx, by + k, bw, 1);
    }
    ctx.strokeStyle = '#b8c2cf';
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
    ctx.fillStyle = INK2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const ticks = o.scale === 'log'
      ? niceTicks(Math.log10(lo), Math.log10(hi), 4).filter((e) => Number.isInteger(e)).map((e) => 10 ** e)
      : niceTicks(lo, hi, 5);
    for (const t of ticks) {
      const f = tmap(t);
      if (!(f >= -1e-6 && f <= 1 + 1e-6)) continue;
      ctx.fillText(fmtTick(t), bx + bw + 4, by + (1 - f) * (bh - 1));
    }
    ctx.textBaseline = 'bottom';
    ctx.fillText(o.unit || '', bx - 4, by - 1 < 10 ? by + bh + 14 : by - 1);
  }

  return (cxl, cyl) => {
    const r = canvas.getBoundingClientRect();
    const px = cxl - r.left, py = cyl - r.top;
    const yy = vy0 + (px - x0) / sc;
    const zz = vz0 + (y0 + ph - py) / scz;
    if (yy < vy0 || yy > vy1 || zz < vz0 || zz > vz1) return null;
    for (let t = 0; t < nt; t++) {
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      const ya = P[2 * a], za = P[2 * a + 1], yb = P[2 * b], zb = P[2 * b + 1], yc = P[2 * c], zc = P[2 * c + 1];
      const det = (zb - zc) * (ya - yc) + (yc - yb) * (za - zc);
      const l1 = ((zb - zc) * (yy - yc) + (yc - yb) * (zz - zc)) / det;
      const l2 = ((zc - za) * (yy - yc) + (ya - yc) * (zz - zc)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
      const value = F ? l1 * F[a] + l2 * F[b] + l3 * F[c] : null;
      return { y: yy, z: zz, px, py, value, mat: o.triMat[t] };
    }
    return { y: yy, z: zz, px, py, value: null, mat: -1 };
  };
}

// ---------------------------------------------------------------- line chart

/**
 * series: [{name, color, x: [], y: [], dash}] ; opts: {xlabel, ylabel, hline: {y, label}, ylog,
 * legend: [{name, color}], view: {x: [lo, hi], y: [lo, hi]} (a zoomed window; default: all data)}.
 * Returns a hover function (clientX, clientY) -> tooltip info, with .frame describing the plot
 * area: {left, top, width, height, x: [lo, hi], y: [lo, hi], auto: {x, y}} (linear axes).
 */
export function drawLines(canvas, series, o = {}) {
  const { ctx, w, h: H } = setupCanvas(canvas);
  // legend rows (wrapped to the width), so every series name stays visible
  const legendRows = [];
  if (o.legend?.length) {
    let row = [];
    let x = 54;
    for (const it of o.legend) {
      const wd = 26 + ctx.measureText(it.name).width;
      if (row.length && x + wd > w - 8) { legendRows.push(row); row = []; x = 54; }
      row.push({ ...it, x });
      x += wd;
    }
    legendRows.push(row);
  }
  const pad = { l: 54, r: 14, t: legendRows.length ? 10 + 15 * legendRows.length : 12, b: 34 };
  const xs = series.flatMap((s) => s.x).filter(Number.isFinite);
  const ys = series.flatMap((s) => s.y).filter((v) => Number.isFinite(v) && (!o.ylog || v > 0));
  if (o.hline && Number.isFinite(o.hline.y)) ys.push(o.hline.y);
  if (!xs.length || !ys.length) {
    ctx.fillStyle = INK2;
    ctx.textAlign = 'center';
    ctx.fillText(o.empty || 'No data', w / 2, H / 2);
    return () => null;
  }
  let [xlo, xhi] = [Math.min(...xs), Math.max(...xs)];
  let [ylo, yhi] = [Math.min(...ys), Math.max(...ys)];
  if (o.ylog) { ylo = Math.log10(ylo); yhi = Math.log10(yhi); }
  if (xhi === xlo) { xhi += 0.5; xlo -= 0.5; }
  if (yhi === ylo) { yhi += 0.5; ylo -= 0.5; }
  const ym = (yhi - ylo) * 0.06;
  ylo -= ym; yhi += ym;
  if (o.yzero && !o.ylog) { ylo = Math.min(ylo, 0); }
  const auto = { x: [xlo, xhi], y: [ylo, yhi] };
  if (o.view && !o.ylog) {
    [xlo, xhi] = o.view.x;
    [ylo, yhi] = o.view.y;
  }
  const pw = w - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const X = (v) => pad.l + ((v - xlo) / (xhi - xlo)) * pw;
  const Yv = (v) => (o.ylog ? Math.log10(v) : v);
  const Y = (v) => pad.t + ph - ((Yv(v) - ylo) / (yhi - ylo)) * ph;

  // grid and axes
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.fillStyle = INK2;
  const yt = o.ylog
    ? niceTicks(ylo, yhi, 4).filter((e) => Number.isInteger(e)).map((e) => 10 ** e)
    : niceTicks(ylo, yhi, Math.max(2, Math.floor(ph / 40)));
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of yt) {
    const yy = Math.round(Y(t)) + 0.5;
    ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(pad.l + pw, yy); ctx.stroke();
    ctx.fillText(fmtTick(t), pad.l - 6, yy);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of niceTicks(xlo, xhi, Math.max(2, Math.floor(pw / 70)))) {
    ctx.fillText(fmtTick(t), X(t), pad.t + ph + 5);
  }
  ctx.fillText(o.xlabel || '', pad.l + pw / 2, pad.t + ph + 19);
  ctx.save();
  ctx.translate(13, pad.t + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(o.ylabel || '', 0, -6);
  ctx.restore();
  ctx.strokeStyle = '#b8c2cf';
  ctx.beginPath(); ctx.moveTo(pad.l + 0.5, pad.t); ctx.lineTo(pad.l + 0.5, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph + 0.5); ctx.stroke();

  // reference line (Fermi level)
  if (o.hline && Number.isFinite(o.hline.y)) {
    const yy = Math.round(Y(o.hline.y)) + 0.5;
    ctx.strokeStyle = INK2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(pad.l + pw, yy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = INK2;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(o.hline.label || '', pad.l + pw - 2, yy - 2);
  }

  // series
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.l, pad.t, pw, ph);
  ctx.clip();
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  for (const s of series) {
    ctx.strokeStyle = s.color;
    ctx.setLineDash(s.dash ? [5, 3] : []);
    ctx.beginPath();
    let pen = false;
    s.x.forEach((x, i) => {
      const v = s.y[i];
      if (!Number.isFinite(v) || (o.ylog && v <= 0)) { pen = false; return; }
      if (pen) ctx.lineTo(X(x), Y(v)); else ctx.moveTo(X(x), Y(v));
      pen = true;
    });
    ctx.stroke();
    if (s.markers) {
      ctx.fillStyle = s.color;
      s.x.forEach((x, i) => {
        if (!Number.isFinite(s.y[i])) return;
        ctx.beginPath(); ctx.arc(X(x), Y(s.y[i]), 4, 0, 2 * Math.PI); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 2;
      });
    }
  }
  ctx.restore();
  ctx.setLineDash([]);

  // legend (identity never by colour alone: names beside swatches)
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  legendRows.forEach((row, k) => {
    const yy = 10 + 15 * k;
    for (const it of row) {
      ctx.fillStyle = it.color;
      ctx.fillRect(it.x, yy - 1.5, 14, 3);
      ctx.fillStyle = INK;
      ctx.fillText(it.name, it.x + 18, yy);
    }
  });

  const hover = (cx, cy) => {
    const r = canvas.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    if (px < pad.l || px > pad.l + pw || py < pad.t || py > pad.t + ph) return null;
    let best = null;
    for (const s of series) {
      s.x.forEach((x, i) => {
        const v = s.y[i];
        if (!Number.isFinite(v)) return;
        const qx = X(x), qy = Y(v);
        if (qx < pad.l - 1 || qx > pad.l + pw + 1 || qy < pad.t - 1 || qy > pad.t + ph + 1) return;   // outside a zoomed view
        const d = Math.hypot(qx - px, qy - py);
        if (!best || d < best.d) best = { d, x, y: v, s };
      });
    }
    if (!best || best.d > 40) return null;
    return { ...best, px: X(best.x), py: Y(best.y) };
  };
  hover.frame = { left: pad.l, top: pad.t, width: pw, height: ph, x: [xlo, xhi], y: [ylo, yhi], auto };
  return hover;
}

export function tooltip(host) {
  const el = h('div', { class: 'viz-tip', hidden: true });
  host.append(el);
  return {
    show(x, y, html) {
      el.innerHTML = html;
      el.hidden = false;
      const r = host.getBoundingClientRect();
      const tw = el.offsetWidth;
      el.style.left = `${Math.min(r.width - tw - 4, x + 12)}px`;
      el.style.top = `${Math.max(4, y - 28)}px`;
    },
    hide() { el.hidden = true; },
  };
}
