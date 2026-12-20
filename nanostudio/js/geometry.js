// Parametric solids: render geometry (smooth CAD-like solids) and the
// 2-D cross-sections that the mesher sweeps into tetrahedra.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

// Local frame of an extruded solid: (a, b) span the cross-section, c is the sweep axis.
export const FRAMES = {
  x: { a: [0, 1, 0], b: [0, 0, 1], c: [1, 0, 0] },
  y: { a: [-1, 0, 0], b: [0, 0, 1], c: [0, 1, 0] },
  z: { a: [1, 0, 0], b: [0, 1, 0], c: [0, 0, 1] },
};

export const PART_TYPES = {
  block: {
    label: 'Block',
    hasAxis: true,
    axisLabel: 'Rounded edges along',
    axisWhen: (p) => p.rc > 0,
    fields: [
      { key: 'sx', label: 'Length (x)' },
      { key: 'sy', label: 'Width (y)' },
      { key: 'sz', label: 'Height (z)' },
      { key: 'rc', label: 'Corner radius', zero: true },
    ],
    defaults: { sx: 12, sy: 12, sz: 12, rc: 0, axis: 'x' },
    hint: 'Rectangular solid: substrates, fins, sheets, contacts. A corner radius rounds the four edges that run along the chosen axis.',
  },
  cylinder: {
    label: 'Cylinder',
    hasAxis: true,
    fields: [
      { key: 'r', label: 'Radius' },
      { key: 'L', label: 'Length' },
    ],
    defaults: { r: 5, L: 20, axis: 'x' },
    hint: 'Solid cylinder: nanowire channels, vias.',
  },
  tube: {
    label: 'Tube',
    hasAxis: true,
    fields: [
      { key: 'ri', label: 'Inner radius' },
      { key: 'ro', label: 'Outer radius' },
      { key: 'L', label: 'Length' },
    ],
    defaults: { ri: 5, ro: 8, L: 20, axis: 'x' },
    hint: 'Hollow cylinder: gate-all-around oxide and gate shells.',
  },
  wrap: {
    label: 'Wrap gate',
    hasAxis: true,
    fields: [
      { key: 'wi', label: 'Inner width' },
      { key: 'hi', label: 'Inner height' },
      { key: 't', label: 'Side thickness' },
      { key: 'tt', label: 'Top thickness' },
      { key: 'L', label: 'Length' },
    ],
    defaults: { wi: 8, hi: 20, t: 3, tt: 3, L: 20, axis: 'x' },
    hint: 'Three-sided shell (∩ profile) that wraps a fin: tri-gate oxide, gate, spacers.',
  },
  frame: {
    label: 'Sleeve',
    hasAxis: true,
    fields: [
      { key: 'wi', label: 'Inner width' },
      { key: 'hi', label: 'Inner height' },
      { key: 't', label: 'Side thickness' },
      { key: 'tt', label: 'Top/bottom thickness' },
      { key: 'L', label: 'Length' },
      { key: 'rci', label: 'Inner corner radius', zero: true },
      { key: 'rco', label: 'Outer corner radius', zero: true },
    ],
    defaults: { wi: 24, hi: 6, t: 3, tt: 3, L: 20, rci: 0, rco: 0, axis: 'x' },
    hint: 'Rectangular shell closed on all four sides: gate-all-around oxide, gate and spacers around a nanosheet. For an even wall, set the outer radius to inner radius + wall thickness.',
  },
};

export function frameOf(part) {
  return FRAMES[part.params.axis || 'x'];
}

const worldAxis = (v) => v.findIndex((x) => x !== 0);
export const RADIUS_KEYS = ['rc', 'rci', 'rco'];

/** Half sizes along the local (a, b, c) frame. */
export function localHalf(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': {
      const S = [p.sx, p.sy, p.sz];
      const f = frameOf(part);
      return [S[worldAxis(f.a)] / 2, S[worldAxis(f.b)] / 2, S[worldAxis(f.c)] / 2];
    }
    case 'cylinder': return [p.r, p.r, p.L / 2];
    case 'tube': return [p.ro, p.ro, p.L / 2];
    case 'wrap': return [p.wi / 2 + p.t, (p.hi + p.tt) / 2, p.L / 2];
    case 'frame': return [p.wi / 2 + p.t, p.hi / 2 + p.tt, p.L / 2];
    default: return [1, 1, 1];
  }
}

