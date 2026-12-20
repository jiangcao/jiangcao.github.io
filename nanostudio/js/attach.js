// Keep neighbours attached when a solid is resized.
//
// Resizing moves the faces of the edited solid. Each face that moves carries the rest of the
// device with it: everything beyond the face shifts by the same amount, and solids that span
// the face are stretched. A device that had no gaps before the edit has none after it.
//
// Along each world axis the edited solid defines a shift s(x):
//   - at or beyond its first / last face: the shift of that face,
//   - at an inner face (the hole of a tube or wrap gate): the shift of that face,
//   - strictly between two faces: their common shift, or none when the faces move apart
//     or together (the solid itself absorbs the change there).
// Round solids on the same axis as an edited cylinder or tube follow radially instead.
import { frameOf, validateParams, clampRadii, localHalf } from './geometry.js';
import { round } from './util.js';

const TOL = 1e-6;
const MIN = 1e-3; // smallest size a neighbour may be squeezed to (nm)
const CK = ['cx', 'cy', 'cz'];
const BLOCK_SIZE = ['sx', 'sy', 'sz'];
const worldAxis = (v) => v.findIndex((x) => x !== 0);

function layout(type, params) {
  const f = frameOf({ type, params });
  return { ka: worldAxis(f.a), kb: worldAxis(f.b), kc: worldAxis(f.c) };
}

/** Coordinates of the faces of a solid along world x, y and z (ascending). */
export function faceCoords(type, p) {
  const c = [p.cx, p.cy, p.cz];
  const out = [null, null, null];
  if (type === 'block') {
    BLOCK_SIZE.forEach((key, k) => { out[k] = [c[k] - p[key] / 2, c[k] + p[key] / 2]; });
    return out;
  }
  const { ka, kb, kc } = layout(type, p);
  out[kc] = [c[kc] - p.L / 2, c[kc] + p.L / 2];
  if (type === 'cylinder') {
    for (const k of [ka, kb]) out[k] = [c[k] - p.r, c[k] + p.r];
  } else if (type === 'tube') {
    for (const k of [ka, kb]) out[k] = [c[k] - p.ro, c[k] - p.ri, c[k] + p.ri, c[k] + p.ro];
  } else if (type === 'wrap') {
    const wo = p.wi / 2 + p.t;
    const H = p.hi + p.tt;
    const b0 = c[kb] - H / 2;
    out[ka] = [c[ka] - wo, c[ka] - p.wi / 2, c[ka] + p.wi / 2, c[ka] + wo];
    out[kb] = [b0, b0 + p.hi, b0 + H];
  } else if (type === 'profile') {
    const [ha, hb] = localHalf({ type, params: p });
    out[ka] = [c[ka] - ha, c[ka] + ha];
    out[kb] = [c[kb] - hb, c[kb] + hb];
  } else if (type === 'frame') {
    const wo = p.wi / 2 + p.t;
    const ho = p.hi / 2 + p.tt;
    out[ka] = [c[ka] - wo, c[ka] - p.wi / 2, c[ka] + p.wi / 2, c[ka] + wo];
    out[kb] = [c[kb] - ho, c[kb] - p.hi / 2, c[kb] + p.hi / 2, c[kb] + ho];
  }
  return out;
}

const minmod = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

/** Shift function from the old and new positions of the edited solid's faces; null if nothing moved. */
function makeShift(oldF, newF) {
  const s = oldF.map((v, i) => newF[i] - v);
  if (s.every((v) => Math.abs(v) < TOL)) return null;
  const n = oldF.length;
  return (x) => {
    if (x <= oldF[0] + TOL) return s[0];
    if (x >= oldF[n - 1] - TOL) return s[n - 1];
    for (let i = 1; i < n; i++) {
      if (Math.abs(x - oldF[i]) <= TOL) return s[i];
      if (x < oldF[i]) return minmod(s[i - 1], s[i]);
    }
    return s[n - 1];
  };
}

/** Radial shift for solids that share the axis of an edited cylinder or tube. */
function radialShift(type, oldP, newP) {
  if (type !== 'cylinder' && type !== 'tube') return null;
  const radii = (p) => (type === 'cylinder' ? [0, p.r] : [0, p.ri, p.ro]);
  const fn = makeShift(radii(oldP), radii(newP));
  if (!fn) return null;
  const { ka, kb, kc } = layout(type, oldP);
  return { fn, ka, kb, kc, ca: oldP[CK[ka]], cb: oldP[CK[kb]] };
}

