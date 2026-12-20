// Application state: the device model, selection, view options, mesh and undo history.
import { makeModel, templateOptions, TEMPLATES } from './templates.js';
import { PART_TYPES, modelBox, halfExtents, validateParams, clampRadii, RADIUS_KEYS, frameOf } from './geometry.js';
import { recenterProfile } from './profile.js';
import { MATERIAL_MAP, isSemiconductor, registerMaterials, removeMaterials, loadLibrary, onMaterialsChange } from './materials.js';
import { parseMaterialDb } from './materialDb.js';
import { round } from './util.js';
import { attachResize, attachRounding, isConformal } from './attach.js';
import { normalizePhysics, newPhysics, PHYSICS_TYPES } from './physics.js';

const LS_KEY = 'nanostudio.model.v1';

function normalizeModel(m) {
  if (!m || !Array.isArray(m.parts)) return null;
  // Materials the model brought with it (loaded from a database where it was made).
  if (Array.isArray(m.materials) && m.materials.length) registerMaterials(m.materials);
  const parts = [];
  for (const p of m.parts) {
    if (!p || !PART_TYPES[p.type] || typeof p.params !== 'object') return null;
    const params = { ...PART_TYPES[p.type].defaults, cx: 0, cy: 0, cz: 0, ...p.params };
    if (p.type === 'wrap' && p.params.tt == null) params.tt = params.t; // files saved before top thickness existed
    if (validateParams(p.type, params)) return null;
    parts.push({
      id: String(p.id || `p${parts.length + 1}`),
      name: String(p.name || PART_TYPES[p.type].label),
      type: p.type,
      params,
      material: MATERIAL_MAP[p.material] ? p.material : 'Si',
      doping: p.doping && ['n', 'p', 'i'].includes(p.doping.type) && p.doping.conc > 0
        ? { type: p.doping.type, conc: +p.doping.conc } : null,
      visible: p.visible !== false,
    });
  }
  const ids = new Set(parts.map((p) => p.id));
  if (ids.size !== parts.length) parts.forEach((p, i) => { p.id = 'p' + (i + 1); });
  const maxId = Math.max(0, ...parts.map((p) => parseInt(p.id.replace(/\D/g, ''), 10) || 0));
  return {
    version: 1,
    name: String(m.name || 'Device').replace(/[^\w\- ]/g, '').slice(0, 60) || 'Device',
    template: TEMPLATES[m.template] ? m.template : null,
    templateOptions: TEMPLATES[m.template] ? templateOptions(m.template, m.templateOptions) : {},
    unit: 'nm',
    parts,
    mesh: {
      preset: typeof m.mesh?.preset === 'string' ? m.mesh.preset : 'normal',
      custom: !!m.mesh?.custom,
      hmax: m.mesh?.hmax > 0 ? +m.mesh.hmax : 4,
      cf: m.mesh?.cf > 0 ? +m.mesh.cf : 0.4,
      growth: m.mesh?.growth > 1 ? +m.mesh.growth : 1.5,
      relax: Number.isFinite(m.mesh?.relax) ? Math.max(0, Math.min(50, Math.round(m.mesh.relax))) : 8,
      method: m.mesh?.method === 'structured' ? 'structured' : 'graded',
    },
    nextId: Math.max(maxId, parts.length, m.nextId | 0),
    physics: normalizePhysics(m),
  };
}

export class Store {
  constructor() {
    this.handlers = {};
    this.results = null;
    this.cutMesh = null;
    loadLibrary(); // custom materials first: the saved model may use them
    onMaterialsChange(() => { if (this.model) this.saveLocal(); this.emit('materials'); });
    this.model = this.loadLocal() || makeModel('finfet');
    this.selectedId = null;
    this.treeNode = 'geom';
    this.highlight = new Set(); // domains highlighted because a material node is selected
    this.mesh = null;
    this.undoStack = [];
    this.redoStack = [];
    this.messages = [];
    this.view = {
      mode: 'geometry', // 'geometry' | 'mesh'
      colorBy: 'material', // 'material' | 'doping' | 'domain'
      meshColor: 'domain', // 'domain' | 'quality'
      transparent: false,
      wireframe: false,
      edges: true,
      grid: true,
      perspective: true,
      moveTool: false,
      attach: true, // resizing a solid keeps its neighbours attached
      isolate: null, // id of the object shown alone (Focus), or null
      ghost: false, // in Focus, show the other objects faintly
      clip: { enabled: false, axis: 'x', pos: 0, flip: false },
    };
  }

