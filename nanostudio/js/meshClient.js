// Page side of meshing: a small pool of Web Workers, reuse of unchanged domains, progress,
// cancel, and a fallback to meshing on the page if workers cannot start.
import { meshSettings, domainKey, meshStats, meshParts, MAX_TETS } from './mesher.js';
import { sectionKey } from './section.js';
import { partVolume } from './shapes.js';

const cancelled = () => Object.assign(new Error('Meshing cancelled.'), { cancelled: true });

export class MeshClient {
  constructor() {
    this.cache = new Map(); // domainKey -> domain from the last build
    this.pool = null;
    this.pending = new Map();
    this.seq = 0;
    this.workersFailed = false;
  }

  get poolSize() {
    return Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));
  }

  startPool() {
    if (this.pool) return this.pool;
    this.pool = Array.from({ length: this.poolSize }, () => {
      const w = new Worker(new URL('./mesh.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => {
        const job = this.pending.get(e.data.id);
        if (!job) return;
        if (e.data.type === 'progress') job.progress(e.data);
        else {
          this.pending.delete(e.data.id);
          if (e.data.type === 'error') job.reject(new Error(e.data.message));
          else job.resolve(e.data);
        }
      };
      w.onerror = (e) => {
        e.preventDefault();
        for (const [id, job] of this.pending) {
          if (job.worker === w) {
            this.pending.delete(id);
            job.reject(Object.assign(new Error(e.message || 'Mesh worker failed to start.'), { workerFailure: true }));
          }
        }
      };
      return w;
    });
    return this.pool;
  }

  call(worker, msg, progress) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { worker, resolve, reject, progress });
      worker.postMessage({ id, ...msg });
    });
  }

  /**
   * Conforming triangle mesh of the cut x = x0 (cutmesh.js), built in a worker.
   * opts: { h, cf, growth, relax, hq, semiParts, condParts: [part ids], symmetry, radial }.
   */
  async cut(model, x0, opts) {
    const plain = { parts: model.parts.map((p) => ({ ...p })) };
    if (!this.workersFailed) {
      try {
        const w = this.startPool()[0];
        const res = await this.call(w, { type: 'cut', model: plain, x0, opts }, () => {});
        return res.mesh;
      } catch (err) {
        if (!err.workerFailure) throw err;
        this.workersFailed = true;
      }
    }
    const { meshCut } = await import('./cutmesh.js');
    const semi = new Set(opts.semiParts || []);
    const cond = new Set(opts.condParts || []);
    return meshCut(plain, x0, { ...opts, isSemi: (part) => semi.has(part.id), isCond: (part) => cond.has(part.id) });
  }

  /** Stop a running build. */
  cancel() {
    if (this.pool) this.pool.forEach((w) => w.terminate());
    this.pool = null;
    for (const job of this.pending.values()) job.reject(cancelled());
    this.pending.clear();
  }

  /**
   * Mesh the model. onProgress(fraction, label). Domains whose shape, position and mesh
   * settings are unchanged since the last build are reused as they are.
   */
  async build(model, onProgress = () => {}) {
    const t0 = performance.now();
    const s = meshSettings(model);
    const parts = model.parts;
    const keys = parts.map((p) => domainKey(p, s));
    const todo = [];
    let reusedTets = 0;
    parts.forEach((p, i) => {
      const d = this.cache.get(keys[i]);
      if (d) reusedTets += d.nTets;
      else todo.push(i);
    });
    let fresh = new Map();
    let timing = { section: 0, sweep: 0, quality: 0, adjacency: 0, reusedSections: 0 };
    let workers = 0;
    if (todo.length) {
      let done = false;
      if (!this.workersFailed && typeof Worker !== 'undefined') {
        try {
          ({ fresh, timing, workers } = await this.runWorkers(parts, todo, s, reusedTets, onProgress));
          done = true;
        } catch (err) {
          if (err.cancelled || err.tooBig || !err.workerFailure) throw err;
          console.warn('Mesh workers unavailable, meshing on the page instead:', err);
          this.workersFailed = true;
          this.cancel();
        }
      }
      if (!done) {
        onProgress(0, 'Meshing…');
        await new Promise((r) => setTimeout(r, 30));
        const out = meshParts(todo.map((i) => parts[i]), s);
        out.domains.forEach((d, k) => fresh.set(todo[k], d));
        timing = out.timing;
        const total = reusedTets + out.domains.reduce((a, d) => a + d.nTets, 0);
        if (total > MAX_TETS) throw tooBig(total);
      }
    }
    const domains = parts.map((p, i) => {
      if (fresh.has(i)) return fresh.get(i);
      return { ...this.cache.get(keys[i]), partId: p.id };
    });
    this.cache = new Map(keys.map((k, i) => [k, domains[i]]));
    const time = performance.now() - t0;
    return {
      h: s.h, cf: s.cf, settings: s, domains,
      stats: meshStats(domains, { time, timing, reused: parts.length - todo.length, workers }),
    };
  }

  async runWorkers(parts, todo, s, reusedTets, onProgress) {
    const pool = this.startPool();
    // Group parts with the same cross-section so each shape is meshed by one worker only,
    // then spread the groups over the workers, biggest first.
    const groups = new Map();
    for (const i of todo) {
      const k = sectionKey(parts[i], s.h, s);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    }
    const cost = (i) => 1 + partVolume(parts[i]) / s.h ** 3;
    const load = pool.map(() => 0);
    const assign = pool.map(() => []);
    for (const g of [...groups.values()].sort((a, b) => b.reduce((x, i) => x + cost(i), 0) - a.reduce((x, i) => x + cost(i), 0))) {
      const w = load.indexOf(Math.min(...load));
      assign[w].push(...g);
      load[w] += g.reduce((x, i) => x + cost(i), 0);
    }
    const busy = assign.map((a, w) => [w, a]).filter(([, a]) => a.length);
    // overall progress: phase 1 (cross-sections) is the first half, phase 2 (sweep) the second
    const frac = new Map(busy.map(([w]) => [w, 0]));
    const report = (w, phase, label) => (m) => {
      frac.set(w, (phase + m.i / Math.max(m.n, 1)) / 2);
      onProgress([...frac.values()].reduce((a, b) => a + b, 0) / frac.size, m.label || label);
    };
    const plans = await Promise.all(busy.map(([w, a]) =>
      this.call(pool[w], { type: 'plan', parts: a.map((i) => parts[i]), s }, report(w, 0))));
    const total = reusedTets + plans.reduce((sum, p) => sum + p.counts.reduce((x, c) => x + c, 0), 0);
    if (total > MAX_TETS) throw tooBig(total);
    const results = await Promise.all(busy.map(([w, a]) =>
      this.call(pool[w], { type: 'mesh', parts: a.map((i) => parts[i]), s }, report(w, 1))));
    const fresh = new Map();
    const timing = { section: 0, sweep: 0, quality: 0, adjacency: 0, reusedSections: 0 };
    busy.forEach(([, a], k) => {
      results[k].domains.forEach((d, j) => fresh.set(a[j], d));
      // per-worker times run in parallel: report the slowest worker for each phase
      timing.section = Math.max(timing.section, plans[k].time);
      timing.reusedSections += plans[k].reused;
      for (const key of ['sweep', 'quality', 'adjacency']) timing[key] = Math.max(timing[key], results[k].timing[key]);
    });
    return { fresh, timing, workers: busy.length };
  }
}

function tooBig(n) {
  return Object.assign(new Error(
    `This element size would create about ${Math.round(n).toLocaleString('en-US')} tetrahedra `
    + `(limit ${MAX_TETS.toLocaleString('en-US')}). Choose a coarser element size.`), { tooBig: true });
}
