// NanoStudio entry point: creates the store, the Graphics window and the UI, and wires the actions.
import { $, h, download, fmtInt, fmtNum, timeStamp, round } from './util.js';
import { Store } from './store.js';
import { Viewport } from './viewport.js';
import { SIZE_PRESETS, meshSettings } from './mesher.js';
import { MeshClient } from './meshClient.js';
import { PyClient } from './pyClient.js';
import { PythonPanel, EXAMPLES } from './ui/pythonPanel.js';
import { Sketcher } from './ui/sketcher.js';
import { MATERIALS, MATERIAL_MAP, CATEGORY_LABEL, customMaterials } from './materials.js';
import { toDbJson } from './materialDb.js';
import { TEMPLATES } from './templates.js';
import { PART_TYPES } from './geometry.js';
import { ICONS, matIcon } from './ui/icons.js';
import { Ribbon, renderToolbar } from './ui/ribbon.js';
import { Tree } from './ui/tree.js';
import { Settings } from './ui/settings.js';
import { Overlays } from './ui/overlays.js';
import { showMenu, closeMenu } from './ui/menu.js';
import { SolverClient, solveRequest, semiconductorSize, planeNames } from './study.js';
import { PHYSICS_TYPES } from './physics.js';
import { defaultCut } from './cutmesh.js';
import { ResultsPanel } from './ui/resultsPanel.js';

const store = new Store();
let viewport = null;
let overlays = null;
let ribbon = null;
let tree = null;

// ---------------------------------------------------------------- actions

function assignToSelection(matId) {
  const m = MATERIAL_MAP[matId];
  if (store.selectedId) store.assignMaterial(store.selectedId, matId);
  else {
    store.log(`Select a solid in the Graphics window first, then click ${m.formula} to assign it. Showing its properties instead.`, 'warn');
    store.setTreeNode('mat:' + matId);
  }
}

const meshClient = new MeshClient();
const sketcher = new Sketcher(store);
const pyClient = new PyClient();
let pythonPanel = null;

/** Show the Messages or Python tab of the bottom panel. */
function showBottom(tab) {
  for (const b of document.querySelectorAll('.ptab')) b.classList.toggle('active', b.dataset.tab === tab);
  $('#messages').hidden = tab !== 'messages';
  $('#python').hidden = tab !== 'python';
  $('#results').hidden = tab !== 'results';
  if (tab !== 'results') resultsPanel?.toggleMax(false);
  $('#messages-tools').hidden = tab !== 'messages';
  const center = $('#center');
  const cur = parseFloat(getComputedStyle(center).getPropertyValue('--h-messages')) || 132;
  const want = tab === 'results' ? Math.round(center.clientHeight * 0.62) : 340;
  if ((tab === 'python' || tab === 'results') && cur < want) {
    if (!center.dataset.prevHeight) center.dataset.prevHeight = cur;
    center.style.setProperty('--h-messages', `${want}px`);
  } else if (tab === 'messages' && center.dataset.prevHeight) {
    center.style.setProperty('--h-messages', center.dataset.prevHeight + 'px');
    delete center.dataset.prevHeight;
  }
  if (tab === 'python') pythonPanel.editor.focus();
  if (tab === 'results') resultsPanel?.draw();
}

// ---------------------------------------------------------------- physics: Schrödinger–Poisson

const solver = new SolverClient();
let resultsPanel = null;
let running = null;     // id of the physics interface being computed

let cutKey = null;

/** The physics interface the Physics tab acts on, or null (with a hint) when there is none. */
function activePhysics(quiet = false) {
  const ph = store.activePhysics;
  if (!ph && !quiet) {
    store.log('This model has no physics yet. Add one from the Physics tab (Add Physics), or right-click Physics in the Model Builder.', 'warn');
    store.setTreeNode('physics');
  }
  return ph;
}

/** The conforming triangle mesh of the cut, built with Mesh 1's settings (cached). */
async function cutMesh(model, ph) {
  const st = ph.settings;
  const s = meshSettings(store.model);
  const plane = st.plane || 'yz';
  const pn = planeNames(plane);
  const x0 = st.cut === 'auto' ? defaultCut(model.parts, plane) : st.cut;
  const cat = (p) => MATERIAL_MAP[p.material]?.category;
  const semiParts = model.parts.filter((p) => cat(p) === 'semiconductor').map((p) => p.id);
  const condParts = model.parts.filter((p) => cat(p) === 'conductor').map((p) => p.id);
  // isotropic bands in the cut (electrons, effective mass, one Γ valley): a round cut may then
  // be meshed as thin radial wedges, one angular momentum per block
  const radial = plane === 'yz' && st.carriers === 'electron' && st.electronModel === 'effective_mass'
    && model.parts.filter((p) => cat(p) === 'semiconductor').every((p) => GAMMA_VALLEY.has(p.material));
  const opts = { h: s.h, cf: s.cf, growth: s.growth, relax: s.relax, hq: semiconductorSize(st), semiParts, condParts,
    symmetry: st.symmetry, radial, plane };
  const key = JSON.stringify([model.parts, x0, opts]);
  if (store.cutMesh && key === cutKey) return store.cutMesh;
  store.log(`Meshing the ${pn.title} at ${pn.normal} = ${round(x0, 3)} nm (Mesh 1 settings, ${opts.hq} nm in the semiconductors)…`, 'info', 'cutmesh');
  const t0 = performance.now();
  const mesh = await meshClient.cut(model, x0, opts);
  cutKey = key;
  store.setCutMesh(mesh);
  store.log(`${plane === 'xz' ? 'Source-to-drain' : 'Cross-section'} mesh: ${fmtInt(mesh.nv)} vertices, ${fmtInt(mesh.nt)} triangles, worst quality ${mesh.qmin.toFixed(2)}`
    + `${meshSymmetryNote(mesh.symmetry, pn.axes)} (${((performance.now() - t0) / 1000).toFixed(1)} s).`, 'ok', 'cutmesh');
  return mesh;
}

