// Conforming triangle mesh of a cut through the whole device, for the Schrödinger–Poisson
// solver: the cross-section x = x0 (plane 'yz'), or the longitudinal cut y = y0 from source to
// drain (plane 'xz'; coordinates (x, z), returned in pts as (u, v) pairs like (y, z)). Same
// element-size settings as Mesh 1 (size, curvature factor, growth rate, relaxation), plus a
// finer cap in the semiconductors and at least a few elements across thin layers.
//
//  1. Outlines: every part that crosses the plane contributes its exact cut outline as line
//     and arc pieces in the (y, z) plane (parts along x: their cross-section; parts along y or
//     z: the rectangles where the plane slices them).
//  2. Arrangement: all pieces are split where they cross or overlap one another, and
//     duplicates are dropped, so a boundary shared by two parts exists once. Sampling each
//     sub-piece once makes the mesh conforming across material interfaces with no slivers.
//  3. Size field (mesh2d's Region): curvature refinement from the arcs, the per-domain caps,
//     graded with the growth rate. Boundaries are sampled along it.
//  4. Interior points on a size-adapted quadtree, constrained Delaunay triangulation of the
//     whole cut, relaxation that keeps points off the interfaces, then every triangle is
//     labelled with the part that contains it (later parts win, as in the 3-D view).
//  5. Reduction (when symmetry is on):
//     - screening: whatever lies outside a closed metal (a gate all around) holds no charge
//       and cannot affect the inside, whose metal is held at a fixed potential: it is left
//       out (the buried oxide under a gate-all-around wire, the empty corners of the box);
//     - mirrors: when the cut is mirror symmetric about the centre lines of its box (outlines,
//       materials and doping), only the half or quarter on the positive side is meshed and
//       then reflected;
//     - rotation: when it is also symmetric under rotation by 2π/n (n = 3 … 12: a square
//       wire n = 4, a hexagon 6), one wedge of angle π/n between two mirror lines is meshed,
//       reflected into a sector and turned n times. A round cut is meshed as n thin wedges:
//       for isotropic bands (opts.radial) one element wide, so that each angular momentum is
//       a radial cut of the cylinder; otherwise a moderate n, a multiple of 4.
//     The mesh is then exactly symmetric node for node. The solver uses that to split its
//     equations into much smaller independent blocks.
// No DOM / Three.js: runs in a Web Worker as well as on the page.
import Delaunator from 'https://cdn.jsdelivr.net/npm/delaunator@5.1.0/+esm';
import Constrainautor from 'https://cdn.jsdelivr.net/npm/@kninnug/constrainautor@4.1.0/+esm';
import { Region, roundRectPieces, circlePieces, pieceLength, pieceAt, triQuality } from './mesh2d.js';
import { profileLoops, samplePieces } from './profile.js';
import { localHalf, partBox, frameOf } from './shapes.js';

const TAU = 2 * Math.PI;

// ---------------------------------------------------------------- outlines of the cut

/** Loops of pieces of a part's 2-D section in its local (a, b) frame (first outer, then holes). */
function sectionLoops(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': {
      const [ha, hb] = localHalf(part);
      return [roundRectPieces(ha, hb, Math.min(p.rc || 0, ha, hb))];
    }
    case 'cylinder': return [circlePieces(p.r)];
    case 'tube': return [circlePieces(p.ro), circlePieces(p.ri)];
    case 'wrap': {
      const wo = p.wi / 2 + p.t;
      const H = (p.hi + p.tt) / 2;
      const yb = -H + p.hi;
      return [polyPieces([[-wo, -H], [-p.wi / 2, -H], [-p.wi / 2, yb], [p.wi / 2, yb], [p.wi / 2, -H], [wo, -H], [wo, H], [-wo, H]])];
    }
    case 'frame':
      return [roundRectPieces(p.wi / 2 + p.t, p.hi / 2 + p.tt, p.rco || 0), roundRectPieces(p.wi / 2, p.hi / 2, p.rci || 0)];
    case 'profile': return profileLoops(p);
    default: throw new Error(`Unknown object type "${part.type}"`);
  }
}

function polyPieces(pts) {
  return pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    return { line: [a[0], a[1], b[0], b[1]] };
  });
}

function movePiece(pc, dx, dy) {
  if (pc.line) return { line: [pc.line[0] + dx, pc.line[1] + dy, pc.line[2] + dx, pc.line[3] + dy] };
  const [cx, cy, r, a0, a1] = pc.arc;
  return { arc: [cx + dx, cy + dy, r, a0, a1] };
}

const dot3 = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

/**
 * The planes the solver can cut: the cross-section x = x0 (coordinates (y, z), carriers free
 * along x) and the longitudinal cut y = y0 from source to drain (coordinates (x, z), carriers
 * free along y). n: index of the normal axis; u, v: indices of the plane's coordinates.
 */
export const PLANES = {
  yz: { n: 0, u: 1, v: 2, normal: 'x', axes: ['y', 'z'] },
  xz: { n: 1, u: 0, v: 2, normal: 'y', axes: ['x', 'z'] },
};

/** A piece of a part's section (local a, b) in the plane's (u, v): u = cu + M00 a + M01 b, ... */
function mapPiece(pc, M, cu, cv) {
  if (pc.line) {
    const [a0, b0, a1, b1] = pc.line;
    return { line: [cu + M[0][0] * a0 + M[0][1] * b0, cv + M[1][0] * a0 + M[1][1] * b0,
      cu + M[0][0] * a1 + M[0][1] * b1, cv + M[1][0] * a1 + M[1][1] * b1] };
  }
  const [ca, cb, r, t0, t1] = pc.arc;
  const phi = Math.atan2(M[1][0], M[0][0]);        // direction of the local a axis
  const det = M[0][0] * M[1][1] - M[0][1] * M[1][0];
  const center = [cu + M[0][0] * ca + M[0][1] * cb, cv + M[1][0] * ca + M[1][1] * cb];
  // a rotation turns every angle by phi; a reflection maps the angle t to phi - t
  return det > 0 ? { arc: [...center, r, t0 + phi, t1 + phi] } : { arc: [...center, r, phi - t0, phi - t1] };
}

/**
 * The cut of one part by the plane (x = x0 for 'yz', y = x0 for 'xz'):
 * { loops (pieces in the plane's (u, v)), inside(u, v) } or null.
 */