/** Half extents of the axis-aligned bounding box in world x, y, z. */
export function halfExtents(part) {
  const [ha, hb, hc] = localHalf(part);
  const f = frameOf(part);
  return [0, 1, 2].map((i) => Math.abs(f.a[i]) * ha + Math.abs(f.b[i]) * hb + Math.abs(f.c[i]) * hc);
}

export function partBox(part) {
  const he = halfExtents(part);
  const c = [part.params.cx, part.params.cy, part.params.cz];
  return { min: c.map((v, i) => v - he[i]), max: c.map((v, i) => v + he[i]) };
}

export function modelBox(parts) {
  const vis = parts.filter((p) => p.visible !== false);
  const list = vis.length ? vis : parts;
  if (!list.length) return { min: [-20, -20, -20], max: [20, 20, 20] };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of list) {
    const b = partBox(p);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return { min, max };
}

export function boxDiagonal(b) {
  return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
}

const roundRectArea = (w, h, r) => w * h - (4 - Math.PI) * (r || 0) ** 2;

export function partVolume(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': {
      const [ha, hb, hc] = localHalf(part);
      return roundRectArea(2 * ha, 2 * hb, p.rc) * 2 * hc;
    }
    case 'cylinder': return Math.PI * p.r * p.r * p.L;
    case 'tube': return Math.PI * (p.ro * p.ro - p.ri * p.ri) * p.L;
    case 'wrap': return ((p.wi + 2 * p.t) * (p.hi + p.tt) - p.wi * p.hi) * p.L;
    case 'frame': return (roundRectArea(p.wi + 2 * p.t, p.hi + 2 * p.tt, p.rco) - roundRectArea(p.wi, p.hi, p.rci)) * p.L;
    default: return 0;
  }
}

/** Returns an error message, or null when the parameters describe a valid solid. */
export function validateParams(type, p) {
  const def = PART_TYPES[type];
  if (!def) return 'Unknown object type.';
  for (const f of def.fields) {
    const v = p[f.key];
    if (f.zero && !(Number.isFinite(v) && v >= 0)) return `${f.label} must be zero or a positive number.`;
    if (!f.zero && !(Number.isFinite(v) && v > 0)) return `${f.label} must be a positive number.`;
  }
  if (type === 'tube' && !(p.ri < p.ro)) return 'Inner radius must be smaller than the outer radius.';
  for (const k of ['cx', 'cy', 'cz']) if (!Number.isFinite(p[k])) return 'Position must be a number.';
  if (def.hasAxis && !FRAMES[p.axis]) return 'Axis must be x, y or z.';
  const lim = maxRadii(type, p);
  if (type === 'block' && p.rc > lim.rc + 1e-9) return `Corner radius can be at most ${+lim.rc.toFixed(3)} nm (half the smaller side).`;
  if (type === 'frame' && p.rci > lim.rci + 1e-9) return `Inner corner radius can be at most ${+lim.rci.toFixed(3)} nm (half the opening).`;
  if (type === 'frame' && p.rco > lim.rco + 1e-9) return `Outer corner radius can be at most ${+lim.rco.toFixed(3)} nm (inner radius + thinnest wall).`;
  return null;
}

/** Largest corner radii the solid can take. */
export function maxRadii(type, p) {
  if (type === 'block') {
    const [ha, hb] = localHalf({ type, params: p });
    return { rc: Math.min(ha, hb) };
  }
  if (type === 'frame') {
    const rci = Math.min(p.wi, p.hi) / 2;
    return { rci, rco: Math.min(p.rci || 0, rci) + Math.min(p.t, p.tt) };
  }
  return {};
}

/** Corner radii limited to what the solid can take (tiny radii become sharp corners). */
export function clampRadii(type, p) {
  const q = { ...p };
  const fix = (v, max) => {
    const r = Math.min(Math.max(v || 0, 0), max);
    return r < 1e-3 ? 0 : +r.toFixed(6);
  };
  if (type === 'block') q.rc = fix(q.rc, maxRadii(type, q).rc);
  if (type === 'frame') {
    q.rci = fix(q.rci, maxRadii(type, q).rci);
    q.rco = fix(q.rco, maxRadii(type, q).rco);
  }
  return q;
}

