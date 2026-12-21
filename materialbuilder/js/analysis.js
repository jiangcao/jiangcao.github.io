// Post-processing: density of states, SCF convergence from the logs, radial distribution functions, mean-square displacement,
// bond lengths and the per-frame quantities of trajectories.
import { v, det3, inv3 } from './structure.js';

const RY = 13.605693122994;

/** Gaussian-broadened DOS (states/eV) from eigenvalues per k-point (eV) and k-point weights. */
export function dos(eigs, weights, sigma = 0.1, n = 800, range = null) {
  const flat = [];
  const wsum = (weights || []).reduce((a, b) => a + b, 0) || eigs.length;
  eigs.forEach((row, k) => row.forEach((e) => flat.push([e, ((weights && weights[k]) || 1) / wsum])));
  if (!flat.length) return null;
  const es = flat.map((f) => f[0]);
  const lo = range ? range[0] : Math.min(...es) - 4 * sigma - 1, hi = range ? range[1] : Math.max(...es) + 4 * sigma + 1;
  const x = Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
  const norm = 2 / (sigma * Math.sqrt(2 * Math.PI)); // 2 electrons per band
  const y = x.map((xe) => flat.reduce((acc, [e, w]) => acc + w * Math.exp(-0.5 * ((xe - e) / sigma) ** 2), 0) * norm);
  return { x, y };
}

/** SCF iterations from the log of a job: [{iter, energy (eV), error}] and the name of the error measure. */
export function scfHistory(lines, backend) {
  const out = [];
  let measure = 'change';
  if (backend === 'mlbasis') {
    measure = 'density change';
    for (const l of lines) {
      const m = l.match(/iter\s+(\d+)\s+E = ([-\d.]+) eV\s+drho = ([-\d.e+]+)/);
      if (m) out.push({ iter: +m[1], energy: +m[2], error: +m[3] });
      else if (out.length && /Predicting the basis/.test(l)) out.length = 0; // a new step of a relaxation: keep the last SCF
    }
  } else if (backend === 'qe') {
    measure = 'estimated SCF accuracy (eV)';
    let it = 0, energy = null;
    for (const l of lines) {
      let m = l.match(/^total energy\s*=\s*([-\d.]+) Ry/);
      if (m) energy = +m[1] * RY;
      m = l.match(/estimated scf accuracy\s*<\s*([\d.eE+-]+) Ry/);
      if (m && energy != null) out.push({ iter: ++it, energy, error: +m[1] * RY });
      if (/QE: \d+ atoms/.test(l)) { out.length = 0; it = 0; } // a new step of a relaxation: keep the last SCF
    }
  } else if (backend === 'pyscf') {
    measure = '|ΔE| (eV)';
    for (const l of lines) {
      const m = l.match(/cycle=\s*(\d+)\s+E=\s*([-\d.]+)\s+delta_E=\s*([-\d.eE+]+)/);
      if (m) out.push({ iter: +m[1], energy: +m[2] * 27.211386245988, error: Math.abs(+m[3]) * 27.211386245988 });
    }
  }
  return { points: out, measure };
}

function mic(cell, inv, d, pbc) {
  if (!cell) return d;
  const f = [0, 1, 2].map((j) => d[0] * inv[0][j] + d[1] * inv[1][j] + d[2] * inv[2][j]).map((x, k) => (pbc[k] ? x - Math.round(x) : x));
  return [0, 1, 2].map((j) => f[0] * cell[0][j] + f[1] * cell[1][j] + f[2] * cell[2][j]);
}

/** Largest distance for which the minimum-image convention is safe: half the smallest periodic cell width. */
export function rdfLimit(s) {
  if (!s.cell) return 10;
  const vol = Math.abs(det3(s.cell));
  const widths = [0, 1, 2].filter((k) => s.pbc[k]).map((k) => vol / v.len(v.cross(s.cell[(k + 1) % 3], s.cell[(k + 2) % 3])));
  return widths.length ? Math.min(...widths) / 2 : 10;
}

