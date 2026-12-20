// Page side of the Python runtime: starts the Pyodide worker on first use, runs workflow
// scripts, streams their output, and can stop a running script.

export class PyClient {
  constructor() {
    this.worker = null;
    this.pending = new Map();
    this.seq = 0;
    this.listener = null; // ({type: 'stdout'|'stderr'|'status', text}) => void
  }

  get loaded() { return !!this.worker; }

  start() {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./python.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'stdout' || m.type === 'stderr' || m.type === 'status') {
        this.listener?.(m);
        return;
      }
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id);
      if (m.type === 'error') job.reject(new Error(m.message));
      else job.resolve(m);
    };
    w.onerror = (e) => {
      e.preventDefault();
      const err = new Error(e.message || 'The Python worker failed to start.');
      for (const job of this.pending.values()) job.reject(err);
      this.pending.clear();
      this.worker = null;
    };
    this.worker = w;
    return w;
  }

  call(msg) {
    const w = this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ id, ...msg });
    });
  }

  /** Run a workflow script. current: the app's model (JSON text) for ns.current(). */
  run(code, current, filename, materials = '[]') {
    return this.call({ type: 'run', code, current, filename, materials });
  }

  /** Python workflow script that rebuilds the given model (JSON text). */
  async exportScript(modelJson) {
    return (await this.call({ type: 'export', model: modelJson })).script;
  }

  /** Stop a running script (the Python runtime restarts on the next run). */
  stop() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const err = Object.assign(new Error('Script stopped.'), { stopped: true });
    for (const job of this.pending.values()) job.reject(err);
    this.pending.clear();
  }
}
