// Swept tetrahedral mesher.
//
// Every domain is an extrusion, so it is meshed in three steps:
//   1. triangulate the 2-D cross-section (curved sections: graded remesh + relaxation,
//      see mesh2d.js; straight-sided sections: structured grids),
//   2. sweep the triangles along the extrusion axis into layers of prisms,
//   3. split each prism into three tetrahedra. The split direction is chosen from the
//      global vertex numbers (Dompierre et al., 1999), so neighbouring prisms always
//      agree on the diagonal of the face they share and the mesh is conforming.
// Everything here is linear in the number of elements and free of DOM / Three.js, so it
// runs in Web Workers (mesh.worker.js) as well as on the page.
import { modelBox, boxDiagonal } from './shapes.js';
import { section2d, sectionKey, sweepLength, SECTION_DEFAULTS } from './section.js';
import { frameOf } from './shapes.js';

// f: maximum element size as a fraction of the device diagonal.
// cf: curvature factor, the largest angle (radians) one element edge may turn along a curved
//     boundary (element edge <= cf x radius). Keeps small radii round at large element sizes.
// growth: maximum growth rate, how much bigger each element may be than its neighbour
//     towards the interior (refinement near curvature fades out at this rate).
export const SIZE_PRESETS = [
  { key: 'xxfine', label: 'Extremely fine', f: 0.014, cf: 0.2, growth: 1.3 },
  { key: 'xfine', label: 'Extra fine', f: 0.02, cf: 0.25, growth: 1.35 },
  { key: 'finer', label: 'Finer', f: 0.028, cf: 0.3, growth: 1.4 },
  { key: 'fine', label: 'Fine', f: 0.038, cf: 0.35, growth: 1.45 },
  { key: 'normal', label: 'Normal', f: 0.05, cf: 0.4, growth: 1.5 },
  { key: 'coarse', label: 'Coarse', f: 0.07, cf: 0.55, growth: 1.55 },
  { key: 'coarser', label: 'Coarser', f: 0.1, cf: 0.6, growth: 1.6 },
  { key: 'xcoarse', label: 'Extra coarse', f: 0.15, cf: 0.8, growth: 1.85 },
  { key: 'xxcoarse', label: 'Extremely coarse', f: 0.22, cf: 1.0, growth: 2 },
];

export const MAX_TETS = 1_500_000;

const presetOf = (model) => SIZE_PRESETS.find((p) => p.key === model.mesh.preset) || SIZE_PRESETS[4];

/** All mesh parameters for the model: { h, cf, growth, relax, method }. */
export function meshSettings(model) {
  const m = model.mesh;
  const pr = presetOf(model);
  const diag = boxDiagonal(modelBox(model.parts.map((p) => ({ ...p, visible: true }))));
  const custom = !!m.custom;
  return {
    h: custom && m.hmax > 0 ? m.hmax : +(diag * pr.f).toPrecision(3),
    cf: custom && m.cf > 0 ? m.cf : pr.cf,
    growth: custom && m.growth > 1 ? m.growth : pr.growth,
    relax: Number.isFinite(m.relax) ? Math.max(0, Math.min(50, Math.round(m.relax))) : SECTION_DEFAULTS.relax,
    method: m.method === 'structured' ? 'structured' : 'graded',
  };
}

/** Maximum element size in nm for the model's current mesh settings. */
export const elementSize = (model) => meshSettings(model).h;
/** Curvature factor for the model's current mesh settings. */
export const curvatureFactor = (model) => meshSettings(model).cf;

export const sweepLayers = (L, h) => Math.max(1, Math.ceil(L / h - 1e-9));

/** Identifies a domain's mesh: same key, same mesh (used to reuse unchanged domains). */
export const domainKey = (part, s) => JSON.stringify([part.type, part.params, s]);

// Rotations that bring the smallest vertex number of a prism to position 0.
const ROT = [
  [0, 1, 2, 3, 4, 5],
  [1, 2, 0, 4, 5, 3],
  [2, 0, 1, 5, 3, 4],
  [3, 5, 4, 0, 2, 1],
  [4, 3, 5, 1, 0, 2],
  [5, 4, 3, 2, 1, 0],
];
const V = new Array(6);
const W = new Array(6);

