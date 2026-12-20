// Parametric solids: render geometry (smooth CAD-like solids). Part definitions live in
// shapes.js and mesh cross-sections in section.js; both are re-exported from here.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { frameOf, localHalf } from './shapes.js';
import { profileLoops } from './profile.js';

export * from './shapes.js';
export { crossSection } from './section.js';

// ---------------------------------------------------------------- render geometry

function applyFrame(g, f) {
  const m = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...f.a), new THREE.Vector3(...f.b), new THREE.Vector3(...f.c));
  g.applyMatrix4(m);
  return g;
}

function flipWinding(g) {
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const t = idx[i + 1];
    idx[i + 1] = idx[i + 2];
    idx[i + 2] = t;
  }
  const n = g.attributes.normal.array;
  for (let i = 0; i < n.length; i++) n[i] = -n[i];
  return g;
}

const SEG = 96;

/** Rectangle of half sizes (hw, hh) with rounded corners of radius r, centred on the origin. */
function roundRect(path, hw, hh, r) {
  r = Math.min(Math.max(r || 0, 0), hw, hh);
  if (r < 1e-6) {
    path.moveTo(-hw, -hh);
    path.lineTo(hw, -hh);
    path.lineTo(hw, hh);
    path.lineTo(-hw, hh);
    path.closePath();
    return path;
  }
  path.moveTo(hw - r, -hh);
  path.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  path.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  path.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  path.absarc(-hw + r, -hh + r, r, Math.PI, 1.5 * Math.PI, false);
  path.closePath();
  return path;
}

/** Boundary pieces (lines and arcs, see profile.js) as a Three.js path. */
function piecesToPath(path, pieces) {
  let started = false;
  for (const pc of pieces) {
    if (pc.line) {
      if (!started) { path.moveTo(pc.line[0], pc.line[1]); started = true; } else path.lineTo(pc.line[0], pc.line[1]);
    } else {
      const [cx, cy, r, a0, a1] = pc.arc;
      if (!started) { path.moveTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0)); started = true; }
      path.absarc(cx, cy, r, a0, a1, a1 < a0);
    }
  }
  path.closePath();
  return path;
}

/** Extrude a profile along local c (centred), place it in the part's frame; smooth shading on curved faces. */
function extrude(shape, L, f, curved) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false, steps: 1, curveSegments: 16 });
  g.translate(0, 0, -L / 2);
  applyFrame(g, f);
  return curved ? toCreasedNormals(g, Math.PI / 6) : g;
}

/** Solid geometry centred on the origin (the mesh is positioned at the part centre). */
export function buildRenderGeometry(part) {
  const p = part.params;
  const f = frameOf(part);
  switch (part.type) {
    case 'block': {
      if (!(p.rc > 0)) return new THREE.BoxGeometry(p.sx, p.sy, p.sz);
      const [ha, hb, hc] = localHalf(part);
      return extrude(roundRect(new THREE.Shape(), ha, hb, p.rc), 2 * hc, f, true);
    }
    case 'cylinder': {
      const g = new THREE.CylinderGeometry(p.r, p.r, p.L, SEG, 1, false);
      g.rotateX(Math.PI / 2); // cylinder axis: y -> local c
      return applyFrame(g, f);
    }
    case 'tube': {
      const outer = new THREE.CylinderGeometry(p.ro, p.ro, p.L, SEG, 1, true);
      const inner = flipWinding(new THREE.CylinderGeometry(p.ri, p.ri, p.L, SEG, 1, true));
      const top = new THREE.RingGeometry(p.ri, p.ro, SEG, 1);
      top.rotateX(-Math.PI / 2);
      top.translate(0, p.L / 2, 0);
      const bottom = new THREE.RingGeometry(p.ri, p.ro, SEG, 1);
      bottom.rotateX(Math.PI / 2);
      bottom.translate(0, -p.L / 2, 0);
      const g = mergeGeometries([outer, inner, top, bottom], false);
      g.rotateX(Math.PI / 2);
      return applyFrame(g, f);
    }
    case 'wrap': {
      const wo = p.wi + 2 * p.t;
      const H = p.hi + p.tt;
      const y0 = -H / 2;
      const s = new THREE.Shape();
      s.moveTo(-wo / 2, y0);
      s.lineTo(-p.wi / 2, y0);
      s.lineTo(-p.wi / 2, y0 + p.hi);
      s.lineTo(p.wi / 2, y0 + p.hi);
      s.lineTo(p.wi / 2, y0);
      s.lineTo(wo / 2, y0);
      s.lineTo(wo / 2, H / 2);
      s.lineTo(-wo / 2, H / 2);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: p.L, bevelEnabled: false, steps: 1 });
      g.translate(0, 0, -p.L / 2);
      return applyFrame(g, f);
    }
    case 'profile': {
      const [outer, ...holes] = profileLoops(p);
      const s = piecesToPath(new THREE.Shape(), outer);
      for (const hole of holes) s.holes.push(piecesToPath(new THREE.Path(), hole));
      const curved = [p.outer, ...(p.holes || [])].some((loop) => loop.some((v) => v[2] > 0));
      return extrude(s, p.L, f, curved);
    }
    case 'frame': {
      const s = roundRect(new THREE.Shape(), p.wi / 2 + p.t, p.hi / 2 + p.tt, p.rco);
      s.holes.push(roundRect(new THREE.Path(), p.wi / 2, p.hi / 2, p.rci));
      return extrude(s, p.L, f, p.rci > 0 || p.rco > 0);
    }
    default:
      throw new Error(`Unknown object type "${part.type}"`);
  }
}
