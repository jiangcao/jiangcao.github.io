// Ribbon and toolbars, driven by a table of action definitions (see main.js).
import { h } from '../util.js';
import { ICONS } from './icons.js';
import { showMenu } from './menu.js';

const iconHtml = (d) => (typeof d.icon === 'function' ? d.icon() : ICONS[d.icon] || d.icon || '');

function makeButton(d, cls, withLabel) {
  const el = h('button', {
    class: cls, type: 'button', title: d.title || d.label,
    onclick: () => (d.menu ? showMenu(el, d.menu()) : d.run()),
  },
  h('span', { class: 'ricon', html: iconHtml(d) }),
  withLabel ? h('span', { class: 'rlabel' }, d.label, d.menu ? h('span', { class: 'rcaret' }, ' ▾') : null) : null);
  return el;
}

function sync(bound) {
  for (const b of bound) {
    if (b.select) {
      if (document.activeElement !== b.select) b.select.value = b.d.value();
      continue;
    }
    b.el.classList.toggle('on', !!(b.d.active && b.d.active()));
    b.el.disabled = !!(b.d.enabled && !b.d.enabled());
  }
}

export class Ribbon {
  constructor(tabsEl, ribbonEl, store, defs, tabs) {
    this.tabsEl = tabsEl;
    this.el = ribbonEl;
    this.defs = defs;
    this.tabs = tabs;
    this.active = tabs[0].id;
    this.bound = [];
    this.render();
    for (const evt of ['model', 'selection', 'view', 'mesh', 'tree', 'results', 'study']) store.on(evt, () => sync(this.bound));
  }

  show(tabId) {
    if (this.active === tabId) return;
    this.active = tabId;
    this.render();
  }

  item(id, size) {
    const d = this.defs[id];
    if (!d) throw new Error(`Unknown ribbon action "${id}"`);
    if (d.type === 'select') {
      const select = h('select', { class: 'rselect', title: d.title || d.label, onchange: (e) => d.onChange(e.target.value) },
        d.options.map((o) => h('option', { value: o.value }, o.label)));
      this.bound.push({ d, select });
      return h('label', { class: 'rselect-wrap' }, h('span', { class: 'rselect-label' }, d.label), select);
    }
    const el = makeButton(d, `rbtn ${size}`, true);
    this.bound.push({ d, el });
    return el;
  }

  render() {
    this.tabsEl.replaceChildren(...this.tabs.map((t) =>
      h('button', {
        class: 'ribbon-tab' + (t.id === this.active ? ' active' : ''), type: 'button',
        onclick: () => this.show(t.id),
      }, t.label)));
    this.bound = [];
    const tab = this.tabs.find((t) => t.id === this.active);
    this.el.replaceChildren(...tab.groups.map((g) => {
      const body = h('div', { class: 'rgroup-body' });
      for (const it of g.items) {
        if (Array.isArray(it)) body.append(h('div', { class: 'rcol' }, it.map((id) => this.item(id, 'small'))));
        else body.append(this.item(it, 'large'));
      }
      return h('div', { class: 'rgroup' }, body, h('div', { class: 'rgroup-label' }, g.label));
    }));
    sync(this.bound);
  }
}

/** Icon-only toolbar; ids may contain '|' separators. */
export function renderToolbar(el, ids, defs, store, cls = 'tbtn') {
  const bound = [];
  el.replaceChildren(...ids.map((id) => {
    if (id === '|') return h('span', { class: 'tsep' });
    const d = defs[id];
    if (d.type === 'select') {
      const select = h('select', { class: 'tselect', title: d.title || d.label, onchange: (e) => d.onChange(e.target.value) },
        d.options.map((o) => h('option', { value: o.value }, o.label)));
      bound.push({ d, select });
      return select;
    }
    const b = makeButton(d, cls, false);
    bound.push({ d, el: b });
    return b;
  }));
  sync(bound);
  for (const evt of ['model', 'selection', 'view', 'mesh', 'tree']) store.on(evt, () => sync(bound));
}