// ---------------------------------------------------------------- render geometry

function applyFrame(g, f) {
  const m = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...f.a), new THREE.Vector3(...f.b), new THREE.Vector3(...f.c));
  g.applyMatrix4(m);
  return g;
}

function flipWinding(g) {
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const t = idx[i + 1];
    idx[i + 1] = idx[i + 2];
    idx[i + 2] = t;
  }
  const n = g.attributes.normal.array;
  for (let i = 0; i < n.length; i++) n[i] = -n[i];
  return g;
}

const SEG = 96;

/** Rectangle of half sizes (hw, hh) with rounded corners of radius r, centred on the origin. */
function roundRect(path, hw, hh, r) {
  r = Math.min(Math.max(r || 0, 0), hw, hh);
  if (r < 1e-6) {
    path.moveTo(-hw, -hh);
    path.lineTo(hw, -hh);
    path.lineTo(hw, hh);
    path.lineTo(-hw, hh);
    path.closePath();
    return path;
  }
  path.moveTo(hw - r, -hh);
  path.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  path.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  path.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  path.absarc(-hw + r, -hh + r, r, Math.PI, 1.5 * Math.PI, false);
  path.closePath();
  return path;
}

/** Extrude a profile along local c (centred), place it in the part's frame; smooth shading on curved faces. */
function extrude(shape, L, f, curved) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false, steps: 1, curveSegments: 16 });
  g.translate(0, 0, -L / 2);
  applyFrame(g, f);
  return curved ? toCreasedNormals(g, Math.PI / 6) : g;
}

/** Solid geometry centred on the origin (the mesh is positioned at the part centre). */
export function buildRenderGeometry(part) {
  const p = part.params;
  const f = frameOf(part);
  switch (part.type) {
    case 'block': {
      if (!(p.rc > 0)) return new THREE.BoxGeometry(p.sx, p.sy, p.sz);
      const [ha, hb, hc] = localHalf(part);
      return extrude(roundRect(new THREE.Shape(), ha, hb, p.rc), 2 * hc, f, true);
    }
    case 'cylinder': {
      const g = new THREE.CylinderGeometry(p.r, p.r, p.L, SEG, 1, false);
      g.rotateX(Math.PI / 2); // cylinder axis: y -> local c
      return applyFrame(g, f);
    }
    case 'tube': {
      const outer = new THREE.CylinderGeometry(p.ro, p.ro, p.L, SEG, 1, true);
      const inner = flipWinding(new THREE.CylinderGeometry(p.ri, p.ri, p.L, SEG, 1, true));
      const top = new THREE.RingGeometry(p.ri, p.ro, SEG, 1);
      top.rotateX(-Math.PI / 2);
      top.translate(0, p.L / 2, 0);
      const bottom = new THREE.RingGeometry(p.ri, p.ro, SEG, 1);
      bottom.rotateX(Math.PI / 2);
      bottom.translate(0, -p.L / 2, 0);
      const g = mergeGeometries([outer, inner, top, bottom], false);
      g.rotateX(Math.PI / 2);
      return applyFrame(g, f);
    }
    case 'wrap': {
      const wo = p.wi + 2 * p.t;
      const H = p.hi + p.tt;
      const y0 = -H / 2;
      const s = new THREE.Shape();
      s.moveTo(-wo / 2, y0);
      s.lineTo(-p.wi / 2, y0);
      s.lineTo(-p.wi / 2, y0 + p.hi);
      s.lineTo(p.wi / 2, y0 + p.hi);
      s.lineTo(p.wi / 2, y0);
      s.lineTo(wo / 2, y0);
      s.lineTo(wo / 2, H / 2);
      s.lineTo(-wo / 2, H / 2);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: p.L, bevelEnabled: false, steps: 1 });
      g.translate(0, 0, -p.L / 2);
      return applyFrame(g, f);
    }
    case 'frame': {
      const s = roundRect(new THREE.Shape(), p.wi / 2 + p.t, p.hi / 2 + p.tt, p.rco);
      s.holes.push(roundRect(new THREE.Path(), p.wi / 2, p.hi / 2, p.rci));
      return extrude(s, p.L, f, p.rci > 0 || p.rco > 0);
    }
    default:
      throw new Error(`Unknown object type "${part.type}"`);
  }
}

