// Conforming triangle mesh of a cross-section x = x0 through the whole device, for the
// Schrödinger–Poisson solver. Same element-size settings as Mesh 1 (size, curvature factor,
// growth rate, relaxation), plus a finer cap in the semiconductors and at least a few
// elements across thin layers.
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
 * The cut of one part by the plane x = x0: { loops (pieces in y, z), inside(y, z) } or null.
 */
function cutOfPart(part, x0) {
  const p = part.params;
  const f = frameOf(part);
  const [, , hc] = localHalf(part);
  const loops = sectionLoops(part);
  if (f.c[0] !== 0) {
    // along x: the cut is the section itself, at (cy, cz); a = y - cy, b = z - cz
    if (Math.abs(x0 - p.cx) > hc + 1e-9) return null;
    const moved = loops.map((l) => l.map((pc) => movePiece(pc, p.cy, p.cz)));
    const polys = moved.map((l) => samplePieces(l, Math.PI / 90));
    return { loops: moved, inside: (y, z) => inPolys(y, z, polys) };
  }
  // along y or z: the plane cuts the section along the line a = const; each interval of b
  // where that line is inside the section becomes a rectangle (extent L along c).
  const a0 = dot3(f.a, [x0 - p.cx, 0, 0]);
  const polys = loops.map((l) => samplePieces(l, Math.PI / 180));
  const cuts = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[(i + 1) % poly.length];
      if ((x1 > a0) !== (x2 > a0)) cuts.push(y1 + ((a0 - x1) * (y2 - y1)) / (x2 - x1));
    }
  }
  cuts.sort((u, v) => u - v);
  const rects = [];
  for (let i = 0; i + 1 < cuts.length; i += 2) if (cuts[i + 1] - cuts[i] > 1e-6) rects.push([cuts[i], cuts[i + 1]]);
  if (!rects.length) return null;
  // world (y, z) of local (b, c): b and c map onto y and z (one of them is x-free)
  const toYZ = (b, c) => {
    const w = [0, 1, 2].map((k) => f.b[k] * b + f.c[k] * c);
    return [p.cy + w[1], p.cz + w[2]];
  };
  const boxes = rects.map(([b0, b1]) => {
    const P = [toYZ(b0, -hc), toYZ(b1, -hc), toYZ(b1, hc), toYZ(b0, hc)];
    const ys = P.map((q) => q[0]);
    const zs = P.map((q) => q[1]);
    return [Math.min(...ys), Math.max(...ys), Math.min(...zs), Math.max(...zs)];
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

/** Cut through the channel: a part named channel / sheet / fin / wire, else the gates' centre. */
export function defaultCut(parts) {
  const vis = parts.filter((p) => p.visible !== false);
  for (const key of ['channel', 'sheet', 'fin', 'wire']) {
    const hits = vis.filter((p) => p.name.toLowerCase().includes(key));
    if (hits.length) return hits.reduce((s, p) => s + p.params.cx, 0) / hits.length;
  }
  const gates = vis.filter((p) => p.name.toLowerCase().includes('gate'));
  const pool = gates.length ? gates : vis;
  const boxes = pool.map(partBox);
  return (Math.min(...boxes.map((b) => b.min[0])) + Math.max(...boxes.map((b) => b.max[0]))) / 2;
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
 * Conforming triangle mesh of the cut x = x0.
 * opts: { h, cf, growth, relax } (Mesh 1 settings), hq: largest element in semiconductors,
 * isSemi(part): true for semiconductor parts, layers: elements across thin layers (default 3).
 * Returns { x0, pts (y, z flat), tris, part (index into parts per triangle, -1: empty space),
 * parts, box, nv, nt, qmin, qavg }.
 */
export function meshCut(model, x0, opts) {
  const { h, cf = 0.4, growth = 1.5, relax = 8, hq = 0.4, isSemi = () => false, layers = 3 } = opts;
  const G = Math.max(1.01, growth);
  const g = G - 1;
  const parts = [];
  const cuts = [];
  for (const part of model.parts) {
    if (part.visible === false) continue;
    const c = cutOfPart(part, x0);
    if (c) { parts.push(part); cuts.push(c); }
  }
  if (!parts.length) throw new Error(`No object crosses the plane x = ${x0} nm.`);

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
  const pieces = arrangement(raw, tol);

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
  const inBox = (y, z) => y > minY && y < maxY && z > minZ && z < maxZ;

  // interior points on a size-adapted quadtree, kept away from every interface
  const cand = [];
  const half = (Math.max(maxY - minY, maxZ - minZ) / 2) * 1.0001;
  const stack = [[(minY + maxY) / 2, (minZ + maxZ) / 2, half]];
  while (stack.length) {
    const [x, y, s] = stack.pop();
    if (2 * s > R.sizeAt(x, y) && s > hmin / 4) {
      const q = s / 2;
      stack.push([x - q, y - q, q], [x + q, y - q, q], [x - q, y + q, q], [x + q, y + q, q]);
    } else if (inBox(x, y)) cand.push(x, y);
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
        && inBox((X[2 * a] + X[2 * b] + X[2 * c]) / 3, (X[2 * a + 1] + X[2 * b + 1] + X[2 * c + 1]) / 3) ? 1 : 0;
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
        if (!inBox(x, y) || R.boundaryDist(x, y) - R.d < 0.3 * s || partAt(x, y) !== partAt(X[2 * i], X[2 * i + 1])) continue;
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
  const nt = tris.length / 3;
  return {
    x0, pts: Array.from(X.subarray(0, 2 * n)), tris, part: label,
    parts: parts.map((p) => p.id), box: [minY, maxY, minZ, maxZ],
    nv: n, nt, qmin, qavg: nt ? qsum / nt : 0, iters, h, hq,
  };
}
