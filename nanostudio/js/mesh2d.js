// Unstructured 2-D mesher for cross-sections with curved edges.
//
//  1. Boundary: arcs are split evenly in angle (at most `cf` radians per edge, so small radii
//     stay round); straight edges are graded: element size starts at the size of the
//     neighbouring arc and grows by at most the growth rate G per element, up to h.
//  2. Size field: h(p) = min(h, s_j + (G - 1)·|p - b_j|) over boundary nodes b_j of size s_j,
//     so elements are small near tight curvature and grow smoothly into the interior.
//  3. Interior points are seeded on a quadtree refined until each cell matches h(p).
//  4. Constrained Delaunay triangulation (Delaunator + Constrainautor), keeping the boundary.
//  5. Relaxation: interior points repel along over-short edges (spring model with target
//     lengths from the size field, as in DistMesh), then the mesh is re-triangulated;
//     repeated until the points settle. Boundary points never move, so two solids that
//     share a curved surface keep identical points on it.
// Runs in a Web Worker as well as on the page (no DOM, no Three.js).
import Delaunator from 'https://cdn.jsdelivr.net/npm/delaunator@5.1.0/+esm';
import Constrainautor from 'https://cdn.jsdelivr.net/npm/@kninnug/constrainautor@4.1.0/+esm';


// ---------------------------------------------------------------- boundary pieces
// A piece is { line: [x0, y0, x1, y1] } or { arc: [cx, cy, r, a0, a1] } (a1 < a0: clockwise).
// A loop is a closed chain of pieces, each starting where the previous one ends.

export const pieceLength = (p) => (p.line
  ? Math.hypot(p.line[2] - p.line[0], p.line[3] - p.line[1])
  : p.arc[2] * Math.abs(p.arc[4] - p.arc[3]));

