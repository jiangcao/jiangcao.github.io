// Profiles: cross-sections drawn as polygons, with an optional corner radius per vertex.
//
// A profile part stores params.outer = [[a, b, r], ...] (one closed outline) and
// params.holes = [[[a, b, r], ...], ...], in the part's local (a, b) plane, centred on the
// part centre. The solid is the outline minus the holes, swept along the part axis by L.
// No DOM / Three.js here: used by the renderer, the mesher (workers) and the editor.

const EPS = 1e-9;

const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
const len = (v) => Math.hypot(v[0], v[1]);
const cross = (u, v) => u[0] * v[1] - u[1] * v[0];

/** Signed area of a polygon given as [[x, y], ...] (positive: counter-clockwise). */
export function signedArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

/**
 * Corner radii actually used: each corner's fillet needs a tangent length r / tan(θ/2) along
 * both of its edges; where two fillets would overlap on an edge, both radii are reduced.
 */
export function effectiveRadii(loop) {
  const n = loop.length;
  const r = loop.map((v) => Math.max(0, v[2] || 0));
  const tanHalf = loop.map((v, i) => {
    const u = sub(loop[(i + n - 1) % n], v);
    const w = sub(loop[(i + 1) % n], v);
    const cos = Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1]) / ((len(u) * len(w)) || 1)));
    const theta = Math.acos(cos); // interior angle between the two edges
    return theta > Math.PI - 1e-6 || theta < 1e-6 ? null : Math.tan(theta / 2);
  });
  // Shrink all corners at once (not one after another), so symmetric shapes stay symmetric.
  for (let pass = 0; pass < 8; pass++) {
    const k = loop.map((_, i) => {
      const j = (i + 1) % n;
      const L = len(sub(loop[j], loop[i]));
      const d = (tanHalf[i] ? r[i] / tanHalf[i] : 0) + (tanHalf[j] ? r[j] / tanHalf[j] : 0);
      return d > L + EPS ? L / d : 1;
    });
    if (k.every((x) => x === 1)) break;
    for (let i = 0; i < n; i++) r[i] *= Math.min(k[i], k[(i + n - 1) % n]);
  }
  return r.map((x, i) => (tanHalf[i] ? x : 0));
}

/**
 * Boundary pieces of one loop for the mesher and renderer:
 * { line: [x0, y0, x1, y1] } and { arc: [cx, cy, r, a0, a1] } (a1 < a0 for clockwise).
 */
export function loopPieces(loop) {
  const n = loop.length;
  const r = effectiveRadii(loop);
  const corners = loop.map((v, i) => {
    if (!(r[i] > 1e-6)) return { t1: [v[0], v[1]], t2: [v[0], v[1]], arc: null };
    const u0 = sub(loop[(i + n - 1) % n], v);
    const w0 = sub(loop[(i + 1) % n], v);
    const u = [u0[0] / len(u0), u0[1] / len(u0)];
    const w = [w0[0] / len(w0), w0[1] / len(w0)];
    const theta = Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1])));
    const d = r[i] / Math.tan(theta / 2);
    const t1 = [v[0] + u[0] * d, v[1] + u[1] * d];
    const t2 = [v[0] + w[0] * d, v[1] + w[1] * d];
    const bis = [u[0] + w[0], u[1] + w[1]];
    const bl = len(bis);
    const c = [v[0] + (bis[0] / bl) * (r[i] / Math.sin(theta / 2)), v[1] + (bis[1] / bl) * (r[i] / Math.sin(theta / 2))];
    const a0 = Math.atan2(t1[1] - c[1], t1[0] - c[0]);
    let sweep = Math.atan2(t2[1] - c[1], t2[0] - c[0]) - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    return { t1, t2, arc: [c[0], c[1], r[i], a0, a0 + sweep] };
  });
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    if (c.arc) pieces.push({ arc: c.arc });
    const next = corners[(i + 1) % n];
    if (len(sub(next.t1, c.t2)) > 1e-9) pieces.push({ line: [c.t2[0], c.t2[1], next.t1[0], next.t1[1]] });
  }
  return pieces;
}

/** All loops of a profile as boundary pieces: [outer, ...holes]. */
export const profileLoops = (p) => [loopPieces(p.outer), ...(p.holes || []).map(loopPieces)];

