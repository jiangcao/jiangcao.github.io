// Small canvas charts for Analyse: line (with optional markers and fill), bar; one y-axis per chart (two measures -> two
// charts); categorical colours in fixed order from the validated palette (--series-1..8 of .viz-root, light and dark values);
// crosshair + tooltip on hover; legend for two or more series; table view, CSV and PNG export on every chart.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function niceTicks(lo, hi, n = 5) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (lo === hi) { lo -= Math.abs(lo) * 0.1 || 1; hi += Math.abs(hi) * 0.1 || 1; }
  const span = hi - lo, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const t = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) t.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return t;
}

function fmt(v, d) {
  if (!Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  if (d != null) return v.toFixed(d);
  if (a !== 0 && (a < 1e-3 || a >= 1e6)) return v.toExponential(2);
  return a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(3) : v.toPrecision(3);
}

/** Digits for axis ticks: just enough to tell neighbouring ticks apart. */
function tickDigits(ticks) {
  if (ticks.length < 2) return 1;
  const step = Math.abs(ticks[1] - ticks[0]) || 1;
  return Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));
}

let tip = null;
function tooltip() {
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; document.body.appendChild(tip); }
  return tip;
}

/**
 * chart(parent, opts) -> { redraw, destroy }
 * opts: title, subtitle, x: {label, log?}, y: {label, log?, min?}, type 'line'|'bar', series [{name, x[], y[], group?}],
 *       markers, fill, vlines [{x, label, side}], hlines [{y, label}], categories (bar labels), xDigits, yDigits, csvName,
 *       groups: names of series groups (one colour and one legend entry per group, e.g. all bands of a band structure),
 *       xticks [{x, label}]: labelled ticks with lines instead of numbers (special k-points), ylim [lo, hi]: the y window,
 *       points [{x, y, label}]: marked and labelled points (band edges), nearest: the tooltip names only the line nearest
 *       the pointer (for many lines). A non-finite y breaks a line (a jump in a band path).
 */