/** New parameters for neighbour q, or the old ones where it cannot follow. */
function adapt(q, shift, radial) {
  const old = q.params;
  const p = { ...old };
  const sh = (k, x) => (shift[k] ? shift[k](x) : 0);
  const M = faceCoords(q.type, old).map((arr, k) => arr.map((x) => x + sh(k, x)));
  const rigid = (k) => { p[CK[k]] = old[CK[k]] + sh(k, old[CK[k]]); };
  const span = (k, sizeKey) => {
    const lo = M[k][0];
    const hi = M[k][M[k].length - 1];
    if (hi - lo < MIN) return rigid(k);
    p[sizeKey] = hi - lo;
    p[CK[k]] = (lo + hi) / 2;
  };

  if (q.type === 'block') {
    BLOCK_SIZE.forEach((key, k) => span(k, key));
  } else {
    const { ka, kb, kc } = layout(q.type, old);
    span(kc, 'L');
    if (q.type === 'wrap') {
      const a = M[ka];
      const b = M[kb];
      const wi = a[2] - a[1], hi = b[1] - b[0];
      const tl = a[1] - a[0], tr = a[3] - a[2], tt = b[2] - b[1];
      if (Math.min(wi, hi, tl, tr, tt) < MIN) {
        rigid(ka);
        rigid(kb);
      } else {
        p.wi = wi;
        p.hi = hi;
        p.tt = tt;
        if (Math.abs(tl - tr) < TOL) {
          p.t = tl;
          p[CK[ka]] = (a[0] + a[3]) / 2;
        } else p[CK[ka]] = (a[1] + a[2]) / 2; // legs would differ: keep the opening on the fin
        p[CK[kb]] = b[0] + (hi + tt) / 2;
      }
    } else if (q.type === 'profile') {
      // a drawn cross-section is not stretched: it moves with the faces around it
      rigid(ka);
      rigid(kb);
    } else if (q.type === 'frame') {
      const a = M[ka];
      const b = M[kb];
      const wi = a[2] - a[1], hi = b[2] - b[1];
      const tl = a[1] - a[0], tr = a[3] - a[2], tb = b[1] - b[0], tu = b[3] - b[2];
      if (Math.min(wi, hi, tl, tr, tb, tu) < MIN) {
        rigid(ka);
        rigid(kb);
      } else {
        // Opposite walls share one thickness; if they would differ, keep the opening on the sheet.
        p.wi = wi;
        p.hi = hi;
        if (Math.abs(tl - tr) < TOL) {
          p.t = tl;
          p[CK[ka]] = (a[0] + a[3]) / 2;
        } else p[CK[ka]] = (a[1] + a[2]) / 2;
        if (Math.abs(tb - tu) < TOL) {
          p.tt = tb;
          p[CK[kb]] = (b[0] + b[3]) / 2;
        } else p[CK[kb]] = (b[1] + b[2]) / 2;
      }
    } else {
      const cyl = q.type === 'cylinder';
      const coaxial = radial && radial.kc === kc
        && Math.abs(old[CK[radial.ka]] - radial.ca) < TOL && Math.abs(old[CK[radial.kb]] - radial.cb) < TOL;
      if (coaxial) {
        if (cyl) p.r = old.r + radial.fn(old.r);
        else {
          p.ri = old.ri + radial.fn(old.ri);
          p.ro = old.ro + radial.fn(old.ro);
        }
      } else {
        // A round solid can only follow a planar change if both cross directions agree.
        const sol = [ka, kb].map((k) => {
          const m = M[k];
          if (cyl) return { c: (m[0] + m[1]) / 2, ro: (m[1] - m[0]) / 2, ri: 0 };
          const co = (m[0] + m[3]) / 2;
          if (Math.abs(co - (m[1] + m[2]) / 2) > TOL) return null;
          return { c: co, ro: (m[3] - m[0]) / 2, ri: (m[2] - m[1]) / 2 };
        });
        const ok = sol[0] && sol[1]
          && Math.abs(sol[0].ro - sol[1].ro) < TOL && Math.abs(sol[0].ri - sol[1].ri) < TOL
          && sol[0].ro - sol[0].ri > MIN && (cyl || sol[0].ri > MIN);
        if (ok) {
          p[CK[ka]] = sol[0].c;
          p[CK[kb]] = sol[1].c;
          if (cyl) p.r = sol[0].ro;
          else {
            p.ri = sol[0].ri;
            p.ro = sol[0].ro;
          }
        } else {
          rigid(ka);
          rigid(kb);
        }
      }
    }
  }
  for (const k of Object.keys(p)) if (typeof p[k] === 'number') p[k] = round(p[k], 6);
  return clampRadii(q.type, p); // a squeezed neighbour cannot keep a corner bigger than itself
}

/**
 * Parameter changes for the other solids so they stay attached to `edited`
 * when its parameters become `newParams` (same type, same axis, same centre).
 * Returns { changes: [{id, params}], skipped: [name] }.
 */