function cutOfPart(part, x0, plane = 'yz') {
  const P = PLANES[plane];
  const p = part.params;
  const f = frameOf(part);
  const [, , hc] = localHalf(part);
  const loops = sectionLoops(part);
  const C = [p.cx, p.cy, p.cz];
  const d = x0 - C[P.n];
  if (f.c[P.n] !== 0) {
    // the part runs along the normal: the cut is its section, mapped into (u, v)
    if (Math.abs(d) > hc + 1e-9) return null;
    const M = [[f.a[P.u], f.b[P.u]], [f.a[P.v], f.b[P.v]]];
    const moved = loops.map((l) => l.map((pc) => mapPiece(pc, M, C[P.u], C[P.v])));
    const polys = moved.map((l) => samplePieces(l, Math.PI / 90));
    return { loops: moved, inside: (y, z) => inPolys(y, z, polys) };
  }
  // the plane cuts the section along a line where the local axis along the normal (a or b)
  // is constant; each interval of the other local axis (w) inside the section becomes a
  // rectangle that extends along the part's axis c
  const alongA = f.a[P.n] !== 0;
  const s0 = (alongA ? f.a[P.n] : f.b[P.n]) * d;    // the constant local coordinate
  const polys = loops.map((l) => samplePieces(l, Math.PI / 180).map(([a, b]) => (alongA ? [a, b] : [b, a])));
  const cuts = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[(i + 1) % poly.length];
      if ((x1 > s0) !== (x2 > s0)) cuts.push(y1 + ((s0 - x1) * (y2 - y1)) / (x2 - x1));
    }
  }
  cuts.sort((u, v) => u - v);
  const rects = [];
  for (let i = 0; i + 1 < cuts.length; i += 2) if (cuts[i + 1] - cuts[i] > 1e-6) rects.push([cuts[i], cuts[i + 1]]);
  if (!rects.length) return null;
  const fw = alongA ? f.b : f.a;
  // plane coordinates of local (w, c)
  const toUV = (w, c) => {
    const W = [0, 1, 2].map((k) => fw[k] * w + f.c[k] * c);
    return [C[P.u] + W[P.u], C[P.v] + W[P.v]];
  };
  const boxes = rects.map(([w0, w1]) => {
    const Q = [toUV(w0, -hc), toUV(w1, -hc), toUV(w1, hc), toUV(w0, hc)];
    const us = Q.map((q) => q[0]);
    const vs = Q.map((q) => q[1]);
    return [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  });
  return {
    loops: boxes.map(([ylo, yhi, zlo, zhi]) => polyPieces([[ylo, zlo], [yhi, zlo], [yhi, zhi], [ylo, zhi]])),
    inside: (y, z) => boxes.some(([ylo, yhi, zlo, zhi]) => y > ylo && y < yhi && z > zlo && z < zhi),
  };
}

function inPolys(x, y, polys) {
  let c = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
  }
  return c;
}

/**
 * Cut through the channel: a part named channel / sheet / fin / wire, else the gates' centre.
 * The cross-section ('yz') at the channel's x, the longitudinal cut ('xz') at its y.
 */
export function defaultCut(parts, plane = 'yz') {
  const k = PLANES[plane].n;
  const vis = parts.filter((p) => p.visible !== false);
  for (const key of ['channel', 'sheet', 'fin', 'wire']) {
    const hits = vis.filter((p) => p.name.toLowerCase().includes(key));
    if (hits.length) return hits.reduce((s, p) => s + [p.params.cx, p.params.cy, p.params.cz][k], 0) / hits.length;
  }
  const gates = vis.filter((p) => p.name.toLowerCase().includes('gate'));
  const pool = gates.length ? gates : vis;
  const boxes = pool.map(partBox);
  return (Math.min(...boxes.map((b) => b.min[k])) + Math.max(...boxes.map((b) => b.max[k]))) / 2;
}

// ---------------------------------------------------------------- piece geometry

const arcSweep = (a) => a[4] - a[3];

/** Parameter t in [0, 1] of angle th on an arc, or null if outside it. */
function arcParam(a, th, eps) {
  const sw = arcSweep(a);
  let d = (th - a[3]) * Math.sign(sw);
  d = ((d % TAU) + TAU) % TAU;
  const t = d / Math.abs(sw);
  if (t <= 1 + eps) return Math.min(1, t);
  if (TAU - d < eps * Math.abs(sw)) return 0;
  return null;
}

function lineParam(l, x, y) {
  const dx = l[2] - l[0], dy = l[3] - l[1];
  return ((x - l[0]) * dx + (y - l[1]) * dy) / (dx * dx + dy * dy);
}

function paramOf(pc, x, y, eps) {
  if (pc.line) {
    const t = lineParam(pc.line, x, y);
    const q = pieceAt(pc, Math.min(1, Math.max(0, t)));
    return t >= -eps && t <= 1 + eps && Math.hypot(q[0] - x, q[1] - y) < epsLen(pc, eps) ? Math.min(1, Math.max(0, t)) : null;
  }
  const [cx, cy, r] = pc.arc;
  if (Math.abs(Math.hypot(x - cx, y - cy) - r) > epsLen(pc, eps)) return null;
  return arcParam(pc.arc, Math.atan2(y - cy, x - cx), eps);
}

// distance within which a point counts as lying on a piece (eps: the arrangement tolerance)
const epsLen = (pc, eps) => Math.max(1e-9, eps * 50);

