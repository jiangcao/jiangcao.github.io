// Python panel: edit and run workflow scripts, see their output, save and open .py files.
import { h, download, timeStamp } from '../util.js';
import { CodeEditor } from './codeEditor.js';
import { showMenu } from './menu.js';
import { ICONS } from './icons.js';

const LS_KEY = 'nanostudio.script.v1';

export const EXAMPLES = [
  { file: 'nanosheet_study.py', label: 'Nanosheet device', hint: 'Template, edit, mesh, print statistics' },
  { file: 'custom_finfet.py', label: 'FinFET from scratch', hint: 'Build every part with add_block / add_wrap' },
  { file: 'corner_radius_sweep.py', label: 'Corner-radius sweep', hint: 'Loop over designs and compare meshes' },
  { file: 'edit_current_model.py', label: 'Edit the open model', hint: 'ns.current(): change what is on screen' },
];

export class PythonPanel {
  /** host: the panel body element. api: { store, py, log(text, level), openModel(json, mesh) } */
  constructor(host, api) {
    this.api = api;
    this.running = false;
    const saved = (() => { try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch { return null; } })();
    this.filename = saved?.filename || 'workflow.py';
    this.dirty = !!saved?.dirty;

    this.status = h('span', { class: 'py-status' }, 'Python loads on the first run');
    this.fileLabel = h('span', { class: 'py-file' });
    const tb = (label, icon, title, onclick, cls = '') =>
      h('button', { class: `pybtn ${cls}`, type: 'button', title, onclick },
        h('span', { class: 'pyicon', html: ICONS[icon] || icon }), label);
    this.runBtn = tb('Run', 'run', 'Run the script (Ctrl/⌘ Enter)', () => this.run(), 'run');
    this.stopBtn = tb('Stop', 'stop', 'Stop the running script', () => this.stop());
    this.stopBtn.disabled = true;
    const exBtn = tb('Examples', 'book', 'Load an example workflow', () => showMenu(exBtn, [
      { header: 'Example workflows' },
      ...EXAMPLES.map((x) => ({ label: x.label, hint: x.hint, icon: ICONS.python, run: () => this.loadExample(x.file) })),
    ]));
    const toolbar = h('div', { class: 'py-toolbar' },
      this.runBtn, this.stopBtn, h('span', { class: 'tsep' }),
      tb('New', 'newDoc', 'New script', () => this.newScript()),
      tb('Open', 'open', 'Open a .py workflow', () => this.api.openFile()),
      tb('Save', 'save', 'Save the script as a .py file (Ctrl/⌘ S in the editor)', () => this.save()),
      tb('Model → Script', 'export', 'Write the current model as a Python script', () => this.exportModel()),
      exBtn, h('span', { class: 'tsep' }), this.fileLabel, this.status);

    this.output = h('pre', { class: 'py-output', 'aria-live': 'polite' });
    const outHead = h('div', { class: 'py-outhead' }, h('span', null, 'Output'),
      h('button', { class: 'tbtn', type: 'button', title: 'Clear output', html: ICONS.broom, onclick: () => this.output.replaceChildren() }));
    const edWrap = h('div', { class: 'py-editor' });
    host.append(toolbar, h('div', { class: 'py-split' }, edWrap, h('div', { class: 'py-out' }, outHead, this.output)));
    this.editor = new CodeEditor(edWrap, {
      value: saved?.code ?? '',
      onChange: () => { this.dirty = true; this.persist(); },
      onRun: () => this.run(),
      onSave: () => this.save(),
    });
    if (!saved?.code) this.loadExample(EXAMPLES[0].file, true);
    this.updateFile();
    api.py.listener = (m) => {
      if (m.type === 'status') this.setStatus(m.text);
      else this.print(m.text, m.type === 'stderr' ? 'err' : '');
    };
  }

