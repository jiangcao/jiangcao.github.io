// The Graphics window: Three.js scene, cameras, navigation, picking,
// clip plane with solid caps, move gizmo, mesh plot and axis triad.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildRenderGeometry, modelBox, partBox, boxDiagonal } from './geometry.js';
import { MATERIAL_MAP } from './materials.js';
import { displayColor, qualityColor } from './colors.js';
import { surfaceOf } from './mesher.js';

const SEL = new THREE.Color('#2563eb');
const HOVER = new THREE.Color('#38bdf8');
const EDGE = new THREE.Color('#111827');
const EDGE_SEL = new THREE.Color('#1d4ed8');
const BLACK = new THREE.Color(0x000000);
const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const ORTHO_H = 50;
const TRIAD = 92;

export const VIEW_DIRS = {
  iso: new THREE.Vector3(1.1, -1.55, 1.0).normalize(),
  front: new THREE.Vector3(0, -1, 0),
  top: new THREE.Vector3(0, -1e-4, 1).normalize(),
  side: new THREE.Vector3(1, 0, 0),
};

const QUALITY_LUT = Array.from({ length: 101 }, (_, i) => new THREE.Color(qualityColor(i / 100)));

function disposeTree(group) {
  group.traverse((o) => {
    if (o.geometry && !o.userData.sharedGeometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
  group.clear();
}

function labelSprite(text, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = '600 44px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, toneMapped: false }));
  s.scale.set(0.46, 0.46, 1);
  return s;
}

export class Viewport {
  constructor(el, store, overlays) {
    this.el = el;
    this.store = store;
    this.ov = overlays;
    this.partObjs = new Map();
    this.meshObjs = [];
    this.hoverId = null;
    this.dirty = true;
    this.width = 1;
    this.height = 1;
    this.onContext = null;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setClearColor(0x000000, 0);
    r.autoClear = false;
    r.localClippingEnabled = true;
    r.toneMapping = THREE.NeutralToneMapping;
    el.prepend(r.domElement);

    const scene = (this.scene = new THREE.Scene());
    const pmrem = new THREE.PMREMGenerator(r);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.7;
    pmrem.dispose();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x93a1b3, 0.5));
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.7);
    scene.add(this.keyLight, this.keyLight.target);

    this.helpers = new THREE.Group();
    this.capsGroup = new THREE.Group();
    this.partsGroup = new THREE.Group();
    this.meshGroup = new THREE.Group();
    scene.add(this.helpers, this.capsGroup, this.partsGroup, this.meshGroup);

    this.persp = new THREE.PerspectiveCamera(30, 1, 1, 20000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -20000, 20000);
    this.persp.up.set(0, 0, 1);
    this.ortho.up.set(0, 0, 1);
    this.persp.position.copy(VIEW_DIRS.iso).multiplyScalar(300);
    this.camera = this.persp;

    const c = (this.controls = new OrbitControls(this.camera, r.domElement));
    c.enableDamping = true;
    c.dampingFactor = 0.15;
    c.zoomSpeed = 1.2;
    c.screenSpacePanning = true;
    c.zoomToCursor = true;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.addEventListener('change', () => { this.dirty = true; });

    this.tc = new TransformControls(this.camera, r.domElement);
    this.tc.setTranslationSnap(0.5);
    this.tc.setSize(0.8);
    this.tcHelper = this.tc.getHelper();
    scene.add(this.tcHelper);
    this.tc.addEventListener('change', () => { this.dirty = true; });
    this.tc.addEventListener('dragging-changed', (e) => {
      c.enabled = !e.value;
      if (!e.value) setTimeout(() => this.commitMove(), 0);
    });
    this.tc.addEventListener('objectChange', () => {
      const o = this.tc.object;
      if (o) store.emit('livemove', { id: o.userData.partId, pos: o.position.toArray() });
    });

    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
    this.capGeom = new THREE.PlaneGeometry(1, 1);
    this.raycaster = new THREE.Raycaster();

    this.initTriad();
    this.initEvents();

    store.on('model', () => { this.rebuildParts(); this.meshDirty = true; });
    store.on('mesh', () => this.rebuildMeshDisplay());
    store.on('selection', () => { this.applyAppearance(); this.applyMeshAppearance(); this.updateGizmo(); });
    store.on('view', (patch) => this.onView(patch));
    store.on('fit', () => this.setViewDir('iso'));

    this.rebuildParts();
    this.applyMode();
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this.fitBox(modelBox(store.parts), VIEW_DIRS.iso, false);

    const loop = () => { requestAnimationFrame(loop); this.tick(); };
    loop();
  }

  // ------------------------------------------------------------------ setup

  initTriad() {
    this.triadScene = new THREE.Scene();
    this.triadCam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 20);
    const up = new THREE.Vector3(0, 1, 0);
    for (const [name, d, col] of [['x', AXIS.x, '#dc4437'], ['y', AXIS.y, '#2f9e44'], ['z', AXIS.z, '#2b6fd6']]) {
      const dir = new THREE.Vector3(...d);
      const mat = new THREE.MeshBasicMaterial({ color: col, toneMapped: false });
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.86, 14), mat);
      shaft.position.copy(dir).multiplyScalar(0.43);
      shaft.quaternion.setFromUnitVectors(up, dir);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.125, 0.32, 20), mat);
      head.position.copy(dir).multiplyScalar(1.0);
      head.quaternion.copy(shaft.quaternion);
      const label = labelSprite(name, col);
      label.position.copy(dir).multiplyScalar(1.4);
      this.triadScene.add(shaft, head, label);
    }
    this.triadScene.add(new THREE.Mesh(
      new THREE.SphereGeometry(0.085, 18, 12), new THREE.MeshBasicMaterial({ color: '#64748b', toneMapped: false })));
  }

  initEvents() {
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', (e) => {
      this.down = { x: e.clientX, y: e.clientY, b: e.button };
      this.ov.hideTooltip();
    });
    dom.addEventListener('pointerup', (e) => {
      const d = this.down;
      this.down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
      if (this.tc.dragging || this.tc.axis) return;
      const hit = this.raycast(e);
      if (d.b === 0) this.store.select(hit ? hit.id : null);
      else if (d.b === 2 && hit && this.onContext) {
        this.store.select(hit.id);
        this.onContext(e, hit.id);
      }
    });
    dom.addEventListener('pointermove', (e) => { this.pendingHover = e.buttons ? null : e; });
    dom.addEventListener('pointerleave', () => {
      this.pendingHover = null;
      this.setHover(null);
      this.ov.hideTooltip();
      this.store.emit('hover', null);
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('dblclick', (e) => {
      const hit = this.raycast(e);
      if (hit) this.focusPart(hit.id);
    });
  }

  resize() {
    const w = Math.max(1, this.el.clientWidth);
    const h = Math.max(1, this.el.clientHeight);
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.ortho.left = (-ORTHO_H * w) / h;
    this.ortho.right = (ORTHO_H * w) / h;
    this.ortho.top = ORTHO_H;
    this.ortho.bottom = -ORTHO_H;
    this.ortho.updateProjectionMatrix();
    this.dirty = true;
    this.render();
  }

  // ------------------------------------------------------------------ frame loop

  tick() {
    if (this.anim) this.stepAnim();
    const moved = this.controls.update();
    if (this.pendingHover) {
      this.updateHover(this.pendingHover);
      this.pendingHover = null;
    }
    if (this.meshDirty) {
      this.meshDirty = false;
      this.rebuildMeshDisplay();
    }
    if (moved || this.dirty) this.render();
  }

  render() {
    this.dirty = false;
    const r = this.renderer;
    const cam = this.camera;
    const dist = cam.position.distanceTo(this.controls.target);
    // Headlight: follows the camera, slightly up and to the left.
    this.keyLight.position.copy(cam.position)
      .addScaledVector(new THREE.Vector3(-0.35, 0.55, 0).applyQuaternion(cam.quaternion), dist);
    this.keyLight.target.position.copy(this.controls.target);
    this.keyLight.target.updateMatrixWorld();

    r.setScissorTest(false);
    r.setViewport(0, 0, this.width, this.height);
    r.clear(true, true, true);
    r.render(this.scene, cam);

    r.clearDepth();
    r.setScissorTest(true);
    r.setScissor(8, 8, TRIAD, TRIAD);
    r.setViewport(8, 8, TRIAD, TRIAD);
    this.triadCam.position.set(0, 0, 6).applyQuaternion(cam.quaternion);
    this.triadCam.quaternion.copy(cam.quaternion);
    r.render(this.triadScene, this.triadCam);
    r.setScissorTest(false);
    r.setViewport(0, 0, this.width, this.height);

    const worldH = cam.isPerspectiveCamera
      ? 2 * dist * Math.tan((cam.fov * Math.PI) / 360)
      : (cam.top - cam.bottom) / cam.zoom;
    const perPx = worldH / this.height;
    const target = perPx * 110;
    const p = 10 ** Math.floor(Math.log10(target));
    const m = target / p;
    const nice = (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
    this.ov.setScale(nice, nice / perPx);
  }

  // ------------------------------------------------------------------ geometry plot

  showingMesh() {
    return this.store.view.mode === 'mesh' && !!this.store.mesh;
  }

  rebuildParts() {
    this.tc.detach();
    disposeTree(this.partsGroup);
    disposeTree(this.capsGroup);
    this.partObjs.clear();
    this.store.parts.forEach((part, index) => {
      if (part.visible === false) return;
      let geom;
      try {
        geom = buildRenderGeometry(part);
      } catch (err) {
        console.warn(err);
        return;
      }
      const mat = new THREE.MeshStandardMaterial({
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(part.params.cx, part.params.cy, part.params.cz);
      mesh.userData.partId = part.id;
      mesh.renderOrder = 10000;

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geom, 25),
        new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.6 }));
      edges.renderOrder = 10001;
      edges.raycast = () => {};
      mesh.add(edges);

      // Stencil passes + cap plane: fill the cross-section where the clip plane cuts the solid.
      const stencil = [THREE.BackSide, THREE.FrontSide].map((side) => {
        const op = side === THREE.BackSide ? THREE.IncrementWrapStencilOp : THREE.DecrementWrapStencilOp;
        const sm = new THREE.MeshBasicMaterial({
          side, depthWrite: false, depthTest: false, colorWrite: false,
          stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
          stencilFail: op, stencilZFail: op, stencilZPass: op,
        });
        const s = new THREE.Mesh(geom, sm);
        s.userData.sharedGeometry = true;
        s.renderOrder = index * 2 + 1;
        s.raycast = () => {};
        s.visible = false;
        mesh.add(s);
        return s;
      });
      const capMat = new THREE.MeshStandardMaterial({
        side: THREE.DoubleSide, roughness: 0.75, metalness: 0,
        stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
      });
      const cap = new THREE.Mesh(this.capGeom, capMat);
      cap.userData.sharedGeometry = true;
      cap.renderOrder = index * 2 + 1.5;
      cap.onAfterRender = (renderer) => renderer.clearStencil();
      cap.raycast = () => {};
      cap.visible = false;
      this.capsGroup.add(cap);

      this.partsGroup.add(mesh);
      this.partObjs.set(part.id, { part, index, mesh, edges, stencil, cap });
    });
    this.updateGrid();
    this.applyClip();
    this.applyAppearance();
    this.updateGizmo();
    this.dirty = true;
  }

  applyAppearance() {
    const v = this.store.view;
    const sel = this.store.selectedId;
    const hl = this.store.highlight;
    for (const [id, o] of this.partObjs) {
      const m = o.mesh.material;
      const lib = MATERIAL_MAP[o.part.material];
      const metal = lib?.category === 'conductor' && v.colorBy === 'material';
      const isSel = id === sel || hl.has(id);
      const isHover = id === this.hoverId && !isSel;
      m.color.set(displayColor(o.part, v.colorBy, o.index));
      m.metalness = metal ? 0.55 : 0.05;
      m.roughness = metal ? 0.34 : 0.58;
      // Focus: only the focused object is shown (others hidden, or faint with "ghost").
      const hidden = !!v.isolate && id !== v.isolate;
      const ghost = hidden && v.ghost;
      const tint = isSel && !v.isolate; // in Focus the object keeps its true colour
      m.emissive.copy(tint ? SEL : isHover ? HOVER : BLACK);
      m.emissiveIntensity = tint ? 0.3 : isHover ? 0.16 : 0;
      if (tint) m.color.lerp(SEL, 0.28);
      const glass = ghost || (v.transparent && !isSel);
      if (m.transparent !== glass) {
        m.transparent = glass;
        m.needsUpdate = true;
      }
      m.opacity = ghost ? 0.07 : glass ? 0.2 : 1;
      m.depthWrite = !glass;
      m.visible = !v.wireframe;
      o.mesh.visible = !hidden || ghost;
      o.mesh.renderOrder = glass ? 20000 : 10000;

      o.edges.visible = ghost || v.edges || v.wireframe || isSel;
      o.edges.material.color.copy(isSel ? EDGE_SEL : EDGE);
      o.edges.material.opacity = ghost ? 0.18 : isSel ? 1 : v.wireframe ? 0.85 : glass ? 0.35 : 0.55;
      for (const st of o.stencil) st.visible = this.capsOn && !glass;
      o.cap.visible = this.capsOn && !glass && !hidden;

      o.cap.material.color.copy(m.color).multiplyScalar(0.92);
      o.cap.material.emissive.copy(m.emissive);
      o.cap.material.emissiveIntensity = m.emissiveIntensity * 0.6;
    }
    this.renderer.domElement.style.cursor = this.hoverId ? 'pointer' : '';
    this.dirty = true;
  }

  clipActive() {
    return this.store.view.clip.enabled;
  }

  applyClip() {
    const v = this.store.view;
    const c = v.clip;
    const sign = c.flip ? 1 : -1; // default: keep the side below the slider position
    const ax = AXIS[c.axis] || AXIS.x;
    this.clipPlane.normal.set(...ax).multiplyScalar(sign);
    this.clipPlane.constant = -sign * c.pos;
    const on = c.enabled && !this.showingMesh();
    const planes = on ? [this.clipPlane] : null;
    const capsOn = on && !v.wireframe;
    this.capsOn = capsOn;
    const size = boxDiagonal(modelBox(this.store.parts)) * 3 + 50;
    const facing = this.clipPlane.normal.clone().negate();
    for (const o of this.partObjs.values()) {
      o.mesh.material.clippingPlanes = planes;
      o.edges.material.clippingPlanes = planes;
      for (const s of o.stencil) {
        s.material.clippingPlanes = planes;
        s.visible = capsOn;
      }
      o.cap.visible = capsOn;
      o.cap.position.set(ax[0] * c.pos, ax[1] * c.pos, ax[2] * c.pos);
      o.cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), facing);
      o.cap.scale.set(size, size, 1);
    }
    if (this.showingMesh() || this.meshObjs.length) this.meshDirty = true;
    this.dirty = true;
  }

  updateGrid() {
    if (this.grid) {
      this.helpers.remove(this.grid);
      this.grid.geometry.dispose();
      this.grid.material.dispose();
    }
    const b = modelBox(this.store.parts);
    const span = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], 20);
    const step = span > 300 ? 20 : span > 150 ? 10 : 5;
    const size = Math.ceil((span * 1.7) / (2 * step)) * 2 * step;
    const g = new THREE.GridHelper(size, size / step, 0x7b90aa, 0xb3c0cf);
    g.rotation.x = Math.PI / 2;
    const snap = (x) => Math.round(x / step) * step;
    g.position.set(snap((b.min[0] + b.max[0]) / 2), snap((b.min[1] + b.max[1]) / 2), b.min[2] - 0.03);
    g.material.transparent = true;
    g.material.opacity = 0.5;
    g.material.depthWrite = false;
    g.raycast = () => {};
    g.visible = this.store.view.grid;
    this.helpers.add(g);
    this.grid = g;
  }

  // ------------------------------------------------------------------ mesh plot

  rebuildMeshDisplay() {
    disposeTree(this.meshGroup);
    this.meshObjs = [];
    const M = this.store.mesh;
    if (M) {
      const c = this.store.view.clip;
      const plane = c.enabled
        ? { n: this.clipPlane.normal.toArray(), c: this.clipPlane.constant }
        : null;
      const iso = this.store.view.isolate;
      for (const d of M.domains) {
        const part = this.store.part(d.partId);
        if (!part || part.visible === false || (iso && part.id !== iso)) continue;
        const { faces, faceTet } = surfaceOf(d, plane);
        const nf = faceTet.length;
        if (!nf) continue;
        const N = d.nodes;
        const pos = new Float32Array(nf * 9);
        const nor = new Float32Array(nf * 9);
        // Faces are oriented outwards, so on the closed surface each edge appears once as
        // (p, q) and once as (q, p): taking p < q lists every edge exactly once, no hashing.
        const epos = new Float32Array(nf * 9 * 2);
        let ne = 0;
        for (let f = 0; f < nf; f++) {
          const a = faces[f * 3], b = faces[f * 3 + 1], cc = faces[f * 3 + 2];
          const o = f * 9;
          for (let k = 0; k < 3; k++) {
            pos[o + k] = N[a * 3 + k];
            pos[o + 3 + k] = N[b * 3 + k];
            pos[o + 6 + k] = N[cc * 3 + k];
          }
          const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
          const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
          let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const len = Math.hypot(nx, ny, nz) || 1;
          nx /= len; ny /= len; nz /= len;
          for (let k = 0; k < 9; k += 3) {
            nor[o + k] = nx; nor[o + k + 1] = ny; nor[o + k + 2] = nz;
          }
          for (let k = 0; k < 3; k++) {
            const p = faces[f * 3 + k];
            const q = faces[f * 3 + (k + 1) % 3];
            if (p > q) continue;
            epos[ne++] = N[p * 3]; epos[ne++] = N[p * 3 + 1]; epos[ne++] = N[p * 3 + 2];
            epos[ne++] = N[q * 3]; epos[ne++] = N[q * 3 + 1]; epos[ne++] = N[q * 3 + 2];
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nf * 9), 3));
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
          vertexColors: true, roughness: 0.8, metalness: 0,
          polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
        }));
        mesh.userData.partId = part.id;
        const eg = new THREE.BufferGeometry();
        eg.setAttribute('position', new THREE.BufferAttribute(epos.slice(0, ne), 3));
        const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x0f1a2a, transparent: true, opacity: 0.55 }));
        lines.raycast = () => {};
        this.meshGroup.add(mesh, lines);
        this.meshObjs.push({ part, index: this.store.indexOf(part.id), mesh, lines, faceTet, quality: d.quality });
      }
    }
    this.applyMeshColors();
    this.applyMeshAppearance();
    this.applyMode();
  }

  applyMeshColors() {
    const v = this.store.view;
    const col = new THREE.Color();
    for (const o of this.meshObjs) {
      const attr = o.mesh.geometry.attributes.color;
      const arr = attr.array;
      const nf = o.faceTet.length;
      if (v.meshColor === 'quality') {
        for (let f = 0; f < nf; f++) {
          const c = QUALITY_LUT[Math.round(Math.min(1, Math.max(0, o.quality[o.faceTet[f]])) * 100)];
          for (let k = 0; k < 9; k += 3) {
            arr[f * 9 + k] = c.r; arr[f * 9 + k + 1] = c.g; arr[f * 9 + k + 2] = c.b;
          }
        }
      } else {
        col.set(displayColor(o.part, v.colorBy, o.index)).lerp(new THREE.Color('#ffffff'), 0.18);
        for (let i = 0; i < arr.length; i += 3) {
          arr[i] = col.r; arr[i + 1] = col.g; arr[i + 2] = col.b;
        }
      }
      attr.needsUpdate = true;
    }
    this.dirty = true;
  }

  applyMeshAppearance() {
    const sel = this.store.selectedId;
    const k = this.store.view.meshColor === 'quality' ? 0.3 : 1; // keep quality colours readable
    for (const o of this.meshObjs) {
      const isSel = o.part.id === sel;
      const isHover = o.part.id === this.hoverId && !isSel;
      const m = o.mesh.material;
      m.emissive.copy(isSel ? SEL : isHover ? HOVER : BLACK);
      m.emissiveIntensity = (isSel ? 0.4 : isHover ? 0.18 : 0) * k;
      o.lines.material.color.set(isSel ? 0x1d4ed8 : 0x0f1a2a);
      o.lines.material.opacity = isSel ? 0.9 : 0.55;
    }
    this.dirty = true;
  }

  applyMode() {
    const meshShown = this.showingMesh();
    this.partsGroup.visible = !meshShown;
    this.capsGroup.visible = !meshShown;
    this.meshGroup.visible = meshShown;
    this.updateGizmo();
    this.dirty = true;
  }

  onView(patch) {
    const v = this.store.view;
    if ('perspective' in patch) this.setPerspective(v.perspective);
    if ('mode' in patch) {
      this.applyMode();
      this.applyClip();
    }
    if ('clip' in patch || 'transparent' in patch || 'wireframe' in patch) this.applyClip();
    if ('grid' in patch && this.grid) this.grid.visible = v.grid;
    if ('meshColor' in patch || 'colorBy' in patch) this.applyMeshColors();
    if ('moveTool' in patch) this.updateGizmo();
    if ('isolate' in patch) {
      this.meshDirty = true;
      if (v.isolate) this.focusPart(v.isolate);
      else this.zoomExtents();
    }
    this.applyAppearance();
    this.applyMeshAppearance();
  }

  // ------------------------------------------------------------------ picking

  raycast(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshShown = this.showingMesh();
    const iso = this.store.view.isolate;
    const targets = meshShown
      ? this.meshObjs.map((o) => o.mesh)
      : [...this.partObjs.values()].filter((o) => !iso || o.part.id === iso).map((o) => o.mesh);
    const clipOn = this.clipActive() && !meshShown;
    for (const hit of this.raycaster.intersectObjects(targets, false)) {
      if (clipOn && this.clipPlane.distanceToPoint(hit.point) < -1e-6) continue;
      return { id: hit.object.userData.partId, point: hit.point, x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    return null;
  }

  updateHover(e) {
    const hit = this.raycast(e);
    this.setHover(hit ? hit.id : null);
    if (hit) {
      this.ov.showTooltip(this.store.part(hit.id), this.store.indexOf(hit.id), hit.x, hit.y);
      this.store.emit('hover', hit);
    } else {
      this.ov.hideTooltip();
      this.store.emit('hover', null);
    }
  }

  setHover(id) {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.applyAppearance();
    this.applyMeshAppearance();
  }

  // ------------------------------------------------------------------ move gizmo

  updateGizmo() {
    const o = this.store.selectedId && this.partObjs.get(this.store.selectedId);
    if (this.store.view.moveTool && o && !this.showingMesh()) {
      if (this.tc.object !== o.mesh) this.tc.attach(o.mesh);
    } else if (this.tc.object) {
      this.tc.detach();
    }
    this.dirty = true;
  }

  commitMove() {
    const o = this.tc.object;
    if (!o) return;
    const part = this.store.part(o.userData.partId);
    if (!part) return;
    const [cx, cy, cz] = o.position.toArray().map((v) => Math.round(v * 100) / 100);
    if (cx === part.params.cx && cy === part.params.cy && cz === part.params.cz) return;
    this.store.updatePart(part.id, { params: { cx, cy, cz } }, `Move ${part.name}`);
  }

  // ------------------------------------------------------------------ camera

  setPerspective(on) {
    const to = on ? this.persp : this.ortho;
    if (this.camera === to) return;
    const from = this.camera;
    const target = this.controls.target;
    const tan = Math.tan((this.persp.fov * Math.PI) / 360);
    if (on) {
      const visibleH = (2 * ORTHO_H) / this.ortho.zoom;
      const u = from.position.clone().sub(target).normalize();
      to.position.copy(target).addScaledVector(u, visibleH / (2 * tan));
    } else {
      const dist = from.position.distanceTo(target);
      this.ortho.zoom = (2 * ORTHO_H) / (2 * dist * tan);
      to.position.copy(from.position);
    }
    to.quaternion.copy(from.quaternion);
    to.updateProjectionMatrix();
    this.camera = to;
    this.controls.object = to;
    this.tc.camera = to;
    this.controls.update();
    this.dirty = true;
  }

  fitBox(box, dir, animate = true) {
    const center = new THREE.Vector3(
      (box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2);
    const radius = Math.max(boxDiagonal(box) / 2, 1);
    const u = (dir ? dir.clone() : this.camera.position.clone().sub(this.controls.target)).normalize();
    const aspect = this.width / this.height;
    const half = (this.persp.fov * Math.PI) / 360;
    const fitHalf = aspect < 1 ? Math.atan(Math.tan(half) * aspect) : half;
    const dist = (radius / Math.sin(fitHalf)) * 1.04;
    const zoom = (ORTHO_H * Math.min(1, aspect)) / (radius * 1.08);
    const pos = center.clone().addScaledVector(u, dist);
    if (animate) {
      const t0 = this.controls.target.clone();
      const off0 = this.camera.position.clone().sub(t0);
      this.anim = {
        t0, t1: center, d0: off0.length(), d1: dist, u0: off0.clone().normalize(), u1: u,
        z0: this.ortho.zoom, z1: zoom, start: performance.now(), dur: 480,
      };
    } else {
      this.camera.position.copy(pos);
      this.controls.target.copy(center);
      this.ortho.zoom = zoom;
      this.ortho.updateProjectionMatrix();
      this.controls.update();
    }
    this.dirty = true;
  }

  stepAnim() {
    const a = this.anim;
    const k = Math.min(1, (performance.now() - a.start) / a.dur);
    const e = 1 - (1 - k) ** 3;
    const u = a.u0.clone().lerp(a.u1, e);
    if (u.lengthSq() < 1e-8) u.copy(a.u1);
    u.normalize();
    this.controls.target.lerpVectors(a.t0, a.t1, e);
    this.camera.position.copy(this.controls.target).addScaledVector(u, a.d0 + (a.d1 - a.d0) * e);
    this.ortho.zoom = a.z0 + (a.z1 - a.z0) * e;
    this.ortho.updateProjectionMatrix();
    if (k >= 1) this.anim = null;
    this.dirty = true;
  }

  zoomExtents() {
    const iso = this.store.view.isolate && this.store.part(this.store.view.isolate);
    this.fitBox(iso ? partBox(iso) : modelBox(this.store.parts), null);
  }
  setViewDir(name) {
    const iso = this.store.view.isolate && this.store.part(this.store.view.isolate);
    this.fitBox(iso ? partBox(iso) : modelBox(this.store.parts), VIEW_DIRS[name] || VIEW_DIRS.iso);
  }

  focusPart(id) {
    const p = this.store.part(id);
    if (p) this.fitBox(partBox(p), null);
  }

  /** PNG data URL of the current view, including the background gradient. */
  screenshot() {
    this.render();
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, c.height);
    g.addColorStop(0, '#fdfeff');
    g.addColorStop(0.45, '#eef2f7');
    g.addColorStop(1, '#cbd6e3');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  }
}