/** Points where two pieces meet (crossings, touching ends, and the ends of overlaps). */
function meetPoints(A, B, tol) {
  const out = [];
  const add = (x, y) => out.push([x, y]);
  if (A.line && B.line) {
    const [x1, y1, x2, y2] = A.line;
    const [x3, y3, x4, y4] = B.line;
    const dx1 = x2 - x1, dy1 = y2 - y1, dx2 = x4 - x3, dy2 = y4 - y3;
    const den = dx1 * dy2 - dy1 * dx2;
    const L1 = Math.hypot(dx1, dy1), L2 = Math.hypot(dx2, dy2);
    if (Math.abs(den) > 1e-12 * L1 * L2) {
      const t = ((x3 - x1) * dy2 - (y3 - y1) * dx2) / den;
      const u = ((x3 - x1) * dy1 - (y3 - y1) * dx1) / den;
      if (t > -tol / L1 && t < 1 + tol / L1 && u > -tol / L2 && u < 1 + tol / L2) add(x1 + t * dx1, y1 + t * dy1);
    }
  } else if (A.arc && B.arc) {
    const [c1x, c1y, r1] = A.arc;
    const [c2x, c2y, r2] = B.arc;
    const d = Math.hypot(c2x - c1x, c2y - c1y);
    if (d > tol && d <= r1 + r2 + tol && d >= Math.abs(r1 - r2) - tol) {
      const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
      const hh = Math.sqrt(Math.max(0, r1 * r1 - a * a));
      const mx = c1x + (a * (c2x - c1x)) / d, my = c1y + (a * (c2y - c1y)) / d;
      add(mx + (hh * (c2y - c1y)) / d, my - (hh * (c2x - c1x)) / d);
      if (hh > tol) add(mx - (hh * (c2y - c1y)) / d, my + (hh * (c2x - c1x)) / d);
    }
  } else {
    const L = A.line ? A : B;
    const C = A.arc ? A : B;
    const [x1, y1, x2, y2] = L.line;
    const [cx, cy, r] = C.arc;
    const dx = x2 - x1, dy = y2 - y1;
    const fx = x1 - cx, fy = y1 - cy;
    const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), c = fx * fx + fy * fy - r * r;
    let disc = b * b - 4 * a * c;
    if (disc > -tol * a) {
      disc = Math.sqrt(Math.max(0, disc));
      for (const t of disc > 1e-12 ? [(-b - disc) / (2 * a), (-b + disc) / (2 * a)] : [-b / (2 * a)]) add(x1 + t * dx, y1 + t * dy);
    }
  }
  // the ends of both pieces: where they touch, or where an overlap of the two begins and ends
  for (const P of [A, B]) for (const t of [0, 1]) out.push(pieceAt(P, t));
  return out;
}

function subPiece(pc, t0, t1) {
  if (pc.line) {
    const [a, b] = [pieceAt(pc, t0), pieceAt(pc, t1)];
    return { line: [a[0], a[1], b[0], b[1]] };
  }
  const [cx, cy, r, a0, a1] = pc.arc;
  return { arc: [cx, cy, r, a0 + (a1 - a0) * t0, a0 + (a1 - a0) * t1] };
}

function bboxOf(pc, pad) {
  if (pc.line) {
    const [x0, y0, x1, y1] = pc.line;
    return [Math.min(x0, x1) - pad, Math.min(y0, y1) - pad, Math.max(x0, x1) + pad, Math.max(y0, y1) + pad];
  }
  const [cx, cy, r] = pc.arc;
  return [cx - r - pad, cy - r - pad, cx + r + pad, cy + r + pad];
}

/**
 * Split all pieces where they meet and drop duplicates: a planar arrangement of lines and arcs.
 * Returns the unique sub-pieces.
 */
