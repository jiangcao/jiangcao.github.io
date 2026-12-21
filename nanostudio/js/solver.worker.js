// Solver worker: runs the Schrödinger–Poisson backend (Python package nanosolve) in this
// browser with Pyodide (CPython compiled to WebAssembly), for when no solver server answers.
// nanosolve runs on NumPy/SciPy here (no JAX in the browser); results match the server's.
//
// Messages in:  {id, type: 'solve', body} | {id, type: 'kp', body} | {id, type: 'export', job, point}
// Messages out: {id, type: 'log', line} while solving, then {id, type: 'done', ...} or {id, type: 'error', message};
//               {type: 'status', text} while Python loads.
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/';
// Keep in step with solver/nanosolve (tests/test_api.py checks the list).
export const NANOSOLVE_FILES = [
  '__init__.py', 'constants.py', 'eigen.py', 'export.py', 'fermi.py', 'geometry.py', 'mesh.py',
  'poisson.py', 'quantum.py', 'scsp.py', 'symmetry.py', 'xp.py',
  'kp/__init__.py', 'kp/discretize.py', 'kp/models.py', 'kp/params.py', 'kp/table.py',
];

let pyodide = null;
let ready = null;
let current = null;      // id of the request being solved (for log lines)

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function init() {
  post({ type: 'status', text: 'Loading Python and SciPy in this browser (the first time downloads about 40 MB)…' });
  const { loadPyodide } = await import(`${PYODIDE}pyodide.mjs`);
  pyodide = await loadPyodide({ indexURL: PYODIDE });
  await pyodide.loadPackage(['numpy', 'scipy']);
  const root = '/home/pyodide/nanosolve';
  pyodide.FS.mkdirTree(`${root}/kp`);
  await Promise.all(NANOSOLVE_FILES.map(async (f) => {
    const res = await fetch(new URL(`../py/nanosolve/${f}`, import.meta.url));
    if (!res.ok) throw new Error(`Could not load the solver (${f}: HTTP ${res.status})`);
    pyodide.FS.writeFile(`${root}/${f}`, await res.text());
  }));
  pyodide.registerJsModule('_solver_js', { log: (line) => post({ type: 'log', id: current, line }) });
  pyodide.runPython(`
import json, sys, time
sys.path.insert(0, "/home/pyodide")
import nanosolve
from nanosolve.scsp import RequestError, kp_defaults, simulate, validate_request
from nanosolve.export import npz_bytes
from nanosolve.kp.params import ModelError
import _solver_js

_kept = {}

def _solve(body_json, job):
    req = validate_request(json.loads(body_json))
    t0 = time.time()
    def progress(msg, **info):
        _solver_js.log(f"{time.time() - t0:6.1f} s  {msg}")
    keep = {}
    r = simulate(req["model"], req.get("materials"), progress=progress, mesh=req.get("mesh"), keep=keep,
                 **(req.get("settings") or {}))
    _kept.clear()
    _kept[job] = keep.get("export")
    return json.dumps(r, allow_nan=False)

def _kp(body_json):
    return json.dumps(kp_defaults(json.loads(body_json)), allow_nan=False)

def _export(job, point):
    snap = _kept.get(job)
    if snap is None:
        raise KeyError("the matrices of this study are no longer kept; compute it again")
    return npz_bytes(snap, int(point))
`);
  const backend = pyodide.runPython('from nanosolve.xp import BACKEND; BACKEND');
  post({ type: 'status', text: `Python ${pyodide.runPython('import sys; sys.version.split()[0]')} with ${backend} ready in this browser.` });
}

/** Python exceptions as short messages: solver errors as they are, anything else with its type. */
function message(err) {
  const text = String(err?.message || err);
  const m = /(\w+(?:Error|Exception)): ([^\n]*)\s*$/.exec(text.trim());
  if (!m) return text;
  return ['RequestError', 'ModelError', 'ValueError', 'KeyError'].includes(m[1]) ? m[2].replace(/^'|'$/g, '') : `${m[1]}: ${m[2]}`;
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    ready ||= init();
    await ready;
    if (type === 'solve') {
      current = id;
      const json = pyodide.globals.get('_solve')(JSON.stringify(e.data.body), e.data.job);
      post({ id, type: 'done', result: JSON.parse(json) });
    } else if (type === 'kp') {
      post({ id, type: 'done', result: JSON.parse(pyodide.globals.get('_kp')(JSON.stringify(e.data.body))) });
    } else if (type === 'export') {
      const py = pyodide.globals.get('_export')(e.data.job, e.data.point);
      const bytes = py.toJs();
      py.destroy();
      post({ id, type: 'done', bytes: bytes.buffer }, [bytes.buffer]);
    } else throw new Error(`unknown request ${type}`);
  } catch (err) {
    if (!pyodide) ready = null;      // loading failed: try again next time
    post({ id, type: 'error', message: message(err) });
  } finally {
    current = null;
  }
};