async function previewCut() {
  const ph = activePhysics();
  if (!ph) return;
  try {
    await cutMesh(store.exportModel(), ph);
    showBottom('results');
  } catch (err) {
    store.log(`Could not mesh the cross-section: ${err.message}`, 'error');
  }
}

async function compute() {
  if (solver.busy) return;
  const ph = activePhysics();
  if (!ph) return;
  const model = store.exportModel();
  if (!model.parts.some((p) => MATERIAL_MAP[p.material]?.category === 'semiconductor')) {
    store.log('The model has no semiconductor, so there is nothing for the Schrödinger–Poisson solver to do.', 'error');
    return;
  }
  showBottom('results');
  let mesh;
  try {
    mesh = await cutMesh(model, ph);
  } catch (err) {
    store.log(`Could not mesh the cross-section: ${err.message}`, 'error');
    return;
  }
  const req = solveRequest(model, ph, mesh);
  const edited = Object.keys(req.settings.kp_tables || {});
  store.log(`${ph.name}: sending the model and its cross-section mesh to the solver`
    + (edited.length ? ` (edited k·p Hamiltonian for ${edited.join(', ')})` : '') + '…');
  resultsPanel?.setBusy(true);
  running = ph.id;
  const off = solver.on((e) => {
    if (e.type === 'log') for (const line of e.lines) store.log(`  ${line.trim()}`);
    else if (e.type === 'done') {
      off();
      running = null;
      resultsPanel?.setBusy(false);
      store.setResults({ result: e.result, model, job: e.id, base: e.base, physicsId: ph.id, name: ph.name });
      const last = e.result.points[e.result.points.length - 1];
      const sym = symmetrySummary(e.result.device.symmetry, e.result.device.axes);
      if (sym) store.log(sym, 'info');
      store.log(`${ph.name} finished in ${e.seconds.toFixed(1)} s`
        + (last.converged ? '.' : ' but did NOT converge; see Messages.'), last.converged ? 'ok' : 'warn');
    } else if (e.type === 'error' || e.type === 'cancelled') {
      off();
      running = null;
      resultsPanel?.setBusy(false);
      store.log(e.type === 'cancelled' ? `${ph.name} stopped.` : `${ph.name} failed: ${e.error}`,
        e.type === 'cancelled' ? 'warn' : 'error');
    }
  });
  try {
    await solver.solve(req);
  } catch (err) {
    off();
    running = null;
    resultsPanel?.setBusy(false);
    store.log(err.message, 'error');
  }
}

// semiconductors whose effective-mass conduction band is one isotropic Γ valley (as in the
// solver's nanosolve/kp/params.py); silicon and germanium have anisotropic valleys
const GAMMA_VALLEY = new Set(['GaAs', 'InGaAs', 'InAs', 'InP']);

/** What the mesher did to make the cut mesh smaller (screening, mirrors, rotation). */
function meshSymmetryNote(sy, axes = ['y', 'z']) {
  if (!sy) return '';
  const out = [];
  if (sy.screened?.length) out.push(`${sy.screened.join(', ')} left out (shut off by the gate metal)`);
  if (sy.rot) {
    out.push(sy.round
      ? `round: meshed as ${sy.rot} sectors from one wedge of ${(180 / sy.rot).toFixed(sy.rot > 36 ? 1 : 0)}°, reflected and turned`
      : `symmetric under ${sy.rot}-fold rotation and mirrors: one wedge of ${(180 / sy.rot).toFixed(0)}° was meshed, reflected and turned`);
  } else if (sy.y || sy.z) {
    const mirrors = [sy.y && axes[0], sy.z && axes[1]].filter(Boolean);
    out.push(`mirror symmetric in ${mirrors.join(' and ')}, so ${sy.factor === 4 ? 'a quarter' : 'half'} was meshed and reflected`);
  }
  return out.length ? `; ${out.join('; ')}` : '';
}

const opName = (o, axes = ['y', 'z']) => ({ My: `mirror ${axes[0]}${axes[0] === 'x' ? ' (source ↔ drain)' : ''}`, Mz: `mirror ${axes[1]}`, C2: 'rotation by 180°' }[o]
  || (/^C\d+$/.test(o) ? `${o.slice(1)}-fold rotation` : o));

/** One line on the symmetry the solver used: operations, and how much smaller the equations got. */
function symmetrySummary(sym, axes) {
  if (!sym || !sym.ops?.length) return '';
  const [n, nr] = sym.poisson;
  const parts = [`Symmetry used: ${sym.ops.map((o) => opName(o, axes)).join(', ')}. Poisson ${fmtInt(n)} → ${fmtInt(nr)} unknowns`];
  for (const [c, list] of Object.entries(sym.blocks || {})) {
    const vs = (list || []).filter(Boolean);
    if (!vs.length) continue;
    const many = Math.max(...vs.map((v) => v.blocks.length)) > 6;
    const each = vs.map((v) => {
      const sizes = v.blocks.map(([, m]) => m);
      const txt = many ? `${v.blocks.length} blocks of at most ${fmtInt(Math.max(...sizes))}` : `blocks of ${sizes.map(fmtInt).join(' + ')}`;
      return `${fmtInt(v.full)} → ${txt}`;
    });
    const same = each.every((e) => e === each[0]);
    parts.push(`${c}s: ${same ? `each valley ${each[0]}` : vs.map((v, i) => `${v.valley} ${each[i]}`).join(', ')}`);
  }
  return parts.join('; ') + '.';
}