/** A loop of pieces as points (arcs split into steps of at most `step` radians). */
export function samplePieces(pieces, step = Math.PI / 24) {
  const pts = [];
  for (const pc of pieces) {
    if (pc.line) pts.push([pc.line[0], pc.line[1]]);
    else {
      const [cx, cy, r, a0, a1] = pc.arc;
      const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / step));
      for (let k = 0; k < n; k++) {
        const a = a0 + ((a1 - a0) * k) / n;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
    }
  }
  return pts;
}

/** Area of the cross-section (outline minus holes, with rounded corners). */
export function profileArea(p) {
  const outer = Math.abs(signedArea(samplePieces(loopPieces(p.outer), Math.PI / 90)));
  const holes = (p.holes || []).reduce((s, h) => s + Math.abs(signedArea(samplePieces(loopPieces(h), Math.PI / 90))), 0);
  return outer - holes;
}

/** Bounding box of the outline vertices: { min: [a, b], max: [a, b] }. */
export function profileBox(p) {
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  for (const [a, b] of p.outer || []) {
    min[0] = Math.min(min[0], a); min[1] = Math.min(min[1], b);
    max[0] = Math.max(max[0], a); max[1] = Math.max(max[1], b);
  }
  return { min, max };
}

// ---------------------------------------------------------------- validation

function segmentsCross(p1, p2, q1, q2) {
  const d1 = cross(sub(p2, p1), sub(q1, p1));
  const d2 = cross(sub(p2, p1), sub(q2, p1));
  const d3 = cross(sub(q2, q1), sub(p1, q1));
  const d4 = cross(sub(q2, q1), sub(p2, q1));
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

function selfIntersects(loop) {
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsCross(loop[i], loop[(i + 1) % n], loop[j], loop[(j + 1) % n])) return true;
    }
  }
  return false;
}

function loopsCross(A, B) {
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B.length; j++) {
      if (segmentsCross(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length])) return true;
    }
  }
  return false;
}

