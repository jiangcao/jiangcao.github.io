// Part types and their parameters: sizes, bounding boxes, volumes, validation.
// No Three.js here, so the mesher (and its Web Worker) can use it too.
import { validateProfile, profileBox, profileArea, PROFILE_PRESETS } from './profile.js';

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
  profile: {
    label: 'Profile',
    hasAxis: true,
    axisLabel: 'Sweep axis',
    fields: [{ key: 'L', label: 'Length' }],
    defaults: { L: 20, axis: 'x', outer: PROFILE_PRESETS.find((x) => x.key === 'trapezoid').outer, holes: [] },
    hint: 'Any cross-section you draw (outline, holes, rounded corners), swept along the axis.',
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
    case 'profile': {
      const b = profileBox(p);
      return [Math.max(-b.min[0], b.max[0]), Math.max(-b.min[1], b.max[1]), p.L / 2];
    }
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
    case 'profile': return profileArea(p) * p.L;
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
  if (type === 'profile') {
    const err = validateProfile(p);
    if (err) return err;
  }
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