/** Download the Hamiltonian and overlap matrices of the shown results (bias point `point`, -1: last). */
async function exportMatrices(point = resultsPanel?.point ?? -1) {
  const r = store.results;
  if (!r?.job) {
    store.log('Compute first: the matrices are exported from a finished solve.', 'warn');
    return;
  }
  if (r.base !== solver.base) {
    store.log('These results came from another solver connection; compute them again to export the matrices.', 'warn');
    return;
  }
  if (!solver.has('export_npz')) {
    store.log('This solver cannot export matrices yet: update it (./remote.sh deploy, then ./remote.sh stop and start).', 'warn');
    return;
  }
  const pts = r.result.points;
  const k = point < 0 ? pts.length - 1 : point;
  const Vg = pts[k].gate_voltage;
  store.log(`Exporting the Hamiltonian and overlap matrices at V_g = ${Vg} V…`, 'info', 'npz');
  try {
    const blob = await solver.exportNpz(r.job, k);
    const name = `${r.model.name || 'device'}_${(r.name || 'physics').replace(/[^\p{L}\p{N}]+/gu, '_')}_Vg${Vg}.npz`;
    download(name, blob);
    store.log(`Saved ${name} (${(blob.size / 1e6).toFixed(1)} MB): H(kₓ) = H0 + kₓ H1 + kₓ² H2 and the overlap S for every carrier and valley, `
      + 'as CSR arrays; its README entry shows how to load them with NumPy / SciPy.', 'ok', 'npz');
  } catch (err) {
    store.log(`Could not export the matrices: ${err.message}`, 'error', 'npz');
  }
}

function addPhysicsItems() {
  return Object.entries(PHYSICS_TYPES).map(([type, def]) => ({
    label: def.label, icon: ICONS[def.icon], hint: def.tag, run: () => store.addPhysics(type),
  }));
}

/** Right-click menu of the Physics branch (id: null) or of one interface. */
function physicsMenu(at, id) {
  const ph = id ? store.physicsById(id) : null;
  if (!ph) {
    showMenu(at, [{ header: 'Add Physics' }, ...addPhysicsItems()]);
    return;
  }
  showMenu(at, [
    { header: ph.name },
    { label: 'Compute', icon: ICONS.compute, disabled: solver.busy, run: () => { store.setTreeNode('phys:' + ph.id); compute(); } },
    { label: 'Mesh Cut', icon: ICONS.mesh, run: () => { store.setTreeNode('phys:' + ph.id); previewCut(); } },
    { label: 'k·p Hamiltonian', icon: ICONS.matrix, run: () => store.setTreeNode(`phys:${ph.id}:kp`) },
    '-',
    { label: 'Delete', icon: ICONS.trash, run: () => store.removePhysics(ph.id) },
  ]);
}

let meshing = false;

async function buildMesh() {
  if (meshing) return;
  meshing = true;
  const before = JSON.stringify(store.model.parts);
  overlays.setBusy('Building mesh…', () => meshClient.cancel());
  try {
    const mesh = await meshClient.build(store.model, (f, label) => overlays.setBusyProgress(f, label));
    if (JSON.stringify(store.model.parts) !== before) {
      store.log('The geometry changed while meshing. Build the mesh again to include the changes.', 'warn');
      return;
    }
    store.setMesh(mesh);
    const st = mesh.stats;
    const where = st.workers ? `on ${st.workers} background worker${st.workers > 1 ? 's' : ''}` : 'on the page';
    store.log(
      `Mesh built: ${fmtInt(st.tets)} tetrahedra and ${fmtInt(st.vertices)} vertices in ${st.domains} domains `
      + `(max. element size ${fmtNum(mesh.h)} nm, min. quality ${st.qmin.toFixed(2)}). `
      + `Built in ${st.time.toFixed(0)} ms ${where}`
      + (st.reused ? `; ${st.reused} unchanged domain${st.reused > 1 ? 's' : ''} reused` : '') + '.', 'ok');
    store.setTreeNode('mesh');
  } catch (err) {
    store.log(err.message, err.cancelled ? 'warn' : 'error');
  } finally {
    meshing = false;
    overlays.setBusy(null);
  }
}

function clearMesh() {
  if (!store.mesh) return;
  store.setMesh(null);
  store.log('Mesh cleared.');
}

function saveFile() {
  const blob = new Blob([JSON.stringify(store.exportModel(), null, 2)], { type: 'application/json' });
  download(`${store.model.name}.nano.json`, blob);
  store.log(`Saved model as ${store.model.name}.nano.json.`, 'ok');
}

function openFile() {
  const input = $('#file-input');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    if (/\.py$/i.test(file.name)) {
      showBottom('python');
      pythonPanel.openText(file.name, await file.text());
      return;
    }
    try {
      const ok = store.openModel(JSON.parse(await file.text()));
      if (ok) store.log(`Opened ${file.name} (${store.parts.length} domains).`, 'ok');
      else store.log(`${file.name} is not a NanoStudio model file.`, 'error');
    } catch {
      store.log(`${file.name} could not be read as JSON.`, 'error');
    }
  };
  input.click();
}

function screenshot() {
  download(`${store.model.name}.png`, viewport.screenshot());
  store.log('Saved a screenshot of the Graphics window.', 'ok');
}

function toggleClip() {
  const c = store.view.clip;
  if (c.enabled) store.setView({ clip: { ...c, enabled: false } });
  else store.setView({ clip: { ...c, enabled: true } });
}