function splitPrism(out, o) {
  let m = 0;
  for (let i = 1; i < 6; i++) if (V[i] < V[m]) m = i;
  const r = ROT[m];
  for (let i = 0; i < 6; i++) W[i] = V[r[i]];
  if (Math.min(W[1], W[5]) < Math.min(W[2], W[4])) {
    out[o++] = W[0]; out[o++] = W[1]; out[o++] = W[2]; out[o++] = W[5];
    out[o++] = W[0]; out[o++] = W[1]; out[o++] = W[5]; out[o++] = W[4];
  } else {
    out[o++] = W[0]; out[o++] = W[1]; out[o++] = W[2]; out[o++] = W[4];
    out[o++] = W[0]; out[o++] = W[4]; out[o++] = W[2]; out[o++] = W[5];
  }
  out[o++] = W[0]; out[o++] = W[4]; out[o++] = W[5]; out[o++] = W[3];
  return o;
}

/** Mean-ratio quality: 1 for a regular tetrahedron, 0 for a flat one. */
function tetQuality(n, a, b, c, d) {
  const ax = n[a * 3], ay = n[a * 3 + 1], az = n[a * 3 + 2];
  const e1x = n[b * 3] - ax, e1y = n[b * 3 + 1] - ay, e1z = n[b * 3 + 2] - az;
  const e2x = n[c * 3] - ax, e2y = n[c * 3 + 1] - ay, e2z = n[c * 3 + 2] - az;
  const e3x = n[d * 3] - ax, e3y = n[d * 3 + 1] - ay, e3z = n[d * 3 + 2] - az;
  const vol = Math.abs(
    e1x * (e2y * e3z - e2z * e3y) - e1y * (e2x * e3z - e2z * e3x) + e1z * (e2x * e3y - e2y * e3x)) / 6;
  const sq = (x, y, z) => x * x + y * y + z * z;
  const sum = sq(e1x, e1y, e1z) + sq(e2x, e2y, e2z) + sq(e3x, e3y, e3z)
    + sq(e2x - e1x, e2y - e1y, e2z - e1z) + sq(e3x - e1x, e3y - e1y, e3z - e1z) + sq(e3x - e2x, e3y - e2y, e3z - e2z);
  return sum > 0 ? (12 * Math.cbrt(3 * vol) ** 2) / sum : 0;
}

const HIST_BINS = 20;

function sweepDomain(part, sec, h) {
  const { pts, tris } = sec;
  const L = sweepLength(part);
  const { a, b, c } = frameOf(part);
  const center = [part.params.cx, part.params.cy, part.params.cz];
  const N = pts.length / 2;
  const nt = tris.length / 3;
  const nz = sweepLayers(L, h);
  const nodes = new Float32Array(N * (nz + 1) * 3);
  let o = 0;
  for (let k = 0; k <= nz; k++) {
    const zc = -L / 2 + (L * k) / nz;
    for (let i = 0; i < N; i++) {
      const pa = pts[2 * i];
      const pb = pts[2 * i + 1];
      nodes[o++] = center[0] + a[0] * pa + b[0] * pb + c[0] * zc;
      nodes[o++] = center[1] + a[1] * pa + b[1] * pb + c[1] * zc;
      nodes[o++] = center[2] + a[2] * pa + b[2] * pb + c[2] * zc;
    }
  }
  const tets = new Uint32Array(nt * nz * 12);
  o = 0;
  for (let k = 0; k < nz; k++) {
    const lo = k * N;
    const hi = lo + N;
    for (let t = 0; t < nt; t++) {
      const i = tris[3 * t], j = tris[3 * t + 1], l = tris[3 * t + 2];
      V[0] = lo + i; V[1] = lo + j; V[2] = lo + l;
      V[3] = hi + i; V[4] = hi + j; V[5] = hi + l;
      o = splitPrism(tets, o);
    }
  }
  return { nodes, tets, nz };
}

/**
 * Neighbour of every tetrahedron face (-1 on the domain boundary). Faces are bucketed by
 * their smallest vertex and matched within the bucket: linear time, no hash tables.
 */
