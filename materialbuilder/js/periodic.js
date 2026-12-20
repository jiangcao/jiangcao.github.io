// Interactive periodic table + element information card.
import { ELEMENTS, CATEGORIES, element } from './elements.js';

export function createPeriodicTable(container, { onPick } = {}) {
  container.classList.add('ptable');
  container.innerHTML = '';
  const cells = new Map();
  for (const e of ELEMENTS) {
    const b = document.createElement('button');
    b.className = `pt-cell cat-${e.category}`;
    b.style.gridRow = e.row >= 9 ? e.row + 0 : e.row;
    b.style.gridColumn = e.col;
    b.textContent = e.symbol;
    b.title = `${e.z} · ${e.name}`;
    b.addEventListener('click', () => onPick?.(e.symbol));
    container.appendChild(b);
    cells.set(e.symbol, b);
  }
  // placeholders pointing at the f-block rows
  for (const [row, txt] of [[6, '57–71'], [7, '89–103']]) {
    const d = document.createElement('div');
    d.className = 'pt-cell pt-ph';
    d.style.gridRow = row;
    d.style.gridColumn = 3;
    d.textContent = '•';
    d.title = txt;
    container.appendChild(d);
  }
  const gap = document.createElement('div');
  gap.className = 'pt-gap';
  gap.style.gridRow = 8;
  gap.style.gridColumn = '1 / span 18';
  container.appendChild(gap);

  let current = null, marked = new Set(), present = new Set();
  return {
    setCurrent(sym) {
      if (current) cells.get(current)?.classList.remove('current');
      current = sym;
      cells.get(sym)?.classList.add('current');
    },
    setMarked(symbols) {
      for (const s of marked) cells.get(s)?.classList.remove('marked');
      marked = new Set(symbols);
      for (const s of marked) {
        const c = cells.get(s);
        if (!c) continue;
        c.classList.remove('marked');
        void c.offsetWidth; // restart the pulse animation
        c.classList.add('marked');
      }
    },
    setPresent(symbols) {
      for (const s of present) cells.get(s)?.classList.remove('present');
      present = new Set(symbols);
      for (const s of present) cells.get(s)?.classList.add('present');
    },
  };
}

export function elementCardHTML(sym) {
  const e = element(sym);
  if (!e.z) return '<div class="ecard-empty">Unknown element</div>';
  const row = (k, val) => `<div class="kv"><span>${k}</span><b>${val}</b></div>`;
  const cfg = e.config.replace(/([spdf])(\d+)/g, '$1<sup>$2</sup>');
  return `
    <div class="ecard">
      <div class="etile cat-${e.category}">
        <span class="ez">${e.z}</span>
        <span class="esym">${e.symbol}</span>
        <span class="emass">${e.mass}</span>
      </div>
      <div class="einfo">
        <div class="ename">${e.name}</div>
        <div class="ecat"><i class="dot cat-${e.category}"></i>${CATEGORIES[e.category]}</div>
        <div class="epos">Period ${e.period}${e.group ? ` · Group ${e.group}` : ' · f-block'}</div>
      </div>
    </div>
    <div class="egrid">
      ${row('Electron config.', cfg)}
      ${row('Electronegativity', e.en ?? '—')}
      ${row('Covalent radius', `${e.covalent.toFixed(2)} Å`)}
      ${row('van der Waals radius', `${e.vdw.toFixed(2)} Å`)}
      ${row('Typical valence', e.valence)}
      ${row('Atomic mass', `${e.mass} u`)}
    </div>`;
}

export function legendHTML() {
  return Object.entries(CATEGORIES)
    .map(([k, label]) => `<span class="lg"><i class="dot cat-${k}"></i>${label}</span>`)
    .join('');
}