function arrangement(pieces, tol) {
  const n = pieces.length;
  const ts = pieces.map(() => [0, 1]);
  const boxes = pieces.map((pc) => bboxOf(pc, tol));
  // sweep in x over bounding boxes
  const order = [...pieces.keys()].sort((i, j) => boxes[i][0] - boxes[j][0]);
  for (let ii = 0; ii < n; ii++) {
    const i = order[ii];
    const bi = boxes[i];
    for (let jj = ii + 1; jj < n; jj++) {
      const j = order[jj];
      const bj = boxes[j];
      if (bj[0] > bi[2]) break;
      if (bj[1] > bi[3] || bj[3] < bi[1]) continue;
      for (const [x, y] of meetPoints(pieces[i], pieces[j], tol)) {
        const ti = paramOf(pieces[i], x, y, tol);
        const tj = paramOf(pieces[j], x, y, tol);
        if (ti != null && tj != null) {
          ts[i].push(ti);
          ts[j].push(tj);
        }
      }
    }
  }
  const out = [];
  const seen = new Set();
  const key = (q) => `${Math.round(q[0] / tol)},${Math.round(q[1] / tol)}`;
  pieces.forEach((pc, i) => {
    const L = pieceLength(pc);
    if (L < tol) return;
    const t = [...new Set(ts[i].map((v) => Math.min(1, Math.max(0, v))))].sort((a, b) => a - b);
    const cuts = [t[0]];
    for (const v of t.slice(1)) if ((v - cuts[cuts.length - 1]) * L > 4 * tol) cuts.push(v);
    if (cuts[cuts.length - 1] < 1) cuts[cuts.length - 1] = 1;
    for (let k = 0; k + 1 < cuts.length; k++) {
      const sp = subPiece(pc, cuts[k], cuts[k + 1]);
      const ends = [key(pieceAt(sp, 0)), key(pieceAt(sp, 1))].sort();
      const sig = `${ends[0]}|${ends[1]}|${key(pieceAt(sp, 0.5))}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(sp);
    }
  });
  return out;
}

// ---------------------------------------------------------------- the mesher

/**
 * Conforming triangle mesh of the cut x = x0 (opts.plane 'yz') or y = x0 ('xz').
 * opts: { h, cf, growth, relax } (Mesh 1 settings), hq: largest element in semiconductors,
 * isSemi(part) / isCond(part): true for semiconductor / metal parts, layers: elements across thin
 * layers (default 3), symmetry: reduce the mesh by screening and symmetry (default true),
 * radial: bands isotropic in the cut, so a round cut may use thin radial wedges.
 * Returns { x0, pts (y, z flat), tris, part (index into parts per triangle, -1: empty space),
 * parts, box, nv, nt, qmin, qavg }.
 */
export function meshCut(model, x0, opts) {
  const { h, cf = 0.4, growth = 1.5, relax = 8, hq = 0.4, isSemi = () => false, isCond = () => false, layers = 3,
    symmetry = true, radial = false, plane = 'yz' } = opts;
  if (!PLANES[plane]) throw new Error(`Unknown cut plane "${plane}"`);
  const G = Math.max(1.01, growth);
  const g = G - 1;
  const parts = [];
  const cuts = [];
  for (const part of model.parts) {
    if (part.visible === false) continue;
    const c = cutOfPart(part, x0, plane);
    if (c) { parts.push(part); cuts.push(c); }
  }
  if (!parts.length) throw new Error(`No object crosses the plane ${PLANES[plane].normal} = ${x0} nm.`);

  // outlines and the box around them
  const raw = [];
  let minY = Infinity, minZ = Infinity, maxY = -Infinity, maxZ = -Infinity;
  cuts.forEach((c) => c.loops.forEach((l) => l.forEach((pc) => {
    raw.push(pc);
    const [a, b, cc, d] = bboxOf(pc, 0);
    minY = Math.min(minY, a); minZ = Math.min(minZ, b); maxY = Math.max(maxY, cc); maxZ = Math.max(maxZ, d);
  })));
  raw.push(...polyPieces([[minY, minZ], [maxY, minZ], [maxY, maxZ], [minY, maxZ]]));
  const scale = Math.hypot(maxY - minY, maxZ - minZ);
  const tol = 1e-7 * scale;

  // which part (index) is at a point: later parts win, as drawn in the 3-D view
  const cutBoxes = cuts.map((c) => {
    let a = Infinity, b = Infinity, cc = -Infinity, d = -Infinity;
    c.loops.forEach((l) => l.forEach((pc) => {
      const bb = bboxOf(pc, 0);
      a = Math.min(a, bb[0]); b = Math.min(b, bb[1]); cc = Math.max(cc, bb[2]); d = Math.max(d, bb[3]);
    }));
    return [a, b, cc, d];
  });
  const partAt = (y, z) => {
    for (let k = cuts.length - 1; k >= 0; k--) {
      const bb = cutBoxes[k];
      if (y < bb[0] || y > bb[2] || z < bb[1] || z > bb[3]) continue;
      if (cuts[k].inside(y, z)) return k;
    }
    return -1;
  };

  // the domain: the box, or (screening) only what a closed metal does not shut off
  const box0 = [minY, maxY, minZ, maxZ];
  const inBox = (y, z) => y > box0[0] && y < box0[1] && z > box0[2] && z < box0[3];
  const screen = symmetry ? screenedDomain(partAt, parts, box0, isSemi, isCond) : null;
  const inDom = screen ? screen.inDomain : inBox;
  let outline = arrangement(raw, tol);
  if (screen) {
    outline = outline.filter((pc) => bordersDomain(pc, inDom, 1e-3 * scale));
    [minY, maxY, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const pc of outline) {
      const [a, b, cc, d] = bboxOf(pc, 0);
      minY = Math.min(minY, a); minZ = Math.min(minZ, b); maxY = Math.max(maxY, cc); maxZ = Math.max(maxZ, d);
    }
  }
  const yc = (minY + maxY) / 2, zc = (minZ + maxZ) / 2;

  // symmetry of what is left: mirrors about the centre lines, rotation about the centre
  const labelAt = (y, z) => {
    if (!inDom(y, z)) return 'outside';
    const k = partAt(y, z);
    return physicsLabel(k >= 0 ? parts[k] : null);
  };
  const sym = symmetry ? detectSymmetry(outline, labelAt, [minY, maxY, minZ, maxZ], tol) : { y: false, z: false, rot: 0 };
  let nrot = 0;                                   // rotation order used for meshing (0: none)
  if (sym.rot && (sym.y || sym.z)) {
    if (sym.rot === 'circle') {
      // radius of the semiconductor (the outermost arc with semiconductor inside it)
      let rs = 0;
      for (const pc of outline) {
        if (!pc.arc) continue;
        const [cx, cy, r, a0, a1] = pc.arc;
        const am = (a0 + a1) / 2;
        const k = partAt(cx + (r - 1e-3 * scale) * Math.cos(am), cy + (r - 1e-3 * scale) * Math.sin(am));
        if (k >= 0 && isSemi(parts[k])) rs = Math.max(rs, r);
      }
      if (!rs) rs = Math.max(maxY - minY, maxZ - minZ) / 2;
      const per = radial ? Math.PI * rs / hq : Math.PI * rs / (3 * hq);
      nrot = Math.min(128, 4 * Math.max(1, Math.round(per / 4)));
    } else nrot = sym.rot;
  }
  const [ry, rz] = sym.center || [yc, zc];
  // fundamental domain: a wedge of angle π/n from a mirror line, or the half / quarter
  const a0 = sym.y ? Math.PI / 2 : 0;
  const a1 = a0 + (nrot ? Math.PI / nrot : 0);
  const inWedge = (y, z, eps) => {
    const dy = y - ry, dz = z - rz;
    if (Math.hypot(dy, dz) < 1e-9 * scale) return true;
    let t = Math.atan2(dz, dy) - a0;
    t -= TAU * Math.floor((t + Math.PI) / TAU);
    return t >= -eps && t <= (a1 - a0) + eps;
  };
  // corners within the symmetry tolerance of a cut line are moved onto it (a hexagon saved to
  // 1e-4 nm has its corners 5e-5 nm off the lines at 30°; left there they leave slivers)
  const lines = nrot ? [a0, a1] : [sym.y && Math.PI / 2, sym.z && 0].filter((a) => a !== false);
  if (lines.length) outline = outline.map((pc) => snapPiece(pc, nrot ? [ry, rz] : [yc, zc], lines, 1e3 * tol));
  let inFund;
  if (nrot) {
    const L = 2 * scale;
    outline.push(...[a0, a1].map((a) => ({ line: [ry, rz, ry + L * Math.cos(a), rz + L * Math.sin(a)] })));
    inFund = (q) => inWedge(q[0], q[1], 1e-6);
  } else {
    if (sym.y) outline.push({ line: [yc, minZ, yc, maxZ] });
    if (sym.z) outline.push({ line: [minY, zc, maxY, zc] });
    inFund = (q) => (!sym.y || q[0] >= yc - 10 * tol) && (!sym.z || q[1] >= zc - 10 * tol);
  }
  const pieces = arrangement(outline, tol)
    .filter((pc) => inFund(pieceAt(pc, 0.5)) && bordersDomain(pc, inDom, 1e-3 * scale));
  const inRegion = nrot
    ? (y, z) => inDom(y, z) && inWedge(y, z, 0)
    : (y, z) => inDom(y, z) && (!sym.y || y > yc) && (!sym.z || z > zc);
  const fullBox = [minY, maxY, minZ, maxZ];
  if (!nrot && sym.y) minY = yc;
  if (!nrot && sym.z) minZ = zc;

  // per-part caps: semiconductors hq; thin layers ~ thickness / layers (thickness ≈ 2 area / perimeter)
  const caps = parts.map((part, k) => {
    let cap = isSemi(part) ? hq : h;
    const polys = cuts[k].loops.map((l) => samplePieces(l, Math.PI / 90));
    let area = 0, perim = 0;
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const [xa, ya] = poly[i];
        const [xb, yb] = poly[(i + 1) % poly.length];
        area += xa * yb - xb * ya;
        perim += Math.hypot(xb - xa, yb - ya);
      }
    }
    area = Math.abs(area) / 2;
    if (perim > 0) cap = Math.min(cap, (2 * area / perim) / layers);
    return Math.max(cap, 1e-3 * scale);
  });
  const capAt = (y, z) => {
    const k = partAt(y, z);
    return k >= 0 ? caps[k] : h;
  };
  const hmin = Math.min(h, ...caps);

  // size field: arc refinement (cf) and the caps, graded at rate G
  const seed = [];
  const seedSegs = [];
  for (const pc of pieces) {
    if (!pc.arc) continue;
    const L = pieceLength(pc);
    const s = Math.min(h, L / Math.max(1, Math.ceil(Math.abs(arcSweep(pc.arc)) / cf - 1e-9)));
    const a = pieceAt(pc, 0), b = pieceAt(pc, 1);
    seed.push(a, b);
    seedSegs.push([a[0], a[1], b[0], b[1], s, s]);
  }
  const corners = [[minY, minZ], [maxY, maxZ]];
  const R0 = new Region([...seed, ...corners], [hmin], seedSegs.length ? seedSegs : [[minY, minZ, minY, minZ, h, h]], h, g, capAt);
  const sizeAt = (y, z) => R0.sizeAt(y, z);

  // sample every sub-piece once along the size field; shared ends are welded
  const P = [];
  const ids = new Map();
  const key = (q) => `${Math.round(q[0] / (10 * tol))},${Math.round(q[1] / (10 * tol))}`;
  const node = (q) => {
    const k = key(q);
    if (!ids.has(k)) { ids.set(k, P.length / 2); P.push(q[0], q[1]); }
    return ids.get(k);
  };
  const edges = [];
  const bsegs = [];
  for (const pc of pieces) {
    const L = pieceLength(pc);
    const M = 64;
    const cum = new Float64Array(M + 1);
    for (let i = 0; i < M; i++) {
      const q = pieceAt(pc, (i + 0.5) / M);
      cum[i + 1] = cum[i] + (L / M) / sizeAt(q[0], q[1]);
    }
    let nseg = Math.max(1, Math.round(cum[M]));
    if (pc.arc) nseg = Math.max(nseg, Math.ceil(Math.abs(arcSweep(pc.arc)) / cf - 1e-9));
    const tsamp = [0];
    let i = 0;
    for (let kk = 1; kk < nseg; kk++) {
      const target = (cum[M] * kk) / nseg;
      while (cum[i + 1] < target) i++;
      tsamp.push((i + (target - cum[i]) / (cum[i + 1] - cum[i])) / M);
    }
    tsamp.push(1);
    let prev = node(pieceAt(pc, 0));
    for (let kk = 1; kk < tsamp.length; kk++) {
      const q = pieceAt(pc, tsamp[kk]);
      const id = kk === tsamp.length - 1 ? node(q) : (P.push(q[0], q[1]), P.length / 2 - 1);
      if (id !== prev) {
        edges.push([prev, id]);
        const s0 = sizeAt(P[2 * prev], P[2 * prev + 1]);
        bsegs.push([P[2 * prev], P[2 * prev + 1], P[2 * id], P[2 * id + 1], s0, s0]);
      }
      prev = id;
    }
  }
  const nb = P.length / 2;
  const Bpts = [];
  for (let k = 0; k < nb; k++) Bpts.push([P[2 * k], P[2 * k + 1]]);
  const R = new Region(Bpts, [hmin], bsegs, h, g, capAt);

  // interior points on a size-adapted quadtree, kept away from every interface
  const cand = [];
  const half = (Math.max(maxY - minY, maxZ - minZ) / 2) * 1.0001;
  const stack = [[(minY + maxY) / 2, (minZ + maxZ) / 2, half]];
  while (stack.length) {
    const [x, y, s] = stack.pop();
    if (2 * s > R.sizeAt(x, y) && s > hmin / 4) {
      const q = s / 2;
      stack.push([x - q, y - q, q], [x + q, y - q, q], [x - q, y + q, q], [x + q, y + q, q]);
    } else if (inRegion(x, y)) cand.push(x, y);
    if (cand.length > 4e6) throw new Error('The cross-section mesh would be too large; use a coarser size.');
  }
  const grid = new Map();
  const cell = h;
  for (let k = 0; k < cand.length; k += 2) {
    const x = cand[k], y = cand[k + 1];
    const s = R.sizeAt(x, y);
    if (R.boundaryDist(x, y) - R.d < 0.6 * s) continue;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let ok = true;
    for (let i = -1; i <= 1 && ok; i++) {
      for (let j = -1; j <= 1 && ok; j++) {
        const list = grid.get((cx + i) * 73856093 ^ (cy + j) * 19349663);
        if (!list) continue;
        for (let m = 0; m < list.length; m += 2) if (Math.hypot(list[m] - x, list[m + 1] - y) < 0.75 * s) { ok = false; break; }
      }
    }
    if (!ok) continue;
    P.push(x, y);
    const kk = cx * 73856093 ^ cy * 19349663;
    if (!grid.has(kk)) grid.set(kk, []);
    grid.get(kk).push(x, y);
  }
  const n = P.length / 2;
  if (n > 400000) throw new Error('The cross-section mesh would be too large; use a coarser size.');

  // constrained Delaunay triangulation (four far helper points, dropped afterwards)
  const X = new Float64Array(2 * (n + 4));
  X.set(P);
  const pad = Math.max(maxY - minY, maxZ - minZ, h);
  X.set([minY - pad, minZ - pad, maxY + pad, minZ - pad, maxY + pad, maxZ + pad, minY - pad, maxZ + pad], 2 * n);
  let del, keep;
  const tiny = 1e-10 * hmin * hmin;
  const triangulate = () => {
    del = new Delaunator(X);
    new Constrainautor(del, edges);
    const T = del.triangles;
    keep = new Uint8Array(T.length / 3);
    for (let t = 0; t < keep.length; t++) {
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      const area = (X[2 * b] - X[2 * a]) * (X[2 * c + 1] - X[2 * a + 1]) - (X[2 * c] - X[2 * a]) * (X[2 * b + 1] - X[2 * a + 1]);
      keep[t] = a < n && b < n && c < n && Math.abs(area) > tiny
        && inRegion((X[2 * a] + X[2 * b] + X[2 * c]) / 3, (X[2 * a + 1] + X[2 * b + 1] + X[2 * c + 1]) / 3) ? 1 : 0;
    }
  };
  triangulate();

  // relaxation (as in mesh2d): interior points only, never onto an interface
  let iters = 0;
  if (n > nb && relax > 0) {
    const F = new Float64Array(2 * n);
    for (; iters < relax; iters++) {
      const T = del.triangles;
      const He = del.halfedges;
      const list = [];
      for (let e = 0; e < T.length; e++) {
        if (!keep[(e / 3) | 0]) continue;
        const o = He[e];
        if (o !== -1 && keep[(o / 3) | 0] && o < e) continue;
        list.push(T[e], T[e % 3 === 2 ? e - 2 : e + 1]);
      }
      const m = list.length / 2;
      const L = new Float64Array(m);
      const L0 = new Float64Array(m);
      let sumL = 0, sumL0 = 0;
      for (let k = 0; k < m; k++) {
        const a = list[2 * k], b = list[2 * k + 1];
        L[k] = Math.hypot(X[2 * b] - X[2 * a], X[2 * b + 1] - X[2 * a + 1]);
        L0[k] = R.sizeAt((X[2 * a] + X[2 * b]) / 2, (X[2 * a + 1] + X[2 * b + 1]) / 2);
        sumL += L[k] * L[k];
        sumL0 += L0[k] * L0[k];
      }
      const sc = 1.2 * Math.sqrt(sumL / sumL0);
      F.fill(0);
      for (let k = 0; k < m; k++) {
        const a = list[2 * k], b = list[2 * k + 1];
        const push = Math.max(L0[k] * sc - L[k], 0) / Math.max(L[k], 1e-12);
        const fx = push * (X[2 * a] - X[2 * b]);
        const fy = push * (X[2 * a + 1] - X[2 * b + 1]);
        F[2 * a] += fx; F[2 * a + 1] += fy;
        F[2 * b] -= fx; F[2 * b + 1] -= fy;
      }
      let moved = 0;
      for (let i = nb; i < n; i++) {
        const x = X[2 * i] + 0.2 * F[2 * i];
        const y = X[2 * i + 1] + 0.2 * F[2 * i + 1];
        const dd = Math.hypot(x - X[2 * i], y - X[2 * i + 1]);
        if (dd < 1e-12) continue;
        const s = R.sizeAt(x, y);
        // stay inside the box, off the interfaces, and in the same part as before
        // (the distance field lives on a background grid of spacing R.d: allow for its error)
        if (!inRegion(x, y) || R.boundaryDist(x, y) - R.d < 0.3 * s || partAt(x, y) !== partAt(X[2 * i], X[2 * i + 1])) continue;
        X[2 * i] = x;
        X[2 * i + 1] = y;
        if (dd / s > moved) moved = dd / s;
      }
      triangulate();
      if (moved < 1e-3) { iters++; break; }
    }
  }

  // triangles, their parts, quality
  const T = del.triangles;
  const tris = [];
  const label = [];
  let qmin = 1, qsum = 0;
  for (let t = 0; t < keep.length; t++) {
    if (!keep[t]) continue;
    let a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
    const area = (X[2 * b] - X[2 * a]) * (X[2 * c + 1] - X[2 * a + 1]) - (X[2 * c] - X[2 * a]) * (X[2 * b + 1] - X[2 * a + 1]);
    if (area < 0) [b, c] = [c, b];                 // counter-clockwise
    tris.push(a, b, c);
    label.push(partAt((X[2 * a] + X[2 * b] + X[2 * c]) / 3, (X[2 * a + 1] + X[2 * b + 1] + X[2 * c + 1]) / 3));
    const q = triQuality(X, a, b, c);
    qsum += q;
    if (q < qmin) qmin = q;
  }
  // assemble the whole cut from the fundamental domain: nodes on a mirror line are shared
  let pts = Array.from(X.subarray(0, 2 * n));
  let tr = tris;
  let lab = label;
  const eps = 1e-6 * scale;
  // a copied triangle belongs to the part at its centroid (a mirror maps the top sheet onto the
  // bottom one), unless sampling the curved outlines says otherwise: then to its original's part
  const relabel = (k, y, z) => {
    const q = partAt(y, z);
    return physicsLabel(q >= 0 ? parts[q] : null) === physicsLabel(k >= 0 ? parts[k] : null) ? q : k;
  };
  if (nrot) {
    ({ pts, tris: tr, label: lab } = rotateSector(pts, tr, lab, [ry, rz], a0, a1, nrot, eps, relabel));
  } else {
    for (const [axis, c] of [[0, yc], [1, zc]]) {
      if (!(axis === 0 ? sym.y : sym.z)) continue;
      ({ pts, tris: tr, label: lab } = reflect(pts, tr, lab, axis, c, eps, relabel));
    }
  }
  const nt = tr.length / 3;
  const factor = nrot ? 2 * nrot : (sym.y ? 2 : 1) * (sym.z ? 2 : 1);
  return {
    x0, plane, pts, tris: tr, part: lab,
    parts: parts.map((p) => p.id), box: fullBox,
    nv: pts.length / 2, nt, qmin, qavg: tris.length ? qsum / (tris.length / 3) : 0, iters, h, hq,
    symmetry: {
      y: sym.y, z: sym.z, rot: nrot, round: sym.rot === 'circle', center: nrot ? [ry, rz] : [yc, zc], factor,
      screened: screen ? screen.dropped : [],
    },
  };
}

/** Material and doping of a part: what the physics sees (which part it is does not matter). */
const physicsLabel = (p) => (p ? `${p.material}|${p.doping ? `${p.doping.type}:${p.doping.conc}` : ''}` : 'vacuum');

/**
 * Symmetry of the cut: { y, z, rot, center }. y: symmetric under y -> 2 yc - y about the centre
 * line of the box (outlines map onto outlines, and labels match at sample points all over the
 * box); likewise z. rot: the highest order n (3 … 12) of a rotation about the centre that maps
 * the cut onto itself, 'circle' when every outline is an arc about one centre and the labels
 * depend on the radius only, or 0. center: the rotation centre.
 */
function detectSymmetry(outline, label, [minY, maxY, minZ, maxZ], tol) {
  const yc = (minY + maxY) / 2, zc = (minZ + maxZ) / 2;
  const boxes = outline.map((pc) => bboxOf(pc, 1e3 * tol));
  const onOutline = (x, y) => outline.some((pc, i) => {
    const b = boxes[i];
    return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && paramOf(pc, x, y, 1e3 * tol) != null;
  });
  const test = (map) => {
    for (const pc of outline) {
      for (let k = 0; k <= 8; k++) {
        const [a, b] = map(pieceAt(pc, k / 8));
        if (!onOutline(a, b)) return false;
      }
    }
    const N = 41;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        // off-grid points (irrational offsets), so they do not sit on outlines
        const y = minY + (maxY - minY) * ((i + 0.3819) / N);
        const z = minZ + (maxZ - minZ) * ((j + 0.6180) / N);
        const [a, b] = map([y, z]);
        if (label(y, z) !== label(a, b)) return false;
      }
    }
    return true;
  };
  const out = {
    y: maxY - minY > 0 && test(([y, z]) => [2 * yc - y, z]),
    z: maxZ - minZ > 0 && test(([y, z]) => [y, 2 * zc - z]),
    rot: 0,
  };
  // rotation centre: the arcs' common centre, else the mean of the outline's corner points
  // (a symmetric set of points: its mean is the fixed point of the rotation)
  const arcs = outline.filter((pc) => pc.arc);
  let c = null;
  if (arcs.length === outline.length && arcs.length) {
    const [cx, cy] = arcs[0].arc;
    if (arcs.every((pc) => Math.hypot(pc.arc[0] - cx, pc.arc[1] - cy) < 1e3 * tol)) c = [cx, cy];
  }
  const round = c != null;
  if (!c) {
    const seen = new Map();
    for (const pc of outline) {
      for (const t of [0, 1]) {
        const q = pieceAt(pc, t);
        seen.set(`${Math.round(q[0] / (1e3 * tol))},${Math.round(q[1] / (1e3 * tol))}`, q);
      }
    }
    const qs = [...seen.values()];
    c = [qs.reduce((s, q) => s + q[0], 0) / qs.length, qs.reduce((s, q) => s + q[1], 0) / qs.length];
  }
  const turn = (ang) => ([y, z]) => {
    const dy = y - c[0], dz = z - c[1];
    return [c[0] + dy * Math.cos(ang) - dz * Math.sin(ang), c[1] + dy * Math.sin(ang) + dz * Math.cos(ang)];
  };
  if (round && test(turn(TAU / 7.31)) && test(turn(TAU / 2.77))) out.rot = 'circle';
  else {
    for (const n of [12, 10, 8, 6, 5, 4, 3]) {
      if (test(turn(TAU / n))) { out.rot = n; break; }
    }
  }
  out.center = c;
  return out;
}

/** A line piece with each end that lies within d of a line through c (at an angle in angs) moved onto it. */
function snapPiece(pc, c, angs, d) {
  if (!pc.line) return pc;
  const q = pc.line.slice();
  for (const k of [0, 2]) {
    for (const a of angs) {
      const ux = Math.cos(a), uz = Math.sin(a);
      const dy = q[k] - c[0], dz = q[k + 1] - c[1];
      const off = -uz * dy + ux * dz;
      if (Math.abs(off) > 0 && Math.abs(off) < d) {
        const t = ux * dy + uz * dz;
        q[k] = c[0] + t * ux;
        q[k + 1] = c[1] + t * uz;
      }
    }
  }
  return { line: q };
}

/** True if a piece lies in the domain or on its boundary (a point beside it is inside). */
function bordersDomain(pc, inDom, d) {
  const q = pieceAt(pc, 0.5);
  let nx, ny;
  if (pc.line) {
    const [x0, y0, x1, y1] = pc.line;
    const L = Math.hypot(x1 - x0, y1 - y0) || 1;
    nx = -(y1 - y0) / L; ny = (x1 - x0) / L;
  } else {
    const [cx, cy, r] = pc.arc;
    nx = (q[0] - cx) / r; ny = (q[1] - cy) / r;
  }
  return inDom(q[0] + d * nx, q[1] + d * ny) || inDom(q[0] - d * nx, q[1] - d * ny);
}

/**
 * Screening: the parts of the box that a closed metal shuts off from every semiconductor (the
 * metal is an electrode at a fixed potential, so nothing outside it acts on the inside, and
 * nothing outside holds charge without a semiconductor). Returns null when nothing is shut
 * off, else { inDomain(y, z), dropped: names of the parts left out }.
 * On a raster of the box: flood the non-metal cells; keep the regions with a semiconductor
 * and the metals that touch them.
 */
function screenedDomain(partAt, parts, [minY, maxY, minZ, maxZ], isSemi, isCond) {
  const W = maxY - minY, H = maxZ - minZ;
  const d = Math.max(W, H) / 400;
  const nx = Math.max(2, Math.ceil(W / d)), ny = Math.max(2, Math.ceil(H / d));
  const cls = new Int8Array(nx * ny);                    // 0 other, 1 semiconductor, 2 metal
  const partOf = new Int32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = partAt(minY + (i + 0.5) * W / nx, minZ + (j + 0.5) * H / ny);
      partOf[j * nx + i] = k;
      cls[j * nx + i] = k < 0 ? 0 : isCond(parts[k]) ? 2 : isSemi(parts[k]) ? 1 : 0;
    }
  }
  const comp = new Int32Array(nx * ny).fill(-1);
  const keep = [];
  let nc = 0;
  for (let s0 = 0; s0 < nx * ny; s0++) {
    if (cls[s0] === 2 || comp[s0] >= 0) continue;
    let semi = false;
    const stack = [s0];
    comp[s0] = nc;
    while (stack.length) {
      const c = stack.pop();
      if (cls[c] === 1) semi = true;
      const i = c % nx, j = (c - i) / nx;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const q = jj * nx + ii;
        if (cls[q] !== 2 && comp[q] < 0) { comp[q] = nc; stack.push(q); }
      }
    }
    keep.push(semi);
    nc++;
  }
  if (keep.every(Boolean)) return null;
  const metals = new Set();
  for (let c = 0; c < nx * ny; c++) {
    if (cls[c] !== 2) continue;
    const i = c % nx, j = (c - i) / nx;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const q = jj * nx + ii;
        if (cls[q] !== 2 && keep[comp[q]]) metals.add(partOf[c]);
      }
    }
  }
  const cellOf = (y, z) => [Math.min(nx - 1, Math.max(0, Math.floor((y - minY) / W * nx))),
    Math.min(ny - 1, Math.max(0, Math.floor((z - minZ) / H * ny)))];
  const inDomain = (y, z) => {
    if (!(y > minY && y < maxY && z > minZ && z < maxZ)) return false;
    const k = partAt(y, z);
    if (k >= 0 && isCond(parts[k])) return metals.has(k);
    // a point off the metals: its raster region (the nearest non-metal cell)
    const [i, j] = cellOf(y, z);
    for (let r = 0; r <= 4; r++) {
      let best = -1, bd = Infinity;
      for (let dj = -r; dj <= r; dj++) {
        for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny || cls[jj * nx + ii] === 2) continue;
          const dd = Math.hypot(minY + (ii + 0.5) * W / nx - y, minZ + (jj + 0.5) * H / ny - z);
          if (dd < bd) { bd = dd; best = jj * nx + ii; }
        }
      }
      if (best >= 0) return keep[comp[best]];
    }
    return false;
  };
  const dropped = [];
  const used = new Set();
  for (let c = 0; c < nx * ny; c++) if (partOf[c] >= 0 && (cls[c] === 2 ? metals.has(partOf[c]) : keep[comp[c]])) used.add(partOf[c]);
  parts.forEach((p, k) => { if (!used.has(k)) dropped.push(p.name); });
  return { inDomain, dropped };
}

/** Reflect a mesh across the line coordinate[axis] = c; nodes on the line are shared. */
function reflect(pts, tris, label, axis, c, eps, relabel) {
  const n = pts.length / 2;
  const P = pts.slice();
  const image = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const v = pts[2 * i + axis];
    if (Math.abs(v - c) < eps) { image[i] = i; continue; }
    image[i] = P.length / 2;
    P.push(axis === 0 ? 2 * c - pts[2 * i] : pts[2 * i], axis === 1 ? 2 * c - pts[2 * i + 1] : pts[2 * i + 1]);
  }
  const T = tris.slice();
  const L = label.slice();
  for (let t = 0; t < tris.length / 3; t++) {
    const a = image[tris[3 * t]], b = image[tris[3 * t + 1]], cc = image[tris[3 * t + 2]];
    T.push(a, cc, b);                                   // a reflection flips orientation
    L.push(relabel(label[t], (P[2 * a] + P[2 * b] + P[2 * cc]) / 3, (P[2 * a + 1] + P[2 * b + 1] + P[2 * cc + 1]) / 3));
  }
  return { pts: P, tris: T, label: L };
}

/**
 * The whole cut from a wedge between the rays at angles a0 and a1 = a0 + π/n about c (both
 * mirror lines): reflect it across the ray a1 into a sector of angle 2π/n, then turn that n
 * times. Nodes on shared rays (and the centre) are welded exactly, by index.
 */
function rotateSector(pts, tris, label, c, a0, a1, n, eps, relabel) {
  const nw = pts.length / 2;
  const onRay = (i, a) => {
    const dy = pts[2 * i] - c[0], dz = pts[2 * i + 1] - c[1];
    return Math.abs(-Math.sin(a) * dy + Math.cos(a) * dz) < eps && Math.cos(a) * dy + Math.sin(a) * dz > -eps;
  };
  // reflect across the line at angle a1
  const ux = Math.cos(a1), uz = Math.sin(a1);
  const P = pts.slice();
  const image = new Int32Array(nw);
  for (let i = 0; i < nw; i++) {
    if (onRay(i, a1)) { image[i] = i; continue; }
    const dy = pts[2 * i] - c[0], dz = pts[2 * i + 1] - c[1];
    const p = dy * ux + dz * uz;
    image[i] = P.length / 2;
    P.push(c[0] + 2 * p * ux - dy, c[1] + 2 * p * uz - dz);
  }
  const T = tris.slice();
  const L = label.slice();
  const centroid = (Q, a, b, cc) => [(Q[2 * a] + Q[2 * b] + Q[2 * cc]) / 3, (Q[2 * a + 1] + Q[2 * b + 1] + Q[2 * cc + 1]) / 3];
  for (let t = 0; t < tris.length / 3; t++) {
    const a = image[tris[3 * t]], b = image[tris[3 * t + 1]], cc = image[tris[3 * t + 2]];
    T.push(a, cc, b);
    L.push(relabel(label[t], ...centroid(P, a, b, cc)));
  }
  // the sector's first ray (a0) and its image (the next sector's first ray)
  const ns = P.length / 2;
  const first = [];
  for (let i = 0; i < nw; i++) if (onRay(i, a0)) first.push(i);
  const isImage = new Int32Array(ns).fill(-1);
  for (const i of first) if (image[i] !== i) isImage[image[i]] = i;
  const out = P.slice();
  const tr = T.slice();
  const lab = L.slice();
  let prev = Int32Array.from({ length: ns }, (_, i) => i);
  for (let k = 1; k < n; k++) {
    const ang = (TAU * k) / n, ca = Math.cos(ang), sa = Math.sin(ang);
    const G = new Int32Array(ns).fill(-1);
    for (const i of first) G[i] = prev[image[i]];                 // shared with the previous sector
    for (let i = 0; i < ns; i++) {
      if (G[i] >= 0) continue;
      if (k === n - 1 && isImage[i] >= 0) { G[i] = isImage[i]; continue; }   // closes onto sector 0
      const dy = P[2 * i] - c[0], dz = P[2 * i + 1] - c[1];
      G[i] = out.length / 2;
      out.push(c[0] + dy * ca - dz * sa, c[1] + dy * sa + dz * ca);
    }
    for (let t = 0; t < L.length; t++) {
      const a = G[T[3 * t]], b = G[T[3 * t + 1]], cc = G[T[3 * t + 2]];
      tr.push(a, b, cc);
      lab.push(relabel(L[t], ...centroid(out, a, b, cc)));
    }
    prev = G;
  }
  return { pts: out, tris: tr, label: lab };
}
