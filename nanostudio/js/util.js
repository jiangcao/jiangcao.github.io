// Small DOM and formatting helpers shared by the whole app.

export const $ = (sel, root = document) => root.querySelector(sel);

/** Hyperscript: h('div', {class:'x', onclick: fn}, child, ...) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
export const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };

/** 1e20 -> "1.0×10²⁰" */
export function fmtSci(v, digits = 1) {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(v)) + 1e-12);
  const m = v / 10 ** e;
  const sup = String(e).split('').map((c) => SUP[c]).join('');
  return `${m.toFixed(digits)}×10${sup}`;
}

/** Compact human-readable number. */
export function fmtNum(v, sig = 4) {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) return fmtSci(v, 2);
  return String(+v.toPrecision(sig));
}

/** Number -> text for an editable field. */
export function fmtInput(v) {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-4)) {
    return v.toExponential(3).replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  return String(+v.toPrecision(7));
}

/** Parse a number or a small arithmetic expression such as "20/2+1.5" or "1e20". */
export function parseNum(src) {
  const s = String(src).trim().replace(/\s+/g, '');
  if (!s) return NaN;
  let i = 0;
  const peek = () => s[i];
  const num = () => {
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (!m) throw new Error('number expected');
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const factor = () => {
    const c = peek();
    if (c === '-') { i++; return -factor(); }
    if (c === '+') { i++; return factor(); }
    let v;
    if (c === '(') {
      i++;
      v = expr();
      if (peek() !== ')') throw new Error(') expected');
      i++;
    } else v = num();
    if (peek() === '^') { i++; v = v ** factor(); }
    return v;
  };
  const term = () => {
    let v = factor();
    while (peek() === '*' || peek() === '/') {
      const op = s[i++];
      const r = factor();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  function expr() {
    let v = term();
    while (peek() === '+' || peek() === '-') {
      const op = s[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  try {
    const v = expr();
    return i === s.length ? v : NaN;
  } catch {
    return NaN;
  }
}

/** Trigger a browser download of a Blob or data URL. */
export function download(filename, data) {
  const url = typeof data === 'string' ? data : URL.createObjectURL(data);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function timeStamp(d = new Date()) {
  return d.toTimeString().slice(0, 8);
}