export function pieceAt(p, t) {
  if (p.line) {
    const [x0, y0, x1, y1] = p.line;
    return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
  }
  const [cx, cy, r, a0, a1] = p.arc;
  const a = a0 + (a1 - a0) * t;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** Elements on an arc: edges no longer than h and turning at most cf radians each. */
export const arcCount = (len, sweep, h, cf) =>
  Math.max(1, Math.ceil(len / h - 1e-9), Math.ceil(sweep / cf - 1e-9));

/** Rounded rectangle of half sizes (hw, hh), corner radius r, counter-clockwise from (hw, 0). */
export function roundRectPieces(hw, hh, r) {
  r = Math.min(Math.max(r || 0, 0), hw, hh);
  if (r < 1e-3) r = 0;
  const sw = hw - r;
  const sh = hh - r;
  const q = Math.PI / 2;
  return [
    { line: [hw, 0, hw, sh] }, { arc: [sw, sh, r, 0, q] },
    { line: [sw, hh, -sw, hh] }, { arc: [-sw, sh, r, q, 2 * q] },
    { line: [-hw, sh, -hw, -sh] }, { arc: [-sw, -sh, r, 2 * q, 3 * q] },
    { line: [-sw, -hh, sw, -hh] }, { arc: [sw, -sh, r, 3 * q, 4 * q] },
    { line: [hw, -sh, hw, 0] },
  ];
}

/** Circle as four quarter arcs, starting at angle 0. */
export function circlePieces(r) {
  const q = Math.PI / 2;
  return [0, 1, 2, 3].map((k) => ({ arc: [0, 0, r, k * q, (k + 1) * q] }));
}

/**
 * Parameters t in [0, 1) of the points on a straight edge of length L whose element size
 * grows from s0 at the start and s1 at the end by at most G per element, capped at h.
 */
function gradedLine(L, s0, s1, h, G) {
  const g = Math.max(G - 1, 0);
  const size = (x) => Math.max(1e-6, Math.min(h, s0 + g * x, s1 + g * (L - x)));
  const M = 256;
  const cum = new Float64Array(M + 1);
  for (let i = 0; i < M; i++) cum[i + 1] = cum[i] + (L / M) / size(((i + 0.5) * L) / M);
  const n = Math.max(1, Math.round(cum[M]));
  const ts = [0];
  let i = 0;
  for (let k = 1; k < n; k++) {
    const target = (cum[M] * k) / n;
    while (cum[i + 1] < target) i++;
    const f = (target - cum[i]) / (cum[i + 1] - cum[i]);
    ts.push((i + f) / M);
  }
  return ts;
}

/** Points along a loop (excluding each piece's end, which is the next piece's start). */
function discretizeLoop(pieces, h, cf, G) {
  const info = pieces.map((p) => {
    const len = pieceLength(p);
    if (p.arc && len > 1e-9) {
      const n = arcCount(len, Math.abs(p.arc[4] - p.arc[3]), h, cf);
      return { len, n, s: len / n };
    }
    return { len };
  });
  // Size at the end of a straight edge: the neighbouring arc's element size, else h.
  const endSize = (i, dir) => {
    for (let k = 1; k <= pieces.length; k++) {
      const j = (i + dir * k + pieces.length * 2) % pieces.length;
      if (info[j].len < 1e-9) continue;
      return pieces[j].arc ? info[j].s : h;
    }
    return h;
  };
  const pts = [];
  pieces.forEach((p, i) => {
    const I = info[i];
    if (I.len < 1e-9) return;
    const ts = p.arc
      ? Array.from({ length: I.n }, (_, k) => k / I.n)
      : gradedLine(I.len, endSize(i, -1), endSize(i, +1), h, G);
    for (const t of ts) pts.push(pieceAt(p, t));
  });
  return pts;
}

// ---------------------------------------------------------------- region queries
// Every query below is O(1) or close to it, so the mesher scales with the number of
// elements rather than (elements × boundary edges).

/**
 * Background grid over the region holding the size field and the distance to the boundary,
 * both propagated from the boundary with a two-pass chamfer sweep (O(cells)), plus a
 * band index of the boundary edges for exact inside tests.
 */
export class Region {
  /** capAt(x, y): optional local upper bound on the element size (applied before grading). */
  constructor(B, bsize, segs, h, g, capAt = null) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of B) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    this.minX = minX; this.minY = minY; this.maxX = maxX; this.maxY = maxY;
    this.h = h;
    const hmin = Math.min(...bsize);
    const W = maxX - minX, H = maxY - minY;
    // cell size: fine enough to follow the size field, at most ~250k cells
    const d = Math.max(hmin / 2, Math.sqrt((W * H) / 250000), 1e-6);
    const nx = Math.max(2, Math.ceil(W / d) + 3), ny = Math.max(2, Math.ceil(H / d) + 3);
    this.d = d; this.nx = nx; this.ny = ny;
    this.ox = minX - d; this.oy = minY - d;
    const size = new Float32Array(nx * ny).fill(h);
    const dist = new Float32Array(nx * ny).fill(1e30);
    // seed cells along every boundary edge
    for (const [x0, y0, x1, y1, s0, s1] of segs) {
      const L = Math.hypot(x1 - x0, y1 - y0);
      const k = Math.max(1, Math.ceil((2 * L) / d));
      for (let i = 0; i <= k; i++) {
        const t = i / k;
        const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
        const cx = Math.round((x - this.ox) / d), cy = Math.round((y - this.oy) / d);
        const c = cy * nx + cx;
        const sv = s0 + (s1 - s0) * t;
        const dv = Math.hypot(this.ox + cx * d - x, this.oy + cy * d - y);
        if (sv + g * dv < size[c]) size[c] = sv + g * dv;
        if (dv < dist[c]) dist[c] = dv;
      }
    }
    if (capAt) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const c = y * nx + x;
          const cap = capAt(this.ox + x * d, this.oy + y * d);
          if (cap < size[c]) size[c] = cap;
        }
      }
    }
    // chamfer sweeps (forward, then backward) with 8 neighbours
    const D1 = d, D2 = d * Math.SQRT2;
    const relax = (c, n, w) => {
      if (size[n] + g * w < size[c]) size[c] = size[n] + g * w;
      if (dist[n] + w < dist[c]) dist[c] = dist[n] + w;
    };
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = y * nx + x;
        if (x > 0) relax(c, c - 1, D1);
        if (y > 0) {
          relax(c, c - nx, D1);
          if (x > 0) relax(c, c - nx - 1, D2);
          if (x < nx - 1) relax(c, c - nx + 1, D2);
        }
      }
    }
    for (let y = ny - 1; y >= 0; y--) {
      for (let x = nx - 1; x >= 0; x--) {
        const c = y * nx + x;
        if (x < nx - 1) relax(c, c + 1, D1);
        if (y < ny - 1) {
          relax(c, c + nx, D1);
          if (x < nx - 1) relax(c, c + nx + 1, D2);
          if (x > 0) relax(c, c + nx - 1, D2);
        }
      }
    }
    for (let i = 0; i < size.length; i++) if (size[i] > h) size[i] = h;
    this.size = size;
    this.dist = dist;
    // horizontal bands of boundary edges for the even-odd inside test
    const nbands = Math.max(1, Math.min(4096, segs.length));
    this.bh = (H || 1) / nbands;
    this.bands = Array.from({ length: nbands }, () => []);
    for (const sg of segs) {
      const lo = Math.max(0, Math.floor((Math.min(sg[1], sg[3]) - minY) / this.bh));
      const hi = Math.min(nbands - 1, Math.floor((Math.max(sg[1], sg[3]) - minY) / this.bh));
      for (let b = lo; b <= hi; b++) this.bands[b].push(sg);
    }
  }

  sample(arr, x, y) {
    const fx = (x - this.ox) / this.d, fy = (y - this.oy) / this.d;
    let ix = Math.floor(fx), iy = Math.floor(fy);
    ix = ix < 0 ? 0 : ix > this.nx - 2 ? this.nx - 2 : ix;
    iy = iy < 0 ? 0 : iy > this.ny - 2 ? this.ny - 2 : iy;
    const tx = Math.min(1, Math.max(0, fx - ix)), ty = Math.min(1, Math.max(0, fy - iy));
    const c = iy * this.nx + ix;
    return (arr[c] * (1 - tx) + arr[c + 1] * tx) * (1 - ty) + (arr[c + this.nx] * (1 - tx) + arr[c + this.nx + 1] * tx) * ty;
  }

  /** Target element size at (x, y). */
  sizeAt(x, y) { return Math.min(this.h, this.sample(this.size, x, y)); }

  /** Approximate distance to the boundary. */
  boundaryDist(x, y) { return this.sample(this.dist, x, y); }

  /** Exact even-odd test against the boundary edges in (x, y)'s band. */
  inside(x, y) {
    if (y < this.minY || y > this.maxY || x < this.minX || x > this.maxX) return false;
    const b = Math.min(this.bands.length - 1, Math.max(0, Math.floor((y - this.minY) / this.bh)));
    let c = false;
    for (const [x0, y0, x1, y1] of this.bands[b]) {
      if ((y0 > y) !== (y1 > y) && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0)) c = !c;
    }
    return c;
  }
}