function toggleFocus(id = store.selectedId) {
  if (store.view.isolate) {
    store.setView({ isolate: null });
    store.log('Focus off: the whole device is shown again.');
    return;
  }
  const p = store.part(id);
  if (!p) {
    store.log('Select an object first, then press Focus to work on it alone.', 'warn');
    return;
  }
  if (store.selectedId !== id) store.setTreeNode('part:' + id);
  store.setView({ isolate: id });
  store.log(`Focus on “${p.name}”: the other objects are hidden while you work on it. Keep Attached still adjusts them. Press Esc or Exit Focus to see the whole device.`);
}

function contextMenu(at, id) {
  const p = store.part(id);
  if (!p) return;
  showMenu(at, [
    { header: p.name },
    store.view.isolate === id
      ? { label: 'Exit Focus', icon: ICONS.focus, hint: 'Esc', run: () => toggleFocus() }
      : { label: 'Focus on this object', icon: ICONS.focus, hint: 'I', run: () => { if (store.view.isolate) store.setView({ isolate: null }); toggleFocus(id); } },
    { label: 'Zoom to', icon: ICONS.target, run: () => viewport.focusPart(id) },
    p.type === 'profile' ? { label: 'Edit cross-section…', icon: ICONS.profile, run: () => sketcher.open(id) } : null,
    { label: 'Rename', icon: ICONS.model, run: () => tree.startRename('part:' + id) },
    { label: 'Duplicate', icon: ICONS.duplicate, hint: 'Ctrl D', run: () => store.duplicatePart(id) },
    { label: p.visible ? 'Hide' : 'Show', icon: p.visible ? ICONS.eyeOff : ICONS.eye, run: () => store.setVisible(id, !p.visible) },
    '-',
    { header: 'Material' },
    ...['Si', 'SiO2', 'HfO2', 'Si3N4', 'TiN', 'W'].map((mid) => ({
      label: `${MATERIAL_MAP[mid].formula} — ${MATERIAL_MAP[mid].name}`, icon: matIcon(MATERIAL_MAP[mid].color),
      hint: p.material === mid ? '✓' : '', run: () => store.assignMaterial(id, mid),
    })),
    { label: 'More materials…', icon: ICONS.materials, run: () => { store.selectedId = id; store.setTreeNode('materials'); } },
    '-',
    { label: 'Delete', icon: ICONS.trash, hint: 'Del', run: () => store.deletePart(id) },
  ]);
}

const TEMPLATE_ICON = { planar: 'tplPlanar', finfet: 'tplFinfet', gaa: 'tplGaa', sheet: 'tplSheet', dg: 'tplDg', hex: 'tplHex' };
const hasSel = () => !!store.selectedId;
const toggle = (key) => () => store.setView({ [key]: !store.view[key] });

