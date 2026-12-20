// Structure model, cell maths, bond detection and geometry helpers.
import { element, normalizeSymbol } from './elements.js';

// ---------- small vector / matrix helpers ----------
export const v = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
};

export function det3(m) {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

export function inv3(m) {
  const d = det3(m);
  if (Math.abs(d) < 1e-12) return null;
  const [[a, b, c], [d1, e, f], [g, h, i]] = m;
  return [
    [(e * i - f * h) / d, (c * h - b * i) / d, (b * f - c * e) / d],
    [(f * g - d1 * i) / d, (a * i - c * g) / d, (c * d1 - a * f) / d],
    [(d1 * h - e * g) / d, (b * g - a * h) / d, (a * e - b * d1) / d],
  ];
}

/** Lattice parameters (a, b, c, alpha, beta, gamma in degrees) -> row vectors. */
export function cellFromParams(a, b, c, alpha, beta, gamma) {
  const r = Math.PI / 180;
  const ca = Math.cos(alpha * r), cb = Math.cos(beta * r), cg = Math.cos(gamma * r), sg = Math.sin(gamma * r);
  const cx = c * cb;
  const cy = c * (ca - cb * cg) / sg;
  const cz = Math.sqrt(Math.max(c * c - cx * cx - cy * cy, 0));
  const clean = (x) => (Math.abs(x) < 1e-10 ? 0 : x);
  return [[a, 0, 0], [clean(b * cg), clean(b * sg), 0], [clean(cx), clean(cy), clean(cz)]];
}

export function cellParams(cell) {
  const [a, b, c] = cell;
  const la = v.len(a), lb = v.len(b), lc = v.len(c);
  const ang = (x, y) => (Math.acos(Math.max(-1, Math.min(1, v.dot(x, y) / (v.len(x) * v.len(y))))) * 180) / Math.PI;
  return { a: la, b: lb, c: lc, alpha: ang(b, c), beta: ang(a, c), gamma: ang(a, b), volume: Math.abs(det3(cell)) };
}

// ---------- Structure ----------
export class Structure {
  constructor({ elements = [], positions = [], cell = null, pbc = null, info = {}, name = '' } = {}) {
    this.elements = elements.map((e) => normalizeSymbol(e));
    this.positions = positions.map((p) => [+p[0], +p[1], +p[2]]);
    this.cell = cell ? cell.map((r) => [+r[0], +r[1], +r[2]]) : null;
    this.pbc = pbc ?? (this.cell ? [true, true, true] : [false, false, false]);
    this.info = { ...info };
    this.name = name;
    this._bonds = null;
    this._bondTol = null;
  }

  get n() { return this.elements.length; }
  get periodic() { return !!this.cell && this.pbc.some(Boolean); }

  clone() {
    return new Structure({
      elements: [...this.elements],
      positions: this.positions.map((p) => [...p]),
      cell: this.cell ? this.cell.map((r) => [...r]) : null,
      pbc: [...this.pbc],
      info: { ...this.info },
      name: this.name,
    });
  }

  invalidate() { this._bonds = null; }

  addAtom(symbol, pos) {
    this.elements.push(normalizeSymbol(symbol));
    this.positions.push([...pos]);
    this.invalidate();
    return this.n - 1;
  }

  removeAtoms(indices) {
    const kill = new Set(indices);
    this.elements = this.elements.filter((_, i) => !kill.has(i));
    this.positions = this.positions.filter((_, i) => !kill.has(i));
    this.invalidate();
  }

  toFractional(p) {
    const inv = inv3(this.cell);
    // p = f . cell  (row vectors)  =>  f = p . inv(cell)
    return [0, 1, 2].map((j) => p[0] * inv[0][j] + p[1] * inv[1][j] + p[2] * inv[2][j]);
  }

  toCartesian(f) {
    const c = this.cell;
    return [0, 1, 2].map((j) => f[0] * c[0][j] + f[1] * c[1][j] + f[2] * c[2][j]);
  }

  centroid() {
    if (!this.n) return [0, 0, 0];
    const s = [0, 0, 0];
    for (const p of this.positions) { s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; }
    return v.scale(s, 1 / this.n);
  }

  /** Centre of what is displayed: cell centre for crystals, centroid otherwise. */
  center() {
    if (this.cell) return this.toCartesian([0.5, 0.5, 0.5]);
    return this.centroid();
  }

  boundingRadius() {
    const c = this.center();
    let r = 0;
    for (const p of this.positions) r = Math.max(r, v.dist(p, c));
    if (this.cell) {
      for (const f of [[0, 0, 0], [1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1]]) {
        r = Math.max(r, v.dist(this.toCartesian(f), c));
      }
    }
    return Math.max(r, 2);
  }

  wrap() {
    if (!this.cell) return;
    this.positions = this.positions.map((p) => {
      const f = this.toFractional(p).map((x, k) => (this.pbc[k] ? x - Math.floor(x + 1e-9) : x));
      return this.toCartesian(f);
    });
    this.invalidate();
  }

  translate(d) {
    this.positions = this.positions.map((p) => v.add(p, d));
    this.invalidate();
  }

  supercell(nx, ny, nz) {
    if (!this.cell) return this.clone();
    const out = new Structure({ cell: [v.scale(this.cell[0], nx), v.scale(this.cell[1], ny), v.scale(this.cell[2], nz)], pbc: [...this.pbc], info: {}, name: this.name });
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      const t = this.toCartesian([i, j, k]);
      this.positions.forEach((p, a) => { out.elements.push(this.elements[a]); out.positions.push(v.add(p, t)); });
    }
    return out;
  }

  formula() {
    const counts = new Map();
    for (const e of this.elements) counts.set(e, (counts.get(e) || 0) + 1);
    // Hill order: C, H, then alphabetical (if carbon present), else alphabetical.
    const keys = [...counts.keys()];
    keys.sort((a, b) => a.localeCompare(b));
    if (counts.has('C')) {
      const rest = keys.filter((k) => k !== 'C' && k !== 'H');
      keys.splice(0, keys.length, 'C', ...(counts.has('H') ? ['H'] : []), ...rest);
    }
    return keys.map((k) => `${k}${counts.get(k) > 1 ? counts.get(k) : ''}`).join('');
  }

  /**
   * Bonds as [{i, j, shift:[a,b,c], d}] meaning atom j translated by shift·cell is bonded to atom i.
   * Cut-off: tol * (r_i + r_j) + 0.05 Å with covalent radii.
   */
  bonds(tol = 1.15) {
    if (this._bonds && this._bondTol === tol) return this._bonds;
    this._bondTol = tol;
    this._bonds = computeBonds(this, tol);
    return this._bonds;
  }

  neighbors(i, tol = 1.15) {
    const out = [];
    for (const b of this.bonds(tol)) {
      if (b.i === i) out.push({ j: b.j, shift: b.shift, pos: this.imagePos(b.j, b.shift), d: b.d });
      else if (b.j === i) out.push({ j: b.i, shift: b.shift.map((x) => -x), pos: this.imagePos(b.i, b.shift.map((x) => -x)), d: b.d });
    }
    return out;
  }

  imagePos(j, shift) {
    if (!this.cell || (!shift[0] && !shift[1] && !shift[2])) return this.positions[j];
    return v.add(this.positions[j], this.toCartesian(shift));
  }

  /** Minimum-image vector from atom i to atom j. */
  mic(i, j) {
    let d = v.sub(this.positions[j], this.positions[i]);
    if (!this.periodic) return d;
    const f = this.toFractional(d).map((x, k) => (this.pbc[k] ? x - Math.round(x) : x));
    return this.toCartesian(f);
  }
}