export function pointInPolygon(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function checkLoop(loop, what) {
  if (!Array.isArray(loop) || loop.length < 3) return `${what} needs at least 3 points`;
  for (const v of loop) {
    if (!Array.isArray(v) || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return `${what}: every point needs two numbers`;
    if (v[2] != null && !(Number.isFinite(v[2]) && v[2] >= 0)) return `${what}: corner radii must be zero or positive`;
  }
  for (let i = 0; i < loop.length; i++) {
    if (len(sub(loop[i], loop[(i + 1) % loop.length])) < 1e-6) return `${what} has two points at the same place`;
  }
  if (selfIntersects(loop)) return `${what} crosses itself`;
  const seen = new Set();
  for (const [a, b] of loop) {
    const k = `${Math.round(a * 1e6)},${Math.round(b * 1e6)}`;
    if (seen.has(k)) return `${what} touches itself at (${+a.toFixed(4)}, ${+b.toFixed(4)})`;
    seen.add(k);
  }
  if (Math.abs(signedArea(loop)) < 1e-6) return `${what} has no area`;
  return null;
}

/** Error message, or null if the profile can be built. */
export function validateProfile(p) {
  const e = checkLoop(p.outer, 'The outline');
  if (e) return e;
  const holes = p.holes || [];
  for (let k = 0; k < holes.length; k++) {
    const h = holes[k];
    const eh = checkLoop(h, `Hole ${k + 1}`);
    if (eh) return eh;
    if (loopsCross(p.outer, h) || !h.every(([x, y]) => pointInPolygon(x, y, p.outer))) return `Hole ${k + 1} must lie inside the outline`;
    for (let j = 0; j < k; j++) {
      if (loopsCross(holes[j], h) || pointInPolygon(h[0][0], h[0][1], holes[j]) || pointInPolygon(holes[j][0][0], holes[j][0][1], h)) {
        return `Holes ${j + 1} and ${k + 1} overlap`;
      }
    }
  }
  return null;
}

/** Round coordinates to 1e-4 nm and drop zero radii (keeps files tidy). */
export function tidyLoop(loop) {
  return loop.map(([a, b, r]) => {
    const v = [Math.round(a * 1e4) / 1e4, Math.round(b * 1e4) / 1e4];
    return r > 0 ? [...v, Math.round(r * 1e4) / 1e4] : v;
  });
}

/**
 * Shift a profile so its outline's bounding box is centred on (0, 0).
 * Returns { outer, holes, shift: [da, db] } — move the part centre by da·a + db·b to keep
 * the solid where it was.
 */
export function recenterProfile(p) {
  const { min, max } = profileBox(p);
  const da = (min[0] + max[0]) / 2;
  const db = (min[1] + max[1]) / 2;
  const move = (loop) => tidyLoop(loop.map(([a, b, r]) => [a - da, b - db, r || 0]));
  return { outer: move(p.outer), holes: (p.holes || []).map(move), shift: [da, db] };
}

// ---------------------------------------------------------------- preset shapes (nm)

export const PROFILE_PRESETS = [
  { key: 'rect', label: 'Rectangle', outer: [[-6, -4], [6, -4], [6, 4], [-6, 4]] },
  { key: 'rounded', label: 'Rounded rectangle', outer: [[-8, -4, 2], [8, -4, 2], [8, 4, 2], [-8, 4, 2]] },
  { key: 'trapezoid', label: 'Tapered fin', hint: 'Fin with sloped sides and a rounded top', outer: [[-5, -10], [5, -10], [3, 10, 1.5], [-3, 10, 1.5]] },
  { key: 'circle', label: 'Circle', hint: 'A square with full corner radius', outer: [[-5, -5, 5], [5, -5, 5], [5, 5, 5], [-5, 5, 5]] },
  { key: 'hexagon', label: 'Hexagonal wire', outer: [0, 1, 2, 3, 4, 5].map((k) => [6 * Math.cos((k * Math.PI) / 3), 6 * Math.sin((k * Math.PI) / 3)]).map(([a, b]) => [Math.round(a * 1e4) / 1e4, Math.round(b * 1e4) / 1e4]) },
  { key: 'tgate', label: 'T-gate', hint: 'Narrow foot, wide head', outer: [[-3, -10], [3, -10], [3, 2], [12, 2], [12, 8], [-12, 8], [-12, 2], [-3, 2]] },
  { key: 'lshape', label: 'L-shape', outer: [[-8, -8], [8, -8], [8, -2], [-2, -2], [-2, 8], [-8, 8]] },
  {
    key: 'shell', label: 'Gate shell around a fin', hint: 'Wraps an 8 × 20 nm fin with rounded top corners',
    outer: [[-13, -10], [-4, -10], [-4, 10, 1], [4, 10, 1], [4, -10], [13, -10], [13, 16, 3], [-13, 16, 3]],
  },
  {
    key: 'frame', label: 'Rectangular ring', hint: 'Outline with a rounded hole',
    outer: [[-10, -6], [10, -6], [10, 6], [-10, 6]], holes: [[[-7, -3, 1], [7, -3, 1], [7, 3, 1], [-7, 3, 1]]],
  },
];

// ---------------------------------------------------------------- outlines of other parts

const circle = (cx, cy, r, n = 64) => Array.from({ length: n }, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)]);
const rect = (cx, cy, hw, hh) => [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]];

/**
 * Outlines (polylines in the (a, b) plane, offset by (oa, ob)) of a part's cross-section,
 * for showing neighbours behind the profile editor. `ab` gives the part's own a, b half sizes.
 */
export function sectionOutlines(part, oa, ob, ab) {
  const p = part.params;
  switch (part.type) {
    case 'block': return [rect(oa, ob, ab[0], ab[1])];
    case 'cylinder': return [circle(oa, ob, p.r)];
    case 'tube': return [circle(oa, ob, p.ro), circle(oa, ob, p.ri)];
    case 'wrap': {
      const wo = p.wi / 2 + p.t, H = p.hi + p.tt, y0 = ob - H / 2;
      return [[[oa - wo, y0], [oa - p.wi / 2, y0], [oa - p.wi / 2, y0 + p.hi], [oa + p.wi / 2, y0 + p.hi], [oa + p.wi / 2, y0], [oa + wo, y0], [oa + wo, y0 + H], [oa - wo, y0 + H]]];
    }
    case 'frame': return [rect(oa, ob, p.wi / 2 + p.t, p.hi / 2 + p.tt), rect(oa, ob, p.wi / 2, p.hi / 2)];
    case 'profile':
      return [p.outer, ...(p.holes || [])].map((l) => samplePieces(loopPieces(l)).map(([a, b]) => [a + oa, b + ob]));
    default: return [];
  }
}
