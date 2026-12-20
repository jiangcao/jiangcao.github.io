// Swept tetrahedral mesher.
//
// Every domain is an extrusion, so it is meshed in three steps:
//   1. triangulate the 2-D cross-section with the target element size,
//   2. sweep the triangles along the extrusion axis into layers of prisms,
//   3. split each prism into three tetrahedra. The split direction is chosen from the
//      global vertex numbers (Dompierre et al., 1999), so neighbouring prisms always
//      agree on the diagonal of the face they share and the mesh is conforming.
import { crossSection, modelBox, boxDiagonal } from './geometry.js';

// f: maximum element size as a fraction of the device diagonal.
// cf: curvature factor, the largest angle (radians) one element edge may turn along a curved
//     boundary. It keeps small radii round even when the element size is large.
export const SIZE_PRESETS = [
  { key: 'xxfine', label: 'Extremely fine', f: 0.014, cf: 0.2 },
  { key: 'xfine', label: 'Extra fine', f: 0.02, cf: 0.25 },
  { key: 'finer', label: 'Finer', f: 0.028, cf: 0.3 },
  { key: 'fine', label: 'Fine', f: 0.038, cf: 0.35 },
  { key: 'normal', label: 'Normal', f: 0.05, cf: 0.4 },
  { key: 'coarse', label: 'Coarse', f: 0.07, cf: 0.55 },
  { key: 'coarser', label: 'Coarser', f: 0.1, cf: 0.6 },
  { key: 'xcoarse', label: 'Extra coarse', f: 0.15, cf: 0.8 },
  { key: 'xxcoarse', label: 'Extremely coarse', f: 0.22, cf: 1.0 },
];

/** Curvature factor for the model's mesh settings (custom sizes use Normal's). */
export function curvatureFactor(model) {
  if (model.mesh.custom) return 0.4;
  return (SIZE_PRESETS.find((p) => p.key === model.mesh.preset) || SIZE_PRESETS[4]).cf;
}

export const MAX_TETS = 1_500_000;

/** Maximum element size in nm for the model's current mesh settings. */
export function elementSize(model) {
  if (model.mesh.custom && model.mesh.hmax > 0) return model.mesh.hmax;
  const preset = SIZE_PRESETS.find((p) => p.key === model.mesh.preset) || SIZE_PRESETS[4];
  const diag = boxDiagonal(modelBox(model.parts.map((p) => ({ ...p, visible: true }))));
  return +(diag * preset.f).toPrecision(3);
}

export const sweepLayers = (L, h) => Math.max(1, Math.ceil(L / h - 1e-9));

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

function meshDomain(part, cs, h) {
  const { pts, tris, L, frame, center } = cs;
  const N = pts.length / 2;
  const nt = tris.length / 3;
  const nz = sweepLayers(L, h);
  const nodes = new Float32Array(N * (nz + 1) * 3);
  const { a, b, c } = frame;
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
  const nTets = tets.length / 4;
  const quality = new Float32Array(nTets);
  for (let t = 0; t < nTets; t++) {
    quality[t] = tetQuality(nodes, tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]);
  }
  return { partId: part.id, nodes, tets, quality, nTets, nVerts: nodes.length / 3, layers: nz, sectionTris: nt };
}

/** Mesh every domain of the model. Throws when the mesh would be too large. */
export function meshModel(model) {
  const t0 = performance.now();
  const h = elementSize(model);
  const cf = curvatureFactor(model);
  const plans = model.parts.map((part) => ({ part, cs: crossSection(part, h, cf) }));
  const estimate = plans.reduce((s, { cs }) => s + (cs.tris.length / 3) * sweepLayers(cs.L, h) * 3, 0);
  if (estimate > MAX_TETS) {
    throw new Error(
      `This element size would create about ${Math.round(estimate).toLocaleString('en-US')} tetrahedra `
      + `(limit ${MAX_TETS.toLocaleString('en-US')}). Choose a coarser element size.`);
  }
  const domains = plans.map(({ part, cs }) => meshDomain(part, cs, h));

  const BINS = 20;
  const hist = new Array(BINS).fill(0);
  let tets = 0, vertices = 0, qmin = 1, qsum = 0;
  for (const d of domains) {
    tets += d.nTets;
    vertices += d.nVerts;
    let dmin = 1, dsum = 0;
    for (let i = 0; i < d.nTets; i++) {
      const q = d.quality[i];
      dsum += q;
      if (q < dmin) dmin = q;
      hist[Math.min(BINS - 1, Math.floor(q * BINS))]++;
    }
    d.qmin = dmin;
    d.qavg = d.nTets ? dsum / d.nTets : 0;
    qsum += dsum;
    if (dmin < qmin) qmin = dmin;
  }
  return {
    h,
    cf,
    domains,
    stats: {
      domains: domains.length, tets, vertices, prisms: tets / 3,
      qmin, qavg: tets ? qsum / tets : 0, hist, time: performance.now() - t0,
    },
  };
}

// Faces of a tetrahedron: three vertices, then the opposite one.
const FACES = [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 3, 1], [1, 2, 3, 0]];

/**
 * Outer surface of a domain's tetrahedra (faces that belong to exactly one kept element),
 * oriented outwards. `plane` = {n:[x,y,z], c} keeps only elements whose centroid satisfies
 * n·p + c >= 0, which is how the clip plane shows the inside of the mesh.
 */
export function surfaceOf(dom, plane) {
  const { nodes, tets, nTets } = dom;
  const N = nodes.length / 3;
  const numeric = N < 200000; // (a*N + b)*N + c stays an exact integer
  const map = new Map();
  for (let t = 0; t < nTets; t++) {
    const o = t * 4;
    if (plane) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const v = tets[o + k] * 3;
        x += nodes[v]; y += nodes[v + 1]; z += nodes[v + 2];
      }
      if ((plane.n[0] * x + plane.n[1] * y + plane.n[2] * z) / 4 + plane.c < 0) continue;
    }
    for (let f = 0; f < 4; f++) {
      const F = FACES[f];
      let a = tets[o + F[0]], b = tets[o + F[1]], c = tets[o + F[2]], s;
      if (a > b) { s = a; a = b; b = s; }
      if (b > c) { s = b; b = c; c = s; }
      if (a > b) { s = a; a = b; b = s; }
      const key = numeric ? (a * N + b) * N + c : `${a},${b},${c}`;
      if (map.has(key)) map.delete(key);
      else map.set(key, o + f);
    }
  }
  const nf = map.size;
  const faces = new Uint32Array(nf * 3);
  const faceTet = new Uint32Array(nf);
  let i = 0;
  for (const v of map.values()) {
    const f = v & 3;
    const o = v - f;
    const F = FACES[f];
    const a = tets[o + F[0]];
    let b = tets[o + F[1]], c = tets[o + F[2]];
    const d = tets[o + F[3]];
    const ax = nodes[a * 3], ay = nodes[a * 3 + 1], az = nodes[a * 3 + 2];
    const ux = nodes[b * 3] - ax, uy = nodes[b * 3 + 1] - ay, uz = nodes[b * 3 + 2] - az;
    const vx = nodes[c * 3] - ax, vy = nodes[c * 3 + 1] - ay, vz = nodes[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const dot = nx * (nodes[d * 3] - ax) + ny * (nodes[d * 3 + 1] - ay) + nz * (nodes[d * 3 + 2] - az);
    if (dot > 0) { const s = b; b = c; c = s; }
    faces[i * 3] = a; faces[i * 3 + 1] = b; faces[i * 3 + 2] = c;
    faceTet[i] = o / 4;
    i++;
  }
  return { faces, faceTet };
}