function computeBonds(s, tol) {
  const n = s.n;
  if (!n) return [];
  const radii = s.elements.map((e) => element(e).covalent);
  // In compounds with anions (O, N, halogens …) metal–metal contacts are not drawn as bonds.
  const METALS = new Set(['alkali', 'alkaline', 'transition', 'lanthanide', 'actinide', 'post-transition']);
  const metal = s.elements.map((e) => METALS.has(element(e).category) && e !== 'X');
  const ionic = s.elements.some((e, k) => !metal[k] && e !== 'H' && e !== 'X');
  const maxR = Math.max(...radii);
  const cutoffMax = tol * 2 * maxR + 0.05;
  const bonds = [];

  // Build the point set: originals (+ periodic images near the faces).
  const pts = []; // {a: atom index, s: shift, p: position}
  let offsets = s.positions.map(() => [0, 0, 0]);
  let base = s.positions;
  const periodic = s.periodic;
  if (periodic) {
    const vol = Math.abs(det3(s.cell));
    const widths = [0, 1, 2].map((k) => vol / v.len(v.cross(s.cell[(k + 1) % 3], s.cell[(k + 2) % 3])));
    const nmax = widths.map((w, k) => (s.pbc[k] ? Math.ceil(cutoffMax / w) : 0));
    const delta = widths.map((w) => cutoffMax / w);
    // wrap originals into the cell, remembering the integer offsets
    const fr = s.positions.map((p) => s.toFractional(p));
    offsets = fr.map((f) => f.map((x, k) => (s.pbc[k] ? Math.floor(x) : 0)));
    const wf = fr.map((f, a) => f.map((x, k) => x - offsets[a][k]));
    base = wf.map((f) => s.toCartesian(f));
    for (let a = 0; a < n; a++) {
      for (let i = -nmax[0]; i <= nmax[0]; i++) for (let j = -nmax[1]; j <= nmax[1]; j++) for (let k = -nmax[2]; k <= nmax[2]; k++) {
        const sh = [i, j, k];
        const ff = [wf[a][0] + i, wf[a][1] + j, wf[a][2] + k];
        let inside = true;
        for (let q = 0; q < 3; q++) {
          if (s.pbc[q] && (ff[q] < -delta[q] || ff[q] > 1 + delta[q])) { inside = false; break; }
        }
        if (!inside) continue;
        pts.push({ a, s: sh, p: (i || j || k) ? s.toCartesian(ff) : base[a] });
      }
    }
  } else {
    for (let a = 0; a < n; a++) pts.push({ a, s: [0, 0, 0], p: base[a] });
  }

  // Spatial hash.
  const cs = cutoffMax;
  const grid = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  for (let q = 0; q < pts.length; q++) {
    const p = pts[q].p;
    const k = key(Math.floor(p[0] / cs), Math.floor(p[1] / cs), Math.floor(p[2] / cs));
    let arr = grid.get(k);
    if (!arr) grid.set(k, (arr = []));
    arr.push(q);
  }

  const posShift = (sh) => sh[0] > 0 || (sh[0] === 0 && (sh[1] > 0 || (sh[1] === 0 && sh[2] > 0)));
  for (let i = 0; i < n; i++) {
    const p = base[i];
    const cx = Math.floor(p[0] / cs), cy = Math.floor(p[1] / cs), cz = Math.floor(p[2] / cs);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const arr = grid.get(key(cx + dx, cy + dy, cz + dz));
      if (!arr) continue;
      for (const q of arr) {
        const { a: j, s: sh, p: pj } = pts[q];
        if (j < i) continue;
        if (j === i && !posShift(sh)) continue;
        if (ionic && metal[i] && metal[j]) continue;
        const d =Math.hypot(pj[0] - p[0], pj[1] - p[1], pj[2] - p[2]);
        const cut = tol * (radii[i] + radii[j]) + 0.05;
        if (d > cut || d < 0.1) continue;
        // translate shift back to the un-wrapped coordinates
        const real = [0, 1, 2].map((k) => sh[k] + offsets[i][k] - offsets[j][k]);
        bonds.push({ i, j, shift: real, d });
      }
    }
  }
  return bonds;
}