// ---------------------------------------------------------------- cross-sections for meshing

function subdivide(breaks, h) {
  const out = [breaks[0]];
  for (let i = 0; i < breaks.length - 1; i++) {
    const a = breaks[i];
    const b = breaks[i + 1];
    const n = Math.max(1, Math.ceil((b - a) / h - 1e-9));
    for (let k = 1; k <= n; k++) out.push(a + ((b - a) * k) / n);
  }
  return out;
}

/** Triangulated rectilinear grid; `keep(a, b)` can cut cells out (used for the ∩ profile). */
function rectilinear(A, B, keep) {
  const na = A.length;
  const nb = B.length;
  const id = new Int32Array(na * nb).fill(-1);
  const pts = [];
  const tris = [];
  const vid = (i, j) => {
    const k = i * nb + j;
    if (id[k] < 0) {
      id[k] = pts.length / 2;
      pts.push(A[i], B[j]);
    }
    return id[k];
  };
  for (let i = 0; i < na - 1; i++) {
    for (let j = 0; j < nb - 1; j++) {
      if (keep && !keep((A[i] + A[i + 1]) / 2, (B[j] + B[j + 1]) / 2)) continue;
      const v00 = vid(i, j), v10 = vid(i + 1, j), v11 = vid(i + 1, j + 1), v01 = vid(i, j + 1);
      if ((i + j) % 2 === 0) tris.push(v00, v10, v11, v00, v11, v01);
      else tris.push(v00, v10, v01, v10, v11, v01);
    }
  }
  return { pts, tris };
}

/**
 * Triangulate the band between two nested closed loops of points. fa / fb give each point's
 * position around its loop as a fraction in [0, 1), increasing; both loops start at 0.
 */
function stitchF(A, fa, B, fb, tris) {
  const na = A.length;
  const nb = B.length;
  let i = 0;
  let j = 0;
  while (i < na || j < nb) {
    const nextA = i + 1 < na ? fa[i + 1] : 1;
    const nextB = j + 1 < nb ? fb[j + 1] : 1;
    if (j >= nb || (i < na && nextA <= nextB)) {
      tris.push(A[i % na], A[(i + 1) % na], B[j % nb]);
      i++;
    } else {
      tris.push(A[i % na], B[(j + 1) % nb], B[j % nb]);
      j++;
    }
  }
}

/** Band between two concentric rings of evenly spaced points (both start at angle 0). */
function stitch(A, B, tris) {
  stitchF(A, A.map((_, i) => i / A.length), B, B.map((_, i) => i / B.length), tris);
}

function ring(pts, radius, n) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    ids.push(pts.length / 2);
    pts.push(radius * Math.cos(t), radius * Math.sin(t));
  }
  return ids;
}

/** Points on a ring: spacing no more than h, and at most cf radians between neighbours. */
const ringCount = (radius, h, cf) => Math.max(8, Math.ceil((2 * Math.PI * radius) / h), Math.ceil(2 * Math.PI / cf - 1e-9));

function disk(r, h, cf) {
  const nr = Math.max(1, Math.ceil(r / h - 1e-9));
  const nOuter = ringCount(r, h, cf);
  const pts = [0, 0];
  const tris = [];
  let prev = null;
  for (let k = 1; k <= nr; k++) {
    const n = k === nr ? nOuter : Math.max(6, Math.round((nOuter * k) / nr));
    const cur = ring(pts, (r * k) / nr, n);
    if (!prev) for (let i = 0; i < n; i++) tris.push(0, cur[i], cur[(i + 1) % n]);
    else stitch(prev, cur, tris);
    prev = cur;
  }
  return { pts, tris };
}

function annulus(ri, ro, h, cf) {
  const nr = Math.max(1, Math.ceil((ro - ri) / h - 1e-9));
  const pts = [];
  const tris = [];
  let prev = null;
  for (let k = 0; k <= nr; k++) {
    const rk = ri + ((ro - ri) * k) / nr;
    const cur = ring(pts, rk, ringCount(rk, h, cf));
    if (prev) stitch(prev, cur, tris);
    prev = cur;
  }
  return { pts, tris };
}

/**
 * Outline of a rounded rectangle as nine pieces (straight sides split at y = 0, and four
 * corner arcs), counter-clockwise from (hw, 0). Each piece has a length and at(t), t in [0, 1].
 * A sharp corner is an arc of radius 0.
 */