  // ------------------------------------------------------------ events
  on(evt, fn) { (this.handlers[evt] ||= []).push(fn); }
  emit(evt, data) { (this.handlers[evt] || []).forEach((fn) => fn(data)); }

  /** key: a later message with the same key replaces this one (keeps repeated edits to one line). */
  log(text, level = 'info', key = null) {
    const m = { time: new Date(), text, level, key };
    this.messages.push(m);
    this.emit('log', m);
  }

  // ------------------------------------------------------------ lookups
  get parts() { return this.model.parts; }
  part(id) { return this.model.parts.find((p) => p.id === id) || null; }
  indexOf(id) { return this.model.parts.findIndex((p) => p.id === id); }
  get selected() { return this.selectedId ? this.part(this.selectedId) : null; }

  // ------------------------------------------------------------ persistence
  loadLocal() {
    try {
      const s = localStorage.getItem(LS_KEY);
      return s ? normalizeModel(JSON.parse(s)) : null;
    } catch {
      return null;
    }
  }

  saveLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(this.exportModel())); } catch { /* storage unavailable */ }
  }

  /**
   * The model as written to files: the model plus the definitions of any custom (database)
   * materials it uses, so the file opens anywhere.
   */
  exportModel() {
    const used = new Set(this.model.parts.map((p) => p.material));
    const materials = [...used].map((id) => MATERIAL_MAP[id]).filter((m) => m?.custom)
      .map(({ custom, ...m }) => m);
    const { materials: _old, ...model } = this.model;
    return materials.length ? { ...model, materials } : model;
  }

  // ------------------------------------------------------------ material databases
  /** Load a JSON / CSV material database into the library. Returns the parse result. */
  loadMaterialDb(text, filename) {
    let parsed;
    try {
      parsed = parseMaterialDb(text, filename);
    } catch (err) {
      this.log(err.message, 'error');
      return null;
    }
    const r = registerMaterials(parsed.materials);
    const skipped = [...parsed.warnings, ...r.skipped.map((s) => `${s.id}: ${s.reason}`)];
    const parts = [];
    if (r.added.length) parts.push(`added ${r.added.length} (${r.added.join(', ')})`);
    if (r.updated.length) parts.push(`updated ${r.updated.length} (${r.updated.join(', ')})`);
    this.log(`Material database ${filename}: ${parts.join('; ') || 'nothing new'}.`, r.added.length || r.updated.length ? 'ok' : 'warn');
    if (skipped.length) this.log(`Skipped in ${filename}: ${skipped.join('; ')}`, 'warn');
    return { ...r, warnings: skipped };
  }

  /** Remove custom materials that no part uses. */
  removeMaterials(ids) {
    const used = new Set(this.parts.map((p) => p.material));
    const blocked = ids.filter((id) => used.has(id));
    if (blocked.length) {
      this.log(`Cannot remove ${blocked.join(', ')}: used by the model. Assign another material first.`, 'warn');
    }
    const n = removeMaterials(ids.filter((id) => !used.has(id)));
    if (n) this.log(`Removed ${n} material${n > 1 ? 's' : ''} from the library.`);
    return n;
  }

  // ------------------------------------------------------------ history
  commit(label, fn, { geometry = true } = {}) {
    this.undoStack.push({ label, state: JSON.stringify(this.model) });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
    fn(this.model);
    this.changed(geometry);
  }

  changed(geometry) {
    if (geometry && this.mesh) {
      this.mesh = null;
      this.log('Geometry changed — the mesh was cleared. Build the mesh again to update it.', 'warn');
      this.emit('mesh');
    }
    if (this.selectedId && !this.part(this.selectedId)) this.selectedId = null;
    if (this.treeNode.startsWith('part:') && !this.part(this.treeNode.slice(5))) this.treeNode = 'geom';
    const ph = /^phys:([\w-]+)/.exec(this.treeNode);
    if (ph && !this.physicsById(ph[1])) this.treeNode = 'physics';
    if (this.treeNode.startsWith('mat:')) this.setHighlightFor(this.treeNode.slice(4));
    if (this.view.isolate && !this.part(this.view.isolate)) this.setView({ isolate: null });
    this.saveLocal();
    this.emit('model', { geometry });
    this.emit('selection');
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    this.redoStack.push({ label: e.label, state: JSON.stringify(this.model) });
    this.model = JSON.parse(e.state);
    this.changed(true);
    this.log(`Undo: ${e.label}`);
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    this.undoStack.push({ label: e.label, state: JSON.stringify(this.model) });
    this.model = JSON.parse(e.state);
    this.changed(true);
    this.log(`Redo: ${e.label}`);
  }

  // ------------------------------------------------------------ selection / navigation
  setHighlightFor(matId) {
    this.highlight.clear();
    for (const p of this.parts) if (p.material === matId) this.highlight.add(p.id);
  }

  /** Select a domain (from the Graphics window). Keeps the current plot mode. */
  select(id) {
    if (id === this.selectedId && !this.highlight.size) return;
    this.selectedId = id;
    this.highlight.clear();
    if (id) this.treeNode = 'part:' + id;
    else if (this.treeNode.startsWith('part:')) this.treeNode = 'geom';
    this.emit('tree');
    this.emit('selection');
  }

  /** Select a node of the Model Builder tree. */
  setTreeNode(node) {
    this.treeNode = node;
    const ph = /^phys:([\w-]+)/.exec(node);
    if (ph) this.lastPhysicsId = ph[1];
    this.highlight.clear();
    if (node.startsWith('part:')) {
      this.selectedId = node.slice(5);
      if (this.view.isolate && this.view.isolate !== this.selectedId) this.setView({ isolate: this.selectedId });
    } else if (node.startsWith('mat:')) {
      this.selectedId = null;
      this.setHighlightFor(node.slice(4));
    }
    const mode = node === 'mesh' || node.startsWith('mesh-') ? 'mesh' : 'geometry';
    if (mode !== this.view.mode) this.setView({ mode });
    this.emit('tree');
    this.emit('selection');
  }

  setView(patch) {
    Object.assign(this.view, patch);
    this.emit('view', patch);
  }

  // ------------------------------------------------------------ physics
  /** The model's physics interfaces (Schrödinger–Poisson, ...), in the order they were added. */
  get physics() {
    if (!Array.isArray(this.model.physics)) this.model.physics = [];
    return this.model.physics;
  }

  physicsById(id) { return this.physics.find((p) => p.id === id) || null; }

  /** The interface the Physics tab acts on: the one selected in the tree, else the last one used. */
  get activePhysics() {
    const m = /^phys:([\w-]+)/.exec(this.treeNode);
    const id = m ? m[1] : this.lastPhysicsId;
    return this.physicsById(id) || this.physics[0] || null;
  }

  addPhysics(type) {
    const def = PHYSICS_TYPES[type];
    if (!def) return null;
    const ph = newPhysics(type, this.physics);
    this.commit(`Add ${ph.name}`, (m) => { (m.physics ||= []).push(ph); }, { geometry: false });
    this.log(`Added the physics interface “${ph.name}”. Set it up in Settings, then press Compute.`);
    this.setTreeNode('phys:' + ph.id);
    return ph;
  }

  removePhysics(id) {
    const ph = this.physicsById(id);
    if (!ph) return;
    this.commit(`Delete ${ph.name}`, (m) => { m.physics = m.physics.filter((p) => p.id !== id); }, { geometry: false });
    if (this.treeNode.startsWith(`phys:${id}`)) this.setTreeNode('physics');
    this.log(`Deleted the physics interface “${ph.name}”. Undo (Ctrl/⌘ Z) brings it back.`);
  }

  renamePhysics(id, name) {
    const ph = this.physicsById(id);
    const clean = String(name).trim().slice(0, 80);
    if (!ph || !clean || clean === ph.name) return;
    this.commit(`Rename ${ph.name}`, () => { ph.name = clean; }, { geometry: false });
  }

  /** Change an interface's solver settings (saved with the model; not part of the undo history). */
  setPhysicsSettings(id, patch) {
    const ph = this.physicsById(id);
    if (!ph) return;
    ph.settings = PHYSICS_TYPES[ph.type].settings({ ...ph.settings, ...patch });
    this.saveLocal();
    this.emit('study');
  }

  /** Edited k·p tables of an interface for one material and model key, or null to restore the defaults. */
  setKpTables(id, mat, key, tables) {
    const ph = this.physicsById(id);
    if (!ph) return;
    ph.kp ||= {};
    if (tables) (ph.kp[mat] ||= {})[key] = tables;
    else if (ph.kp[mat]) {
      delete ph.kp[mat][key];
      if (!Object.keys(ph.kp[mat]).length) delete ph.kp[mat];
    }
    this.saveLocal();
    this.emit('study');
  }

  /** Triangle mesh of the solver's cross-section (cutmesh.js), or null; kept in memory only. */
  setCutMesh(m) {
    this.cutMesh = m;
    this.emit('cutmesh');
  }

  /** Solver results ({result, model, seconds}) or null; kept in memory only. */
  setResults(r) {
    this.results = r;
    this.emit('results');
  }

  // ------------------------------------------------------------ editing
  addPart(type) {
    const def = PART_TYPES[type];
    const box = modelBox(this.parts);
    const params = { ...def.defaults, cx: 0, cy: 0, cz: 0 };
    const he = halfExtents({ type, params });
    params.cx = round((box.min[0] + box.max[0]) / 2, 1);
    params.cy = round((box.min[1] + box.max[1]) / 2, 1);
    params.cz = round(box.max[2] + he[2] + 5, 1);
    let n = 1;
    while (this.parts.some((p) => p.name === `${def.label} ${n}`)) n++;
    const part = {
      id: null, name: `${def.label} ${n}`, type, params,
      material: type === 'block' ? 'SiO2' : type === 'cylinder' || type === 'profile' ? 'Si' : 'TiN',
      doping: type === 'cylinder' || type === 'profile' ? { type: 'p', conc: 1e15 } : null,
      visible: true,
    };
    this.commit(`Add ${part.name}`, (m) => {
      part.id = 'p' + (++m.nextId);
      m.parts.push(part);
    });
    this.log(`Added ${def.label.toLowerCase()} “${part.name}” above the device. Edit its size, position and material in Settings.`);
    this.setTreeNode('part:' + part.id);
    return part;
  }

  /** patch: { name?, material?, doping?, visible?, params?: {...} } */
  updatePart(id, patch, label) {
    const p = this.part(id);
    if (!p) return false;
    let newParams = null;
    if (patch.params) {
      newParams = { ...p.params, ...patch.params };
      // An even (conformal) sleeve stays even when its inner corner or wall thickness changes.
      if (this.view.attach && p.type === 'frame' && isConformal(p.params) && !('rco' in patch.params)) {
        newParams.rco = (newParams.rci || 0) + Math.min(newParams.t, newParams.tt);
      }
      // Corner radii that no longer fit are reduced instead of refusing the edit.
      const fitted = clampRadii(p.type, newParams);
      for (const k of RADIUS_KEYS) {
        if (k in patch.params && Math.abs((fitted[k] || 0) - patch.params[k]) > 1e-9) {
          this.log(`${p.name}: ${PART_TYPES[p.type].fields.find((f) => f.key === k).label.toLowerCase()} limited to ${+fitted[k].toFixed(3)} nm, the largest that fits.`, 'warn');
        }
      }
      newParams = fitted;
      const err = validateParams(p.type, newParams);
      if (err) {
        this.log(`${p.name}: ${err}`, 'error');
        this.emit('model', { geometry: false });
        return false;
      }
    }
    // Keep neighbours attached: a size change carries the touching solids with it,
    // and a new corner radius is passed on to the shells wrapped around the solid.
    let follow = { changes: [], skipped: [] };
    if (newParams && this.view.attach) {
      const sizeKeys = PART_TYPES[p.type].fields.map((f) => f.key).filter((k) => !RADIUS_KEYS.includes(k));
      if (sizeKeys.some((k) => newParams[k] !== p.params[k])) follow = attachResize(this.parts, p, newParams);
      if (RADIUS_KEYS.some((k) => Math.abs((newParams[k] || 0) - (p.params[k] || 0)) > 1e-9)) {
        const resized = this.parts.map((q) => {
          const c = follow.changes.find((x) => x.id === q.id);
          return c ? { ...q, params: { ...q.params, ...c.params } } : q;
        });
        for (const r of attachRounding(resized, p, newParams)) {
          const c = follow.changes.find((x) => x.id === r.id);
          if (c) Object.assign(c.params, r.params);
          else follow.changes.push(r);
        }
      }
    }
    this.commit(label || `Edit ${p.name}`, (m) => {
      const q = m.parts.find((x) => x.id === id);
      const { params, ...rest } = patch;
      Object.assign(q, rest);
      if (newParams) Object.assign(q.params, newParams);
      for (const c of follow.changes) Object.assign(m.parts.find((x) => x.id === c.id).params, c.params);
    }, { geometry: !!patch.params });
    if (follow.changes.length) {
      const n = follow.changes.length;
      this.log(`Edited “${p.name}”: ${n} neighbouring object${n > 1 ? 's' : ''} adjusted to stay attached.`, 'info', 'attach:' + id);
    }
    if (follow.skipped.length) {
      this.log(`Could not keep ${follow.skipped.map((s) => `“${s}”`).join(', ')} attached (it would vanish); left unchanged.`, 'warn');
    }
    return true;
  }

  /**
   * New cross-section for a profile part. The outline is re-centred on the part centre and
   * the centre moves to match, so the solid stays where it was drawn.
   */
  setProfile(id, outer, holes, label = 'Edit cross-section') {
    const p = this.part(id);
    if (!p || p.type !== 'profile') return false;
    const r = recenterProfile({ outer, holes });
    const f = frameOf(p);
    const [da, db] = r.shift;
    return this.updatePart(id, {
      params: {
        outer: r.outer, holes: r.holes,
        cx: +(p.params.cx + f.a[0] * da + f.b[0] * db).toFixed(6),
        cy: +(p.params.cy + f.a[1] * da + f.b[1] * db).toFixed(6),
        cz: +(p.params.cz + f.a[2] * da + f.b[2] * db).toFixed(6),
      },
    }, label);
  }

  assignMaterial(id, matId) {
    const p = this.part(id);
    const m = MATERIAL_MAP[matId];
    if (!p || !m || p.material === matId) return;
    const patch = { material: matId };
    if (isSemiconductor(matId) && !p.doping) patch.doping = { type: 'i', conc: 1e15 };
    this.updatePart(id, patch, `Assign ${m.formula} to ${p.name}`);
    this.log(`Material of “${p.name}” set to ${m.name} (${m.formula}).`);
  }

  deletePart(id) {
    const p = this.part(id);
    if (!p) return;
    this.commit(`Delete ${p.name}`, (m) => { m.parts = m.parts.filter((x) => x.id !== id); });
    this.log(`Deleted “${p.name}”.`);
    this.emit('tree');
  }

  duplicatePart(id) {
    const p = this.part(id);
    if (!p) return;
    const copy = JSON.parse(JSON.stringify(p));
    copy.name = `${p.name} copy`;
    copy.params.cy = round(p.params.cy + 2 * halfExtents(p)[1] + 4, 2);
    this.commit(`Duplicate ${p.name}`, (m) => {
      copy.id = 'p' + (++m.nextId);
      m.parts.push(copy);
    });
    this.log(`Duplicated “${p.name}”. The copy is offset along y.`);
    this.setTreeNode('part:' + copy.id);
  }

  setVisible(id, visible) {
    this.updatePart(id, { visible }, visible ? 'Show object' : 'Hide object');
  }

  showAll() {
    if (this.parts.every((p) => p.visible)) return;
    this.commit('Show all', (m) => m.parts.forEach((p) => { p.visible = true; }), { geometry: false });
  }

  rename(name) {
    const clean = String(name).replace(/[^\w\- ]/g, '').trim().slice(0, 60);
    if (!clean || clean === this.model.name) return;
    this.commit('Rename model', (m) => { m.name = clean; }, { geometry: false });
  }

  /** options: template options such as { sheets: 4 }; omitted ones take their defaults. */
  loadTemplate(key, options) {
    const t = TEMPLATES[key];
    if (!t) return;
    this.commit(`Load ${t.label}`, () => { this.model = makeModel(key, options); });
    this.selectedId = null;
    this.setTreeNode('geom');
    const chosen = (t.options || []).map((o) => `${o.label.toLowerCase()}: ${this.model.templateOptions[o.key]}`).join(', ');
    this.log(`Loaded template “${t.label}”${chosen ? ` with ${chosen}` : ''} (${this.parts.length} domains). ${t.description}`);
    this.emit('fit');
  }

  /** Replace the model with one read from a file. Returns false if the file is not a model. */
  openModel(obj, label = 'Open file') {
    const m = normalizeModel(obj);
    if (!m) return false;
    this.commit(label, () => { this.model = m; });
    this.selectedId = null;
    this.setTreeNode('geom');
    this.emit('fit');
    return true;
  }

  setMeshSettings(patch) {
    this.commit('Change mesh size', (m) => Object.assign(m.mesh, patch), { geometry: false });
  }

  setMesh(mesh) {
    this.mesh = mesh;
    this.emit('mesh');
  }
}