export function chart(parent, opts) {
  const card = document.createElement('div');
  card.className = 'chart-card';
  card.innerHTML = `<h4>${esc(opts.title)}</h4>${opts.subtitle ? `<div class="sub">${esc(opts.subtitle)}</div>` : '<div class="sub">&nbsp;</div>'}
    <div class="tools"><button class="chip-btn" data-t="table" title="Show the numbers">Table</button><button class="chip-btn" data-t="csv">CSV</button><button class="chip-btn" data-t="png">PNG</button></div>
    ${opts.groups ? (opts.groups.length > 1 ? `<div class="chart-legend">${opts.groups.map((g, i) => `<span><i style="background:var(--series-${(i % 8) + 1})"></i>${esc(g)}</span>`).join('')}</div>` : '')
      : opts.series.length > 1 ? `<div class="chart-legend">${opts.series.map((s, i) => `<span><i style="background:var(--series-${(i % 8) + 1})"></i>${esc(s.name)}</span>`).join('')}</div>` : ''}
    <canvas></canvas><div class="chart-table" hidden></div>`;
  parent.appendChild(card);
  const canvas = card.querySelector('canvas');
  const H = opts.height || 190;
  const pad = { l: 56, r: 14, t: 8, b: 34 };
  let geom = null;

  const colorOf = (c, si) => c.series[(opts.groups ? opts.series[si].group || 0 : si) % 8];
  const colors = () => {
    const cs = getComputedStyle(card);
    return { series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cs.getPropertyValue(`--series-${i}`).trim() || '#257de0'), grid: cs.getPropertyValue('--grid').trim(),
      axis: cs.getPropertyValue('--axis').trim(), text: cs.getPropertyValue('--muted').trim(), ink: cs.getPropertyValue('--text').trim(),
      surface: cs.getPropertyValue('--panel-2').trim() };
  };

  function bounds() {
    const xs = opts.type === 'bar' ? [0, Math.max(1, opts.series[0].y.length)] : opts.series.flatMap((s) => s.x).filter(Number.isFinite);
    const ys = opts.series.flatMap((s) => s.y).filter((v) => Number.isFinite(v) && (!opts.y?.log || v > 0));
    let x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys, ...(opts.hlines || []).map((h) => h.y)), y1 = Math.max(...ys, ...(opts.hlines || []).map((h) => h.y));
    if (opts.type === 'bar' || opts.y?.min === 0) y0 = Math.min(0, y0);
    if (opts.y?.log) { y0 = Math.log10(Math.max(y0, 1e-300)); y1 = Math.log10(Math.max(y1, 1e-300)); }
    if (opts.ylim) { y0 = opts.ylim[0]; y1 = opts.ylim[1]; }
    if (y0 === y1) { y0 -= 0.5; y1 += 0.5; }
    const yt = opts.y?.log ? niceTicks(Math.floor(y0), Math.ceil(y1), 5).filter((v) => Number.isInteger(v)) : niceTicks(y0, y1 + (y1 - y0) * 0.05);
    const xt = opts.type === 'bar' || opts.xticks ? [] : niceTicks(x0, x1, 6);
    if (opts.ylim) return { x0, x1: x1 === x0 ? x0 + 1 : x1, y0, y1, xt, yt: yt.filter((v) => v >= y0 - 1e-9 && v <= y1 + 1e-9) };
    if (!opts.y?.log) { y0 = Math.min(y0, yt[0]); y1 = Math.max(y1, yt[yt.length - 1]); }
    else { y0 = Math.min(y0, yt[0] ?? y0); y1 = Math.max(y1, yt[yt.length - 1] ?? y1); }
    return { x0, x1: x1 === x0 ? x0 + 1 : x1, y0, y1, xt, yt };
  }

  function draw(hover = null) {
    const w = card.clientWidth - 24;
    if (w <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.height = `${H}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, H);
    const c = colors();
    const b = bounds();
    ctx.font = '11px Inter, system-ui, sans-serif';
    // the left margin fits the widest tick label, plus room for the rotated axis title
    const yLabel = (t) => (opts.y?.log ? `1e${t}` : fmt(t, opts.yDigits ?? tickDigits(b.yt)));
    pad.l = Math.max(44, Math.ceil(Math.max(...b.yt.map((t) => ctx.measureText(yLabel(t)).width))) + 30);
    const X = (v) => pad.l + ((v - b.x0) / (b.x1 - b.x0)) * (w - pad.l - pad.r);
    const Y = (v) => { const t = opts.y?.log ? Math.log10(Math.max(v, 1e-300)) : v; return H - pad.b - ((t - b.y0) / (b.y1 - b.y0)) * (H - pad.t - pad.b); };
    geom = { X, Y, b, w };
    ctx.font = '11px Inter, system-ui, sans-serif';
    // recessive grid and axes
    ctx.strokeStyle = c.grid; ctx.lineWidth = 1; ctx.fillStyle = c.text; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const t of b.yt) {
      const y = opts.y?.log ? H - pad.b - ((t - b.y0) / (b.y1 - b.y0)) * (H - pad.t - pad.b) : Y(t);
      ctx.beginPath(); ctx.moveTo(pad.l, y + 0.5); ctx.lineTo(w - pad.r, y + 0.5); ctx.stroke();
      ctx.fillText(opts.y?.log ? `1e${t}` : fmt(t, opts.yDigits ?? tickDigits(b.yt)), pad.l - 6, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const t of b.xt) ctx.fillText(fmt(t, opts.xDigits ?? tickDigits(b.xt)), X(t), H - pad.b + 6);
    for (const t of opts.xticks || []) {
      ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.moveTo(X(t.x) + 0.5, pad.t); ctx.lineTo(X(t.x) + 0.5, H - pad.b); ctx.stroke();
      ctx.fillStyle = c.ink; ctx.fillText(t.label, X(t.x), H - pad.b + 6);
    }
    ctx.fillStyle = c.text;
    ctx.strokeStyle = c.axis; ctx.beginPath(); ctx.moveTo(pad.l, H - pad.b + 0.5); ctx.lineTo(w - pad.r, H - pad.b + 0.5); ctx.stroke();
    ctx.fillStyle = c.text;
    if (opts.x?.label) ctx.fillText(opts.x.label, (pad.l + w - pad.r) / 2, H - 14);
    if (opts.y?.label) { ctx.save(); ctx.translate(12, (pad.t + H - pad.b) / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(opts.y.label, 0, 0); ctx.restore(); }
    // reference lines (labelled in text ink)
    ctx.setLineDash([4, 4]); ctx.strokeStyle = c.axis;
    for (const v of opts.vlines || []) {
      if (v.x < b.x0 || v.x > b.x1) continue;
      ctx.beginPath(); ctx.moveTo(X(v.x) + 0.5, pad.t); ctx.lineTo(X(v.x) + 0.5, H - pad.b); ctx.stroke();
      // side: 'left' puts the label before the line, so two close lines (HOMO, LUMO) keep their labels apart
      ctx.fillStyle = c.ink; ctx.textAlign = v.side === 'left' ? 'right' : 'left'; ctx.textBaseline = 'top';
      ctx.fillText(v.label, X(v.x) + (v.side === 'left' ? -4 : 4), pad.t + 2);
    }
    for (const h of opts.hlines || []) {
      ctx.beginPath(); ctx.moveTo(pad.l, Y(h.y) + 0.5); ctx.lineTo(w - pad.r, Y(h.y) + 0.5); ctx.stroke();
      ctx.fillStyle = c.ink; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(h.label, w - pad.r - 2, Y(h.y) - 2);
    }
    ctx.setLineDash([]);
    if (opts.type === 'bar') {
      const s = opts.series[0], n = s.y.length, slot = (w - pad.l - pad.r) / n, bw = Math.max(2, Math.min(28, slot - 2));
      s.y.forEach((v, i) => {
        const x = pad.l + i * slot + (slot - bw) / 2, y0 = Y(0), y1 = Y(v);
        ctx.fillStyle = hover?.i === i ? c.ink : c.series[0];
        const top = Math.min(y0, y1), hgt = Math.max(1, Math.abs(y0 - y1)), r = Math.min(4, bw / 2, hgt);
        ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, top + r); ctx.quadraticCurveTo(x, top, x + r, top); ctx.lineTo(x + bw - r, top);
        ctx.quadraticCurveTo(x + bw, top, x + bw, top + r); ctx.lineTo(x + bw, y0); ctx.closePath(); ctx.fill();
      });
      if (opts.categories && n <= 40) {
        ctx.fillStyle = c.text; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        opts.categories.forEach((lab, i) => { if (n <= 16 || i % Math.ceil(n / 16) === 0) ctx.fillText(lab, pad.l + i * slot + slot / 2, H - pad.b + 6); });
      }
      geom.slot = slot;
      return;
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(pad.l, pad.t, w - pad.l - pad.r, H - pad.t - pad.b); ctx.clip(); // lines stay inside a y window
    const ok = (x, y) => Number.isFinite(x) && Number.isFinite(y) && (!opts.y?.log || y > 0);
    opts.series.forEach((s, si) => {
      const col = colorOf(c, si);
      const pts = s.x.map((x, i) => [x, s.y[i]]).filter(([x, y]) => ok(x, y));
      if (!pts.length) return;
      if (opts.fill && opts.series.length === 1) {
        ctx.beginPath(); ctx.moveTo(X(pts[0][0]), Y(Math.max(b.y0, 0)));
        pts.forEach(([x, y]) => ctx.lineTo(X(x), Y(y)));
        ctx.lineTo(X(pts[pts.length - 1][0]), Y(Math.max(b.y0, 0))); ctx.closePath();
        ctx.globalAlpha = 0.14; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = col; ctx.lineWidth = opts.thin ? 1.5 : 2; ctx.lineJoin = 'round'; ctx.beginPath();
      let pen = false;
      s.x.forEach((x, i) => {
        const y = s.y[i];
        if (!ok(x, y)) { pen = false; return; }
        if (pen) ctx.lineTo(X(x), Y(y)); else { ctx.moveTo(X(x), Y(y)); pen = true; }
      });
      ctx.stroke();
      if (opts.markers && pts.length <= 60) {
        for (const [x, y] of pts) {
          ctx.beginPath(); ctx.arc(X(x), Y(y), 4, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = c.surface; ctx.stroke();
        }
      }
    });
    ctx.restore();
    for (const p of opts.points || []) {
      if (p.y < b.y0 || p.y > b.y1) continue;
      ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 5, 0, Math.PI * 2); ctx.fillStyle = c.ink; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = c.surface; ctx.stroke();
      ctx.fillStyle = c.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(p.label, X(p.x) + 7, Y(p.y) - 3);
    }
    if (hover) {
      ctx.strokeStyle = c.axis; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(hover.x) + 0.5, pad.t); ctx.lineTo(X(hover.x) + 0.5, H - pad.b); ctx.stroke();
      for (const h of hover.points) {
        ctx.beginPath(); ctx.arc(X(h.x), Y(h.y), 4.5, 0, Math.PI * 2); ctx.fillStyle = colorOf(c, h.si); ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = c.surface; ctx.stroke();
      }
    }
  }

  function onMove(e) {
    if (!geom) return;
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const t = tooltip();
    const c = colors();
    if (opts.type === 'bar') {
      const i = Math.floor((mx - pad.l) / geom.slot);
      const s = opts.series[0];
      if (i < 0 || i >= s.y.length) { t.style.display = 'none'; draw(); return; }
      draw({ i });
      t.innerHTML = `<i style="background:${c.series[0]}"></i>${esc(opts.categories?.[i] ?? i + 1)}: <b>${fmt(s.y[i], opts.yDigits)}</b> ${esc(opts.y?.unit || '')}`;
    } else {
      const xv = geom.b.x0 + ((mx - pad.l) / (geom.w - pad.l - pad.r)) * (geom.b.x1 - geom.b.x0);
      const points = [];
      opts.series.forEach((s, si) => {
        let best = -1, bd = Infinity;
        s.x.forEach((x, i) => { const d = Math.abs(x - xv); if (d < bd && Number.isFinite(s.y[i])) { bd = d; best = i; } });
        if (best >= 0) points.push({ si, x: s.x[best], y: s.y[best], name: s.name });
      });
      if (!points.length) return;
      let shown = points;
      if (opts.nearest) { // only the line nearest the pointer, inside the window
        const yv = geom.b.y0 + ((r.bottom - e.clientY - pad.b) / (canvas.clientHeight - pad.t - pad.b)) * (geom.b.y1 - geom.b.y0);
        shown = [points.filter((p) => p.y >= geom.b.y0 && p.y <= geom.b.y1).reduce((a, p) => (!a || Math.abs(p.y - yv) < Math.abs(a.y - yv) ? p : a), null)].filter(Boolean);
        if (!shown.length) { t.style.display = 'none'; draw(); return; }
      }
      draw({ x: shown[0].x, points: shown });
      const where = opts.xName ? opts.xName(shown[0].x) : `${esc(opts.x?.label || 'x')} = ${fmt(shown[0].x, opts.xDigits)}`;
      t.innerHTML = `${where}<br>` + shown.map((p) => `<i style="background:${colorOf(c, p.si)}"></i>${esc(p.name)}: <b>${fmt(p.y, opts.yDigits)}</b>${opts.y?.unit ? ` ${esc(opts.y.unit)}` : ''}`).join('<br>');
    }
    t.style.display = 'block';
    t.style.left = `${Math.min(e.clientX + 14, window.innerWidth - t.offsetWidth - 8)}px`;
    t.style.top = `${e.clientY + 12}px`;
  }
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', () => { tooltip().style.display = 'none'; draw(); });

  const rows = () => {
    if (opts.type === 'bar') return [[opts.x?.label || 'item', opts.y?.label || 'value'], ...opts.series[0].y.map((v, i) => [opts.categories?.[i] ?? i + 1, v])];
    const xs = [...new Set(opts.series.flatMap((s) => s.x))].sort((a, b) => a - b);
    return [[opts.x?.label || 'x', ...opts.series.map((s) => s.name)], ...xs.map((x) => [x, ...opts.series.map((s) => { const i = s.x.indexOf(x); return i >= 0 ? s.y[i] : ''; })])];
  };
  card.querySelector('.tools').addEventListener('click', (e) => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    if (t === 'table') {
      const box = card.querySelector('.chart-table');
      box.hidden = !box.hidden;
      if (!box.hidden) {
        const r = rows();
        box.innerHTML = `<table><thead><tr>${r[0].map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${r.slice(1, 2001).map((row) => `<tr>${row.map((v) => `<td>${typeof v === 'number' ? fmt(v) : esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      }
    }
    if (t === 'csv') download(`${opts.csvName || 'chart'}.csv`, rows().map((r) => r.map((v) => (typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n', 'text/csv');
    if (t === 'png') {
      const out = document.createElement('canvas');
      out.width = canvas.width; out.height = canvas.height + 40 * (window.devicePixelRatio || 1);
      const ctx = out.getContext('2d');
      const c = colors();
      ctx.fillStyle = c.surface || '#fff'; ctx.fillRect(0, 0, out.width, out.height);
      ctx.fillStyle = c.ink; ctx.font = `${13 * (window.devicePixelRatio || 1)}px Inter, system-ui, sans-serif`;
      ctx.fillText(opts.title, 12 * (window.devicePixelRatio || 1), 24 * (window.devicePixelRatio || 1));
      ctx.drawImage(canvas, 0, 40 * (window.devicePixelRatio || 1));
      download(`${opts.csvName || 'chart'}.png`, out.toDataURL('image/png'));
    }
  });

  const ro = new ResizeObserver(() => draw());
  ro.observe(card);
  draw();
  return { card, redraw: () => draw(), destroy: () => { ro.disconnect(); card.remove(); } };
}

export function download(name, data, type = 'text/plain') {
  const url = typeof data === 'string' && data.startsWith('data:') ? data : URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  if (!url.startsWith('data:')) setTimeout(() => URL.revokeObjectURL(url), 4000);
}