// ---------- chemistry helpers for building ----------

/** Rough bond order from the bond length relative to the sum of covalent radii. */
export function bondOrderGuess(elA, elB, d) {
  if (elA === 'H' || elB === 'H') return 1;
  const ratio = d / (element(elA).covalent + element(elB).covalent);
  if (ratio < 0.84) return 3;
  if (ratio < 0.9) return 2;
  if (ratio < 0.95) return 1.5;
  return 1;
}

/** Number of free valences of atom i (can be fractional for aromatic systems). */
export function openValence(s, i, tol) {
  const el = s.elements[i];
  const val = element(el).valence;
  const nb = s.neighbors(i, tol);
  const used = nb.reduce((acc, n) => acc + bondOrderGuess(el, s.elements[n.j], n.d), 0);
  return Math.max(0, Math.round(val - used + 0.01));
}

function idealAngle(k) {
  if (k <= 2) return 180;
  if (k === 3) return 120;
  if (k === 4) return 109.47;
  return 90;
}

const SPHERE = (() => {
  const N = 900, out = [];
  const g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const y = 1 - (2 * (i + 0.5)) / N;
    const r = Math.sqrt(1 - y * y);
    out.push([Math.cos(g * i) * r, y, Math.sin(g * i) * r]);
  }
  return out;
})();

/**
 * Best position for a new atom `newEl` bonded to atom `i`.
 * `pref` (optional) is a direction the user pointed at (e.g. click position - atom).
 * `targetCoord` overrides the target coordination number.
 */