const defs = {
  // model
  new: {
    label: 'New', icon: 'newDoc', title: 'Start a new model from a template',
    menu: () => [{ header: 'New model from template' }, ...Object.entries(TEMPLATES).map(([key, t]) => ({
      label: t.label, icon: ICONS[TEMPLATE_ICON[key]], run: () => store.loadTemplate(key),
    }))],
  },
  open: { label: 'Open', icon: 'open', title: 'Open a model file', run: openFile },
  save: { label: 'Save', icon: 'save', title: 'Save the model to a file (Ctrl/⌘ S)', run: saveFile },
  undo: { label: 'Undo', icon: 'undo', title: 'Undo (Ctrl/⌘ Z)', run: () => store.undo(), enabled: () => store.undoStack.length > 0 },
  redo: { label: 'Redo', icon: 'redo', title: 'Redo (Ctrl/⌘ Shift Z)', run: () => store.redo(), enabled: () => store.redoStack.length > 0 },

  // geometry
  tplPlanar: { label: 'Planar MOSFET', icon: 'tplPlanar', title: TEMPLATES.planar.description, run: () => store.loadTemplate('planar') },
  tplFinfet: { label: 'FinFET', icon: 'tplFinfet', title: TEMPLATES.finfet.description, run: () => store.loadTemplate('finfet') },
  tplGaa: { label: 'Nanowire GAA', icon: 'tplGaa', title: TEMPLATES.gaa.description, run: () => store.loadTemplate('gaa') },
  tplDg: { label: 'Double gate', icon: 'tplDg', title: TEMPLATES.dg.description, run: () => store.loadTemplate('dg') },
  tplHex: { label: 'Hexagonal wire', icon: 'tplHex', title: TEMPLATES.hex.description, run: () => store.loadTemplate('hex') },
  tplSheet: {
    label: 'Nanosheet GAA', icon: 'tplSheet', title: TEMPLATES.sheet.description,
    menu: () => {
      const cur = store.model.template === 'sheet' ? store.model.templateOptions : {};
      const items = [];
      for (const o of TEMPLATES.sheet.options) {
        items.push({ header: o.label });
        for (let n = o.min; n <= o.max; n++) {
          items.push({
            label: o.key === 'sheets' ? `${n} sheet${n > 1 ? 's' : ''}` : n === 0 ? 'Sharp corners' : `${n} nm`,
            icon: ICONS.tplSheet,
            hint: n === cur[o.key] ? '✓' : n === o.default ? 'default' : '',
            run: () => store.loadTemplate('sheet', { ...cur, [o.key]: n }),
          });
        }
      }
      return items;
    },
  },
  ...Object.fromEntries(Object.entries(PART_TYPES).map(([type, def]) => [
    'add:' + type, {
      label: def.label, icon: type, title: `Add a ${def.label.toLowerCase()} — ${def.hint}`,
      run: () => { const p = store.addPart(type); if (type === 'profile') sketcher.open(p.id); },
    },
  ])),
  duplicate: { label: 'Duplicate', icon: 'duplicate', title: 'Duplicate the selected object (Ctrl/⌘ D)', run: () => store.duplicatePart(store.selectedId), enabled: hasSel },
  delete: { label: 'Delete', icon: 'trash', title: 'Delete the selected object (Del)', run: () => store.deletePart(store.selectedId), enabled: hasSel },
  move: {
    label: 'Move', icon: 'move', title: 'Drag the selected object along x, y, z (0.5 nm steps)',
    run: () => {
      const on = !store.view.moveTool;
      store.setView({ moveTool: on });
      if (on && !store.selectedId) store.log('Move tool is on: click a solid, then drag the arrows.', 'info');
    },
    active: () => store.view.moveTool,
  },
  focus: {
    label: 'Focus', icon: 'focus', title: 'Show only the selected object, to work on it alone (I)',
    run: () => toggleFocus(), active: () => !!store.view.isolate, enabled: () => !!store.view.isolate || hasSel(),
  },
  attach: {
    label: 'Keep Attached', icon: 'attach',
    title: 'When a solid is resized, move and stretch its neighbours so no gaps open',
    run: () => {
      const on = !store.view.attach;
      store.setView({ attach: on });
      store.log(on
        ? 'Keep Attached is on: resizing a solid moves and stretches its neighbours with it.'
        : 'Keep Attached is off: resizing changes only the selected solid.');
    },
    active: () => store.view.attach,
  },
  // physics
  addPhysics: {
    label: 'Add Physics', icon: 'addPhysics', title: 'Add a physics interface to the model',
    menu: () => [{ header: 'Add Physics' }, ...addPhysicsItems()],
  },
  compute: {
    label: 'Compute', icon: 'compute', title: 'Solve the selected physics interface on the solver',
    run: compute, enabled: () => !solver.busy && store.physics.length > 0,
  },
  stopSolve: { label: 'Stop', icon: 'stop', title: 'Stop the running computation', run: () => solver.cancel(), enabled: () => solver.busy },
  previewCut: {
    label: 'Mesh Cut', icon: 'mesh', title: 'Build and show the triangle mesh of the cross-section the solver uses',
    run: previewCut, enabled: () => store.physics.length > 0,
  },
  physicsSettings: {
    label: 'Solver Settings', icon: 'physics', title: 'Bias, band models and mesh of the selected physics interface',
    run: () => { const ph = activePhysics(); if (ph) store.setTreeNode('phys:' + ph.id); }, enabled: () => store.physics.length > 0,
  },
  kpEditor: {
    label: 'k·p Hamiltonian', icon: 'matrix', title: 'Show and edit the k·p Hamiltonian (coefficients of kx, ky, kz)',
    run: () => { const ph = activePhysics(); if (ph) store.setTreeNode(`phys:${ph.id}:kp`); }, enabled: () => store.physics.length > 0,
  },
  showResults: { label: 'Results', icon: 'results', title: 'Show the results', run: () => { store.setTreeNode('results'); showBottom('results'); } },
  exportNpz: {
    label: 'Export H, S', icon: 'npz', title: 'Save the sparse Hamiltonian and overlap matrices of the shown results (.npz)',
    run: () => exportMatrices(), enabled: () => !!store.results?.job,
  },
  solverStatus: { label: 'Solver', icon: 'server', title: 'Check the connection to the local solver (uv run serve.py)', run: () => solver.connect(), active: () => !!solver.status },
  pyRun: { label: 'Run', icon: 'run', title: 'Run the workflow script (Ctrl/⌘ Enter in the editor)', run: () => { showBottom('python'); pythonPanel.run(); } },
  pyStop: { label: 'Stop', icon: 'stop', title: 'Stop the running script', run: () => pythonPanel.stop() },
  pyNew: { label: 'New Script', icon: 'newDoc', title: 'Start a new workflow script', run: () => { showBottom('python'); pythonPanel.newScript(); } },
  pyOpen: { label: 'Open Script', icon: 'open', title: 'Open a .py workflow', run: openFile },
  pySave: { label: 'Save Script', icon: 'save', title: 'Save the workflow as a .py file', run: () => pythonPanel.save() },
  pyExport: {
    label: 'Model → Script', icon: 'export', title: 'Write the current model as a Python workflow script',
    run: () => { showBottom('python'); pythonPanel.exportModel(); },
  },
  pyExamples: {
    label: 'Examples', icon: 'book', title: 'Load an example workflow',
    menu: () => [{ header: 'Example workflows' }, ...EXAMPLES.map((x) => ({
      label: x.label, hint: x.hint, icon: ICONS.python, run: () => { showBottom('python'); pythonPanel.loadExample(x.file); },
    }))],
  },
  pyPanel: { label: 'Python Panel', icon: 'python', title: 'Show the Python editor', run: () => showBottom('python') },
  pyHelp: { label: 'API Reference', icon: 'book', title: 'Python API quick reference', run: () => { store.setTreeNode('script'); showBottom('python'); } },
  showGeometry: { label: 'Geometry', icon: 'geometry', title: 'Plot the geometry', run: () => store.setTreeNode('geom'), active: () => store.view.mode === 'geometry' },

  // materials
  materialsMenu: {
    label: 'Materials', icon: 'materials', title: 'Assign a material to the selected object',
    menu: () => Object.entries(CATEGORY_LABEL).flatMap(([cat, label]) => [
      { header: label },
      ...MATERIALS.filter((m) => m.category === cat).map((m) => ({
        label: `${m.formula} — ${m.name}`, icon: matIcon(m.color), run: () => assignToSelection(m.id),
      })),
    ]),
  },
  loadDb: {
    label: 'Load Database', icon: 'database', title: 'Add materials from a JSON or CSV database file',
    run: () => loadMaterialDb(),
  },
  exportDb: {
    label: 'Export Library', icon: 'export', title: 'Save the loaded materials as a JSON database',
    run: () => exportMaterialDb(), enabled: () => customMaterials().length > 0,
  },
  library: { label: 'Library', icon: 'materials', title: 'Browse the material library', run: () => store.setTreeNode('materials') },

  // mesh
  buildMesh: { label: 'Build Mesh', icon: 'buildMesh', title: 'Mesh all domains with tetrahedra', run: buildMesh },
  clearMesh: { label: 'Clear Mesh', icon: 'clearMesh', title: 'Remove the mesh', run: clearMesh, enabled: () => !!store.mesh },
  showMesh: { label: 'Mesh Plot', icon: 'mesh', title: 'Plot the mesh', run: () => store.setTreeNode('mesh'), active: () => store.view.mode === 'mesh' },
  meshQuality: {
    label: 'Quality', icon: 'quality', title: 'Color elements by quality',
    run: () => store.setView({ meshColor: store.view.meshColor === 'quality' ? 'domain' : 'quality' }),
    active: () => store.view.meshColor === 'quality', enabled: () => !!store.mesh,
  },
  meshSize: {
    type: 'select', label: 'Element size', title: 'Predefined element size',
    options: SIZE_PRESETS.map((p) => ({ value: p.key, label: p.label })),
    value: () => store.model.mesh.preset,
    onChange: (preset) => store.setMeshSettings({ preset, custom: false }),
  },

  // view
  zoomExtents: { label: 'Zoom Extents', icon: 'zoomExtents', title: 'Fit the device in the window (F)', run: () => viewport.zoomExtents() },
  viewIso: { label: 'Isometric', icon: 'viewIso', title: 'Default 3-D view', run: () => viewport.setViewDir('iso') },
  viewFront: { label: 'Front (xz)', icon: 'viewFront', title: 'Look along y: channel cross-section', run: () => viewport.setViewDir('front') },
  viewTop: { label: 'Top (xy)', icon: 'viewTop', title: 'Look down along z: layout view', run: () => viewport.setViewDir('top') },
  viewSide: { label: 'Side (yz)', icon: 'viewSide', title: 'Look along x: through the gate', run: () => viewport.setViewDir('side') },
  perspective: { label: 'Perspective', icon: 'perspective', title: 'Perspective / orthographic projection', run: toggle('perspective'), active: () => store.view.perspective },
  edges: { label: 'Edges', icon: 'edges', title: 'Show object edges', run: toggle('edges'), active: () => store.view.edges },
  wireframe: { label: 'Wireframe', icon: 'wireframe', title: 'Wireframe rendering (W)', run: toggle('wireframe'), active: () => store.view.wireframe },
  transparency: { label: 'Transparency', icon: 'transparency', title: 'See through the solids (T)', run: toggle('transparent'), active: () => store.view.transparent },
  grid: { label: 'Grid', icon: 'grid', title: 'Show the base grid', run: toggle('grid'), active: () => store.view.grid },
  clip: { label: 'Clip', icon: 'clip', title: 'Cut the device open with a clip plane (C)', run: toggleClip, active: () => store.view.clip.enabled },
  screenshot: { label: 'Image', icon: 'camera', title: 'Save a PNG image of the Graphics window', run: screenshot },
  colorBy: {
    type: 'select', label: 'Color by', title: 'How domains are colored',
    options: [{ value: 'material', label: 'Material' }, { value: 'doping', label: 'Doping' }, { value: 'domain', label: 'Domain' }],
    value: () => store.view.colorBy,
    onChange: (colorBy) => store.setView({ colorBy }),
  },
};

