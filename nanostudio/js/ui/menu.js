// Popup menus (ribbon drop-downs and context menus).
import { h } from '../util.js';

let current = null;

function onOutside(e) {
  if (current && !current.contains(e.target)) closeMenu();
}
function onKey(e) {
  if (e.key === 'Escape') closeMenu();
}

export function closeMenu() {
  if (!current) return;
  current.remove();
  current = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
}

/**
 * anchor: an element (menu opens below it) or {x, y} in client coordinates.
 * items: '-' | {header} | {label, icon?, hint?, disabled?, run}
 */
export function showMenu(anchor, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') menu.append(h('div', { class: 'menu-sep' }));
    else if (it.header) menu.append(h('div', { class: 'menu-header' }, it.header));
    else {
      menu.append(h('button', {
        class: 'menu-item', role: 'menuitem', disabled: !!it.disabled,
        onclick: () => { closeMenu(); it.run(); },
      },
      h('span', { class: 'menu-icon', html: it.icon || '' }),
      h('span', { class: 'menu-label' }, it.label),
      it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null));
    }
  }
  document.body.append(menu);
  let x, y;
  if (anchor instanceof Element) {
    const r = anchor.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 3;
  } else ({ x, y } = anchor);
  const mr = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - mr.width - 6)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - mr.height - 6)) + 'px';
  current = menu;
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
}
