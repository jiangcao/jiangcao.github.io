// Mesh worker: builds cross-sections and swept tetrahedral meshes off the page's main thread.
// Each worker keeps its own cache of 2-D cross-sections, so identical shapes (and parts that
// only moved) are not remeshed. Results come back as transferable typed arrays (no copying).
import { meshParts, sweepLayers } from './mesher.js';
import { section2d, sectionKey, sweepLength } from './section.js';
import { meshCut } from './cutmesh.js';

const sections = new Map();

self.onmessage = (e) => {
  const { id, type, parts, s } = e.data;
  const progress = (i, n, label) => self.postMessage({ id, type: 'progress', i, n, label });
  try {
    if (type === 'plan') {
      // Phase 1: cross-sections (the expensive, cached part) and element counts.
      const t0 = performance.now();
      let reused = 0;
      const counts = parts.map((part, i) => {
        progress(i, parts.length, `Cross-section: ${part.name}`);
        const key = sectionKey(part, s.h, s);
        let sec = sections.get(key);
        if (sec) reused++;
        else {
          sec = section2d(part, s.h, s);
          sections.set(key, sec);
        }
        return (sec.tris.length / 3) * sweepLayers(sweepLength(part), s.h) * 3;
      });
      if (sections.size > 400) sections.clear();
      self.postMessage({ id, type: 'planned', counts, time: performance.now() - t0, reused });
    } else if (type === 'cut') {
      // Triangle mesh of the cross-section x = x0, for the Schrödinger–Poisson solver.
      const { model, x0, opts } = e.data;
      const semi = new Set(opts.semiParts || []);
      const cond = new Set(opts.condParts || []);
      const m = meshCut(model, x0, { ...opts, isSemi: (part) => semi.has(part.id), isCond: (part) => cond.has(part.id) });
      self.postMessage({ id, type: 'cut', mesh: m });
    } else if (type === 'mesh') {
      // Phase 2: sweep, quality and face neighbours.
      const { domains, timing } = meshParts(parts, s, { sections, progress });
      const transfer = domains.flatMap((d) => [d.nodes.buffer, d.tets.buffer, d.quality.buffer, d.adj.buffer, d.hist.buffer]);
      self.postMessage({ id, type: 'done', domains, timing }, transfer);
    }
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err.message || String(err) });
  }
};
