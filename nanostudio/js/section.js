// 2-D cross-sections of the solids, triangulated for the swept mesher.
// Straight-sided sections use structured grids; sections with curved edges are remeshed
// with graded sizes and relaxed (see mesh2d.js). No Three.js here (runs in a Web Worker).
import { frameOf, localHalf } from './shapes.js';
import { meshRegion, roundRectPieces, circlePieces } from './mesh2d.js';
import { profileLoops } from './profile.js';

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

/** Boundary loops (outer first, then holes) of sections with curved edges; null if all straight. */
function curvedLoops(part) {
  const p = part.params;
  switch (part.type) {
    case 'block': {
      const [ha, hb] = localHalf(part);
      return p.rc > 0 ? [roundRectPieces(ha, hb, p.rc)] : null;
    }
    case 'cylinder': return [circlePieces(p.r)];
    case 'tube': return [circlePieces(p.ro), circlePieces(p.ri)];
    case 'frame':
      return p.rci > 0 || p.rco > 0
        ? [roundRectPieces(p.wi / 2 + p.t, p.hi / 2 + p.tt, p.rco), roundRectPieces(p.wi / 2, p.hi / 2, p.rci)]
        : null;
    case 'profile': return profileLoops(p);
    default: return null;
  }
}

/** Shape-only part of a cross-section: what the 2-D mesh depends on (not position, length or axis). */
export function sectionKey(part, h, o) {
  const p = part.params;
  let shape;
  switch (part.type) {
    case 'block': shape = [...localHalf(part).slice(0, 2), p.rc || 0]; break;
    case 'cylinder': shape = [p.r]; break;
    case 'tube': shape = [p.ri, p.ro]; break;
    case 'profile': shape = [p.outer, p.holes || []]; break;
    default: shape = [p.wi, p.hi, p.t, p.tt, p.rci || 0, p.rco || 0];
  }
  return JSON.stringify([part.type, shape, h, o.cf, o.growth, o.relax, o.method]);
}

function quality2d(P, T) {
  let qmin = 1, qsum = 0;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const ux = P[2 * b] - P[2 * a], uy = P[2 * b + 1] - P[2 * a + 1];
    const vx = P[2 * c] - P[2 * a], vy = P[2 * c + 1] - P[2 * a + 1];
    const s2 = ux * ux + uy * uy + vx * vx + vy * vy + (vx - ux) ** 2 + (vy - uy) ** 2;
    const q = s2 > 0 ? (2 * Math.sqrt(3) * Math.abs(ux * vy - uy * vx)) / s2 : 0;
    qsum += q;
    if (q < qmin) qmin = q;
  }
  return { qmin, qavg: T.length ? qsum / (T.length / 3) : 0 };
}

/**
 * 2-D triangulation of a part's cross-section (in its local a, b coordinates).
 * Sections with curved edges are remeshed with graded sizes and relaxed (method 'graded');
 * straight-sided ones use structured grids, which are already optimal for them.
 */
export function section2d(part, h, o) {
  const p = part.params;
  const loops = curvedLoops(part);
  // Drawn profiles have no structured alternative: they are always remeshed.
  if (loops && (o.method !== 'structured' || part.type === 'profile')) {
    try {
      const r = meshRegion(loops, { h, cf: o.cf, growth: o.growth, relax: o.relax });
      return { pts: r.pts, tris: r.tris, method: 'graded', qmin: r.qmin, qavg: r.qavg, iters: r.iters, interior: r.ni };
    } catch (err) {
      if (part.type === 'profile') throw new Error(`Could not mesh the cross-section of “${part.name}”: ${err.message}`);
      console.warn('Graded remesh failed, using the structured mesher instead:', err);
    }
  }
  let cs;
  switch (part.type) {
    case 'block': {
      const [ha, hb] = localHalf(part);
      const r = Math.min(p.rc || 0, ha, hb);
      cs = r > 0 ? roundedBlock(ha, hb, r, h, o.cf) : rectilinear(subdivide([-ha, ha], h), subdivide([-hb, hb], h));
      break;
    }
    case 'cylinder': cs = disk(p.r, h, o.cf); break;
    case 'tube': cs = annulus(p.ri, p.ro, h, o.cf); break;
    case 'wrap': {
      const wo = p.wi + 2 * p.t;
      const H = p.hi + p.tt;
      const A = subdivide([-wo / 2, -p.wi / 2, p.wi / 2, wo / 2], h);
      const B = subdivide([-H / 2, -H / 2 + p.hi, H / 2], h);
      cs = rectilinear(A, B, (a, b) => !(Math.abs(a) < p.wi / 2 && b < -H / 2 + p.hi));
      break;
    }
    case 'frame': {
      const wo = p.wi / 2 + p.t;
      const ho = p.hi / 2 + p.tt;
      if (p.rci > 0 || p.rco > 0) {
        cs = roundedShell([p.wi / 2, p.hi / 2, p.rci || 0], [wo, ho, p.rco || 0], h, o.cf);
        break;
      }
      const A = subdivide([-wo, -p.wi / 2, p.wi / 2, wo], h);
      const B = subdivide([-ho, -p.hi / 2, p.hi / 2, ho], h);
      cs = rectilinear(A, B, (a, b) => !(Math.abs(a) < p.wi / 2 && Math.abs(b) < p.hi / 2));
      break;
    }
    default:
      throw new Error(`Unknown object type "${part.type}"`);
  }
  return { pts: cs.pts, tris: cs.tris, method: 'structured', ...quality2d(cs.pts, cs.tris), iters: 0, interior: 0 };
}

/** Sweep length of a part (along its local c axis). */
export function sweepLength(part) {
  return part.type === 'block' ? 2 * localHalf(part)[2] : part.params.L;
}

export const SECTION_DEFAULTS = { cf: 0.4, growth: 1.5, relax: 8, method: 'graded' };

/**
 * Cross-section of a part with target edge length h, plus the sweep length and frame needed
 * to extrude it into 3-D. opts: { cf, growth, relax, method } (a number is taken as cf).
 */
export function crossSection(part, h, opts = {}) {
  const o = { ...SECTION_DEFAULTS, ...(typeof opts === 'number' ? { cf: opts } : opts) };
  const p = part.params;
  return { ...section2d(part, h, o), L: sweepLength(part), frame: frameOf(part), center: [p.cx, p.cy, p.cz] };
}
