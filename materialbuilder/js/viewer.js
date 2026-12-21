// three.js viewport: atoms, bonds, unit cell, selection, picking, camera.
import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { element } from './elements.js';
import { v } from './structure.js';

const UP = new THREE.Vector3(0, 1, 0);

export class Viewer extends EventTarget {
  constructor(container) {
    super();
    this.container = container;
    this.settings = {
      style: 'ballstick', // ballstick | spacefill | sticks
      atomScale: 1,
      bondTol: 1.15,
      showCell: true,
      showBonds: true,
      boundaryAtoms: true,
      labels: 'none', // none | element | index
      repeat: [1, 1, 1],
      projection: 'perspective',
      showForces: true,
      forceScale: null, // Å per eV/Å; null: the largest force is drawn 1.6 Å long
    };
    this.structure = null;
    this.display = [];
    this.selection = [];
    this.hover = -1;
    this.preview = null;

    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.setClearColor(0x000000, 0);
    container.appendChild(renderer.domElement);
    renderer.domElement.classList.add('gl');

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = 'labels-layer';
    container.appendChild(this.labelRenderer.domElement);

    this.gizmo = document.createElement('canvas');
    this.gizmo.className = 'axes-gizmo';
    this.gizmo.width = this.gizmo.height = 180;
    container.appendChild(this.gizmo);

    const scene = (this.scene = new THREE.Scene());
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.55;

    this.perspCam = new THREE.PerspectiveCamera(35, 1, 0.05, 5000);
    this.orthoCam = new THREE.OrthographicCamera(-10, 10, 10, -10, -5000, 5000);
    for (const cam of [this.perspCam, this.orthoCam]) {
      const key = new THREE.DirectionalLight(0xffffff, 2.1);
      key.position.set(2, 3, 4);
      const fill = new THREE.DirectionalLight(0xb8c8ff, 0.5);
      fill.position.set(-4, -1, 2);
      const rim = new THREE.DirectionalLight(0xffffff, 0.6);
      rim.position.set(0, 2, -5);
      cam.add(key, fill, rim);
      scene.add(cam);
    }
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4250, 0.55));
    this.camera = this.perspCam;

    this.root = new THREE.Group();
    scene.add(this.root);

    // materials
    this.atomMat = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.02 });
    this.bondMat = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.02 });
    this.selMat = new THREE.MeshBasicMaterial({ color: 0xffb020, side: THREE.BackSide });
    this.hoverMat = new THREE.MeshBasicMaterial({ color: 0x7fe3ff, side: THREE.BackSide, transparent: true, opacity: 0.9 });
    this.atomsMesh = null;
    this.bondsMesh = null;
    this.capacity = { atoms: 0, bonds: 0, sel: 0 };

    this.cellGroup = new THREE.Group();
    this.measureGroup = new THREE.Group();
    this.labelGroup = new THREE.Group();
    this.previewGroup = new THREE.Group();
    this.root.add(this.cellGroup, this.measureGroup, this.labelGroup, this.previewGroup);

    this.hoverMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), this.hoverMat);
    this.hoverMesh.visible = false;
    this.root.add(this.hoverMesh);

    this.raycaster = new THREE.Raycaster();
    this.makeControls();
    this.bindPointer();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    const loop = () => {
      requestAnimationFrame(loop);
      this.controls.update();
      renderer.render(scene, this.camera);
      this.labelRenderer.render(scene, this.camera);
      this.drawGizmo();
    };
    loop();
  }

  // ---------------- camera & controls ----------------
  makeControls() {
    const prev = this.controls;
    const target = prev ? prev.target.clone() : new THREE.Vector3();
    if (prev) prev.dispose();
    const c = new TrackballControls(this.camera, this.renderer.domElement);
    c.rotateSpeed = 3.2;
    c.zoomSpeed = 1.4;
    c.panSpeed = 0.9;
    c.staticMoving = false;
    c.dynamicDampingFactor = 0.18;
    c.target.copy(target);
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.keys = []; // keyboard is used for app shortcuts
    this.controls = c;
    this.controls.handleResize?.();
  }

  setProjection(kind) {
    if (kind === this.settings.projection && this.camera === (kind === 'orthographic' ? this.orthoCam : this.perspCam)) return;
    const from = this.camera;
    const to = kind === 'orthographic' ? this.orthoCam : this.perspCam;
    this.settings.projection = kind;
    const target = this.controls.target.clone();
    const dir = from.position.clone().sub(target);
    const dist = dir.length();
    to.position.copy(from.position);
    to.up.copy(from.up);
    to.quaternion.copy(from.quaternion);
    if (to.isOrthographicCamera) {
      const h = dist * Math.tan(THREE.MathUtils.degToRad(this.perspCam.fov / 2));
      this.orthoHalf = h;
      to.zoom = 1;
    } else if (from.isOrthographicCamera) {
      const h = this.orthoHalf / from.zoom;
      const d = h / Math.tan(THREE.MathUtils.degToRad(to.fov / 2));
      to.position.copy(target).add(dir.normalize().multiplyScalar(d));
    }
    this.camera = to;
    this.resize();
    this.makeControls();
    this.controls.target.copy(target);
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
    this.perspCam.aspect = w / h;
    this.perspCam.updateProjectionMatrix();
    const half = this.orthoHalf ?? 10;
    const a = w / h;
    Object.assign(this.orthoCam, { left: -half * a, right: half * a, top: half, bottom: -half });
    this.orthoCam.updateProjectionMatrix();
    this.controls?.handleResize?.();
  }

  fit(animate = true) {
    if (!this.structure) return;
    const { center, radius } = this.displayBounds();
    const cam = this.camera;
    const dir = cam.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize();
    const dist = this.fitDistance(radius);
    const endPos = center.clone().add(dir.multiplyScalar(dist));
    this.orthoHalf = (radius * 1.15) / Math.min(1, this.perspCam.aspect);
    this.resize();
    if (cam.isOrthographicCamera) cam.zoom = 1, cam.updateProjectionMatrix();
    this.animateCamera(endPos, center, null, animate);
  }

  /** Look along direction `dir` (world) with `up`. */
  viewAlong(dir, up = [0, 1, 0]) {
    const { center, radius } = this.displayBounds();
    const d = new THREE.Vector3(...dir).normalize();
    const dist = this.fitDistance(radius);
    const pos = center.clone().sub(d.multiplyScalar(dist));
    this.orthoHalf = (radius * 1.15) / Math.min(1, this.perspCam.aspect);
    if (this.camera.isOrthographicCamera) { this.camera.zoom = 1; }
    this.resize();
    this.animateCamera(pos, center, new THREE.Vector3(...up).normalize());
  }

  /** Camera distance that fits a sphere of `radius` in both directions. */
  fitDistance(radius) {
    const v2 = THREE.MathUtils.degToRad(this.perspCam.fov / 2);
    const h2 = Math.atan(Math.tan(v2) * this.perspCam.aspect);
    return (radius * 1.22) / Math.sin(Math.min(v2, h2));
  }

  animateCamera(pos, target, up = null, animate = true) {
    const cam = this.camera;
    const p0 = cam.position.clone(), t0 = this.controls.target.clone(), u0 = cam.up.clone();
    const u1 = up ?? cam.up.clone();
    const T = animate ? 380 : 0;
    const start = performance.now();
    const step = () => {
      const k = T ? Math.min(1, (performance.now() - start) / T) : 1;
      const e = 1 - Math.pow(1 - k, 3);
      cam.position.lerpVectors(p0, pos, e);
      this.controls.target.lerpVectors(t0, target, e);
      cam.up.lerpVectors(u0, u1, e).normalize();
      cam.lookAt(this.controls.target);
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  displayBounds() {
    const pts = this.display.length ? this.display.map((d) => d.pos) : [[0, 0, 0]];
    const s = this.structure;
    const extra = [];
    if (s?.cell && this.settings.showCell) {
      const [nx, ny, nz] = this.settings.repeat;
      for (const f of [[0, 0, 0], [nx, 0, 0], [0, ny, 0], [0, 0, nz], [nx, ny, 0], [nx, 0, nz], [0, ny, nz], [nx, ny, nz]]) extra.push(s.toCartesian(f));
    }
    const all = pts.concat(extra);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of all) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
    const c = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    let r = 3;
    for (const p of all) r = Math.max(r, c.distanceTo(new THREE.Vector3(...p)));
    return { center: c, radius: r + 1.0 };
  }

  // ---------------- structure -> meshes ----------------
  atomRadius(el) {
    const e = element(el);
    const s = this.settings;
    if (s.style === 'spacefill') return e.vdw * s.atomScale;
    if (s.style === 'sticks') return 0.17;
    return Math.min(0.8, Math.max(0.22, 0.18 + 0.3 * e.covalent)) * s.atomScale;
  }

  bondRadius() {
    return this.settings.style === 'sticks' ? 0.17 : 0.105;
  }

  setStructure(structure, { fit = false } = {}) {
    this.structure = structure;
    this.rebuild();
    if (fit) this.resetView();
  }

  /** Default orientation: crystals in an oblique view with c up, molecules face-on. */
  resetView() {
    const s = this.structure;
    const cam = this.camera;
    const t = this.controls.target;
    if (s?.cell) {
      cam.up.set(0, 0, 1);
      cam.position.copy(t).add(new THREE.Vector3(0.62, -1.0, 0.42).normalize());
    } else {
      cam.up.set(0, 1, 0);
      cam.position.copy(t).add(new THREE.Vector3(0, 0, 1));
    }
    cam.lookAt(t);
    this.fit(false);
  }

  /** Rebuild all geometry from the current structure and settings. */
  rebuild() {
    const s = this.structure;
    if (!s) return;
    this.buildDisplayList();
    const n = this.display.length;

    // atoms
    const seg = n < 1500 ? [40, 28] : n < 6000 ? [24, 16] : [12, 8];
    if (!this.atomsMesh || this.capacity.atoms < n || this.atomSeg !== seg[0]) {
      if (this.atomsMesh) { this.root.remove(this.atomsMesh, this.selMesh); this.atomsMesh.dispose(); this.selMesh.dispose(); }
      const cap = Math.max(64, Math.ceil(n * 1.5));
      const geo = new THREE.SphereGeometry(1, seg[0], seg[1]);
      this.atomsMesh = new THREE.InstancedMesh(geo, this.atomMat, cap);
      this.atomsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.selMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 20), this.selMat, cap);
      this.selMesh.renderOrder = -1;
      this.capacity.atoms = cap;
      this.atomSeg = seg[0];
      this.root.add(this.atomsMesh, this.selMesh);
    }
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    this.display.forEach((d, k) => {
      const r = this.atomRadius(s.elements[d.atom]);
      d.r = r;
      m.makeScale(r, r, r).setPosition(d.pos[0], d.pos[1], d.pos[2]);
      this.atomsMesh.setMatrixAt(k, m);
      col.set(element(s.elements[d.atom]).color);
      this.atomsMesh.setColorAt(k, col);
    });
    this.atomsMesh.count = n;
    this.atomsMesh.instanceMatrix.needsUpdate = true;
    if (this.atomsMesh.instanceColor) this.atomsMesh.instanceColor.needsUpdate = true;
    this.atomsMesh.computeBoundingSphere();
    this.atomsMesh.computeBoundingBox?.();

    this.buildBonds();
    this.buildCell();
    this.buildForces();
    this.updateSelection();
    this.updateLabels();
    this.setHover(-1);
  }

  buildDisplayList() {
    const s = this.structure;
    const S = this.settings;
    const out = [];
    this.displayKey = new Set();
    if (!s) { this.display = out; return; }
    const reps = s.cell ? S.repeat.map((r, k) => (s.pbc[k] ? Math.max(1, r | 0) : 1)) : [1, 1, 1];
    const push = (atom, img, ghost) => {
      const key = `${atom}|${img.join(',')}`;
      if (this.displayKey.has(key)) return;
      this.displayKey.add(key);
      const pos = s.cell && (img[0] || img[1] || img[2]) ? v.add(s.positions[atom], s.toCartesian(img)) : s.positions[atom];
      out.push({ atom, img, pos, ghost });
    };
    for (let a = 0; a < reps[0]; a++) for (let b = 0; b < reps[1]; b++) for (let c = 0; c < reps[2]; c++) {
      for (let i = 0; i < s.n; i++) push(i, [a, b, c], !(a === 0 && b === 0 && c === 0));
    }
    // atoms sitting on cell faces/edges/corners are also drawn on the opposite side
    if (s.cell && S.boundaryAtoms && s.n < 5000) {
      const eps = 0.015;
      for (let i = 0; i < s.n; i++) {
        const f = s.toFractional(s.positions[i]);
        const opts = [0, 1, 2].map((k) => {
          if (!s.pbc[k]) return [0];
          const o = [0];
          if (Math.abs(f[k]) < eps) o.push(reps[k]);
          if (Math.abs(f[k] - 1) < eps) o.push(-reps[k]);
          return o;
        });
        for (const x of opts[0]) for (const y of opts[1]) for (const z of opts[2]) {
          if (!x && !y && !z) continue;
          // keep it within the displayed repeat range
          for (let a = 0; a < reps[0]; a++) for (let b = 0; b < reps[1]; b++) for (let c = 0; c < reps[2]; c++) {
            const img = [a + x, b + y, c + z];
            const ff = img.map((t, k) => f[k] + t);
            if (ff.every((t, k) => t > -eps && t < reps[k] + eps)) push(i, img, true);
          }
        }
      }
    }
    this.display = out;
  }

  buildBonds() {
    const s = this.structure;
    const S = this.settings;
    const halves = [];
    if (S.showBonds && S.style !== 'spacefill' && s.n) {
      const bonds = s.bonds(S.bondTol);
      const adj = Array.from({ length: s.n }, () => []);
      for (const b of bonds) {
        adj[b.i].push({ j: b.j, shift: b.shift });
        adj[b.j].push({ j: b.i, shift: b.shift.map((x) => -x) });
      }
      for (const d of this.display) {
        for (const nb of adj[d.atom]) {
          const img = [d.img[0] + nb.shift[0], d.img[1] + nb.shift[1], d.img[2] + nb.shift[2]];
          const partnerShown = this.displayKey.has(`${nb.j}|${img.join(',')}`);
          if (d.ghost && !partnerShown) continue;
          const q = s.cell && (img[0] || img[1] || img[2]) ? v.add(s.positions[nb.j], s.toCartesian(img)) : s.positions[nb.j];
          halves.push({ from: d.pos, to: v.scale(v.add(d.pos, q), 0.5), el: s.elements[d.atom] });
        }
      }
    }
    const n = halves.length;
    if (!this.bondsMesh || this.capacity.bonds < n) {
      if (this.bondsMesh) { this.root.remove(this.bondsMesh); this.bondsMesh.dispose(); }
      const cap = Math.max(128, Math.ceil(n * 1.5));
      const geo = new THREE.CylinderGeometry(1, 1, 1, 20, 1, false);
      geo.translate(0, 0.5, 0);
      this.bondsMesh = new THREE.InstancedMesh(geo, this.bondMat, cap);
      this.capacity.bonds = cap;
      this.root.add(this.bondsMesh);
    }
    const r = this.bondRadius();
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), dir = new THREE.Vector3();
    const col = new THREE.Color();
    halves.forEach((h, k) => {
      p.set(...h.from);
      dir.set(h.to[0] - h.from[0], h.to[1] - h.from[1], h.to[2] - h.from[2]);
      const len = dir.length();
      q.setFromUnitVectors(UP, dir.normalize());
      sc.set(r, len, r);
      m.compose(p, q, sc);
      this.bondsMesh.setMatrixAt(k, m);
      col.set(element(h.el).color);
      this.bondsMesh.setColorAt(k, col);
    });
    this.bondsMesh.count = n;
    this.bondsMesh.instanceMatrix.needsUpdate = true;
    if (this.bondsMesh.instanceColor) this.bondsMesh.instanceColor.needsUpdate = true;
    this.bondsMesh.computeBoundingSphere();
  }

  buildCell() {
    const g = this.cellGroup;
    for (const c of [...g.children]) { g.remove(c); c.geometry?.dispose(); }
    const s = this.structure;
    if (!s?.cell || !this.settings.showCell) return;
    const reps = this.settings.repeat.map((r, k) => (s.pbc[k] ? r : 1));
    const C = (f) => s.toCartesian(f);
    const faint = [];
    const edges = [[[0, 0, 0], [1, 0, 0]], [[0, 0, 0], [0, 1, 0]], [[0, 0, 0], [0, 0, 1]], [[1, 0, 0], [1, 1, 0]], [[1, 0, 0], [1, 0, 1]],
      [[0, 1, 0], [1, 1, 0]], [[0, 1, 0], [0, 1, 1]], [[0, 0, 1], [1, 0, 1]], [[0, 0, 1], [0, 1, 1]], [[1, 1, 0], [1, 1, 1]], [[1, 0, 1], [1, 1, 1]], [[0, 1, 1], [1, 1, 1]]];
    for (let a = 0; a < reps[0]; a++) for (let b = 0; b < reps[1]; b++) for (let c = 0; c < reps[2]; c++) {
      for (const [p0, p1] of edges) {
        faint.push(...C([p0[0] + a, p0[1] + b, p0[2] + c]), ...C([p1[0] + a, p1[1] + b, p1[2] + c]));
      }
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(faint, 3));
    const cellColor = getComputedStyle(document.documentElement).getPropertyValue('--cell-line').trim() || '#8892a6';
    g.add(new THREE.LineSegments(fg, new THREE.LineBasicMaterial({ color: cellColor, transparent: true, opacity: 0.85 })));
    // coloured lattice vectors
    const axes = [['a', '#ff5a5f', [1, 0, 0]], ['b', '#3ecf6e', [0, 1, 0]], ['c', '#4a8dff', [0, 0, 1]]];
    for (const [name, color, f] of axes) {
      const ag = new THREE.BufferGeometry();
      ag.setAttribute('position', new THREE.Float32BufferAttribute([...C([0, 0, 0]), ...C(f)], 3));
      g.add(new THREE.LineSegments(ag, new THREE.LineBasicMaterial({ color, linewidth: 2 })));
      const div = document.createElement('div');
      div.className = 'axis-label';
      div.textContent = name;
      div.style.color = color;
      const lbl = new CSS2DObject(div);
      lbl.position.set(...C(f.map((x) => x * 1.06)));
      g.add(lbl);
    }
  }

  /** Arrows for the forces attached to the structure (structure.forces, eV/Å), longest arrow ≈ 1.6 Å. */
  buildForces() {
    if (!this.forceGroup) {
      this.forceGroup = new THREE.Group();
      this.root.add(this.forceGroup);
      const shaft = new THREE.CylinderGeometry(1, 1, 1, 12);
      shaft.translate(0, 0.5, 0);
      const head = new THREE.ConeGeometry(1, 1, 16);
      head.translate(0, 0.5, 0);
      this.forceGeo = { shaft, head };
      this.forceMat = new THREE.MeshStandardMaterial({ color: 0x2ee6a6, roughness: 0.35, emissive: 0x0b5c43, emissiveIntensity: 0.4 });
    }
    for (const c of [...this.forceGroup.children]) { this.forceGroup.remove(c); c.dispose?.(); }
    const s = this.structure;
    const F = s?.forces;
    if (!this.settings.showForces || !F || F.length !== s.n) return;
    const mags = F.map((f) => Math.hypot(f[0], f[1], f[2]));
    const fmax = Math.max(...mags, 1e-9);
    // a trajectory keeps one scale (structure.forceScale) so that the arrows shrink as the forces do
    const scale = s.forceScale ?? this.settings.forceScale ?? 1.6 / fmax;
    const items = this.display.filter((d) => mags[d.atom] * scale > 0.05);
    const shafts = new THREE.InstancedMesh(this.forceGeo.shaft, this.forceMat, Math.max(1, items.length));
    const heads = new THREE.InstancedMesh(this.forceGeo.head, this.forceMat, Math.max(1, items.length));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), dir = new THREE.Vector3(), sc = new THREE.Vector3();
    items.forEach((d, k) => {
      const f = F[d.atom];
      dir.set(f[0], f[1], f[2]).normalize();
      q.setFromUnitVectors(UP, dir);
      const len = mags[d.atom] * scale;
      const start = d.r * 0.85;
      const headLen = Math.min(0.32, len * 0.45);
      p.set(...d.pos).addScaledVector(dir, start);
      m.compose(p, q, sc.set(0.05, Math.max(0.001, len - headLen), 0.05));
      shafts.setMatrixAt(k, m);
      p.set(...d.pos).addScaledVector(dir, start + len - headLen);
      m.compose(p, q, sc.set(0.13, headLen, 0.13));
      heads.setMatrixAt(k, m);
    });
    shafts.count = heads.count = items.length;
    this.forceGroup.add(shafts, heads);
  }

  // ---------------- selection, hover, labels ----------------
  setSelection(indices) {
    this.selection = [...indices];
    this.updateSelection();
    this.updateLabels();
  }

  updateSelection() {
    if (!this.selMesh) return;
    const sel = new Set(this.selection);
    const m = new THREE.Matrix4();
    let k = 0;
    this.display.forEach((d) => {
      if (!sel.has(d.atom)) return;
      const r = d.r * 1.14 + 0.04;
      m.makeScale(r, r, r).setPosition(...d.pos);
      this.selMesh.setMatrixAt(k++, m);
    });
    this.selMesh.count = k;
    this.selMesh.instanceMatrix.needsUpdate = true;
    this.selMesh.computeBoundingSphere();
    this.updateMeasure();
  }

  setHover(displayIndex) {
    this.hover = displayIndex;
    const d = this.display[displayIndex];
    if (!d) { this.hoverMesh.visible = false; return; }
    const r = d.r * 1.16 + 0.04;
    this.hoverMesh.scale.setScalar(r);
    this.hoverMesh.position.set(...d.pos);
    this.hoverMesh.visible = true;
  }

  updateMeasure() {
    const g = this.measureGroup;
    for (const c of [...g.children]) { g.remove(c); c.geometry?.dispose(); }
    const s = this.structure;
    const sel = this.selection;
    if (!s || sel.length < 2 || sel.length > 4) return;
    const pts = sel.map((i) => s.positions[i]);
    // use minimum image positions relative to the first atom for periodic systems
    for (let k = 1; k < pts.length; k++) pts[k] = v.add(pts[k - 1], s.mic(sel[k - 1], sel[k]));
    const flat = [];
    for (let k = 0; k + 1 < pts.length; k++) flat.push(...pts[k], ...pts[k + 1]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(flat, 3));
    const line = new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color: 0xffc94d, dashSize: 0.15, gapSize: 0.1, depthTest: false, transparent: true }));
    line.computeLineDistances();
    line.renderOrder = 10;
    g.add(line);
    for (let k = 0; k + 1 < pts.length; k++) {
      const div = document.createElement('div');
      div.className = 'measure-label';
      div.textContent = `${v.dist(pts[k], pts[k + 1]).toFixed(3)} Å`;
      const o = new CSS2DObject(div);
      o.position.set(...v.scale(v.add(pts[k], pts[k + 1]), 0.5));
      g.add(o);
    }
  }

  updateLabels() {
    const g = this.labelGroup;
    for (const c of [...g.children]) { g.remove(c); c.element?.remove(); }
    const s = this.structure;
    if (!s) return;
    const mode = this.settings.labels;
    const sel = new Set(this.selection);
    const order = new Map(this.selection.map((i, k) => [i, k + 1]));
    const showAll = mode !== 'none' && this.display.length <= 600;
    this.display.forEach((d) => {
      if (d.ghost && !sel.has(d.atom)) return;
      if (!showAll && !sel.has(d.atom)) return;
      if (d.ghost) return;
      const div = document.createElement('div');
      div.className = 'atom-label' + (sel.has(d.atom) ? ' selected' : '');
      const el = s.elements[d.atom];
      div.textContent = mode === 'element' && !sel.has(d.atom) ? el : `${el}${d.atom + 1}`;
      if (sel.has(d.atom) && this.selection.length > 1 && this.selection.length <= 4) div.dataset.order = order.get(d.atom);
      const o = new CSS2DObject(div);
      o.position.set(d.pos[0], d.pos[1] + d.r * 0.2, d.pos[2]);
      o.center.set(0.5, 1.4);
      g.add(o);
    });
  }

  /**
   * Isosurfaces drawn with the structure (orbitals): [{ positions, normals, index, color, opacity }], or null to remove them.
   * They are not touched by setStructure, so a trajectory or another frame keeps them until they are replaced.
   */
  setSurfaces(list, offsets = null) {
    if (!this.surfaceGroup) {
      this.surfaceGroup = new THREE.Group();
      this.root.add(this.surfaceGroup);
    }
    const g = this.surfaceGroup;
    for (const c of [...g.children]) { g.remove(c); if (!c.userData.shared) { c.geometry?.dispose(); c.material?.dispose(); } }
    for (const s of list || []) {
      if (!s.index.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(s.positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(s.normals, 3));
      geo.setIndex(new THREE.BufferAttribute(s.index, 1));
      const clear = s.opacity < 0.999;
      const mat = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.38, metalness: 0.0, transparent: clear, opacity: s.opacity,
        side: THREE.DoubleSide, depthWrite: !clear, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      for (const [k, off] of (offsets || [[0, 0, 0]]).entries()) {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(...off);
        mesh.renderOrder = clear ? 2 : 0;
        if (k) mesh.userData.shared = true; // geometry and material belong to the first copy
        g.add(mesh);
      }
    }
  }

  /** Ghost atom that shows where a new atom will go. */
  setPreview(pos, anchor, el) {
    const g = this.previewGroup;
    for (const c of [...g.children]) { g.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
    if (!pos) return;
    const r = this.atomRadius(el);
    const mat = new THREE.MeshStandardMaterial({ color: element(el).color, transparent: true, opacity: 0.55, roughness: 0.4 });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 32, 24), mat);
    ball.position.set(...pos);
    g.add(ball);
    if (anchor) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([...anchor, ...pos], 3));
      const ln = new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.12, gapSize: 0.08, transparent: true, opacity: 0.8 }));
      ln.computeLineDistances();
      g.add(ln);
    }
  }

  // ---------------- picking ----------------
  ndc(clientX, clientY) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  /** Returns display index of the atom under the cursor, or -1. */
  pick(clientX, clientY) {
    if (!this.atomsMesh || !this.display.length) return -1;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const hits = this.raycaster.intersectObject(this.atomsMesh, false);
    return hits.length ? hits[0].instanceId : -1;
  }

  /** World point under the cursor on the plane through `ref` facing the camera. */
  worldAt(clientX, clientY, ref) {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const n = new THREE.Vector3();
    this.camera.getWorldDirection(n);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...ref));
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? [out.x, out.y, out.z] : [...ref];
  }

  toScreen(pos) {
    const p = new THREE.Vector3(...pos).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return [r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height, p.z];
  }

  /** Pixels per Ångström at a given world position (for screen-space thresholds). */
  pixelsPerAngstrom(pos) {
    const a = this.toScreen(pos);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const b = this.toScreen([pos[0] + right.x, pos[1] + right.y, pos[2] + right.z]);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  bindPointer() {
    const el = this.renderer.domElement;
    let down = null;
    const touches = new Map(); // fingers on the screen: two or more are a camera gesture (pinch, pan), never a click
    let press = null; // long-press timer (touch): the context menu, as a right click
    const LONG_PRESS = 550;
    const cancelPress = () => { clearTimeout(press); press = null; };
    const hoverOff = () => {
      this.setHover(-1);
      this.dispatchEvent(Object.assign(new Event('hover'), { displayIndex: -1, atom: -1 }));
    };
    // capture phase: runs before the camera controls, so tools can disable them in time
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, [e.clientX, e.clientY]);
        if (touches.size > 1) { // a second finger: the camera takes over, a tool drag in progress is dropped
          cancelPress();
          if (down) down.moved = true;
          hoverOff();
          this.dispatchEvent(Object.assign(new Event('multitouch'), { originalEvent: e }));
          return;
        }
        const x = e.clientX, y = e.clientY;
        press = setTimeout(() => {
          press = null;
          if (!down || down.moved || touches.size !== 1) return;
          down.moved = true; // not a tap any more
          down.long = true;
          const di = this.pick(x, y);
          hoverOff();
          this.dispatchEvent(Object.assign(new Event('context'), { originalEvent: { clientX: x, clientY: y, button: 2, pointerType: 'touch', preventDefault() {} }, displayIndex: di, atom: this.display[di]?.atom ?? -1 }));
        }, LONG_PRESS);
      }
      down = { x: e.clientX, y: e.clientY, button: e.button, moved: false, touch: e.pointerType === 'touch' };
      const di = this.pick(e.clientX, e.clientY);
      this.dispatchEvent(Object.assign(new Event('atomdown'), { originalEvent: e, displayIndex: di, atom: this.display[di]?.atom ?? -1 }));
    }, { capture: true });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size > 1) return;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > (down.touch ? 8 : 4)) { down.moved = true; cancelPress(); }
      if (e.buttons && down?.moved) {
        if (!down.long) this.dispatchEvent(Object.assign(new Event('drag'), { originalEvent: e }));
        return;
      }
      if (this._hoverRAF) return;
      this._hoverRAF = requestAnimationFrame(() => {
        this._hoverRAF = null;
        const di = this.pick(e.clientX, e.clientY);
        if (di !== this.hover) this.setHover(di);
        this.dispatchEvent(Object.assign(new Event('hover'), { originalEvent: e, displayIndex: di, atom: this.display[di]?.atom ?? -1 }));
      });
    });
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return; // a finger lifted: pointerup handles it
      hoverOff();
    });
    const lift = (e) => {
      const wasTouch = touches.delete(e.pointerId);
      cancelPress();
      if (wasTouch && touches.size > 0) return; // the last finger of a gesture ends it
      if (!down) { if (wasTouch) hoverOff(); return; }
      const wasClick = !down.moved && e.type === 'pointerup';
      const button = down.button;
      down = null;
      this.dispatchEvent(Object.assign(new Event('dragend'), { originalEvent: e }));
      if (wasClick && button === 0) {
        const di = this.pick(e.clientX, e.clientY);
        this.dispatchEvent(Object.assign(new Event('pick'), { originalEvent: e, displayIndex: di, atom: this.display[di]?.atom ?? -1 }));
      }
      if (wasTouch) setTimeout(hoverOff, 900); // no hover on a touch screen: the atom's tip stays a moment after the tap
    };
    el.addEventListener('pointerup', lift);
    el.addEventListener('pointercancel', lift);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (down?.moved || down?.touch) return; // a touch screen opens it by a long press
      const di = this.pick(e.clientX, e.clientY);
      this.dispatchEvent(Object.assign(new Event('context'), { originalEvent: e, displayIndex: di, atom: this.display[di]?.atom ?? -1 }));
    });
  }

  // ---------------- misc ----------------
  drawGizmo() {
    const ctx = this.gizmo.getContext('2d');
    const W = this.gizmo.width, c = W / 2, L = W * 0.32;
    ctx.clearRect(0, 0, W, W);
    const inv = this.camera.quaternion.clone().invert();
    const axes = [['x', '#ff5a5f', [1, 0, 0]], ['y', '#3ecf6e', [0, 1, 0]], ['z', '#4a8dff', [0, 0, 1]]]
      .map(([n, col, d]) => ({ n, col, p: new THREE.Vector3(...d).applyQuaternion(inv) }))
      .sort((a, b) => a.p.z - b.p.z);
    ctx.lineCap = 'round';
    for (const a of axes) {
      const x = c + a.p.x * L, y = c - a.p.y * L;
      ctx.globalAlpha = a.p.z < -0.3 ? 0.45 : 1;
      ctx.strokeStyle = a.col;
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(x, y); ctx.stroke();
      ctx.fillStyle = a.col;
      ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0d1117';
      ctx.font = 'bold 18px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(a.n, x, y + 1);
    }
    ctx.globalAlpha = 1;
  }

  /** While a movie is recorded the canvas gets an opaque background (it is transparent over the page otherwise). */
  /** Draw now, without waiting for the animation loop (movie frames; the loop does not run in a hidden tab). */
  renderNow() {
    this.renderer.render(this.scene, this.camera);
  }

  setCaptureBackground(color) {
    if (color) this.renderer.setClearColor(new THREE.Color(color), 1);
    else this.renderer.setClearColor(0x000000, 0);
  }

  /** Turn the camera around the target about the screen's vertical axis (turntable movies). */
  orbitBy(angle) {
    const cam = this.camera, t = this.controls.target;
    const off = cam.position.clone().sub(t).applyAxisAngle(cam.up.clone().normalize(), angle);
    cam.position.copy(t).add(off);
    cam.lookAt(t);
  }

  screenshot(background) {
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const ctx = c.getContext('2d');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  }
}