export const triQuality = (P, a, b, c) => {
  const ax = P[2 * a], ay = P[2 * a + 1];
  const ux = P[2 * b] - ax, uy = P[2 * b + 1] - ay;
  const vx = P[2 * c] - ax, vy = P[2 * c + 1] - ay;
  const area = Math.abs(ux * vy - uy * vx) / 2;
  const s = ux * ux + uy * uy + vx * vx + vy * vy + (vx - ux) ** 2 + (vy - uy) ** 2;
  return s > 0 ? (4 * Math.sqrt(3) * area) / s : 0;
};

// ---------------------------------------------------------------- the mesher

/**
 * Mesh the region bounded by `loops` (first: outer boundary; others: holes).
 * opts: { h, cf, growth, relax } — max element size, curvature factor (rad),
 * maximum growth rate, relaxation iterations.
 * Returns { pts, tris, nb, ni, qmin, qavg, iters } (pts flat [x, y, ...], tris flat).
 */
export function meshRegion(loops, { h, cf = 0.4, growth = 1.5, relax = 8 } = {}) {
  const G = Math.max(1.01, growth);
  const g = G - 1;

  // 1. boundary nodes and edges
  const B = [];
  const edges = [];
  for (const pieces of loops) {
    const raw = discretizeLoop(pieces, h, cf, G);
    const loop = [];
    for (const p of raw) {
      const last = loop.length ? B[loop[loop.length - 1]] : null;
      if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 1e-9) continue;
      loop.push(B.length);
      B.push(p);
    }
    if (loop.length > 1 && Math.hypot(B[loop[0]][0] - B[loop.at(-1)][0], B[loop[0]][1] - B[loop.at(-1)][1]) < 1e-9) {
      loop.pop();
      B.pop();
    }
    if (loop.length < 3) throw new Error('degenerate boundary');
    for (let k = 0; k < loop.length; k++) edges.push([loop[k], loop[(k + 1) % loop.length]]);
  }
  const nb = B.length;
  // boundary node sizes: mean length of the two edges at each node
  const bsize = new Float64Array(nb);
  const bcount = new Float64Array(nb);
  for (const [a, b] of edges) {
    const l = Math.hypot(B[b][0] - B[a][0], B[b][1] - B[a][1]);
    bsize[a] += l; bsize[b] += l; bcount[a]++; bcount[b]++;
  }
  for (let i = 0; i < nb; i++) bsize[i] = Math.min(h, bsize[i] / Math.max(bcount[i], 1));
  const hmin = Math.min(...bsize);
  const segs = edges.map(([a, b]) => [B[a][0], B[a][1], B[b][0], B[b][1], bsize[a], bsize[b]]);
  const R = new Region(B, bsize, segs, h, g);

  // 2-3. interior points on a size-adapted quadtree, kept away from the boundary and each other
  const cand = [];
  const half = (Math.max(R.maxX - R.minX, R.maxY - R.minY) / 2) * 1.0001;
  const stack = [[(R.minX + R.maxX) / 2, (R.minY + R.maxY) / 2, half]];
  while (stack.length) {
    const [x, y, s] = stack.pop();
    if (2 * s > R.sizeAt(x, y) && s > hmin / 4) {
      const q = s / 2;
      stack.push([x - q, y - q, q], [x + q, y - q, q], [x - q, y + q, q], [x + q, y + q, q]);
    } else if (R.inside(x, y)) cand.push(x, y);
    if (cand.length > 4e6) throw new Error('too many seed points');
  }
  const cell = h;
  const grid = new Map();
  const I = [];
  for (let k = 0; k < cand.length; k += 2) {
    const x = cand[k], y = cand[k + 1];
    const s = R.sizeAt(x, y);
    if (R.boundaryDist(x, y) < 0.6 * s) continue;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let ok = true;
    for (let i = -1; i <= 1 && ok; i++) {
      for (let j = -1; j <= 1 && ok; j++) {
        const list = grid.get((cx + i) * 73856093 ^ (cy + j) * 19349663);
        if (!list) continue;
        for (let m = 0; m < list.length; m += 2) {
          if (Math.hypot(list[m] - x, list[m + 1] - y) < 0.75 * s) { ok = false; break; }
        }
      }
    }
    if (!ok) continue;
    I.push(x, y);
    const key = cx * 73856093 ^ cy * 19349663;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(x, y);
  }

  // 4. constrained Delaunay triangulation
  const n = nb + I.length / 2;
  // Four far-away helper points after the mesh points: with them the boundary is no longer
  // the convex hull, which keeps long runs of collinear boundary points well-behaved.
  // Triangles that touch them lie outside the region and are dropped.
  const P = new Float64Array(2 * (n + 4));
  B.forEach(([x, y], i) => { P[2 * i] = x; P[2 * i + 1] = y; });
  P.set(I, 2 * nb);
  const pad = Math.max(R.maxX - R.minX, R.maxY - R.minY, h);
  P.set([R.minX - pad, R.minY - pad, R.maxX + pad, R.minY - pad, R.maxX + pad, R.maxY + pad, R.minX - pad, R.maxY + pad], 2 * n);
  let del, keep;
  const triangulate = () => {
    del = new Delaunator(P);
    new Constrainautor(del, edges);
    const T = del.triangles;
    keep = new Uint8Array(T.length / 3);
    const tiny = 1e-9 * hmin * hmin;
    for (let t = 0; t < keep.length; t++) {
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      // zero-area triangles appear between collinear boundary points on sloped edges: drop them
      const area = (P[2 * b] - P[2 * a]) * (P[2 * c + 1] - P[2 * a + 1]) - (P[2 * c] - P[2 * a]) * (P[2 * b + 1] - P[2 * a + 1]);
      keep[t] = a < n && b < n && c < n && Math.abs(area) > tiny && R.inside((P[2 * a] + P[2 * b] + P[2 * c]) / 3, (P[2 * a + 1] + P[2 * b + 1] + P[2 * c + 1]) / 3) ? 1 : 0;
    }
  };
  triangulate();

  // 5. relaxation: springs that only push (target lengths from the size field), then re-triangulate
  let iters = 0;
  if (n > nb && relax > 0) {
    const F = new Float64Array(2 * n);
    for (; iters < relax; iters++) {
      // unique edges of the kept triangles, from Delaunator's half-edges (no hashing)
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
        L[k] = Math.hypot(P[2 * b] - P[2 * a], P[2 * b + 1] - P[2 * a + 1]);
        L0[k] = R.sizeAt((P[2 * a] + P[2 * b]) / 2, (P[2 * a + 1] + P[2 * b + 1]) / 2);
        sumL += L[k] * L[k];
        sumL0 += L0[k] * L0[k];
      }
      const scale = 1.2 * Math.sqrt(sumL / sumL0);
      F.fill(0);
      for (let k = 0; k < m; k++) {
        const a = list[2 * k], b = list[2 * k + 1];
        const push = Math.max(L0[k] * scale - L[k], 0) / Math.max(L[k], 1e-12);
        const fx = push * (P[2 * a] - P[2 * b]);
        const fy = push * (P[2 * a + 1] - P[2 * b + 1]);
        F[2 * a] += fx; F[2 * a + 1] += fy;
        F[2 * b] -= fx; F[2 * b + 1] -= fy;
      }
      let moved = 0;
      for (let i = nb; i < n; i++) {
        const x = P[2 * i] + 0.2 * F[2 * i];
        const y = P[2 * i + 1] + 0.2 * F[2 * i + 1];
        const dd = Math.hypot(x - P[2 * i], y - P[2 * i + 1]);
        if (dd < 1e-12) continue;
        const s = R.sizeAt(x, y);
        if (!R.inside(x, y) || R.boundaryDist(x, y) < 0.3 * s) continue;
        P[2 * i] = x;
        P[2 * i + 1] = y;
        if (dd / s > moved) moved = dd / s;
      }
      triangulate();
      if (moved < 1e-3) { iters++; break; }
    }
  }

  const T = del.triangles;
  const tris = [];
  let qmin = 1, qsum = 0;
  for (let t = 0; t < keep.length; t++) {
    if (!keep[t]) continue;
    const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
    tris.push(a, b, c);
    const q = triQuality(P, a, b, c);
    qsum += q;
    if (q < qmin) qmin = q;
  }
  const nt = tris.length / 3;
  return { pts: P.slice(0, 2 * n), tris, nb, ni: n - nb, qmin, qavg: nt ? qsum / nt : 0, iters };
}