/** Ribbon button for a material (created on demand, so loaded materials get one too). */
function matDef(m) {
  const key = 'mat:' + m.id;
  defs[key] = {
    label: m.formula, icon: () => matIcon(MATERIAL_MAP[m.id]?.color || m.color),
    title: `${m.name}${m.custom ? ` (from ${m.source})` : ''} — ${m.about || CATEGORY_LABEL[m.category]}`,
    run: () => assignToSelection(m.id), active: () => store.selected?.material === m.id,
  };
  return key;
}
const byCat = (cat) => MATERIALS.filter((m) => m.category === cat).map(matDef);

function loadMaterialDb() {
  const input = $('#material-db-input');
  input.value = '';
  input.onchange = async () => {
    for (const file of input.files) store.loadMaterialDb(await file.text(), file.name);
    store.setTreeNode('materials');
  };
  input.click();
}

function exportMaterialDb() {
  const list = customMaterials();
  download('materials.json', new Blob([toDbJson(list)], { type: 'application/json' }));
  store.log(`Saved ${list.length} loaded material${list.length > 1 ? 's' : ''} as materials.json.`, 'ok');
}

const tabs = [
  {
    id: 'home', label: 'Home', groups: [
      { label: 'Model', items: ['new', ['open', 'save']] },
      { label: 'Geometry', items: ['add:block', 'add:cylinder', 'add:tube', 'add:wrap', 'add:frame', 'add:profile'] },
      { label: 'Edit', items: [['duplicate', 'delete', 'move'], ['focus', 'attach'], ['undo', 'redo']] },
      { label: 'Materials', items: ['materialsMenu'] },
      { label: 'Mesh', items: ['buildMesh', ['meshSize', 'clearMesh']] },
      { label: 'View', items: ['zoomExtents', ['transparency', 'clip'], ['colorBy']] },
    ],
  },
  {
    id: 'geometry', label: 'Geometry', groups: [
      { label: 'Device Templates', items: ['tplPlanar', 'tplFinfet', 'tplDg', 'tplGaa', 'tplHex', 'tplSheet'] },
      { label: 'Primitives', items: ['add:block', 'add:cylinder', 'add:tube', 'add:wrap', 'add:frame', 'add:profile'] },
      { label: 'Operations', items: ['focus', 'move', 'attach', 'duplicate', 'delete'] },
      { label: 'Plot', items: ['showGeometry'] },
    ],
  },
  {
    id: 'materials', label: 'Materials',
    // a getter, so materials loaded from databases appear as soon as the ribbon redraws
    get groups() {
      return [
        { label: 'Library', items: ['loadDb', ['library', 'exportDb']] },
        { label: 'Semiconductors', items: byCat('semiconductor') },
        { label: 'Dielectrics', items: byCat('dielectric') },
        { label: 'Conductors', items: byCat('conductor') },
        { label: 'Other', items: byCat('gas') },
        { label: 'Display', items: [['colorBy']] },
      ].filter((g) => g.items.length);
    },
  },
  {
    id: 'mesh', label: 'Mesh', groups: [
      { label: 'Build', items: ['buildMesh', 'clearMesh'] },
      { label: 'Size', items: [['meshSize']] },
      { label: 'Plot', items: ['showMesh', 'meshQuality', 'clip'] },
    ],
  },
  {
    id: 'python', label: 'Python', groups: [
      { label: 'Run', items: ['pyRun', 'pyStop'] },
      { label: 'Workflow', items: ['pyNew', 'pyOpen', 'pySave'] },
      { label: 'Model', items: ['pyExport'] },
      { label: 'Learn', items: ['pyExamples', 'pyHelp', 'pyPanel'] },
    ],
  },
  {
    id: 'physics', label: 'Physics', groups: [
      { label: 'Physics', items: ['addPhysics'] },
      { label: 'Compute', items: ['compute', 'stopSolve'] },
      { label: 'Setup', items: ['physicsSettings', 'kpEditor', 'previewCut', 'solverStatus'] },
      { label: 'Results', items: ['showResults', 'exportNpz'] },
    ],
  },
  {
    id: 'view', label: 'View', groups: [
      { label: 'Camera', items: ['zoomExtents', ['viewIso', 'viewFront'], ['viewTop', 'viewSide'], 'perspective'] },
      { label: 'Display', items: [['edges', 'wireframe', 'transparency'], ['grid', 'colorBy']] },
      { label: 'Section', items: ['clip'] },
      { label: 'Export', items: ['screenshot'] },
    ],
  },
];

