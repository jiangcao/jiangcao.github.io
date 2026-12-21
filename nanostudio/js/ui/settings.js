// Settings window: shows the properties of the node selected in the Model Builder.
import { h, fmtNum, fmtInt, fmtSci, fmtInput, parseNum, round, clamp } from '../util.js';
import { ICONS, matIcon } from './icons.js';
import { MATERIALS, MATERIAL_MAP, PROPS, CATEGORY_LABEL, isSemiconductor, materialSources } from '../materials.js';
import { PART_TYPES, partBox, partVolume, modelBox, boxDiagonal } from '../geometry.js';
import { sweepLength } from '../section.js';
import { profileBox } from '../profile.js';
import { previewSvg } from './sketcher.js';
import { TEMPLATES } from '../templates.js';
import { SIZE_PRESETS, elementSize, sweepLayers, meshSettings } from '../mesher.js';
import { displayColor, dopingColor, qualityColor } from '../colors.js';
import { CARRIERS, ELECTRON_MODELS, HOLE_MODELS, ORIENTATIONS, sweepVoltages, semiconductorSize, planeNames } from '../study.js';
import { PHYSICS_TYPES } from '../physics.js';
import { kpView } from './kpEditor.js';

const DOPING_LABEL = { n: 'n-type (donors)', p: 'p-type (acceptors)', i: 'Intrinsic' };

export class Settings {
  constructor(el, subEl, store, actions) {
    this.el = el;
    this.subEl = subEl;
    this.store = store;
    this.actions = actions;
    this.closed = new Set();
    this.pending = false;
    const rr = () => this.schedule();
    for (const evt of ['model', 'tree', 'selection', 'mesh', 'materials', 'study', 'results']) store.on(evt, rr);
    store.on('view', (p) => { if ('meshColor' in p || 'colorBy' in p || 'attach' in p || 'isolate' in p) rr(); });
    store.on('livemove', (m) => this.liveMove(m));
    this.render();
  }

  schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.render();
    });
  }

  // ------------------------------------------------------------ building blocks

  head(icon, title, sub) {
    this.subEl.textContent = title;
    return h('div', { class: 'settings-head' },
      h('span', { class: 'sh-icon', html: icon }),
      h('div', { class: 'sh-text' }, h('div', { class: 'sh-title' }, title), h('div', { class: 'sh-sub' }, sub)));
  }

  sec(title, ...content) {
    const s = h('section', { class: 'sec' + (this.closed.has(title) ? ' collapsed' : '') });
    s.append(
      h('button', {
        class: 'sec-head', type: 'button',
        onclick: () => {
          if (this.closed.has(title)) this.closed.delete(title);
          else this.closed.add(title);
          s.classList.toggle('collapsed');
        },
      }, h('span', { class: 'sec-caret' }, '▾'), title),
      h('div', { class: 'sec-body' }, ...content));
    return s;
  }

  field(label, control, unit = '') {
    return h('div', { class: 'field' },
      h('label', { class: 'field-label' }, label),
      h('div', { class: 'field-ctl' }, control),
      h('span', { class: 'field-unit', html: unit }));
  }

  /** Numeric field: accepts expressions, commits on Enter/blur, ↑/↓ nudges by 1 (Shift: 10, Alt: 0.1). */
  num(value, onCommit, fkey, { disabled = false, nudge = true } = {}) {
    const inp = h('input', {
      class: 'inp num', type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
      value: fmtInput(value), 'data-fkey': fkey, disabled,
    });
    inp.addEventListener('change', () => {
      const v = parseNum(inp.value);
      if (!Number.isFinite(v)) {
        inp.classList.add('err');
        this.store.log(`“${inp.value}” is not a number.`, 'error');
        return;
      }
      onCommit(v);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') inp.blur();
      else if (nudge && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const v = parseNum(inp.value);
        if (!Number.isFinite(v)) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
        const nv = round(v + (e.key === 'ArrowUp' ? step : -step), 4);
        inp.value = fmtInput(nv);
        onCommit(nv);
      }
    });
    return inp;
  }

  btn(label, onclick, { icon, cls = '', title, disabled } = {}) {
    return h('button', { class: `btn ${cls}`, type: 'button', onclick, title, disabled },
      icon ? h('span', { class: 'btn-icon', html: ICONS[icon] || icon }) : null, label);
  }

  seg(options, value, onPick) {
    return h('div', { class: 'seg' }, options.map(([k, label]) =>
      h('button', { type: 'button', class: k === value ? 'on' : '', onclick: () => onPick(k) }, label)));
  }

  table(headers, rows, cls = '') {
    return h('table', { class: `props ${cls}` },
      headers ? h('thead', null, h('tr', null, headers.map((t) => h('th', null, t)))) : null,
      h('tbody', null, rows));
  }

  /** One row per template option: a label and a button for each allowed value. */
  templateOptionRows(key) {
    const s = this.store;
    const current = s.model.template === key ? s.model.templateOptions || {} : {};
    return (TEMPLATES[key].options || []).map((o) => {
      const values = [];
      for (let v = o.min; v <= o.max; v++) values.push([v, String(v)]);
      return h('div', { class: 'tplopt' }, h('span', null, o.label),
        this.seg(values, current[o.key], (v) => s.loadTemplate(key, { ...current, [o.key]: v })));
    });
  }

  templateCards() {
    const s = this.store;
    return h('div', { class: 'tplgrid' }, Object.entries(TEMPLATES).map(([key, t]) => [
      h('button', {
        class: 'tplcard' + (s.model.template === key ? ' current' : ''), type: 'button',
        onclick: () => s.loadTemplate(key, s.model.template === key ? s.model.templateOptions : undefined),
      },
      h('span', { class: 'tpl-icon', html: ICONS[{ planar: 'tplPlanar', finfet: 'tplFinfet', gaa: 'tplGaa', sheet: 'tplSheet', dg: 'tplDg', hex: 'tplHex' }[key]] }),
      h('span', { class: 'tpl-text' }, h('b', null, t.label), h('span', null, t.description))),
      this.templateOptionRows(key),
    ]));
  }

  domainTable() {
    const s = this.store;
    return this.table(['#', 'Name', 'Type', 'Material'], s.parts.map((p, i) =>
      h('tr', { class: 'clickable' + (p.visible ? '' : ' dim'), onclick: () => s.setTreeNode('part:' + p.id) },
        h('td', { class: 'n' }, i + 1),
        h('td', null, h('i', { class: 'sw', style: { background: displayColor(p, s.view.colorBy, i) } }), p.name),
        h('td', null, PART_TYPES[p.type].label),
        h('td', null, MATERIAL_MAP[p.material]?.formula || '—'))), 'domtable');
  }

  // ------------------------------------------------------------ render

  render() {
    const s = this.store;
    const node = s.treeNode;
    const fkey = document.activeElement?.dataset?.fkey;
    const hadFocus = fkey && this.el.contains(document.activeElement);
    const scroll = this.el.scrollTop;
    let content;
    if (node.startsWith('part:')) {
      const p = s.part(node.slice(5));
      content = p ? this.partView(p) : this.geomView();
    } else if (node.startsWith('mat:')) content = this.materialView(node.slice(4));
    else if (node === 'model') content = this.modelView();
    else if (node === 'comp') content = this.compView();
    else if (node === 'materials') content = this.libraryView();
    else if (node === 'mesh') content = this.meshView();
    else if (node === 'mesh-size') content = this.meshSizeView();
    else if (node === 'mesh-swept') content = this.sweptView();
    else if (node === 'script') content = this.scriptView();
    else if (node === 'physics') content = this.physicsView();
    else if (node.startsWith('phys:')) {
      const [, id, sub] = node.split(':');
      const ph = s.physicsById(id);
      content = !ph ? this.physicsView() : sub === 'kp' ? kpView(this, ph) : this.interfaceView(ph);
    }
    else if (node === 'results') content = this.resultsView();
    else content = this.geomView();
    this.el.replaceChildren(...content.filter(Boolean));
    this.el.scrollTop = this.lastNode === node ? scroll : 0;
    this.lastNode = node;
    if (hadFocus) {
      const t = this.el.querySelector(`[data-fkey="${fkey}"]`);
      if (t && !t.disabled) {
        t.focus();
        if (t.select && t.type === 'text') t.select();
      }
    }
  }

  liveMove({ id, pos }) {
    if (this.store.treeNode !== 'part:' + id) return;
    ['cx', 'cy', 'cz'].forEach((k, i) => {
      const inp = this.el.querySelector(`[data-fkey="${k}"]`);
      if (inp) inp.value = fmtInput(round(pos[i], 2));
    });
  }

  // ------------------------------------------------------------ object (domain)

  partView(p) {
    const s = this.store;
    const def = PART_TYPES[p.type];
    const idx = s.indexOf(p.id);
    const mat = MATERIAL_MAP[p.material];
    const setParam = (k) => (v) => s.updatePart(p.id, { params: { [k]: v } }, `Edit ${p.name}`);

    const nameInput = h('input', { class: 'inp', type: 'text', value: p.name, 'data-fkey': 'name', spellcheck: 'false' });
    nameInput.addEventListener('change', () => {
      const name = nameInput.value.trim();
      if (name && name !== p.name) s.updatePart(p.id, { name }, 'Rename object');
    });
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });

    const shape = def.fields.map((f) => this.field(f.label, this.num(p.params[f.key], setParam(f.key), f.key), 'nm'));
    if (p.type === 'profile') {
      const b = profileBox(p.params);
      shape.unshift(h('div', { class: 'profile-card' },
        h('span', { class: 'profile-preview', html: previewSvg(p.params, 76) }),
        h('div', null,
          h('div', null, h('b', null, 'Cross-section')),
          h('div', { class: 'note' }, `${fmtNum(round(b.max[0] - b.min[0], 3))} × ${fmtNum(round(b.max[1] - b.min[1], 3))} nm · ${p.params.outer.length} points`
            + (p.params.holes?.length ? ` · ${p.params.holes.length} hole${p.params.holes.length > 1 ? 's' : ''}` : '')),
          this.btn('Edit Cross-Section…', () => this.actions.editProfile(p.id), { icon: 'profile', cls: 'primary' }))));
    }
    if (def.hasAxis && (!def.axisWhen || def.axisWhen(p.params))) {
      shape.push(this.field(def.axisLabel || 'Axis', this.seg([['x', 'x'], ['y', 'y'], ['z', 'z']], p.params.axis,
        (axis) => s.updatePart(p.id, { params: { axis } }, `Rotate ${p.name}`))));
    }

    const matSelect = h('select', { class: 'inp', 'data-fkey': 'material', onchange: (e) => s.assignMaterial(p.id, e.target.value) },
      Object.entries(CATEGORY_LABEL).map(([cat, label]) =>
        h('optgroup', { label }, MATERIALS.filter((m) => m.category === cat).map((m) =>
          h('option', { value: m.id, selected: m.id === p.material }, `${m.formula} — ${m.name}`)))));
    const matSummary = mat ? h('div', { class: 'matline' },
      h('span', { class: 'matline-icon', html: matIcon(mat.color) }),
      h('span', { html: PROPS.filter((pr) => mat.props[pr.key] != null).slice(0, 3)
        .map((pr) => `${pr.sym} = ${fmtNum(mat.props[pr.key])}${pr.unit === '1' ? '' : ' ' + pr.unit}`).join(' &nbsp;·&nbsp; ') }),
      h('button', { class: 'link', type: 'button', onclick: () => s.setTreeNode('mat:' + mat.id) }, 'Details')) : null;

    let dopingSec = null;
    if (isSemiconductor(p.material)) {
      const d = p.doping || { type: 'i', conc: 1e15 };
      const setDoping = (patch) => s.updatePart(p.id, { doping: { ...d, ...patch } }, `Dope ${p.name}`);
      const readout = h('div', { class: 'dop-readout' },
        h('i', { class: 'sw', style: { background: dopingColor(d) } }),
        d.type === 'i' ? 'Intrinsic (undoped)' : `${DOPING_LABEL[d.type]} · ${fmtSci(d.conc)} cm⁻³`);
      const rows = [this.field('Type', this.seg([['n', 'n-type'], ['p', 'p-type'], ['i', 'Intrinsic']], d.type, (type) => setDoping({ type })))];
      if (d.type !== 'i') {
        const slider = h('input', { class: 'range', type: 'range', min: 14, max: 21, step: 0.1, value: Math.log10(d.conc), 'data-fkey': 'dopeslider' });
        slider.addEventListener('input', () => {
          const conc = 10 ** parseFloat(slider.value);
          readout.lastChild.textContent = `${DOPING_LABEL[d.type]} · ${fmtSci(conc)} cm⁻³`;
          readout.firstChild.style.background = dopingColor({ type: d.type, conc });
        });
        slider.addEventListener('change', () => setDoping({ conc: +(10 ** parseFloat(slider.value)).toPrecision(2) }));
        rows.push(
          this.field('Concentration', this.num(d.conc, (v) => {
            if (v > 0) setDoping({ conc: clamp(v, 1e10, 1e22) });
            else s.log('Doping concentration must be positive.', 'error');
          }, 'conc', { nudge: false }), 'cm⁻³'),
          h('div', { class: 'range-row' }, h('span', null, '10¹⁴'), slider, h('span', null, '10²¹')));
      }
      rows.push(readout, h('p', { class: 'note' },
        'Source and drain are doped heavily (≈10²⁰ cm⁻³) to conduct well; the channel is lightly doped or undoped so the gate can switch it.'));
      dopingSec = this.sec('Doping', ...rows);
    }

    const b = partBox(p);
    const rng = (i) => `${fmtNum(round(b.min[i], 2))} … ${fmtNum(round(b.max[i], 2))}`;
    return [
      this.head(ICONS[p.type], p.name, `${def.label} · domain ${idx + 1}`),
      this.sec('Label', this.field('Name', nameInput)),
      this.sec('Size and Shape', ...shape,
        h('label', { class: 'check', title: 'Neighbouring solids move or stretch with this one, so resizing never opens a gap.' },
          h('input', { type: 'checkbox', checked: s.view.attach, onchange: (e) => s.setView({ attach: e.target.checked }) }),
          'Keep neighbours attached'),
        h('p', { class: 'note' }, s.view.attach
          ? 'Resizing carries the rest of the device along: solids beyond a moved face shift, solids across it stretch. No gaps open.'
          : 'Only this object changes. Neighbours stay where they are, so gaps or overlaps can appear.')),
      this.sec('Position',
        this.field('Center x', this.num(p.params.cx, setParam('cx'), 'cx'), 'nm'),
        this.field('Center y', this.num(p.params.cy, setParam('cy'), 'cy'), 'nm'),
        this.field('Center z', this.num(p.params.cz, setParam('cz'), 'cz'), 'nm'),
        h('p', { class: 'note' }, 'Tip: use ↑/↓ in a field to nudge by 1 nm (Shift 10, Alt 0.1), or the Move tool to drag in 3-D.')),
      this.sec('Material', this.field('Material', matSelect), matSummary),
      dopingSec,
      this.sec('Information',
        this.table(null, [
          ['Volume', `${fmtNum(partVolume(p), 5)} nm³`],
          ['Extent x', `${rng(0)} nm`], ['Extent y', `${rng(1)} nm`], ['Extent z', `${rng(2)} nm`],
        ].map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: 'v' }, v))))),
      h('div', { class: 'btn-row pad' },
        s.view.isolate === p.id
          ? this.btn('Exit Focus', () => this.actions.toggleFocus(), { icon: 'focus', cls: 'on' })
          : this.btn('Focus', () => this.actions.toggleFocus(p.id), { icon: 'focus', title: 'Show only this object so you can work on it alone' }),
        this.btn('Zoom to', () => this.actions.focusPart(p.id), { icon: 'target' }),
        this.btn('Duplicate', () => s.duplicatePart(p.id), { icon: 'duplicate' }),
        this.btn(p.visible ? 'Hide' : 'Show', () => s.setVisible(p.id, !p.visible), { icon: p.visible ? 'eyeOff' : 'eye' }),
        this.btn('Delete', () => s.deletePart(p.id), { icon: 'trash', cls: 'danger' })),
    ];
  }

  // ------------------------------------------------------------ geometry / model

  addButtons() {
    return h('div', { class: 'btn-row' }, Object.entries(PART_TYPES).map(([type, def]) =>
      this.btn(def.label, () => this.store.addPart(type), { icon: type, title: def.hint })));
  }

  geomView() {
    const s = this.store;
    const b = modelBox(s.parts);
    const dim = (i) => fmtNum(round(b.max[i] - b.min[i], 2));
    return [
      this.head(ICONS.geometry, 'Geometry 1', `${s.parts.length} domains · length unit nm`),
      this.sec('Units',
        this.field('Length unit', h('select', { class: 'inp', disabled: true }, h('option', null, 'nm'))),
        h('p', { class: 'note' }, `Device size ${dim(0)} × ${dim(1)} × ${dim(2)} nm. x runs from source to drain, y across the width, z is vertical.`)),
      TEMPLATES[s.model.template]?.options ? this.sec('Template Options', ...this.templateOptionRows(s.model.template),
        h('p', { class: 'note' }, `Picking a value rebuilds the device from the ${TEMPLATES[s.model.template].label} template, replacing your edits. Undo brings them back.`)) : null,
      this.sec('Domains', this.domainTable(),
        h('p', { class: 'note' }, 'Click a row, or click a solid in the Graphics window, to edit it.')),
      this.sec('Add Object', this.addButtons(),
        h('p', { class: 'note' }, 'New objects appear above the device and are selected so you can set their size, position and material.')),
      this.sec('Device Templates', this.templateCards()),
    ];
  }

  modelView() {
    const s = this.store;
    const nameInput = h('input', { class: 'inp', type: 'text', value: s.model.name, 'data-fkey': 'modelname', spellcheck: 'false' });
    nameInput.addEventListener('change', () => s.rename(nameInput.value));
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
    const kbd = (t) => h('kbd', null, t);
    return [
      this.head(ICONS.model, `${s.model.name}.nano`, 'Model'),
      this.sec('Model', this.field('Name', nameInput),
        h('p', { class: 'note' }, 'The model is saved automatically in this browser. Use Save to export it as a file.')),
      this.sec('Start from a Template', this.templateCards()),
      this.sec('Quick Guide',
        h('ul', { class: 'guide' },
          h('li', null, kbd('Left-drag'), ' rotate · ', kbd('Right-drag'), ' pan · ', kbd('Wheel'), ' zoom'),
          h('li', null, kbd('Click'), ' a solid to select it, ', kbd('Double-click'), ' to zoom to it'),
          h('li', null, 'Assign a material from the ', h('b', null, 'Materials'), ' tab or the Settings window'),
          h('li', null, 'Add solids from the ', h('b', null, 'Geometry'), ' tab, then edit size and position'),
          h('li', null, 'Press ', h('b', null, 'Build Mesh'), ' to mesh the device; use ', h('b', null, 'Clip'), ' to look inside'),
          h('li', null, kbd('F'), ' fit · ', kbd('T'), ' transparency · ', kbd('Del'), ' delete · ', kbd('Ctrl/⌘ Z'), ' undo'))),
    ];
  }

  compView() {
    const s = this.store;
    const used = new Set(s.parts.map((p) => p.material));
    const vol = s.parts.reduce((a, p) => a + partVolume(p), 0);
    return [
      this.head(ICONS.component, 'Component 1', '3-D component'),
      this.sec('Summary', this.table(null, [
        ['Domains', s.parts.length],
        ['Materials in use', used.size],
        ['Total solid volume', `${fmtNum(vol, 5)} nm³`],
        ['Mesh', s.mesh ? `${fmtInt(s.mesh.stats.tets)} tetrahedra` : 'not built'],
      ].map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: 'v' }, v))))),
      this.sec('Coordinate System',
        h('p', { class: 'note' }, 'x: transport direction, from source to drain. y: device width. z: vertical (growth) direction. All lengths are in nanometres.')),
      this.sec('Domains', this.domainTable()),
    ];
  }

  // ------------------------------------------------------------ materials

  libraryView() {
    const s = this.store;
    const sel = s.selected;
    const banner = h('div', { class: 'callout' }, sel
      ? ['Click a material to assign it to ', h('b', null, sel.name), '.']
      : 'Select a solid in the Graphics window, then click a material to assign it. With nothing selected, a click opens the material’s properties.');
    const sources = materialSources();
    const used = new Set(s.parts.map((p) => p.material));
    const sample = (ext) => h('a', { class: 'link', href: new URL(`../../materials/sample_materials.${ext}`, import.meta.url).href, download: `sample_materials.${ext}` }, `sample .${ext}`);
    return [
      this.head(ICONS.materials, 'Materials', `Material library · ${MATERIALS.length} materials`),
      h('div', { class: 'pad' }, banner),
      this.sec('Material Databases',
        h('p', { class: 'note strong' }, 'Add materials from a database file: JSON or CSV, one material per entry or row with its descriptors (permittivity, band gap, mobilities, work function, …). Loaded materials stay in this browser and are saved inside any model that uses them.'),
        h('div', { class: 'btn-row' },
          this.btn('Load Database…', () => this.actions.loadMaterialDb(), { icon: 'database', cls: 'primary' }),
          this.btn('Export Library', () => this.actions.exportMaterialDb(), { icon: 'export', disabled: !sources.length })),
        this.dropZone(),
        h('p', { class: 'note' }, 'Formats: ', sample('json'), ' · ', sample('csv'), '. Columns may carry units, e.g. “Eg (eV)”; unknown numeric columns are kept as extra descriptors.'),
        sources.length ? this.table(['Database', 'Materials', ''], sources.map(({ source, materials }) => {
          const removable = materials.filter((m) => !used.has(m.id)).map((m) => m.id);
          return h('tr', null,
            h('td', null, h('b', null, source)),
            h('td', null, materials.map((m) => m.id).join(', ')),
            h('td', { class: 'v' }, h('button', {
              class: 'link', type: 'button', disabled: !removable.length,
              title: removable.length ? 'Remove the materials no part uses' : 'All of these are used by the model',
              onclick: () => s.removeMaterials(removable),
            }, 'Remove')));
        }), 'dbtable') : null),
      ...Object.entries(CATEGORY_LABEL).map(([cat, label]) =>
        this.sec(label, h('div', { class: 'matgrid' }, MATERIALS.filter((m) => m.category === cat).map((m) =>
          h('button', {
            class: 'matcard' + (sel && sel.material === m.id ? ' current' : ''), type: 'button',
            title: m.custom ? `${m.name} — from ${m.source}` : m.about,
            onclick: () => (sel ? s.assignMaterial(sel.id, m.id) : s.setTreeNode('mat:' + m.id)),
          },
          h('span', { class: 'mc-icon', html: matIcon(m.color) }),
          h('span', { class: 'mc-text' }, h('b', null, m.formula, m.custom ? h('i', { class: 'dbtag' }, 'DB') : null), h('span', null, m.name))))))),
    ];
  }

  /** Drop JSON / CSV database files here to load them. */
  dropZone() {
    const z = h('div', { class: 'dropzone' }, 'Drop .json or .csv database files here');
    z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
    z.addEventListener('dragleave', () => z.classList.remove('over'));
    z.addEventListener('drop', async (e) => {
      e.preventDefault();
      z.classList.remove('over');
      for (const f of e.dataTransfer.files) {
        if (/\.(json|csv)$/i.test(f.name)) this.store.loadMaterialDb(await f.text(), f.name);
        else this.store.log(`${f.name}: material databases are .json or .csv files.`, 'warn');
      }
    });
    return z;
  }

  materialView(id) {
    const s = this.store;
    const m = MATERIAL_MAP[id];
    if (!m) return this.libraryView();
    const users = s.parts.filter((p) => p.material === id);
    const others = s.parts.filter((p) => p.material !== id);
    const add = h('select', { class: 'inp', onchange: (e) => { if (e.target.value) s.assignMaterial(e.target.value, id); } },
      h('option', { value: '' }, 'Add a domain…'),
      others.map((p) => h('option', { value: p.id }, `${s.indexOf(p.id) + 1} · ${p.name}`)));
    return [
      this.head(matIcon(m.color), m.name, `${m.formula} · ${CATEGORY_LABEL[m.category]}${m.custom ? ` · from ${m.source}` : ''}`),
      m.about || m.custom ? this.sec('About',
        m.about ? h('p', { class: 'note strong' }, m.about) : null,
        m.custom ? h('p', { class: 'note' }, `Loaded from the database ${m.source} (id “${m.id}”).`) : null) : null,
      this.sec('Material Contents', this.table(['Property', 'Symbol', 'Value', 'Unit'], [
        ...PROPS.filter((pr) => m.props[pr.key] != null).map((pr) => h('tr', null,
          h('td', null, pr.label), h('td', { html: pr.sym }), h('td', { class: 'v' }, fmtNum(m.props[pr.key], 6)), h('td', { class: 'u' }, pr.unit))),
        ...Object.values(m.extra || {}).map((e) => h('tr', null,
          h('td', null, e.label), h('td', null, ''), h('td', { class: 'v' }, fmtNum(e.value, 6)), h('td', { class: 'u' }, e.unit))),
      ]),
        !Object.keys(m.props).length && !Object.keys(m.extra || {}).length ? h('p', { class: 'note' }, 'No descriptors given.') : null,
        h('p', { class: 'note' }, m.custom ? 'Values as given in the database file.' : 'Typical room-temperature values for teaching.')),
      this.sec('Geometric Entity Selection',
        users.length
          ? h('div', { class: 'chips' }, users.map((p) => h('button', {
            class: 'chip', type: 'button', onclick: () => s.setTreeNode('part:' + p.id),
          }, h('i', { style: { background: m.color } }), `${s.indexOf(p.id) + 1} · ${p.name}`)))
          : h('p', { class: 'note' }, 'This material is not assigned to any domain.'),
        others.length ? h('div', { class: 'field-wide' }, add) : null),
      m.custom ? h('div', { class: 'btn-row pad' },
        this.btn('Remove from Library', () => { if (s.removeMaterials([m.id])) s.setTreeNode('materials'); },
          { icon: 'trash', cls: 'danger', disabled: !!users.length, title: users.length ? 'Used by the model' : '' })) : null,
    ];
  }

  // ------------------------------------------------------------ mesh

  sizeFields() {
    const s = this.store;
    const ms = s.model.mesh;
    const now = meshSettings(s.model);
    const preset = h('select', {
      class: 'inp', 'data-fkey': 'preset', disabled: ms.custom,
      onchange: (e) => s.setMeshSettings({ preset: e.target.value }),
    }, SIZE_PRESETS.map((p) => h('option', { value: p.key, selected: p.key === ms.preset }, p.label)));
    const custom = h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: ms.custom,
        onchange: (e) => s.setMeshSettings({ custom: e.target.checked, hmax: now.h, cf: now.cf, growth: now.growth }),
      }),
      'Custom element size parameters');
    const positive = (key, label, min = 0) => (v) => {
      if (v > min) s.setMeshSettings({ [key]: v });
      else s.log(`${label} must be greater than ${min}.`, 'error');
    };
    const stale = s.mesh && JSON.stringify(s.mesh.settings) !== JSON.stringify(now);
    return [
      this.field('Element size', preset),
      custom,
      this.field('Maximum size', this.num(now.h, positive('hmax', 'Maximum element size'), 'hmax', { disabled: !ms.custom, nudge: false }), 'nm'),
      this.field('Curvature factor', this.num(now.cf, positive('cf', 'Curvature factor'), 'cf', { disabled: !ms.custom, nudge: false })),
      this.field('Max. growth rate', this.num(now.growth, positive('growth', 'Growth rate', 1), 'growth', { disabled: !ms.custom, nudge: false })),
      h('p', { class: 'note' },
        `On curved surfaces an element edge is at most curvature factor × radius (${Math.ceil(Math.PI / 2 / now.cf - 1e-9)} edges per quarter turn), `
        + `and neighbouring elements grow by at most ×${now.growth} towards the interior.`),
      stale ? h('div', { class: 'callout warn' }, 'The plotted mesh was built with other settings. Build the mesh again to apply them.') : null,
    ];
  }

  /** How sections with curved edges are meshed: graded remesh + relaxation, or structured. */
  curvedFields() {
    const s = this.store;
    const now = meshSettings(s.model);
    return [
      this.field('Method', this.seg([['graded', 'Graded'], ['structured', 'Structured']], now.method,
        (method) => s.setMeshSettings({ method }))),
      now.method === 'graded'
        ? this.field('Relaxation passes', this.num(now.relax, (v) => s.setMeshSettings({ relax: Math.max(0, Math.min(50, Math.round(v))) }), 'relax', { nudge: true }))
        : null,
      h('p', { class: 'note' }, now.method === 'graded'
        ? 'Cross-sections with rounded edges are remeshed: small elements along tight curvature, growing smoothly inwards; then interior points are relaxed (spring model) and re-triangulated to even out the element shapes. Points on shared surfaces stay fixed, so neighbouring solids still match.'
        : 'Cross-sections with rounded edges use fixed structured patterns: fastest, but elements are not graded or smoothed.'),
    ];
  }

  histogram(stats) {
    const c = h('canvas', { class: 'hist', width: 600, height: 230 });
    const ctx = c.getContext('2d');
    const { hist } = stats;
    const n = hist.length;
    const max = Math.max(...hist, 1);
    const L = 14, R = 14, T = 12, B = 44;
    const W = c.width - L - R, H = c.height - T - B;
    ctx.strokeStyle = '#e3e8ee';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      const y = T + (H * i) / 4;
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + W, y); ctx.stroke();
    }
    for (let i = 0; i < n; i++) {
      const bh = (hist[i] / max) * H;
      ctx.fillStyle = qualityColor((i + 0.5) / n);
      ctx.fillRect(L + (W * i) / n + 2, T + H - bh, W / n - 4, bh);
    }
    ctx.fillStyle = '#5b6878';
    ctx.font = '22px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';
    ctx.textBaseline = 'top';
    [['0', 'left', L], ['0.5', 'center', L + W / 2], ['1', 'right', L + W]].forEach(([t, a, x]) => {
      ctx.textAlign = a;
      ctx.fillText(t, x, T + H + 10);
    });
    return c;
  }

  meshView() {
    const s = this.store;
    const M = s.mesh;
    const out = [
      this.head(ICONS.mesh, 'Mesh 1', M ? `${fmtInt(M.stats.tets)} tetrahedral elements` : 'Not built'),
      h('div', { class: 'btn-row pad' },
        this.btn(M ? 'Rebuild Mesh' : 'Build Mesh', () => this.actions.buildMesh(), { icon: 'buildMesh', cls: 'primary' }),
        this.btn('Clear', () => this.actions.clearMesh(), { disabled: !M })),
      this.sec('Element Size', ...this.sizeFields()),
      this.sec('Curved Cross-sections', ...this.curvedFields()),
    ];
    if (!M) {
      out.push(h('div', { class: 'pad' }, h('div', { class: 'callout' },
        'Meshing divides every solid into small tetrahedra. A simulator solves the device equations (Poisson, drift–diffusion, …) on these elements, so thin layers such as the gate oxide need enough elements across them.')));
      return out;
    }
    const st = M.stats;
    out.push(
      this.sec('Plot', this.field('Color', this.seg([['domain', 'Domains'], ['quality', 'Element quality']], s.view.meshColor,
        (meshColor) => s.setView({ meshColor }))),
        h('p', { class: 'note' }, 'Turn on Clip in the Graphics toolbar to slice through the elements.')),
      this.sec('Statistics', this.table(null, [
        ['Domains meshed', fmtInt(st.domains)],
        ['Mesh vertices', fmtInt(st.vertices)],
        ['Tetrahedra', fmtInt(st.tets)],
        ['Swept prisms (×3 tetrahedra)', fmtInt(st.prisms)],
        ['Maximum element size', `${fmtNum(M.h)} nm`],
        ['Minimum element quality', st.qmin.toFixed(3)],
        ['Average element quality', st.qavg.toFixed(3)],
        ['Graded cross-sections', `${st.graded} of ${st.domains}`],
        ['Worst cross-section triangle', st.q2min.toFixed(3)],
      ].map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: 'v' }, v))))),
      this.sec('Performance', this.table(null, [
        ['Build time', `${st.time.toFixed(0)} ms`],
        ['Ran on', st.workers ? `${st.workers} background worker${st.workers > 1 ? 's' : ''}` : 'the page (main thread)'],
        ['Domains reused unchanged', `${st.reused} of ${st.domains}`],
        ['Cross-sections reused', fmtInt(st.timing?.reusedSections || 0)],
        ['Cross-sections', `${(st.timing?.section || 0).toFixed(0)} ms`],
        ['Sweep', `${(st.timing?.sweep || 0).toFixed(0)} ms`],
        ['Quality', `${(st.timing?.quality || 0).toFixed(0)} ms`],
        ['Element neighbours', `${(st.timing?.adjacency || 0).toFixed(0)} ms`],
      ].map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: 'v' }, v)))),
      h('p', { class: 'note' }, 'Domains run in parallel on background workers (times are for the slowest worker). Identical cross-sections are meshed once, and domains you did not change are reused the next time you build.')),
      this.sec('Element Quality Histogram', this.histogram(st),
        h('p', { class: 'note' }, 'Quality 1 is a perfectly regular tetrahedron; values near 0 are flat “sliver” elements. Thin layers meshed with a coarse size produce stretched, lower-quality elements.')),
      this.sec('Elements per Domain', this.table(['#', 'Domain', 'Elements', 'Min. q'], M.domains.map((d) => {
        const p = s.part(d.partId);
        if (!p) return null;
        return h('tr', { class: 'clickable', onclick: () => s.select(p.id) },
          h('td', { class: 'n' }, s.indexOf(p.id) + 1),
          h('td', null, h('i', { class: 'sw', style: { background: displayColor(p, s.view.colorBy, s.indexOf(p.id)) } }), p.name),
          h('td', { class: 'v' }, fmtInt(d.nTets)),
          h('td', { class: 'v' }, d.qmin.toFixed(2)));
      }), 'domtable')));
    return out;
  }

  meshSizeView() {
    const s = this.store;
    const diag = boxDiagonal(modelBox(s.parts.map((p) => ({ ...p, visible: true }))));
    return [
      this.head(ICONS.size, 'Size', 'Mesh 1'),
      this.sec('Element Size', ...this.sizeFields()),
      this.sec('Curved Cross-sections', ...this.curvedFields()),
      this.sec('Predefined Sizes', this.table(['Preset', 'Max. size', 'Edges / 90°', 'Growth'], SIZE_PRESETS.map((p) =>
        h('tr', { class: 'clickable' + (!s.model.mesh.custom && p.key === s.model.mesh.preset ? ' current' : ''),
          onclick: () => s.setMeshSettings({ preset: p.key, custom: false }) },
        h('td', null, p.label), h('td', { class: 'v' }, `${fmtNum(+(diag * p.f).toPrecision(3))} nm`),
        h('td', { class: 'v' }, `≥ ${Math.ceil(Math.PI / 2 / p.cf - 1e-9)}`), h('td', { class: 'v' }, `×${p.growth}`)))),
        h('p', { class: 'note' }, `Presets scale with the device diagonal (${fmtNum(round(diag, 1))} nm). Curved surfaces always get at least the listed number of element edges per quarter turn, however small their radius, so rounded corners stay round.`)),
      h('div', { class: 'btn-row pad' },
        this.btn('Build Mesh', () => this.actions.buildMesh(), { icon: 'buildMesh', cls: 'primary' })),
    ];
  }

  // ------------------------------------------------------------ Schrödinger–Poisson study

  solverCallout() {
    const solver = this.actions.solver?.();
    const st = solver?.status;
    if (st?.browser) {
      return h('div', { class: 'callout' }, h('b', null, 'Computing in this browser. '),
        'No solver server answered', solver.problem ? ` (${solver.problem.replace(/\.$/, '')})` : '',
        ', so Compute runs nanosolve here, in Python compiled to WebAssembly with NumPy and SciPy. '
        + 'It needs no installation, but it is slower than a server, and the first run downloads about 40 MB. ',
        this.btn('Look for a server again', () => solver.connect(), { cls: 'link' }));
    }
    if (st) {
      return h('div', { class: 'callout ok' }, h('b', null, 'Solver connected. '),
        `nanosolve ${st.version} with ${st.backend || `JAX ${st.jax}`} on ${st.host || 'this computer'} (${solver.base}).`);
    }
    return h('div', { class: 'callout warn' }, h('b', null, 'Solver not connected. '), solver?.problem || '',
      ' ', this.btn('Check again', () => solver?.connect(), { cls: 'link' }));
  }

  /** Where the solver runs: this computer, or a server reached through an SSH tunnel. */
  serverSection() {
    const solver = this.actions.solver?.();
    if (!solver) return null;
    const cfg = solver.config;
    const text = (value, placeholder, fkey, type = 'text') => h('input', {
      class: 'inp', type, value, placeholder, spellcheck: 'false', autocomplete: 'off', 'data-fkey': fkey,
    });
    const url = text(cfg.url, 'automatic: this computer', 'srv-url');
    const tok = text(cfg.token, 'none', 'srv-token', 'password');
    const apply = () => solver.configure({ url: url.value.trim(), token: tok.value.trim() });
    for (const el of [url, tok]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
    return this.sec('Solver Server',
      this.field('Address', url),
      this.field('Access token', tok),
      h('div', { class: 'btn-row' }, this.btn('Connect', apply, { icon: 'server' }),
        cfg.url ? this.btn('Use this computer', () => { url.value = ''; tok.value = ''; apply(); }) : null),
      h('p', { class: 'note' }, 'To compute on a group server, start the solver there and open an SSH tunnel '
        + '(./remote.sh start, then ./remote.sh tunnel), enter http://127.0.0.1:18766 and the token it printed. '
        + 'The address and token stay in this browser; they are not saved with the model.'));
  }

  physicsView() {
    const s = this.store;
    const list = s.physics;
    return [
      this.head(ICONS.physics, 'Physics', list.length ? `${list.length} interface${list.length > 1 ? 's' : ''}` : 'No physics yet'),
      this.sec('Add Physics', ...Object.entries(PHYSICS_TYPES).map(([type, def]) => h('div', { class: 'phys-card' },
        h('span', { class: 'phys-icon', html: ICONS[def.icon] }),
        h('div', { class: 'phys-text' }, h('b', null, def.label), h('span', null, def.description)),
        this.btn('Add', () => this.actions.addPhysics(type), { icon: 'addPhysics' }))),
      h('p', { class: 'note' }, 'Each interface has its own solver settings and is computed on its own; '
        + 'select it in the Model Builder and press Compute. Right-click Physics to add one.')),
      list.length ? this.sec('Interfaces', this.table(['Name', 'Type', ''], list.map((ph) => h('tr', { class: 'clickable', onclick: () => s.setTreeNode('phys:' + ph.id) },
        h('td', null, ph.name), h('td', null, PHYSICS_TYPES[ph.type].label),
        h('td', { class: 'n' }, h('button', {
          class: 'tbtn', type: 'button', title: `Delete ${ph.name}`, html: ICONS.trash,
          onclick: (e) => { e.stopPropagation(); s.removePhysics(ph.id); },
        })))))) : null,
      h('div', { class: 'pad' }, this.solverCallout()),
      this.serverSection(),
    ];
  }

  interfaceView(ph) {
    const s = this.store;
    const st = ph.settings;
    const busy = this.actions.solver?.()?.busy;
    const set = (k) => (v) => s.setPhysicsSettings(ph.id, { [k]: v });
    const autoNum = (key, unit, label, hint) => this.field(label, h('div', { class: 'autonum' },
      this.seg([['auto', 'Auto'], ['set', 'Set']], st[key] === 'auto' ? 'auto' : 'set',
        (m) => s.setPhysicsSettings(ph.id, { [key]: m === 'auto' ? 'auto' : (key === 'cut' ? 0 : key === 'hq' ? semiconductorSize(st) : 12) })),
      st[key] === 'auto' ? h('span', { class: 'auto-hint' }, hint) : this.num(st[key], set(key), `sp-${key}`)), unit);
    const sel = (options, value, onPick) => h('select', { class: 'inp', onchange: (e) => onPick(e.target.value) },
      options.map(([k, l]) => h('option', { value: k, selected: k === value }, l)));
    const name = h('input', { class: 'inp', type: 'text', value: ph.name, spellcheck: 'false', 'data-fkey': 'ph-name' });
    name.addEventListener('change', () => s.renamePhysics(ph.id, name.value));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    const showE = st.carriers !== 'hole';
    const showH = st.carriers !== 'electron';
    const edited = Object.values(ph.kp || {}).reduce((n, per) => n + Object.keys(per).length, 0);
    return [
      this.head(ICONS.compute, ph.name, 'Effective-mass and k·p subbands, self-consistent with Poisson'),
      h('div', { class: 'btn-row pad' },
        this.btn(busy ? 'Computing…' : 'Compute', () => this.actions.compute(), { icon: 'compute', cls: 'primary', disabled: busy }),
        this.btn('Mesh Cut', () => this.actions.previewCut(), { icon: 'mesh' }),
        this.btn('Results', () => this.actions.showResults(), { icon: 'results', disabled: !s.results })),
      h('div', { class: 'pad' }, this.solverCallout()),
      this.sec('Label', this.field('Name', name)),
      this.sec('Cut',
        this.field('Plane', this.seg([['yz', 'Cross-section y–z'], ['xz', 'Source to drain x–z']], st.plane || 'yz',
          (v) => s.setPhysicsSettings(ph.id, { plane: v, cut: 'auto' }))),
        autoNum('cut', 'nm', st.plane === 'xz' ? 'Position y' : 'Position x', 'through the channel'),
        h('p', { class: 'note' }, st.plane === 'xz'
          ? 'The plane y = const along the channel, from the source contact to the drain contact: it shows the gate potential, '
            + 'the source and drain barriers and the confinement across the channel. The device is taken as uniform along y '
            + '(carriers move freely along y), which is exact for wide sheets and double gates and a slab approximation for a narrow wire. '
            + 'Source and drain contacts are ohmic and hold the potential at which their semiconductor is neutral (equilibrium, no drain bias).'
          : 'The plane x = const across the transport direction where the device is cut. Carriers move freely along x.')),
      this.sec('Bias',
        this.field('Sweep', this.seg([['off', 'Single point'], ['on', 'Gate sweep']], st.sweep ? 'on' : 'off', (v) => s.setPhysicsSettings(ph.id, { sweep: v === 'on' }))),
        st.sweep ? this.field('From V_g', this.num(st.vgStart, set('vgStart'), 'sp-vg0'), 'V') : null,
        this.field(st.sweep ? 'To V_g' : 'Gate voltage', this.num(st.vg, set('vg'), 'sp-vg'), 'V'),
        st.sweep ? this.field('Points', this.num(st.vgSteps, set('vgSteps'), 'sp-n')) : null,
        h('p', { class: 'note' }, 'Every metal part is a gate at V_g; source and drain are grounded (E_F = 0).')),
      this.sec('Band Structure',
        this.field('Carriers', this.seg(CARRIERS, st.carriers, set('carriers'))),
        showE ? this.field('Electrons', sel(ELECTRON_MODELS, st.electronModel, set('electronModel'))) : null,
        showH ? this.field('Holes', sel(HOLE_MODELS, st.holeModel, set('holeModel'))) : null,
        this.field('Crystal', sel(ORIENTATIONS.map(([k, l]) => [k, l]), st.orientation, set('orientation'))),
        h('div', { class: 'btn-row' }, this.btn(edited ? `k·p Hamiltonian (${edited} edited)` : 'k·p Hamiltonian',
          () => s.setTreeNode(`phys:${ph.id}:kp`), { icon: 'matrix' })),
        h('p', { class: 'note' }, 'Effective mass: ellipsoidal valleys (Si Δ, Ge L, III–V Γ). Luttinger–Kohn: heavy, light (and split-off) holes. '
          + '8-band Kane: conduction and valence bands coupled, for narrow-gap III–V. Parameters come from the material library; '
          + 'a database file can add its own (me, ml, mt, gamma1–3, delta_so, ep). Open the k·p Hamiltonian to see or edit the matrix.')),
      this.sec('Physics',
        this.field('Temperature', this.num(st.temperature, set('temperature'), 'sp-T'), 'K'),
        this.field('Oxide penetration', this.num(st.penetration, set('penetration'), 'sp-pen'), 'nm'),
        h('p', { class: 'note' }, 'With penetration 0 the wavefunctions vanish at the semiconductor surface (hard walls). '
          + 'A positive value lets them leak into that much of the surrounding dielectric.')),
      this.sec('Symmetry',
        this.field('Use symmetry', this.seg([['on', 'On'], ['off', 'Off']], st.symmetry ? 'on' : 'off',
          (v) => s.setPhysicsSettings(ph.id, { symmetry: v === 'on' }))),
        h('p', { class: 'note' }, 'Whatever a gate all around shuts off (the buried oxide under a nanowire) is left out. '
          + 'When the rest is mirror symmetric (outlines, materials, doping, gates), only half or a quarter is meshed and reflected; '
          + 'when it also looks the same after turning by 360°/n (a square n = 4, a hexagon 6), one wedge is meshed, reflected and turned. '
          + 'A round wire is meshed as thin sectors: with isotropic bands (electrons in one Γ valley, effective mass) each angular momentum '
          + 'is then a radial cut of the cylinder. Poisson is solved on one node of each set of images, and every valley splits into '
          + 'independent blocks, one per angular momentum m (paired ±m solved once) or mirror parity. Silicon\'s valleys keep only the '
          + '4-fold rotation, k·p models too. The answer does not change; subbands are reported per block.')),
      this.sec('Mesh',
        autoNum('hq', 'nm', 'Semiconductor size', `${semiconductorSize({ ...st, hq: 'auto' })} nm`),
        autoNum('states', '', 'Subbands', '8 per valley (k·p: 16), more as needed'),
        h('div', { class: 'btn-row' }, this.btn('Show Mesh', () => this.actions.previewCut(), { icon: 'mesh' })),
        h('p', { class: 'note' }, 'The solver works on a triangle mesh of the cut, built with the settings of Mesh 1 '
          + '(element size, curvature factor, growth rate, relaxation) and refined to the size above in the semiconductors '
          + 'and to three elements across thin layers. Each triangle has one material, so band offsets and mass changes at '
          + 'interfaces are exact (control-volume finite elements).')),
      h('div', { class: 'btn-row pad' }, this.btn(`Delete ${ph.name}`, () => s.removePhysics(ph.id), { icon: 'trash' })),
    ];
  }

  resultsView() {
    const s = this.store;
    const r = s.results?.result;
    if (!r) {
      return [this.head(ICONS.results, 'Results', 'No results yet'),
        h('div', { class: 'pad' }, h('div', { class: 'callout' }, 'Add a physics interface (Physics tab → Add Physics), then press Compute.'))];
    }
    const p = r.points[r.points.length - 1];
    const d = r.device;
    const pn = planeNames(d.plane);
    const rows = [];
    for (const [c, sb] of Object.entries(p.subbands)) {
      for (const v of sb.valleys) {
        v.E.slice(0, 6).forEach((E, n) => rows.push(h('tr', null,
          h('td', null, c === 'electron' ? 'e' : 'h'), h('td', null, v.name), h('td', { class: 'n' }, n + 1),
          h('td', { class: 'n' }, (E * 1000).toFixed(1)),
          h('td', { class: 'n' }, v.mass ? v.mass[n].toFixed(3) : '—'))));
      }
    }
    return [
      this.head(ICONS.results, 'Results', `${s.results.name || 'Physics'} · ${pn.normal} = ${fmtNum(d.x)} nm, ${p.converged ? 'converged' : 'not converged'}`),
      h('div', { class: 'btn-row pad' }, this.btn('Show Plots', () => this.actions.showResults(), { icon: 'results', cls: 'primary' }),
        this.btn('Export H, S (.npz)', () => this.actions.exportMatrices(-1), { icon: 'npz', title: 'Sparse Hamiltonian and overlap matrices of the last bias point' })),
      this.sec('Solution', this.table(null, [
        ['Gate voltage', `${p.gate_voltage} V`],
        ['Cut', `${pn.title} (${pn.axes.join('–')})`],
        ...Object.entries(p.line_density).map(([c, v]) => [`${c === 'electron' ? 'Electrons' : 'Holes'} ${d.plane === 'xz' ? 'per width' : 'per length'}`, `${fmtNum(v)} nm⁻¹`]),
        ['Iterations', `${p.iterations}${p.converged ? '' : ' (not converged)'}`],
        ['Mesh', `${fmtInt(d.vertices)} vertices, ${fmtInt(d.triangles)} triangles`],
        ...(d.symmetry?.ops?.length ? [['Symmetry', `${d.symmetry.ops.map((o) => (/^C\d+$/.test(o) && o !== 'C2' ? `${o.slice(1)}-fold rotation`
          : o === 'My' ? `mirror ${pn.axes[0]}` : o === 'Mz' ? `mirror ${pn.axes[1]}` : o)).join(', ')}: `
          + `Poisson ${fmtInt(d.symmetry.poisson[0])} → ${fmtInt(d.symmetry.poisson[1])} unknowns`]] : []),
        ...Object.entries(d.edited_kp || {}).map(([c, m]) => [`Edited k·p (${c}s)`, m.join(', ')]),
        ...Object.entries(d.unknowns).map(([c, n]) => [`Unknowns (${c}s)`, fmtInt(n)]),
        ['Temperature', `${d.temperature} K`],
        ['Solve time', `${p.seconds} s`],
      ].map(([a, b]) => h('tr', null, h('td', null, a), h('td', null, b))))),
      this.sec(`Subbands at ${pn.k} = 0`, this.table(['', 'Valley / model', '#', 'E − E_F (meV)', 'm* (m₀)'], rows, 'subbands')),
      p.converged ? null : h('div', { class: 'pad' }, h('div', { class: 'callout warn' },
        'The self-consistent loop did not converge. Try a smaller voltage step (a sweep), a coarser grid, or fewer subbands.')),
    ];
  }

  scriptView() {
    const panel = this.actions.python?.();
    const code = (t) => h('code', null, t);
    const ref = (rows) => this.table(null, rows.map(([c, d]) => h('tr', null, h('td', null, code(c)), h('td', null, d))), 'apiref');
    return [
      this.head(ICONS.python, 'Python Workflow', panel ? panel.filename : 'workflow.py'),
      h('div', { class: 'pad' }, h('div', { class: 'callout' },
        'A workflow is a Python script that builds a device. Run it here, in the Python panel below the Graphics window, or locally with the same nanostudio package. Save it as a .py file and open it again later, or write the current model as a script.')),
      h('div', { class: 'btn-row pad' },
        this.btn('Run', () => { this.actions.showBottom('python'); panel?.run(); }, { icon: 'run', cls: 'primary' }),
        this.btn('Open', () => this.actions.openFile(), { icon: 'open' }),
        this.btn('Save', () => panel?.save(), { icon: 'save' }),
        this.btn('Model → Script', () => { this.actions.showBottom('python'); panel?.exportModel(); }, { icon: 'export' })),
      this.sec('Building a Model', ref([
        ['import nanostudio as ns', 'The package (the same in the app and locally)'],
        ['ns.Model("Name")', 'An empty model'],
        ['ns.Model.from_template("sheet", sheets=3, corner_radius=2)', 'Start from planar, finfet, gaa or sheet'],
        ['ns.current()', 'The model open in the app (app only)'],
        ['m.add_block(name, center, size, material, doping, corner_radius)', 'Rectangular solid'],
        ['m.add_cylinder(name, center, radius, length, axis)', 'Solid cylinder'],
        ['m.add_tube(name, center, inner_radius, outer_radius, length)', 'Hollow cylinder'],
        ['m.add_wrap(name, center, inner_width, inner_height, thickness, length)', 'Tri-gate shell (∩)'],
        ['m.add_sleeve(name, center, inner_width, inner_height, thickness, length, inner_radius, outer_radius)', 'Four-sided shell'],
        ['m.add_profile(name, center, outline=[(a, b), (a, b, r), …], length, holes=[…], axis)', 'Drawn cross-section (corner radius r)'],
        ['p.outline = […]   p.holes = […]', 'Change a profile’s cross-section'],
        ['m.remove(name)   m.duplicate(name, offset=(0, 10, 0))', 'Remove or copy a part'],
      ])),
      this.sec('Editing Parts', ref([
        ['p = m["Gate"]   m[3]   for p in m: …', 'A part by name or domain number; loop over parts'],
        ['p.material = "HfO2"', 'Any id from the material library'],
        ['ns.load_materials("db.csv")   ns.load_materials("db.json")', 'Add materials from a database file'],
        ['ns.define_material("SiGe", category="semiconductor", Eg=0.95, me_eff=(0.2, "m0"))', 'Add one material in a script'],
        ['p.doping = ns.n_type(1e20)   ns.p_type(1e16)   ns.intrinsic()', 'Doping in cm⁻³'],
        ['p.center = (0, 0, 10)   p.move(dz=2)', 'Position in nm'],
        ['p.size = (20, 8, 20)   p.corner_radius = 2', 'Block size and rounding'],
        ['p.radius   p.length   p.thickness   p.inner_width …', 'Shape parameters by name'],
        ['p.set(length=25, thickness=4)', 'Several at once (checked together)'],
        ['p.visible = False   p.name = "Gate A"', 'Visibility and label'],
      ])),
      this.sec('Mesh, Display, Files', ref([
        ['m.mesh.preset = "finer"', 'Element size preset'],
        ['m.mesh.custom(max_size=2, curvature_factor=0.3, growth_rate=1.4)', 'Your own sizes'],
        ['m.mesh.relaxation = 8   m.mesh.method = "graded"', 'Curved cross-sections'],
        ['stats = m.mesh.build()', 'Mesh and return statistics (app only; locally returns None)'],
        ['ns.show(m)', 'Show this model in the app when the script ends'],
        ['print(m.summary())', 'Table of parts'],
        ['m.save("device.nano.json")   ns.load(path)', 'Model files (open them with File › Open)'],
        ['m.save_script("device.py")   m.to_script()', 'Write the model as a workflow script'],
      ])),
      this.sec('Running Locally',
        h('p', { class: 'note strong' }, 'The nanostudio package installs from this project with uv:'),
        h('pre', { class: 'codeblock' }, 'uv sync\nuv run python my_workflow.py'),
        h('p', { class: 'note' }, 'Scripts behave the same, except that meshing happens in the app: m.mesh.build() warns and returns None locally. Save the model or the script and open it here to mesh it.')),
    ];
  }

  sweptView() {
    const s = this.store;
    const hNow = elementSize(s.model);
    return [
      this.head(ICONS.tetra, 'Swept Tetrahedral 1', 'Mesh 1'),
      this.sec('How the Mesh is Built',
        h('ol', { class: 'guide' },
          h('li', null, 'The cross-section of each solid is triangulated. Straight-sided sections use a structured grid; sections with curved edges are remeshed with elements graded from the curvature, then relaxed.'),
          h('li', null, 'The triangles are swept along the solid’s axis in layers, giving triangular prisms.'),
          h('li', null, 'Each prism is split into three tetrahedra. The split follows the vertex numbering, so neighbouring elements always share complete faces (a conforming mesh).'))),
      this.sec('Sweep Plan', this.table(['#', 'Domain', 'Section', 'Triangles', 'Layers'], s.parts.map((p, i) => {
        const d = s.mesh?.domains.find((x) => x.partId === p.id);
        return h('tr', null, h('td', { class: 'n' }, i + 1), h('td', null, p.name),
          h('td', null, d ? (d.method === 'graded' ? 'graded' : 'structured') : '—'),
          h('td', { class: 'v' }, d ? fmtInt(d.sectionTris) : '—'),
          h('td', { class: 'v' }, sweepLayers(sweepLength(p), hNow)));
      }), 'domtable'),
      h('p', { class: 'note' }, s.mesh
        ? `Maximum element size ${fmtNum(hNow)} nm. Graded sections have curved edges and were remeshed and relaxed.`
        : `Maximum element size ${fmtNum(hNow)} nm. Build the mesh to see each cross-section.`)),
      h('div', { class: 'btn-row pad' },
        this.btn('Build Mesh', () => this.actions.buildMesh(), { icon: 'buildMesh', cls: 'primary' })),
    ];
  }
}
