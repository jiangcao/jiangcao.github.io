// Orbitals on a grid (solver/orbitals.py): decoding, isosurfaces by marching tetrahedra, and cube files.
// The grid: point (i, j, l) sits at origin + i*axes[0] + j*axes[1] + l*axes[2] (angstrom), values in C order (i slowest).
// Along a periodic axis the grid holds one period, so its cells wrap around to the first plane.

const BOHR = 0.529177210903;

/** int16 base64 → Float32Array of the values. */
export function decode(item, shape) {
  const bin = atob(item.data);
  const n = shape[0] * shape[1] * shape[2];
  if (bin.length !== 2 * n) throw new Error(`${item.label}: ${bin.length / 2} values for a ${shape.join('×')} grid`);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let v = bin.charCodeAt(2 * k) | (bin.charCodeAt(2 * k + 1) << 8);
    if (v > 32767) v -= 65536;
    out[k] = v * item.scale;
  }
  return out;
}

// Kuhn's six tetrahedra of a cube around its diagonal 0–7 (corner c = x + 2y + 4z): neighbouring cubes split their shared faces
// the same way, so the surface has no cracks.
const TETS = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
const CORNER = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];

/**
 * The surface value = iso of a grid field: { positions, normals } (Float32Array, angstrom), normals pointing to smaller values,
 * the outside of the region value > iso. Vertices on the same grid edge are shared, so the normals are smooth.
 */
export function isosurface(values, grid, iso) {
  const [n0, n1, n2] = grid.shape;
  const per = grid.periodic || [false, false, false];
  const A = grid.axes, O = grid.origin;
  const c0 = per[0] ? n0 : n0 - 1, c1 = per[1] ? n1 : n1 - 1, c2 = per[2] ? n2 : n2 - 1;
  const idx = (i, j, l) => ((i % n0) * n1 + (j % n1)) * n2 + (l % n2);
  const at = (i, j, l) => [O[0] + i * A[0][0] + j * A[1][0] + l * A[2][0], O[1] + i * A[0][1] + j * A[1][1] + l * A[2][1], O[2] + i * A[0][2] + j * A[1][2] + l * A[2][2]];
  // gradient in grid steps (central differences, wrapped along periodic axes, one-sided at open edges) → cartesian by the
  // inverse transpose of the step matrix
  const inv = invT(A);
  const step = (i, n, p, d) => (p ? (i + d + n) % n : Math.min(n - 1, Math.max(0, i + d)));
  const grad = (i, j, l) => {
    i %= n0; j %= n1; l %= n2;
    const g = [
      (values[idx(step(i, n0, per[0], 1), j, l)] - values[idx(step(i, n0, per[0], -1), j, l)]) / 2,
      (values[idx(i, step(j, n1, per[1], 1), l)] - values[idx(i, step(j, n1, per[1], -1), l)]) / 2,
      (values[idx(i, j, step(l, n2, per[2], 1))] - values[idx(i, j, step(l, n2, per[2], -1))]) / 2,
    ];
    return [inv[0][0] * g[0] + inv[0][1] * g[1] + inv[0][2] * g[2], inv[1][0] * g[0] + inv[1][1] * g[1] + inv[1][2] * g[2], inv[2][0] * g[0] + inv[2][1] * g[1] + inv[2][2] * g[2]];
  };

  const pos = [], nrm = [], index = [];
  const seen = new Map();
  const N = (c0 + 1) * (c1 + 1) * (c2 + 1);
  const vkey = (i, j, l) => (i * (c1 + 1) + j) * (c2 + 1) + l; // unwrapped corner id: the two ends of a periodic cell differ
  const vertex = (a, b) => {
    const ka = vkey(...a), kb = vkey(...b);
    const key = ka < kb ? ka * N + kb : kb * N + ka;
    let id = seen.get(key);
    if (id !== undefined) return id;
    const va = values[idx(...a)], vb = values[idx(...b)];
    const t = va === vb ? 0.5 : (iso - va) / (vb - va);
    const pa = at(...a), pb = at(...b);
    const ga = grad(...a), gb = grad(...b);
    pos.push(pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1]), pa[2] + t * (pb[2] - pa[2]));
    let gx = ga[0] + t * (gb[0] - ga[0]), gy = ga[1] + t * (gb[1] - ga[1]), gz = ga[2] + t * (gb[2] - ga[2]);
    const len = Math.hypot(gx, gy, gz) || 1;
    nrm.push(-gx / len, -gy / len, -gz / len);
    id = pos.length / 3 - 1;
    seen.set(key, id);
    return id;
  };
  // a triangle wound so that its face points from the inside corner `pin` to the outside corner `pout`
  const tri = (a, b, c, pin, pout) => {
    const p = (k) => [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]];
    const A0 = p(a), B0 = p(b), C0 = p(c);
    const u = [B0[0] - A0[0], B0[1] - A0[1], B0[2] - A0[2]], w = [C0[0] - A0[0], C0[1] - A0[1], C0[2] - A0[2]];
    const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
    const dir = [pout[0] - pin[0], pout[1] - pin[1], pout[2] - pin[2]];
    if (nx * dir[0] + ny * dir[1] + nz * dir[2] < 0) index.push(a, c, b); else index.push(a, b, c);
  };

  const cv = new Float32Array(8), cp = new Array(8);
  for (let i = 0; i < c0; i++) for (let j = 0; j < c1; j++) for (let l = 0; l < c2; l++) {
    let above = 0;
    for (let c = 0; c < 8; c++) {
      cp[c] = [i + CORNER[c][0], j + CORNER[c][1], l + CORNER[c][2]];
      cv[c] = values[idx(...cp[c])];
      if (cv[c] > iso) above++;
    }
    if (above === 0 || above === 8) continue;
    for (const t of TETS) {
      const ins = t.filter((c) => cv[c] > iso), outs = t.filter((c) => cv[c] <= iso);
      if (!ins.length || !outs.length) continue;
      const P = (c) => at(...cp[c]);
      if (ins.length === 1 || outs.length === 1) {
        const lone = ins.length === 1 ? ins[0] : outs[0];
        const rest = ins.length === 1 ? outs : ins;
        const v = rest.map((r) => vertex(cp[lone], cp[r]));
        const pin = ins.length === 1 ? P(lone) : P(rest[0]), pout = ins.length === 1 ? P(rest[0]) : P(lone);
        tri(v[0], v[1], v[2], pin, pout);
      } else {
        const [a, b] = ins, [c, d] = outs;
        const ac = vertex(cp[a], cp[c]), ad = vertex(cp[a], cp[d]), bc = vertex(cp[b], cp[c]), bd = vertex(cp[b], cp[d]);
        tri(ac, ad, bd, P(a), P(c));
        tri(ac, bd, bc, P(a), P(c));
      }
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), index: pos.length / 3 > 65535 ? new Uint32Array(index) : new Uint16Array(index) };
}

