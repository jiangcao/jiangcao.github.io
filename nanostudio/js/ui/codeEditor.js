// A small Python code editor: a textarea over a syntax-highlighted copy, with line numbers,
// indentation help and keyboard shortcuts. No dependencies.
import { h } from '../util.js';

const KEYWORDS = new Set(('False None True and as assert async await break class continue def del elif else except '
  + 'finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case').split(' '));
const BUILTINS = new Set(('print range len list dict tuple set str int float bool abs min max sum round zip enumerate '
  + 'sorted reversed open isinstance type super map filter any all repr format').split(' '));

const TOKEN = /(#[^\n]*)|([rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|(\b\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?\b|\.\d+(?:[eE][+-]?\d+)?)|(@[\w.]+)|([A-Za-z_]\w*)/g;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function highlightPython(src) {
  let out = '';
  let last = 0;
  let prevWord = '';
  TOKEN.lastIndex = 0;
  for (let m; (m = TOKEN.exec(src));) {
    out += esc(src.slice(last, m.index));
    last = TOKEN.lastIndex;
    const [tok, com, str, num, deco, word] = m;
    if (com) out += `<span class="tk-com">${esc(tok)}</span>`;
    else if (str) out += `<span class="tk-str">${esc(tok)}</span>`;
    else if (num) out += `<span class="tk-num">${esc(tok)}</span>`;
    else if (deco) out += `<span class="tk-deco">${esc(tok)}</span>`;
    else if (word) {
      const cls = KEYWORDS.has(word) ? 'tk-kw'
        : prevWord === 'def' || prevWord === 'class' ? 'tk-def'
          : BUILTINS.has(word) ? 'tk-bi'
            : word === 'ns' || word === 'nanostudio' ? 'tk-ns'
              : src[last] === '(' ? 'tk-call' : '';
      out += cls ? `<span class="${cls}">${tok}</span>` : tok;
      prevWord = word;
      continue;
    }
    prevWord = '';
  }
  return out + esc(src.slice(last)) + '\n';
}

export class CodeEditor {
  /** opts: { value, onChange(text), onRun(), onSave() } */
  constructor(parent, opts = {}) {
    this.opts = opts;
    this.lineNums = h('div', { class: 'ce-lines' });
    this.gutter = h('div', { class: 'ce-gutter', 'aria-hidden': 'true' }, this.lineNums);
    this.pre = h('pre', { class: 'ce-highlight', 'aria-hidden': 'true' });
    this.area = h('textarea', {
      class: 'ce-input', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off',
      'aria-label': 'Python script',
    });
    this.el = h('div', { class: 'ce' }, this.gutter, h('div', { class: 'ce-scroll' }, this.pre, this.area));
    parent.append(this.el);
    this.area.value = opts.value || '';
    this.area.addEventListener('input', () => this.changed());
    this.area.addEventListener('scroll', () => this.sync());
    this.area.addEventListener('keydown', (e) => this.key(e));
    this.render();
  }

  get value() { return this.area.value; }

  set value(text) {
    this.area.value = text;
    this.area.setSelectionRange(0, 0);
    this.area.scrollTop = 0;
    this.area.scrollLeft = 0;
    this.render();
  }

  focus() { this.area.focus({ preventScroll: true }); }

  changed() {
    this.render();
    this.opts.onChange?.(this.area.value);
  }

  render() {
    const text = this.area.value;
    this.pre.innerHTML = highlightPython(text);
    const lines = text.split('\n').length;
    if (this.lines !== lines) {
      this.lines = lines;
      this.lineNums.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n') + '\n';
    }
    this.sync();
  }

  sync() {
    this.pre.style.transform = `translate(${-this.area.scrollLeft}px, ${-this.area.scrollTop}px)`;
    this.lineNums.style.transform = `translateY(${-this.area.scrollTop}px)`;
  }

  /** Replace the selection (keeps the browser's undo history). */
  insert(text, selectStart, selectEnd) {
    this.area.focus();
    if (!document.execCommand('insertText', false, text)) {
      const { selectionStart: s, selectionEnd: t, value } = this.area;
      this.area.value = value.slice(0, s) + text + value.slice(t);
      this.area.selectionStart = this.area.selectionEnd = s + text.length;
      this.changed();
    }
    if (selectStart != null) {
      this.area.selectionStart = selectStart;
      this.area.selectionEnd = selectEnd;
    }
  }

  key(e) {
    const a = this.area;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); this.opts.onRun?.(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); this.opts.onSave?.(); return; }
    if (mod && e.key === '/') { e.preventDefault(); this.toggleComment(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: t, value } = a;
      const start = value.lastIndexOf('\n', s - 1) + 1;
      if (s === t && !e.shiftKey) { this.insert('    '); return; }
      const end = t > s && value[t - 1] === '\n' ? t - 1 : t;
      const block = value.slice(start, end);
      const out = e.shiftKey
        ? block.replace(/^ {1,4}/gm, '')
        : block.replace(/^/gm, '    ');
      a.selectionStart = start;
      a.selectionEnd = end;
      this.insert(out, start, start + out.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      const { selectionStart: s, value } = a;
      const line = value.slice(value.lastIndexOf('\n', s - 1) + 1, s);
      let indent = line.match(/^\s*/)[0];
      if (/:\s*(#.*)?$/.test(line)) indent += '    ';
      e.preventDefault();
      this.insert('\n' + indent);
    }
  }

  toggleComment() {
    const a = this.area;
    const { selectionStart: s, selectionEnd: t, value } = a;
    const start = value.lastIndexOf('\n', s - 1) + 1;
    const nl = value.indexOf('\n', t);
    const end = nl < 0 ? value.length : nl;
    const block = value.slice(start, end);
    const lines = block.split('\n');
    const commented = lines.filter((l) => l.trim()).every((l) => /^\s*#/.test(l));
    const out = lines.map((l) => (commented ? l.replace(/^(\s*)# ?/, '$1') : l.trim() ? l.replace(/^(\s*)/, '$1# ') : l)).join('\n');
    a.selectionStart = start;
    a.selectionEnd = end;
    this.insert(out, start, start + out.length);
  }
}