/** g(r) for the pair of species (a, b) averaged over frames. */
export function rdf(frames, a, b, rmax, nbins = 120) {
  const s0 = frames[0];
  const dr = rmax / nbins;
  const hist = new Float64Array(nbins);
  let na = 0, nb = 0, volSum = 0;
  for (const s of frames) {
    const inv = s.cell ? inv3(s.cell) : null;
    const ia = [], ib = [];
    s.elements.forEach((e, i) => { if (e === a) ia.push(i); if (e === b) ib.push(i); });
    na += ia.length; nb += ib.length;
    volSum += s.cell ? Math.abs(det3(s.cell)) : 0;
    for (const i of ia) for (const j of ib) {
      if (i === j) continue;
      const d = v.len(mic(s.cell, inv, v.sub(s.positions[j], s.positions[i]), s.pbc));
      if (d < rmax) hist[Math.floor(d / dr)] += 1;
    }
  }
  const nf = frames.length, vol = volSum / nf || 1;
  const rho = nb / nf / vol, nA = na / nf;
  const x = [], y = [];
  for (let k = 0; k < nbins; k++) {
    const r = (k + 0.5) * dr;
    const shell = (4 / 3) * Math.PI * ((r + dr / 2) ** 3 - (r - dr / 2) ** 3);
    x.push(r);
    y.push(s0.cell ? hist[k] / nf / (nA * rho * shell) : hist[k] / nf);
  }
  return { x, y };
}

/** Mean-square displacement (Å²) per species against frame, with the positions unwrapped across the cell. */
export function msd(frames) {
  const s0 = frames[0];
  const inv = s0.cell ? inv3(s0.cell) : null;
  let cur = s0.positions.map((p) => [...p]);
  const unwrapped = [cur];
  for (let f = 1; f < frames.length; f++) {
    const s = frames[f];
    if (s.n !== s0.n) return null;
    cur = cur.map((p, i) => v.add(p, mic(s.cell || s0.cell, inv, v.sub(s.positions[i], frames[f - 1].positions[i]), s.pbc)));
    unwrapped.push(cur);
  }
  const species = [...new Set(s0.elements)];
  return species.map((el) => {
    const idx = s0.elements.map((e, i) => (e === el ? i : -1)).filter((i) => i >= 0);
    return { name: el, x: unwrapped.map((_, f) => f), y: unwrapped.map((pos) => idx.reduce((a, i) => a + v.dot(v.sub(pos[i], unwrapped[0][i]), v.sub(pos[i], unwrapped[0][i])), 0) / idx.length) };
  });
}

/** Bond lengths grouped by element pair. */
export function bondLengths(s, tol) {
  const out = new Map();
  for (const b of s.bonds(tol)) {
    const key = [s.elements[b.i], s.elements[b.j]].sort().join('–');
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(b.d);
  }
  return out;
}

export function histogram(values, nbins = 30, lo = null, hi = null, minSpan = 0) {
  lo = lo ?? Math.min(...values); hi = hi ?? Math.max(...values);
  const span = Math.max(hi - lo, minSpan, 1e-6);
  if (hi - lo < span) { const mid = (hi + lo) / 2; lo = mid - span / 2; hi = mid + span / 2; }
  const w = (hi - lo) / nbins, y = new Array(nbins).fill(0);
  for (const x of values) y[Math.min(nbins - 1, Math.max(0, Math.floor((x - lo) / w)))] += 1;
  return { x: y.map((_, i) => lo + (i + 0.5) * w), y };
}

/** Numeric per-frame quantities of a trajectory (energy, temperature, ... from the extxyz info line). */
export function frameSeries(frames) {
  const keys = new Set();
  frames.forEach((f) => Object.entries(f.info || {}).forEach(([k, val]) => { if (typeof val === 'number' && Number.isFinite(val)) keys.add(k); }));
  return [...keys].map((k) => ({ name: k, x: frames.map((_, i) => i), y: frames.map((f) => (typeof f.info?.[k] === 'number' ? f.info[k] : NaN)) }));
}

/** The bands of a band-structure result as line series (energies minus ref), broken where the path jumps ("K|U": two
 *  k-points at the same position along the path). */
export function bandSeries(bands, ref = 0) {
  const x = bands.x, E = bands.energies;
  const nb = E[0]?.length || 0;
  const out = [];
  for (let b = 0; b < nb; b++) {
    const xs = [], ys = [];
    for (let k = 0; k < x.length; k++) {
      if (k && Math.abs(x[k] - x[k - 1]) < 1e-9) { xs.push(x[k]); ys.push(NaN); } // pen up at a jump
      xs.push(x[k]); ys.push(E[k][b] - ref);
    }
    out.push({ name: `band ${b + 1}`, x: xs, y: ys, group: 0 });
  }
  return out;
}

/** Where along the path a k-point (or a position x) lies: a special point, or the segment between two. */
export function pathPlace(bands, xv) {
  const t = bands.ticks, l = bands.labels;
  for (let i = 0; i < t.length; i++) if (Math.abs(xv - t[i]) < 1e-6 * Math.max(1, t[t.length - 1])) return l[i];
  for (let i = 0; i < t.length - 1; i++) if (xv > t[i] && xv < t[i + 1]) return `${l[i].split('|').pop()}–${l[i + 1].split('|')[0]}`;
  return '';
}