export function suggestPosition(s, i, newEl, pref = null, opts = {}) {
  const tol = opts.tol ?? 1.15;
  const el = s.elements[i];
  const center = s.positions[i];
  const nb = s.neighbors(i, tol);
  const dirs = nb.map((n) => v.norm(v.sub(n.pos, center)));
  const bondLen = element(el).covalent + element(newEl).covalent;
  // VSEPR: electron domains = sigma bonds (after saturation) + lone pairs.
  const info = element(el);
  const used = nb.reduce((acc, n) => acc + bondOrderGuess(el, s.elements[n.j], n.d), 0);
  const piExtra = Math.max(0, Math.round(used - nb.length));
  const sigma = Math.max(nb.length + 1, info.valence - piExtra);
  let k = opts.targetCoord ?? Math.max(nb.length + 1, sigma + (info.lonePairs || 0));
  // lone pairs squeeze the bond angles (H2O ≈ 104.5°, NH3 ≈ 107°)
  const lpSqueeze = opts.targetCoord == null && k === 4 ? 2.5 * (info.lonePairs || 0) : 0;
  const cosIdeal = Math.cos(((idealAngle(k) - lpSqueeze) * Math.PI) / 180);

  // preferred direction: user hint, else continue the planar zig-zag of the neighbour
  let hint = pref ? v.norm(pref) : null;
  if (!hint && dirs.length === 1) {
    const nbj = nb[0];
    const far = s.neighbors(nbj.j, tol).filter((m) => !(m.j === i));
    if (far.length) {
      const u = v.norm(v.sub(nbj.pos, center));
      const w = v.sub(far[0].pos, s.positions[nbj.j]);
      const perp = v.sub(w, v.scale(u, v.dot(w, u)));
      if (v.len(perp) > 1e-3) hint = v.norm(v.scale(perp, -1));
    }
  }

  const near = [];
  for (let q = 0; q < s.n; q++) if (q !== i && v.dist(center, s.positions[q]) < bondLen + 1.1) near.push(q);

  // geometric cost: deviation from the ideal VSEPR angles + steric clashes
  const geo = (d) => {
    let cost = 0;
    for (const e of dirs) {
      const c = v.dot(d, e);
      cost += (c - cosIdeal) ** 2;
      if (c > 0.6) cost += 5; // avoid overlapping an existing bond
    }
    const cand = v.add(center, v.scale(d, bondLen));
    for (const q of near) {
      const dd = v.dist(cand, s.positions[q]);
      if (dd < 1.0) cost += (1.0 - dd) * 3;
    }
    return cost;
  };
  // preference among (nearly) equivalent ideal directions
  const prefer = (d) => {
    if (hint) return 1 - v.dot(d, hint);
    if (!dirs.length) return 1 - d[0];
    return Math.abs(d[2]) + 0.2 * (1 - d[1]); // stay in the xy plane
  };

  // 1) coarse search on a sphere, 2) choose the preferred one among the near-ideal set
  const costs = SPHERE.map(geo);
  const minGeo = Math.min(...costs);
  let best = null, bestPref = Infinity;
  SPHERE.forEach((d, k) => {
    if (costs[k] > minGeo + 0.03) return;
    const p = prefer(d);
    if (p < bestPref) { bestPref = p; best = d; }
  });
  // 3) local refinement of the geometry (keeps the chosen branch)
  const total = (d) => geo(d) + 0.002 * prefer(d);
  let cur = best, curCost = total(best);
  for (let step = 0.08; step > 0.002; step *= 0.5) {
    let improved = true;
    while (improved) {
      improved = false;
      const t1 = v.norm(v.cross(cur, Math.abs(cur[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const t2 = v.cross(cur, t1);
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
        const d = v.norm(v.add(cur, v.add(v.scale(t1, a * step), v.scale(t2, b * step))));
        const c = total(d);
        if (c < curCost - 1e-12) { cur = d; curCost = c; improved = true; }
      }
    }
  }
  return v.add(center, v.scale(cur, bondLen));
}

/** Add hydrogens to the given atoms (or all) to fill open valences. Returns number added. */
export function saturateWithHydrogen(s, indices = null, tol = 1.15) {
  const targets = indices ?? s.elements.map((_, i) => i);
  let added = 0;
  for (const i of targets) {
    const el = s.elements[i];
    if (el === 'H' || element(el).category === 'transition' || element(el).category === 'noble') continue;
    let open = openValence(s, i, tol);
    while (open-- > 0) {
      const pos = suggestPosition(s, i, 'H', null, { tol });
      s.addAtom('H', pos);
      added++;
    }
  }
  return added;
}

export function angle(a, b, c) {
  const u = v.sub(a, b), w = v.sub(c, b);
  return (Math.acos(Math.max(-1, Math.min(1, v.dot(u, w) / (v.len(u) * v.len(w))))) * 180) / Math.PI;
}

export function dihedral(a, b, c, d) {
  const b0 = v.sub(a, b), b1 = v.norm(v.sub(c, b)), b2 = v.sub(d, c);
  const vv = v.sub(b0, v.scale(b1, v.dot(b0, b1)));
  const w = v.sub(b2, v.scale(b1, v.dot(b2, b1)));
  const x = v.dot(vv, w);
  const y = v.dot(v.cross(b1, vv), w);
  return (Math.atan2(y, x) * 180) / Math.PI;
}
