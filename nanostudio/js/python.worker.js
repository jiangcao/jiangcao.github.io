// Python worker: runs workflow scripts with Pyodide (CPython compiled to WebAssembly).
// It loads the same `nanostudio` package that is installed locally (web/py/nanostudio), and
// lets the package call the app's mesher (mesher.js runs here directly, off the main thread).
import { meshModel } from './mesher.js';

const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/';
const PACKAGE = ['__init__.py', 'materials.py', 'profile.py', 'templates.py', 'model.py', 'script.py'];

let pyodide = null;
let ready = null;
let lastMesh = null; // { json, mesh } of the latest m.mesh.build()

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function init() {
  post({ type: 'status', text: 'Loading Python (the first run downloads about 10 MB)…' });
  const { loadPyodide } = await import(`${PYODIDE}pyodide.mjs`);
  pyodide = await loadPyodide({ indexURL: PYODIDE });
  pyodide.setStdout({ batched: (text) => post({ type: 'stdout', text }) });
  pyodide.setStderr({ batched: (text) => post({ type: 'stderr', text }) });
  pyodide.FS.mkdirTree('/home/pyodide/nanostudio');
  for (const f of PACKAGE) {
    const res = await fetch(new URL(`../py/nanostudio/${f}`, import.meta.url));
    if (!res.ok) throw new Error(`Could not load the nanostudio package (${f}: HTTP ${res.status})`);
    pyodide.FS.writeFile(`/home/pyodide/nanostudio/${f}`, await res.text());
  }
  pyodide.registerJsModule('_nanostudio_js', {
    // Called by Model.mesh.build(): mesh synchronously here and keep it for the app.
    mesh(json) {
      const model = JSON.parse(json);
      const mesh = meshModel(model);
      lastMesh = { json, mesh };
      const st = mesh.stats;
      return JSON.stringify({
        tetrahedra: st.tets, vertices: st.vertices, domains: st.domains,
        max_element_size: mesh.h, min_quality: +st.qmin.toFixed(4), mean_quality: +st.qavg.toFixed(4),
        graded_sections: st.graded, time_ms: Math.round(st.time),
      });
    },
  });
  pyodide.runPython('import sys\nsys.path.insert(0, "/home/pyodide")\nimport nanostudio');
  post({ type: 'status', text: `Python ${pyodide.runPython('import sys; sys.version.split()[0]')} ready.` });
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    ready ||= init();
    await ready;
    const ns = pyodide.pyimport('nanostudio');
    if (type === 'run') {
      lastMesh = null;
      ns._reset_app_state(e.data.current ?? null, e.data.materials ?? '[]');
      const globals = pyodide.globals.get('dict')();
      globals.set('__name__', '__main__');
      const t0 = performance.now();
      await pyodide.runPythonAsync(e.data.code, { globals, filename: e.data.filename || 'workflow.py' });
      globals.destroy();
      const model = ns._app_result() ?? null;
      // Hand over the mesh if it belongs to the model being shown.
      const mesh = lastMesh && model === lastMesh.json ? lastMesh.mesh : null;
      const transfer = mesh ? mesh.domains.flatMap((d) => [d.nodes.buffer, d.tets.buffer, d.quality.buffer, d.adj.buffer, d.hist.buffer]) : [];
      lastMesh = null;
      post({ id, type: 'done', model, mesh, time: performance.now() - t0 }, transfer);
    } else if (type === 'export') {
      const script = ns.Model.from_json(e.data.model).to_script();
      post({ id, type: 'done', script });
    } else if (type === 'eval') {
      // For tests: run code and return the value of the last expression as a string.
      const globals = pyodide.globals.get('dict')();
      const value = await pyodide.runPythonAsync(e.data.code, { globals });
      post({ id, type: 'done', value: value == null ? null : String(value) });
      globals.destroy();
    }
  } catch (err) {
    post({ id, type: 'error', message: cleanTraceback(String(err.message || err)) });
  }
};

/** Drop Pyodide's own frames from a Python traceback, keeping the script's and the package's. */
function cleanTraceback(text) {
  const out = [];
  let skip = false;
  for (const line of text.split('\n')) {
    if (/^ {2}File "/.test(line)) skip = line.includes('/lib/python');
    else if (!line.startsWith('  ')) skip = false;
    if (!skip) out.push(line);
  }
  return out.join('\n');
}