export function tetAdjacency(tets, nTets, N) {
  const nf = nTets * 4;
  const fa = new Uint32Array(nf), fb = new Uint32Array(nf), fc = new Uint32Array(nf);
  for (let t = 0; t < nTets; t++) {
    const o = t * 4;
    for (let f = 0; f < 4; f++) {
      const F = FACES[f];
      let x = tets[o + F[0]], y = tets[o + F[1]], z = tets[o + F[2]], s;
      if (x > y) { s = x; x = y; y = s; }
      if (y > z) { s = y; y = z; z = s; }
      if (x > y) { s = x; x = y; y = s; }
      fa[o + f] = x; fb[o + f] = y; fc[o + f] = z;
    }
  }
  const start = new Uint32Array(N + 1);
  for (let f = 0; f < nf; f++) start[fa[f] + 1]++;
  for (let v = 0; v < N; v++) start[v + 1] += start[v];
  const fill = start.slice(0, N);
  const order = new Uint32Array(nf);
  for (let f = 0; f < nf; f++) order[fill[fa[f]]++] = f;
  const adj = new Int32Array(nf).fill(-1);
  for (let v = 0; v < N; v++) {
    for (let i = start[v]; i < start[v + 1]; i++) {
      const f = order[i];
      if (adj[f] !== -1) continue;
      for (let j = i + 1; j < start[v + 1]; j++) {
        const g = order[j];
        if (adj[g] === -1 && fb[f] === fb[g] && fc[f] === fc[g]) {
          adj[f] = g >> 2;
          adj[g] = f >> 2;
          break;
        }
      }
    }
  }
  return adj;
}

/**
 * Mesh a list of parts with settings s. sections: a Map cache of 2-D sections (shape -> mesh),
 * shared between calls so identical cross-sections (stacked sheets, spacer pairs, a moved
 * part) are meshed only once. progress(done, total, label) reports along the way.
 * Returns { domains, timing }; each domain carries its nodes, tetrahedra, quality and
 * face neighbours as typed arrays (transferable from a worker without copying).
 */
export function meshParts(parts, s, { sections = new Map(), progress = () => {} } = {}) {
  const timing = { section: 0, sweep: 0, quality: 0, adjacency: 0, reusedSections: 0 };
  // 1. cross-sections (cached by shape)
  const secs = parts.map((part, i) => {
    progress(i, parts.length * 2, `Cross-section: ${part.name}`);
    const key = sectionKey(part, s.h, s);
    let sec = sections.get(key);
    if (sec) timing.reusedSections++;
    else {
      const t0 = performance.now();
      sec = section2d(part, s.h, s);
      timing.section += performance.now() - t0;
      sections.set(key, sec);
    }
    return sec;
  });
  if (sections.size > 400) sections.clear();
  // 2. size check before allocating anything big
  const estimate = parts.reduce((sum, part, i) => sum + (secs[i].tris.length / 3) * sweepLayers(sweepLength(part), s.h) * 3, 0);
  if (estimate > MAX_TETS) {
    throw new Error(
      `This element size would create about ${Math.round(estimate).toLocaleString('en-US')} tetrahedra `
      + `(limit ${MAX_TETS.toLocaleString('en-US')}). Choose a coarser element size.`);
  }
  // 3. sweep, quality, neighbours
  const domains = parts.map((part, i) => {
    progress(parts.length + i, parts.length * 2, `Sweeping: ${part.name}`);
    const sec = secs[i];
    let t0 = performance.now();
    const { nodes, tets, nz } = sweepDomain(part, sec, s.h);
    const nTets = tets.length / 4;
    let t1 = performance.now();
    timing.sweep += t1 - t0;
    const quality = new Float32Array(nTets);
    const hist = new Uint32Array(HIST_BINS);
    let qmin = 1, qsum = 0;
    for (let t = 0; t < nTets; t++) {
      const q = tetQuality(nodes, tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]);
      quality[t] = q;
      qsum += q;
      if (q < qmin) qmin = q;
      hist[Math.min(HIST_BINS - 1, Math.floor(q * HIST_BINS))]++;
    }
    t0 = performance.now();
    timing.quality += t0 - t1;
    const adj = tetAdjacency(tets, nTets, nodes.length / 3);
    timing.adjacency += performance.now() - t0;
    return {
      partId: part.id, nodes, tets, quality, adj, hist, nTets, nVerts: nodes.length / 3,
      layers: nz, sectionTris: sec.tris.length / 3, method: sec.method,
      q2min: sec.qmin, q2avg: sec.qavg, iters: sec.iters, qmin, qavg: nTets ? qsum / nTets : 0,
    };
  });
  progress(1, 1, 'Done');
  return { domains, timing };
}