  persist() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ code: this.editor.value, filename: this.filename, dirty: this.dirty })); } catch { /* full */ }
    this.updateFile();
  }

  updateFile() {
    this.fileLabel.textContent = this.filename + (this.dirty ? ' •' : '');
    this.fileLabel.title = this.dirty ? 'Unsaved changes' : 'Saved';
  }

  setStatus(text) { this.status.textContent = text; }

  print(text, cls = '') {
    const line = h('span', { class: cls }, text.endsWith('\n') ? text : text + '\n');
    this.output.append(line);
    this.output.scrollTop = this.output.scrollHeight;
  }

  confirmDiscard() {
    return !this.dirty || !this.editor.value.trim() || window.confirm(`Replace “${this.filename}”? Unsaved changes will be lost.`);
  }

  setScript(filename, code, dirty = false) {
    this.filename = filename;
    this.editor.value = code;
    this.dirty = dirty;
    this.persist();
  }

  newScript() {
    if (!this.confirmDiscard()) return;
    this.setScript('workflow.py', 'import nanostudio as ns\n\nm = ns.Model("MyDevice")\n\n\nns.show(m)\n', true);
    this.editor.focus();
  }

  /** Open a .py file's text in the editor. */
  openText(filename, code) {
    if (!this.confirmDiscard()) return false;
    this.setScript(filename, code);
    this.api.log(`Opened workflow ${filename}. Press Run to execute it.`);
    return true;
  }

  async loadExample(file, quiet = false) {
    if (!quiet && !this.confirmDiscard()) return;
    try {
      const res = await fetch(new URL(`../../py/examples/${file}`, import.meta.url));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.setScript(file, await res.text());
      if (!quiet) this.api.log(`Loaded example ${file}. Press Run to execute it.`);
    } catch (err) {
      this.api.log(`Could not load example ${file}: ${err.message}`, 'error');
    }
  }

  save() {
    download(this.filename, new Blob([this.editor.value], { type: 'text/x-python' }));
    this.dirty = false;
    this.persist();
    this.api.log(`Saved workflow ${this.filename}.`, 'ok');
  }

  async exportModel() {
    if (!this.confirmDiscard()) return;
    this.setStatus('Writing the model as Python…');
    try {
      const code = await this.api.py.exportScript(JSON.stringify(this.api.store.exportModel()));
      const name = `${this.api.store.model.name}.py`;
      this.setScript(name, code, true);
      this.setStatus('Model written as a script. Run it to rebuild the model.');
      this.api.log(`Wrote the model “${this.api.store.model.name}” as a Python workflow (${name}).`, 'ok');
    } catch (err) {
      this.setStatus('');
      this.print(err.message, 'err');
    }
  }

  async run() {
    if (this.running) return;
    this.running = true;
    this.runBtn.disabled = true;
    this.stopBtn.disabled = false;
    this.print(`── ${timeStamp()}  run ${this.filename} ──`, 'muted');
    this.setStatus(this.api.py.loaded ? 'Running…' : 'Starting Python…');
    const t0 = performance.now();
    try {
      const r = await this.api.py.run(this.editor.value, JSON.stringify(this.api.store.exportModel()), this.filename, this.api.materials());
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      this.setStatus(`Finished in ${secs} s`);
      if (r.model) {
        this.api.openModel(r.model, r.mesh, this.filename);
        this.print(`Model shown in the app${r.mesh ? ' with its mesh' : ''}.`, 'muted');
      } else this.print('(The script did not create a model, so the app is unchanged.)', 'muted');
    } catch (err) {
      this.setStatus(err.stopped ? 'Stopped' : 'Error');
      this.print(err.message, err.stopped ? 'muted' : 'err');
      if (!err.stopped) this.api.log(`Workflow ${this.filename} failed: ${lastLine(err.message)}`, 'error');
    } finally {
      this.running = false;
      this.runBtn.disabled = false;
      this.stopBtn.disabled = true;
    }
  }

  stop() {
    this.api.py.stop();
  }
}

function lastLine(text) {
  const lines = String(text).trim().split('\n');
  return lines[lines.length - 1];
}
