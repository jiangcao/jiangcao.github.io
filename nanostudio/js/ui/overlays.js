// Overlays drawn on top of the Graphics window: plot title, legend, clip controls,
// hover tooltip, scale bar and the busy indicator.
import { h, fmtNum, fmtInt, round } from '../util.js';
import { MATERIAL_MAP } from '../materials.js';
import { modelBox } from '../geometry.js';
import { displayColor, DOPING_N, DOPING_P, DOPING_I, NONSEMI_COLOR, QUALITY_GRADIENT } from '../colors.js';
import { ICONS } from './icons.js';

export class Overlays {
  constructor(el, store, actions) {
    this.el = el;
    this.store = store;
    this.actions = actions;
    this.badge = h('div', { class: 'ov glass mode-badge' });
    this.legend = h('div', { class: 'ov glass legend' });
    this.clip = h('div', { class: 'ov glass clip-panel', hidden: true });
    this.tooltip = h('div', { class: 'ov tooltip', hidden: true });
    this.scaleLabel = h('span', null, '');
    this.scaleBar = h('div', { class: 'bar' });
    this.scale = h('div', { class: 'ov scalebar' }, this.scaleLabel, this.scaleBar);
    this.hint = h('div', { class: 'ov glass hint', hidden: true });
    this.busy = h('div', { class: 'ov busy', hidden: true });
    this.focus = h('div', { class: 'ov glass focus-bar', hidden: true });
    el.append(this.focus, this.badge, this.legend, this.clip, this.scale, this.hint, this.tooltip, this.busy);
    for (const evt of ['model', 'view', 'mesh', 'selection']) store.on(evt, () => this.refresh());
    this.refresh();
  }

  setScale(value, px) {
    const text = `${fmtNum(value)} nm`;
    if (this.scaleLabel.textContent !== text) this.scaleLabel.textContent = text;
    this.scaleBar.style.width = `${px.toFixed(1)}px`;
  }

  showTooltip(part, index, x, y) {
    if (!part) return this.hideTooltip();
    const m = MATERIAL_MAP[part.material];
    const key = part.id + part.name + part.material;
    if (this.tipKey !== key) {
      this.tipKey = key;
      this.tooltip.replaceChildren(
        h('div', { class: 'tt-title' }, h('i', { style: { background: m?.color || '#999' } }), part.name),
        h('div', { class: 'tt-sub' }, `Domain ${index + 1} · ${m ? `${m.name} (${m.formula})` : 'no material'}`));
    }
    this.tooltip.hidden = false;
    const flip = x > this.el.clientWidth - 220;
    this.tooltip.style.transform = `translate(${flip ? x - 14 : x + 14}px, ${y + 16}px)` + (flip ? ' translateX(-100%)' : '');
  }

  hideTooltip() {
    this.tooltip.hidden = true;
  }

  /** Busy card with an optional progress bar and Cancel button; null hides it. */
  setBusy(text, onCancel) {
    this.busy.hidden = !text;
    if (!text) return;
    this.busyLabel = h('div', { class: 'busy-label' }, '');
    this.busyBar = h('div', { class: 'busy-bar' });
    this.busy.replaceChildren(h('div', { class: 'glass busy-card' },
      h('div', { class: 'busy-row' }, h('span', { class: 'spinner' }), h('b', null, text),
        onCancel ? h('button', { class: 'btn small', type: 'button', onclick: onCancel }, 'Cancel') : null),
      h('div', { class: 'busy-track' }, this.busyBar),
      this.busyLabel));
  }

  setBusyProgress(fraction, label) {
    if (this.busy.hidden || !this.busyBar) return;
    this.busyBar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
    this.busyLabel.textContent = label || '';
  }

  refresh() {
    const s = this.store;
    const v = s.view;
    const meshMode = v.mode === 'mesh';
    const meshShown = meshMode && !!s.mesh;

    // plot title
    this.badge.replaceChildren(
      h('span', { class: 'dot ' + (meshShown ? 'mesh' : 'geo') }),
      h('b', null, meshShown ? 'Mesh' : 'Geometry'),
      h('span', null, meshShown
        ? `${fmtInt(s.mesh.stats.tets)} tetrahedra · max. size ${fmtNum(s.mesh.h)} nm`
        : `${s.parts.length} domains · nm`));

    // hint when the mesh plot is requested but there is no mesh
    this.hint.hidden = !(meshMode && !s.mesh);
    if (!this.hint.hidden) {
      this.hint.replaceChildren('The mesh has not been built yet. ',
        h('button', { class: 'link', type: 'button', onclick: () => this.actions.buildMesh() }, 'Build Mesh'));
    }

    this.renderLegend(meshShown);
    this.renderFocus();
    this.renderClip();
  }