/** Combine per-domain results into the statistics shown in the Settings window. */
export function meshStats(domains, extra = {}) {
  const hist = new Array(HIST_BINS).fill(0);
  let tets = 0, vertices = 0, qmin = 1, qsum = 0, q2min = 1, graded = 0;
  for (const d of domains) {
    tets += d.nTets;
    vertices += d.nVerts;
    qsum += d.qavg * d.nTets;
    qmin = Math.min(qmin, d.qmin);
    q2min = Math.min(q2min, d.q2min);
    if (d.method === 'graded') graded++;
    for (let i = 0; i < HIST_BINS; i++) hist[i] += d.hist[i];
  }
  return {
    domains: domains.length, tets, vertices, prisms: tets / 3, qmin, qavg: tets ? qsum / tets : 0,
    q2min, graded, hist, ...extra,
  };
}

/** Mesh the whole model on the calling thread (fallback when Web Workers are unavailable). */
export function meshModel(model) {
  const t0 = performance.now();
  const s = meshSettings(model);
  const { domains, timing } = meshParts(model.parts, s);
  return { h: s.h, cf: s.cf, settings: s, domains, stats: meshStats(domains, { time: performance.now() - t0, timing, reused: 0, workers: 0 }) };
}

// Faces of a tetrahedron: three vertices, then the opposite one.
const FACES = [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 3, 1], [1, 2, 3, 0]];

/**
 * Outer surface of a domain's tetrahedra (faces that belong to exactly one kept element),
 * oriented outwards. `plane` = {n:[x,y,z], c} keeps only elements whose centroid satisfies
 * n·p + c >= 0, which is how the clip plane shows the inside of the mesh. Uses the face
 * neighbours from meshing, so it is a single linear pass.
 */
export function surfaceOf(dom, plane) {
  const { nodes, tets, nTets, adj } = dom;
  let keep = null;
  if (plane) {
    keep = new Uint8Array(nTets);
    const [nx, ny, nz] = plane.n;
    for (let t = 0; t < nTets; t++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const v = tets[t * 4 + k] * 3;
        x += nodes[v]; y += nodes[v + 1]; z += nodes[v + 2];
      }
      keep[t] = (nx * x + ny * y + nz * z) / 4 + plane.c >= 0 ? 1 : 0;
    }
  }
  let nf = 0;
  for (let t = 0; t < nTets; t++) {
    if (keep && !keep[t]) continue;
    for (let f = 0; f < 4; f++) {
      const nb = adj[t * 4 + f];
      if (nb < 0 || (keep && !keep[nb])) nf++;
    }
  }
  const faces = new Uint32Array(nf * 3);
  const faceTet = new Uint32Array(nf);
  let i = 0;
  for (let t = 0; t < nTets; t++) {
    if (keep && !keep[t]) continue;
    const o = t * 4;
    for (let f = 0; f < 4; f++) {
      const nb = adj[o + f];
      if (nb >= 0 && (!keep || keep[nb])) continue;
      const F = FACES[f];
      const a = tets[o + F[0]];
      let b = tets[o + F[1]], c = tets[o + F[2]];
      const d = tets[o + F[3]];
      const ax = nodes[a * 3], ay = nodes[a * 3 + 1], az = nodes[a * 3 + 2];
      const ux = nodes[b * 3] - ax, uy = nodes[b * 3 + 1] - ay, uz = nodes[b * 3 + 2] - az;
      const vx = nodes[c * 3] - ax, vy = nodes[c * 3 + 1] - ay, vz = nodes[c * 3 + 2] - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * (nodes[d * 3] - ax) + ny * (nodes[d * 3 + 1] - ay) + nz * (nodes[d * 3 + 2] - az) > 0) {
        const s = b; b = c; c = s;
      }
      faces[i * 3] = a; faces[i * 3 + 1] = b; faces[i * 3 + 2] = c;
      faceTet[i] = t;
      i++;
    }
  }
  return { faces, faceTet };
}