// ---------------------------------------------------------------- UI assembly

const actions = {
  buildMesh, clearMesh, contextMenu, toggleFocus, openFile,
  editProfile: (id) => sketcher.open(id),
  showBottom: (t) => showBottom(t),
  python: () => pythonPanel,
  solver: () => solver,
  compute,
  previewCut,
  exportMatrices,
  physicsMenu,
  runningPhysics: () => running,
  addPhysics: (type) => store.addPhysics(type),
  showResults: () => { store.setTreeNode('results'); showBottom('results'); },
  loadMaterialDb, exportMaterialDb,
  focusPart: (id) => viewport.focusPart(id),
};

$('#logo').innerHTML = ICONS.logo;
overlays = new Overlays($('#viewport'), store, actions);
viewport = new Viewport($('#viewport'), store, overlays);
viewport.onContext = (e, id) => contextMenu({ x: e.clientX, y: e.clientY }, id);
ribbon = new Ribbon($('#ribbon-tabs'), $('#ribbon'), store, defs, tabs);
tree = new Tree($('#tree'), store, actions);
new Settings($('#settings'), $('#settings-sub'), store, actions);

renderToolbar($('#qat'), ['save', 'undo', 'redo'], defs, store, 'qbtn');
renderToolbar($('#gfx-toolbar'),
  ['zoomExtents', 'viewIso', 'viewFront', 'viewTop', 'viewSide', '|', 'perspective', 'edges', 'wireframe', 'transparency', 'grid', '|', 'clip', 'move', 'focus', '|', 'colorBy', '|', 'screenshot'],
  defs, store);

// Model Builder tools
$('#builder-tools').append(
  h('button', { class: 'tbtn', type: 'button', title: 'Expand all', html: ICONS.expand, onclick: () => tree.setAll(false) }),
  h('button', { class: 'tbtn', type: 'button', title: 'Collapse all', html: ICONS.collapse, onclick: () => tree.setAll(true) }),
  h('button', { class: 'tbtn', type: 'button', title: 'Show all objects', html: ICONS.eye, onclick: () => store.showAll() }));

// Follow the workflow: show the matching ribbon tab when a tree branch is selected.
store.on('materials', () => ribbon.render());

store.on('tree', () => {
  const n = store.treeNode;
  if (n === 'mesh' || n.startsWith('mesh-')) ribbon.show('mesh');
  else if (n === 'script') ribbon.show('python');
  else if (n === 'physics' || n.startsWith('phys:') || n === 'results') ribbon.show('physics');
  else if (n === 'materials' || n.startsWith('mat:')) ribbon.show('materials');
});

// ---------------------------------------------------------------- messages, title, status bar