/** Inverse transpose of the matrix whose rows are the grid steps: d/dr = invT · d/d(index). */
function invT(A) {
  const [a, b, c] = A;
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  // inverse of M (columns = steps), then transpose: rows of the result are the reciprocal vectors / det
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const r0 = cross(b, c), r1 = cross(c, a), r2 = cross(a, b);
  // gradient_cart = sum_k (dv/dk) * r_k / det  → as a matrix acting on (dv/di, dv/dj, dv/dl): columns r0, r1, r2
  return [[r0[0] / det, r1[0] / det, r2[0] / det], [r0[1] / det, r1[1] / det, r2[1] / det], [r0[2] / det, r1[2] / det, r2[2] / det]];
}

/** A Gaussian cube file of one orbital (bohr), with the atoms of the structure; readable by VESTA, VMD, Avogadro. */
export function toCube(values, grid, item, structure, Z) {
  const [n0, n1, n2] = grid.shape;
  const f = (x) => x.toFixed(6).padStart(12);
  const e = (x) => x.toExponential(5).padStart(13);
  const lines = [`MaterialBuilder ${item.label}: band ${item.band + 1}${item.kd ? `, k = (${item.kd.map((x) => x.toFixed(3)).join(', ')})` : ''}, E = ${item.energy.toFixed(4)} eV`,
    'psi (bohr^-3/2), outer loop a, inner loop c'];
  lines.push(`${String(structure.n).padStart(5)}${grid.origin.map((x) => f(x / BOHR)).join('')}`);
  grid.axes.forEach((ax, k) => lines.push(`${String(grid.shape[k]).padStart(5)}${ax.map((x) => f(x / BOHR)).join('')}`));
  structure.elements.forEach((el, k) => {
    const z = Z(el);
    lines.push(`${String(z).padStart(5)}${f(z)}${structure.positions[k].map((x) => f(x / BOHR)).join('')}`);
  });
  let row = [];
  for (let i = 0; i < n0; i++) for (let j = 0; j < n1; j++) {
    for (let l = 0; l < n2; l++) {
      row.push(e(values[(i * n1 + j) * n2 + l]));
      if (row.length === 6) { lines.push(row.join('')); row = []; }
    }
    if (row.length) { lines.push(row.join('')); row = []; }
  }
  return lines.join('\n') + '\n';
}