  renderLegend(meshShown) {
    const s = this.store;
    const v = s.view;
    const row = (color, label, sub) => h('div', { class: 'lg-row' },
      h('i', { class: 'lg-sw', style: { background: color } }), h('span', null, label), sub ? h('em', null, sub) : null);
    let title;
    let body;
    if (meshShown && v.meshColor === 'quality') {
      title = 'Element quality';
      body = [h('div', { class: 'lg-bar', style: { background: QUALITY_GRADIENT } }),
        h('div', { class: 'lg-ticks' }, h('span', null, '0  poor'), h('span', null, '0.5'), h('span', null, 'good  1'))];
    } else if (v.colorBy === 'doping') {
      title = 'Doping';
      const bar = ([a, b]) => h('div', { class: 'lg-bar', style: { background: `linear-gradient(90deg, ${a}, ${b})` } });
      body = [
        h('div', { class: 'lg-cap' }, 'n-type (donors)'), bar(DOPING_N),
        h('div', { class: 'lg-cap' }, 'p-type (acceptors)'), bar(DOPING_P),
        h('div', { class: 'lg-ticks' }, h('span', null, '10¹⁴'), h('span', null, 'cm⁻³'), h('span', null, '10²¹')),
        row(DOPING_I, 'Intrinsic'), row(NONSEMI_COLOR, 'Not a semiconductor'),
      ];
    } else if (v.colorBy === 'domain') {
      title = 'Domains';
      body = s.parts.map((p, i) => (p.visible ? row(displayColor(p, 'domain', i), `${i + 1} · ${p.name}`) : null));
    } else {
      title = 'Materials';
      const used = [...new Set(s.parts.filter((p) => p.visible).map((p) => p.material))];
      body = used.map((id) => {
        const m = MATERIAL_MAP[id];
        return m ? row(m.color, m.formula, m.name) : null;
      });
    }
    this.legend.replaceChildren(h('h4', null, title), ...body.filter(Boolean));
  }

  renderFocus() {
    const s = this.store;
    const p = s.view.isolate && s.part(s.view.isolate);
    this.focus.hidden = !p;
    if (!p) return;
    this.focus.replaceChildren(
      h('span', { class: 'focus-icon', html: ICONS.focus }),
      h('span', null, 'Focus: ', h('b', null, p.name)),
      h('label', { class: 'check', title: 'Show the other objects faintly for context' },
        h('input', { type: 'checkbox', checked: s.view.ghost, onchange: (e) => s.setView({ ghost: e.target.checked }) }), 'Show others faintly'),
      h('button', { class: 'btn small', type: 'button', title: 'Show the whole device again (Esc)', onclick: () => this.actions.toggleFocus() }, 'Exit Focus'));
  }

  renderClip() {
    const s = this.store;
    const c = s.view.clip;
    this.clip.hidden = !c.enabled;
    if (!c.enabled) {
      this.clipKey = null;
      return;
    }
    const box = modelBox(s.parts);
    const i = { x: 0, y: 1, z: 2 }[c.axis];
    const min = Math.floor(box.min[i]) - 1;
    const max = Math.ceil(box.max[i]) + 1;
    const key = `${c.axis}|${min}|${max}|${c.flip}`;
    if (this.clipKey === key) {
      if (document.activeElement !== this.clipSlider) this.clipSlider.value = c.pos;
      this.clipValue.textContent = `${c.axis} = ${fmtNum(round(c.pos, 1))} nm`;
      return;
    }
    this.clipKey = key;
    const set = (patch) => s.setView({ clip: { ...s.view.clip, ...patch } });
    this.clipSlider = h('input', { class: 'range', type: 'range', min, max, step: 0.25, value: c.pos });
    this.clipSlider.addEventListener('input', () => set({ pos: parseFloat(this.clipSlider.value) }));
    this.clipValue = h('span', { class: 'clip-value' }, `${c.axis} = ${fmtNum(round(c.pos, 1))} nm`);
    this.clip.replaceChildren(
      h('div', { class: 'clip-head' }, h('b', null, 'Clip plane'), this.clipValue,
        h('button', { class: 'iconbtn', type: 'button', title: 'Turn off clipping', html: ICONS.close, onclick: () => set({ enabled: false }) })),
      h('div', { class: 'clip-row' },
        h('span', { class: 'clip-label' }, 'Normal'),
        h('div', { class: 'seg' }, ['x', 'y', 'z'].map((a) => h('button', {
          type: 'button', class: a === c.axis ? 'on' : '',
          onclick: () => {
            const j = { x: 0, y: 1, z: 2 }[a];
            set({ axis: a, pos: round((box.min[j] + box.max[j]) / 2, 1) });
          },
        }, a))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.flip, onchange: (e) => set({ flip: e.target.checked }) }), 'Flip')),
      this.clipSlider);
  }
}
