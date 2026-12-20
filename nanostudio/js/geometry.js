// Parametric solids: render geometry (smooth CAD-like solids) and the
// 2-D cross-sections that the mesher sweeps into tetrahedra.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Local frame of an extruded solid: (a, b) span the cross-section, c is the sweep axis.
export const FRAMES = {
  x: { a: [0, 1, 0], b: [0, 0, 1], c: [1, 0, 0] },
  y: { a: [-1, 0, 0], b: [0, 0, 1], c: [0, 1, 0] },
  z: { a: [1, 0, 0], b: [0, 1, 0], c: [0, 0, 1] },
};

export const PART_TYPES = {
  block: {
    label: 'Block',
    hasAxis: false,
    fields: [
      { key: 'sx', label: 'Length (x)' },
      { key: 'sy', label: 'Width (y)' },
      { key: 'sz', label: 'Height (z)' },
    ],
    defaults: { sx: 12, sy: 12, sz: 12 },
    hint: 'Rectangular solid: substrates, fins, contacts, planar gates.',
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
    ],
    defaults: { wi: 24, hi: 6, t: 3, tt: 3, L: 20, axis: 'x' },
    hint: 'Rectangular shell closed on all four sides: gate-all-around oxide, gate and spacers around a nanosheet.',
  },
};

export function frameOf(part) {
  return FRAMES[part.type === 'block' ? 'x' : part.params.axis || 'x'];
}

/** Half sizes along the local (a, b, c) frame. */
function localHalf(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': return [p.sy / 2, p.sz / 2, p.sx / 2];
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

export function partVolume(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': return p.sx * p.sy * p.sz;
    case 'cylinder': return Math.PI * p.r * p.r * p.L;
    case 'tube': return Math.PI * (p.ro * p.ro - p.ri * p.ri) * p.L;
    case 'wrap': return ((p.wi + 2 * p.t) * (p.hi + p.tt) - p.wi * p.hi) * p.L;
    case 'frame': return ((p.wi + 2 * p.t) * (p.hi + 2 * p.tt) - p.wi * p.hi) * p.L;
    default: return 0;
  }
}

/** Returns an error message, or null when the parameters describe a valid solid. */
export function validateParams(type, p) {
  const def = PART_TYPES[type];
  if (!def) return 'Unknown object type.';
  for (const f of def.fields) {
    if (!(Number.isFinite(p[f.key]) && p[f.key] > 0)) return `${f.label} must be a positive number.`;
  }
  if (type === 'tube' && !(p.ri < p.ro)) return 'Inner radius must be smaller than the outer radius.';
  for (const k of ['cx', 'cy', 'cz']) if (!Number.isFinite(p[k])) return 'Position must be a number.';
  if (def.hasAxis && !FRAMES[p.axis]) return 'Axis must be x, y or z.';
  return null;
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

/** Solid geometry centred on the origin (the mesh is positioned at the part centre). */
export function buildRenderGeometry(part) {
  const p = part.params;
  const f = frameOf(part);
  switch (part.type) {
    case 'block':
      return new THREE.BoxGeometry(p.sx, p.sy, p.sz);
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
      const rect = (path, w, hgt) => {
        path.moveTo(-w / 2, -hgt / 2);
        path.lineTo(w / 2, -hgt / 2);
        path.lineTo(w / 2, hgt / 2);
        path.lineTo(-w / 2, hgt / 2);
        path.closePath();
        return path;
      };
      const s = rect(new THREE.Shape(), p.wi + 2 * p.t, p.hi + 2 * p.tt);
      s.holes.push(rect(new THREE.Path(), p.wi, p.hi));
      const g = new THREE.ExtrudeGeometry(s, { depth: p.L, bevelEnabled: false, steps: 1 });
      g.translate(0, 0, -p.L / 2);
      return applyFrame(g, f);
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

/** Triangulate the band between two concentric rings of points (both start at angle 0). */
function stitch(A, B, tris) {
  const na = A.length;
  const nb = B.length;
  let i = 0;
  let j = 0;
  while (i < na || j < nb) {
    const nextA = (i + 1) / na;
    const nextB = (j + 1) / nb;
    if (j >= nb || (i < na && nextA <= nextB)) {
      tris.push(A[i % na], A[(i + 1) % na], B[j % nb]);
      i++;
    } else {
      tris.push(A[i % na], B[(j + 1) % nb], B[j % nb]);
      j++;
    }
  }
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

const ringCount = (radius, h) => Math.max(16, Math.ceil((2 * Math.PI * radius) / h));

function disk(r, h) {
  const nr = Math.max(1, Math.ceil(r / h - 1e-9));
  const nOuter = ringCount(r, h);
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

function annulus(ri, ro, h) {
  const nr = Math.max(1, Math.ceil((ro - ri) / h - 1e-9));
  const pts = [];
  const tris = [];
  let prev = null;
  for (let k = 0; k <= nr; k++) {
    const rk = ri + ((ro - ri) * k) / nr;
    const cur = ring(pts, rk, ringCount(rk, h));
    if (prev) stitch(prev, cur, tris);
    prev = cur;
  }
  return { pts, tris };
}

/**
 * 2-D triangulation of the part's cross-section with target edge length h,
 * plus the sweep length and frame needed to extrude it into 3-D.
 */
export function crossSection(part, h) {
  const p = part.params;
  let cs;
  let L;
  switch (part.type) {
    case 'block':
      cs = rectilinear(subdivide([-p.sy / 2, p.sy / 2], h), subdivide([-p.sz / 2, p.sz / 2], h));
      L = p.sx;
      break;
    case 'cylinder':
      cs = disk(p.r, h);
      L = p.L;
      break;
    case 'tube':
      cs = annulus(p.ri, p.ro, h);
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