function outlinePieces(hw, hh, r) {
  r = Math.min(Math.max(r, 0), hw, hh);
  if (r < 1e-3) r = 0;
  const sw = hw - r;
  const sh = hh - r;
  const line = (x0, y0, x1, y1) => ({
    len: Math.hypot(x1 - x0, y1 - y0), r: 0, at: (t) => [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t],
  });
  const arc = (cx, cy, q) => ({
    len: (r * Math.PI) / 2, r,
    at: (t) => [cx + r * Math.cos((q + t) * Math.PI / 2), cy + r * Math.sin((q + t) * Math.PI / 2)],
  });
  return [
    line(hw, 0, hw, sh), arc(sw, sh, 0), line(sw, hh, -sw, hh), arc(-sw, sh, 1),
    line(-hw, sh, -hw, -sh), arc(-sw, -sh, 2), line(-sw, -hh, sw, -hh), arc(sw, -sh, 3), line(hw, -sh, hw, 0),
  ];
}

const area2 = (P, a, b, c) =>
  (P[2 * b] - P[2 * a]) * (P[2 * c + 1] - P[2 * a + 1]) - (P[2 * c] - P[2 * a]) * (P[2 * b + 1] - P[2 * a + 1]);

/** Points of a 2-D mesh; a point at the same position (to 1e-6 nm) is created only once. */
function pointSet() {
  const pts = [];
  const seen = new Map();
  return {
    pts,
    node(x, y) {
      const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
      let id = seen.get(key);
      if (id === undefined) {
        id = pts.length / 2;
        seen.set(key, id);
        pts.push(x, y);
      }
      return id;
    },
  };
}

/** Segments for a quarter arc: no longer than h, and turning at most `cf` radians each. */
const arcSegments = (len, r, h, cf) => Math.max(Math.ceil(len / h - 1e-9), r > 0 ? Math.ceil(Math.PI / 2 / cf - 1e-9) : 1, 1);

/**
 * Shell between two nested rounded rectangles as a structured grid: the inner and outer
 * outlines get the same number of points piece by piece, matching points are joined by
 * straight lines, and the layers in between are spaced evenly along those lines. Where a
 * corner is sharp on one outline and round on the other, the points there merge into a fan.
 * Arcs are split evenly in angle, so two solids that share a rounded surface (a sheet and
 * the oxide around it) get the same points on it.
 */
function shellInto(ps, tris, [hwi, hhi, ri], [hwo, hho, ro], h, cf) {
  const inner = outlinePieces(hwi, hhi, ri);
  const outer = outlinePieces(hwo, hho, ro);
  const along = [];
  inner.forEach((pi, j) => {
    const po = outer[j];
    if (pi.len < 1e-9 && po.len < 1e-9) return;
    const n = j % 2 ? arcSegments(Math.max(pi.len, po.len), Math.max(pi.r, po.r), h, cf)
      : Math.max(1, Math.ceil(Math.max(pi.len, po.len) / h - 1e-9));
    for (let k = 0; k < n; k++) along.push([j, k / n]);
  });
  const layers = Math.max(1, Math.ceil(Math.max(hwo - hwi, hho - hhi) / h - 1e-9));
  const grid = [];
  for (let l = 0; l <= layers; l++) {
    const s = l / layers;
    grid.push(along.map(([j, t]) => {
      const [xi, yi] = inner[j].at(t);
      const [xo, yo] = outer[j].at(t);
      return ps.node(xi + (xo - xi) * s, yi + (yo - yi) * s);
    }));
  }
  const P = ps.pts;
  const m = along.length;
  for (let l = 0; l < layers; l++) {
    for (let k = 0; k < m; k++) {
      const a = grid[l][k], b = grid[l][(k + 1) % m], c = grid[l + 1][(k + 1) % m], d = grid[l + 1][k];
      // Split the quad along whichever diagonal keeps both halves the right way round (shorter if both do).
      const sign = Math.sign(area2(P, a, b, c) + area2(P, a, c, d)) || 1;
      const ok = (t) => t.every(([x, y, z]) => x === y || y === z || x === z || area2(P, x, y, z) * sign > 1e-12);
      const d1 = [[a, b, c], [a, c, d]];
      const d2 = [[a, b, d], [b, c, d]];
      const len = (u, v) => Math.hypot(P[2 * u] - P[2 * v], P[2 * u + 1] - P[2 * v + 1]);
      const pick = ok(d1) && (!ok(d2) || len(a, c) <= len(b, d)) ? d1 : d2;
      for (const [x, y, z] of pick) if (x !== y && y !== z && x !== z) tris.push(x, y, z);
    }
  }
}