for (const b of document.querySelectorAll('.ptab')) b.addEventListener('click', () => showBottom(b.dataset.tab));
pythonPanel = new PythonPanel($('#python'), {
  store, py: pyClient, openFile,
  materials: () => JSON.stringify(customMaterials().map(({ custom, ...m }) => m)),
  log: (text, level) => store.log(text, level),
  openModel(json, mesh, filename) {
    if (!store.openModel(JSON.parse(json), `Run ${filename}`)) {
      store.log(`${filename} produced a model the app could not read.`, 'error');
      return;
    }
    if (mesh) store.setMesh(mesh);
    store.log(`Ran ${filename}: model “${store.model.name}” with ${store.parts.length} domains`
      + (mesh ? ` and a mesh of ${fmtInt(mesh.stats.tets)} tetrahedra` : '') + '. Undo (Ctrl/⌘ Z) restores the previous model.', 'ok');
    if (mesh) store.setTreeNode('mesh');
  },
});

resultsPanel = new ResultsPanel($('#results'), { store, compute, stop: () => solver.cancel(), exportMatrices });
// a changed model makes the cross-section mesh preview stale
store.on('model', () => { if (store.cutMesh) store.setCutMesh(null); });
solver.on((e) => {
  if (['status', 'started', 'done', 'error', 'cancelled'].includes(e.type)) {
    ribbon.render();
    store.emit('study');
  }
});
solver.connect().then((st) => {
  if (st?.browser) {
    store.log('No solver server found, so Compute will run the solver in this browser (Python in WebAssembly; '
      + 'slower than a server, and the first run downloads about 40 MB). To use a server, see Physics → Solver Server.', 'info');
  } else if (st) store.log(`Connected to the solver on ${st.host || 'this computer'} (nanosolve ${st.version}, ${st.backend || `JAX ${st.jax}`}).`, 'ok');
});

const msgEl = $('#messages');
function addMessage(m) {
  const row = h('div', { class: `msg ${m.level}` }, h('time', null, timeStamp(m.time)), h('span', null, m.text));
  const last = msgEl.lastElementChild;
  if (m.key) row.dataset.key = m.key;
  if (m.key && last && last.dataset.key === m.key) last.replaceWith(row);
  else msgEl.append(row);
  msgEl.scrollTop = msgEl.scrollHeight;
}
store.on('log', addMessage);
$('#messages-tools').append(h('button', {
  class: 'tbtn', type: 'button', title: 'Clear messages', html: ICONS.broom,
  onclick: () => { store.messages.length = 0; msgEl.replaceChildren(); },
}));

const statusEl = $('#statusbar');
let hoverInfo = null;
function renderStatus() {
  const sel = store.selected;
  const m = sel && MATERIAL_MAP[sel.material];
  $('#doc-title').replaceChildren(h('b', null, `${store.model.name}.nano`), ' — NanoStudio');
  statusEl.replaceChildren(
    h('span', null, sel ? `Selected: ${sel.name}${m ? ` (${m.formula})` : ''}` : 'Click a solid to select it'),
    h('span', { class: 'sb-coords' }, hoverInfo
      ? `x ${round(hoverInfo.point.x, 1)}   y ${round(hoverInfo.point.y, 1)}   z ${round(hoverInfo.point.z, 1)} nm` : ''),
    h('div', { class: 'sb-right' },
      h('span', null, `${store.parts.length} domains`),
      h('span', null, store.mesh ? `Mesh: ${fmtInt(store.mesh.stats.tets)} elements` : 'Mesh: not built'),
      h('span', null, store.view.perspective ? 'Perspective' : 'Orthographic'),
      h('span', null, 'Unit: nm')));
}
for (const evt of ['model', 'selection', 'mesh', 'view']) store.on(evt, renderStatus);
store.on('hover', (info) => { hoverInfo = info; renderStatus(); });
renderStatus();

// ---------------------------------------------------------------- splitters

for (const sp of document.querySelectorAll('.splitter')) {
  sp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    const panel = sp.previousElementSibling;
    const start = panel.getBoundingClientRect().width;
    const x0 = e.clientX;
    const move = (ev) => {
      const w = Math.min(+sp.dataset.max, Math.max(+sp.dataset.min, start + ev.clientX - x0));
      $('#workspace').style.setProperty(sp.dataset.var, w + 'px');
    };
    const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
  });
}
{
  const sp = $('#hsplitter');
  sp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    const start = sp.nextElementSibling.getBoundingClientRect().height;
    const y0 = e.clientY;
    const move = (ev) => {
      const hgt = Math.min(640, Math.max(60, start - (ev.clientY - y0)));
      $('#center').style.setProperty('--h-messages', hgt + 'px');
    };
    const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
  });
}

// ---------------------------------------------------------------- keyboard

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName))) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  let handled = true;
  if (mod && k === 'z') (e.shiftKey ? store.redo() : store.undo());
  else if (mod && k === 'y') store.redo();
  else if (mod && k === 's') saveFile();
  else if (mod && k === 'd') { if (store.selectedId) store.duplicatePart(store.selectedId); }
  else if (mod) handled = false;
  else if (k === 'delete' || k === 'backspace') { if (store.selectedId) store.deletePart(store.selectedId); }
  else if (k === 'escape') { closeMenu(); if (store.view.isolate) toggleFocus(); else store.select(null); }
  else if (k === 'i') toggleFocus();
  else if (k === 'f') viewport.zoomExtents();
  else if (k === 't') defs.transparency.run();
  else if (k === 'w') defs.wireframe.run();
  else if (k === 'c') toggleClip();
  else if (k === 'm') defs.move.run();
  else handled = false;
  if (handled) e.preventDefault();
});

// ---------------------------------------------------------------- welcome

const tpl = TEMPLATES[store.model.template];
store.log(`NanoStudio ready. Loaded “${store.model.name}” with ${store.parts.length} domains${tpl ? ` (${tpl.label})` : ''}.`);
store.log('Left-drag rotates, right-drag pans, the wheel zooms. Click a solid to select it and set its material.');