export function attachResize(parts, edited, newParams) {
  const oldF = faceCoords(edited.type, edited.params);
  const newF = faceCoords(edited.type, newParams);
  const shift = [0, 1, 2].map((k) => makeShift(oldF[k], newF[k]));
  const radial = radialShift(edited.type, edited.params, newParams);
  const changes = [];
  const skipped = [];
  if (!radial && shift.every((s) => !s)) return { changes, skipped };
  for (const q of parts) {
    if (q.id === edited.id) continue;
    const p = adapt(q, shift, radial);
    const keys = Object.keys(p).filter((k) => typeof p[k] === 'number' && Math.abs(p[k] - q.params[k]) > TOL);
    if (!keys.length) continue;
    if (validateParams(q.type, p)) skipped.push(q.name);
    else changes.push({ id: q.id, params: Object.fromEntries(keys.map((k) => [k, p[k]])) });
  }
  return { changes, skipped };
}

// ---------------------------------------------------------------- rounded corners

const near = (a, b) => Math.abs((a || 0) - (b || 0)) < TOL;

/** A sleeve whose outer corner is its inner corner offset by the wall: an even, conformal shell. */
export function isConformal(p) {
  return p.rco > 0 && near(p.rco, (p.rci || 0) + Math.min(p.t, p.tt));
}

/** Rounded cross-section outlines of a solid: outer (block, sleeve) and inner opening (sleeve). */
function outlines(type, p) {
  if (type !== 'block' && type !== 'frame') return {};
  const { ka, kb, kc } = layout(type, p);
  const c = [p.cx, p.cy, p.cz];
  const len = type === 'block' ? [p.sx, p.sy, p.sz][kc] : p.L;
  const base = { ka, kc, ca: c[ka], cb: c[kb], lo: c[kc] - len / 2, hi: c[kc] + len / 2 };
  if (type === 'block') {
    const S = [p.sx, p.sy, p.sz];
    return { outer: { ...base, w: S[ka], h: S[kb], r: p.rc || 0 } };
  }
  return {
    inner: { ...base, w: p.wi, h: p.hi, r: p.rci || 0 },
    outer: { ...base, w: p.wi + 2 * p.t, h: p.hi + 2 * p.tt, r: p.rco || 0 },
  };
}

/** Same cross-section on the same axis, and touching along it. */
const fits = (a, b) => a && b && a.ka === b.ka && a.kc === b.kc && near(a.ca, b.ca) && near(a.cb, b.cb)
  && near(a.w, b.w) && near(a.h, b.h) && a.lo <= b.hi + TOL && b.lo <= a.hi + TOL;

/**
 * When the corner radius of a solid changes, the shells wrapped around it (and the solid inside
 * a shell) follow, so a rounded nanosheet keeps a conformal oxide and gate. A sleeve whose outer
 * corner was conformal stays conformal and passes the change on outwards.
 * `parts` should already contain any size changes; `edited` holds the edited solid's old params.
 * Returns [{id, params}] with the new radii.
 */
export function attachRounding(parts, edited, newParams) {
  const cur = new Map(parts.map((q) => [q.id, q.params]));
  cur.set(edited.id, newParams);
  const done = new Set([edited.id]);
  const queue = [[edited, edited.params]];
  while (queue.length) {
    const [x, old] = queue.shift();
    const before = outlines(x.type, old);
    const after = outlines(x.type, cur.get(x.id));
    const outerMoved = before.outer && !near(before.outer.r, after.outer.r);
    const innerMoved = before.inner && !near(before.inner.r, after.inner.r);
    if (!outerMoved && !innerMoved) continue;
    for (const q of parts) {
      if (done.has(q.id)) continue;
      const qp = cur.get(q.id);
      const ql = outlines(q.type, qp);
      let np = null;
      if (outerMoved && q.type === 'frame' && fits(ql.inner, after.outer) && near(ql.inner.r, before.outer.r)) {
        np = { ...qp, rci: after.outer.r }; // q wraps x
        if (isConformal(qp)) np.rco = np.rci + Math.min(qp.t, qp.tt);
      } else if (innerMoved && fits(ql.outer, after.inner) && near(ql.outer.r, before.inner.r)) {
        if (q.type === 'block') np = { ...qp, rc: after.inner.r }; // q sits inside x
        else {
          np = { ...qp, rco: after.inner.r };
          if (isConformal(qp)) np.rci = Math.max(0, np.rco - Math.min(qp.t, qp.tt));
        }
      }
      if (!np) continue;
      np = clampRadii(q.type, np);
      if (validateParams(q.type, np)) continue;
      cur.set(q.id, np);
      done.add(q.id);
      queue.push([q, qp]);
    }
  }
  done.delete(edited.id);
  const out = [];
  for (const id of done) {
    const q = parts.find((p) => p.id === id);
    const np = cur.get(id);
    const params = {};
    for (const k of ['rc', 'rci', 'rco']) if (k in np && !near(np[k], q.params[k])) params[k] = round(np[k], 6);
    if (Object.keys(params).length) out.push({ id, params });
  }
  return out;
}