function roundedShell(inner, outer, h, cf) {
  const ps = pointSet();
  const tris = [];
  shellInto(ps, tris, inner, outer, h, cf);
  return { pts: ps.pts, tris };
}

/**
 * Rounded rectangle: a rectangular grid in the middle, and a band around it that carries
 * the rounded outline (sides continue the grid lines, corners fan out from the grid corners).
 */
function roundedBlock(ha, hb, r, h, cf) {
  const ps = pointSet();
  const tris = [];
  const sw = ha - r;
  const sh = hb - r;
  if (sw > 1e-9 && sh > 1e-9) {
    // Grid lines at the same places as the band's points: a line at b = 0 splits the sides.
    const A = subdivide([-sw, sw], h);
    const B = subdivide([-sh, 0, sh], h);
    for (let i = 0; i < A.length - 1; i++) {
      for (let j = 0; j < B.length - 1; j++) {
        const v00 = ps.node(A[i], B[j]), v10 = ps.node(A[i + 1], B[j]);
        const v11 = ps.node(A[i + 1], B[j + 1]), v01 = ps.node(A[i], B[j + 1]);
        if ((i + j) % 2 === 0) tris.push(v00, v10, v11, v00, v11, v01);
        else tris.push(v00, v10, v01, v10, v11, v01);
      }
    }
  }
  shellInto(ps, tris, [Math.max(sw, 0), Math.max(sh, 0), 0], [ha, hb, r], h, cf);
  return { pts: ps.pts, tris };
}

/**
 * 2-D triangulation of the part's cross-section with target edge length h, plus the sweep
 * length and frame needed to extrude it into 3-D. cf (radians) limits how far a curved
 * boundary may turn along one element edge, so small radii still get enough points.
 */
export function crossSection(part, h, cf = 0.4) {
  const p = part.params;
  let cs;
  let L;
  switch (part.type) {
    case 'block': {
      const [ha, hb, hc] = localHalf(part);
      const r = Math.min(p.rc || 0, ha, hb);
      cs = r > 0 ? roundedBlock(ha, hb, r, h, cf) : rectilinear(subdivide([-ha, ha], h), subdivide([-hb, hb], h));
      L = 2 * hc;
      break;
    }
    case 'cylinder':
      cs = disk(p.r, h, cf);
      L = p.L;
      break;
    case 'tube':
      cs = annulus(p.ri, p.ro, h, cf);
      L = p.L;
      break;
    case 'wrap': {
      const wo = p.wi + 2 * p.t;
      const H = p.hi + p.tt;
      const A = subdivide([-wo / 2, -p.wi / 2, p.wi / 2, wo / 2], h);
      const B = subdivide([-H / 2, -H / 2 + p.hi, H / 2], h);
      cs = rectilinear(A, B, (a, b) => !(Math.abs(a) < p.wi / 2 && b < -H / 2 + p.hi));
      L = p.L;
      break;
    }
    case 'frame': {
      const wo = p.wi / 2 + p.t;
      const ho = p.hi / 2 + p.tt;
      L = p.L;
      if (p.rci > 0 || p.rco > 0) {
        cs = roundedShell([p.wi / 2, p.hi / 2, p.rci || 0], [wo, ho, p.rco || 0], h, cf);
        break;
      }
      const A = subdivide([-wo, -p.wi / 2, p.wi / 2, wo], h);
      const B = subdivide([-ho, -p.hi / 2, p.hi / 2, ho], h);
      cs = rectilinear(A, B, (a, b) => !(Math.abs(a) < p.wi / 2 && Math.abs(b) < p.hi / 2));
      L = p.L;
      break;
    }
    default:
      throw new Error(`Unknown object type "${part.type}"`);
  }
  return { pts: cs.pts, tris: cs.tris, L, frame: frameOf(part), center: [p.cx, p.cy, p.cz] };
}
