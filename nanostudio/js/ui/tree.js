// Model Builder tree.
import { h } from '../util.js';
import { ICONS, matIcon } from './icons.js';
import { MATERIAL_MAP } from '../materials.js';

export class Tree {
  constructor(el, store, actions) {
    this.el = el;
    this.store = store;
    this.actions = actions;
    this.collapsed = new Set();
    this.renaming = null;
    const rr = () => this.render();
    for (const evt of ['model', 'tree', 'selection', 'mesh', 'materials', 'study', 'results']) store.on(evt, rr);
    store.on('view', (p) => { if ('isolate' in p) rr(); });
    this.render();
  }

  nodes() {
    const s = this.store;
    const m = s.model;
    const out = [];
    const add = (id, label, icon, depth, extra = {}) => out.push({ id, label, icon, depth, ...extra });
    add('model', `${m.name}.nano`, ICONS.model, 0, { kids: true });
    add('comp', 'Component 1', ICONS.component, 1, { kids: true, tag: 'comp1' });
    add('geom', 'Geometry 1', ICONS.geometry, 2, { kids: m.parts.length > 0, tag: 'nm' });
    m.parts.forEach((p, i) => add('part:' + p.id, p.name, ICONS[p.type], 3, { part: p, tag: String(i + 1) }));
    const used = [...new Set(m.parts.map((p) => p.material))];
    add('materials', 'Materials', ICONS.materials, 2, { kids: used.length > 0 });
    for (const id of used) {
      const mat = MATERIAL_MAP[id];
      if (!mat) continue;
      const doms = m.parts.map((p, i) => (p.material === id ? i + 1 : 0)).filter(Boolean);
      add('mat:' + id, `${mat.name} (${mat.formula})`, matIcon(mat.color), 3, { tag: doms.join(',') });
    }
    add('mesh', 'Mesh 1', ICONS.mesh, 2, { kids: true, badge: s.mesh ? null : 'not built' });
    add('mesh-size', 'Size', ICONS.size, 3);
    add('mesh-swept', 'Swept Tetrahedral 1', ICONS.tetra, 3);
    const solver = this.actions.solver?.();
    add('study', 'Study 1', ICONS.study, 1, { kids: true, badge: solver?.busy ? 'running' : null });
    add('study-sp', 'Schrödinger–Poisson', ICONS.compute, 2, { tag: 'sp' });
    add('results', 'Results', ICONS.results, 1, { badge: s.results ? null : 'none' });
    add('script', 'Python Workflow', ICONS.python, 1, { tag: 'py' });
    return out;
  }

  setAll(collapsed) {
    this.collapsed = new Set(collapsed ? ['geom', 'materials', 'mesh'] : []);
    this.render();
  }

  startRename(id) {
    this.renaming = id;
    this.render();
  }

  render() {
    const s = this.store;
    const rows = [];
    let hideBelow = Infinity;
    for (const n of this.nodes()) {
      if (n.depth > hideBelow) continue;
      hideBelow = this.collapsed.has(n.id) ? n.depth : Infinity;
      const part = n.part;
      const selected = s.treeNode === n.id;
      let labelEl;
      if (part && this.renaming === n.id) {
        const input = h('input', { class: 'trename', value: part.name, spellcheck: 'false' });
        const done = (ok) => {
          if (this.renaming !== n.id) return;
          this.renaming = null;
          const name = input.value.trim();
          if (ok && name && name !== part.name) s.updatePart(part.id, { name }, 'Rename object');
          else this.render();
        };
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') done(true);
          if (e.key === 'Escape') done(false);
        });
        input.addEventListener('blur', () => done(true));
        input.addEventListener('click', (e) => e.stopPropagation());
        labelEl = input;
        requestAnimationFrame(() => { input.focus(); input.select(); });
      } else labelEl = h('span', { class: 'tlabel' }, n.label);

      const row = h('div', {
        class: 'trow' + (selected ? ' sel' : '') + (part && !part.visible ? ' dim' : '')
          + (part && s.view.isolate && s.view.isolate !== part.id ? ' muted' : ''),
        style: { paddingLeft: 6 + n.depth * 14 + 'px' },
        role: 'treeitem',
        onclick: () => s.setTreeNode(n.id),
        ondblclick: () => { if (part) this.startRename(n.id); },
        oncontextmenu: (e) => {
          if (!part) return;
          e.preventDefault();
          s.setTreeNode(n.id);
          this.actions.contextMenu({ x: e.clientX, y: e.clientY }, part.id);
        },
      },
      h('span', {
        class: 'tcaret' + (n.kids ? '' : ' none'),
        onclick: (e) => {
          if (!n.kids) return;
          e.stopPropagation();
          if (this.collapsed.has(n.id)) this.collapsed.delete(n.id);
          else this.collapsed.add(n.id);
          this.render();
        },
      }, n.kids ? (this.collapsed.has(n.id) ? '▸' : '▾') : ''),
      h('span', { class: 'ticon', html: n.icon }),
      labelEl,
      n.badge ? h('span', { class: 'tbadge' }, n.badge) : null,
      part && s.view.isolate === part.id ? h('span', { class: 'tbadge focus' }, 'focus') : null,
      n.tag ? h('span', { class: 'ttag' }, n.tag) : null,
      part ? h('button', {
        class: 'teye' + (part.visible ? '' : ' off'), type: 'button',
        title: part.visible ? 'Hide' : 'Show', html: part.visible ? ICONS.eye : ICONS.eyeOff,
        onclick: (e) => { e.stopPropagation(); s.setVisible(part.id, !part.visible); },
      }) : null);
      rows.push(row);
    }
    this.el.replaceChildren(...rows);
  }
}
