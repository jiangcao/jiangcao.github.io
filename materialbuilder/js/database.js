// Open databases: OPTIMADE (crystals) and PubChem (molecules).
import { Structure } from './structure.js';
import { normalizeSymbol } from './elements.js';
import { parseSDF } from './parsers.js';
import { apiFetch, LOCKED } from './auth.js';

export const PROVIDERS = [
  { id: 'mp', name: 'Materials Project', url: 'https://optimade.materialsproject.org/v1' },
  { id: 'mc3d', name: 'Materials Cloud 3D (MC3D)', url: 'https://optimade.materialscloud.org/main/mc3d-pbesol-v2/v1' },
  { id: 'mc2d', name: 'Materials Cloud 2D materials (MC2D)', url: 'https://optimade.materialscloud.org/main/mc2d/v1' },
  { id: 'cod', name: 'Crystallography Open Database (experimental)', url: 'https://www.crystallography.net/cod/optimade/v1', noFormulaQuery: true, noSitesQuery: true, maxPage: 10 },
  { id: 'alexandria', name: 'Alexandria (PBE)', url: 'https://alexandria.icams.rub.de/pbe/v1', cors: true },
  { id: 'jarvis', name: 'JARVIS-DFT (NIST)', url: 'https://jarvis.nist.gov/optimade/jarvisdft/v1' },
  { id: 'oqmd', name: 'OQMD (can be slow)', url: 'https://oqmd.org/optimade/v1' },
];

// How remote requests are made:
//  'local'    server.py is serving the app and relays requests (all databases work)
//  'external' a CORS proxy URL is configured in <meta name="mb-proxy"> (e.g. the Cloudflare Worker in worker/)
//  'none'     static hosting (GitHub Pages): only databases that allow browser access (CORS) work
//  'locked'   server.py is there but the page has no access token
const LOCAL_PROXY = new URL('api/fetch', document.baseURI).href;
const EXTERNAL_PROXY = document.querySelector('meta[name="mb-proxy"]')?.content?.trim() || '';
let proxyMode = null;

export async function detectProxy() {
  if (proxyMode) return proxyMode;
  const r = await apiFetch(new URL('api/ping', document.baseURI).href).catch(() => null);
  if (r && r.headers.get('x-mb-proxy')) proxyMode = r.status === 401 ? 'locked' : 'local';
  else proxyMode = EXTERNAL_PROXY ? 'external' : 'none';
  return proxyMode;
}

/** Whether a provider can be queried in the current hosting mode. */
export function providerUsable(provider, mode) {
  return mode === 'local' || mode === 'external' || (mode === 'none' && !!provider.cors);
}

async function fetchRemote(url, kind = 'json', { cors = false } = {}) {
  const mode = await detectProxy();
  if (mode === 'locked') throw new Error(LOCKED);
  let r;
  try {
    if (mode === 'local') r = await apiFetch(`${LOCAL_PROXY}?url=${encodeURIComponent(url)}`);
    else if (mode === 'external' && !cors) r = await fetch(`${EXTERNAL_PROXY}?url=${encodeURIComponent(url)}`, { credentials: 'omit' });
    else r = await fetch(url, { credentials: 'omit' });
  }
  catch {
    throw new Error(mode === 'none'
      ? 'This database does not allow direct browser access. Run MaterialBuilder locally (python3 server.py) or configure a proxy.'
      : 'Network error — the database could not be reached.');
  }
  if (!r.ok) throw new Error(await errorText(r));
  return kind === 'json' ? r.json() : r.text();
}

async function errorText(r) {
  try {
    const t = await r.text();
    const j = JSON.parse(t);
    return j.errors?.[0]?.detail || j.errors?.[0]?.title || j.Fault?.Message || j.error || `HTTP ${r.status}`;
  } catch { return `HTTP ${r.status}`; }
}

// --- formula helpers ---
export function parseFormula(text) {
  const counts = {};
  const re = /([A-Z][a-z]?)(\d*)/g;
  let m, ok = false;
  const clean = text.replace(/\s+/g, '');
  while ((m = re.exec(clean))) {
    if (!m[1]) continue;
    ok = true;
    const sym = normalizeSymbol(m[1]);
    counts[sym] = (counts[sym] || 0) + (m[2] ? parseInt(m[2], 10) : 1);
  }
  return ok ? counts : null;
}

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

export function reducedFormula(counts) {
  const keys = Object.keys(counts).sort();
  const g = Object.values(counts).reduce((a, b) => gcd(a, b));
  return keys.map((k) => `${k}${counts[k] / g === 1 ? '' : counts[k] / g}`).join('');
}

export function hillFormula(counts) {
  const g = Object.values(counts).reduce((a, b) => gcd(a, b));
  let keys = Object.keys(counts).sort();
  if (counts.C) keys = ['C', ...(counts.H ? ['H'] : []), ...keys.filter((k) => k !== 'C' && k !== 'H')];
  return keys.map((k) => `${k}${counts[k] / g === 1 ? '' : counts[k] / g}`).join('');
}

/** Build an OPTIMADE filter from user input like "SiO2", "Si,O" or "Fe O". */
export function buildFilter(input, { exact = true, maxSites = 0 } = {}) {
  const t = input.trim();
  if (!t) throw new Error('Type a formula (e.g. TiO2) or elements (e.g. Li, Fe, P, O)');
  const parts = [];
  if (/[,\s-]/.test(t)) {
    // element list, e.g. "Li, Fe, P, O"
    const els = t.split(/[,\s-]+/).filter(Boolean).map(normalizeSymbol).filter((e) => e !== 'X');
    if (!els.length) throw new Error('No valid element symbols found');
    parts.push(`elements HAS ALL ${els.map((e) => `"${e}"`).join(',')}`);
    if (exact) parts.push(`nelements=${new Set(els).size}`);
  } else {
    const counts = parseFormula(t);
    if (!counts) throw new Error('Could not read that formula');
    parts.push(`chemical_formula_reduced="${reducedFormula(counts)}"`);
  }
  if (maxSites) parts.push(`nsites<=${maxSites}`);
  return parts.join(' AND ');
}

const FIELDS = ['chemical_formula_reduced', 'chemical_formula_descriptive', 'nsites', 'lattice_vectors',
  'cartesian_site_positions', 'species_at_sites', 'species', 'dimension_types', 'nelements'].join(',');

export async function optimadeSearch(provider, input, opts = {}) {
  let filter = buildFilter(input, provider.noSitesQuery ? { ...opts, maxSites: 0 } : opts);
  if (provider.noFormulaQuery && /chemical_formula_reduced/.test(filter)) {
    // e.g. COD only supports Hill formulas (C, H first, then alphabetical)
    filter = filter.replace(/chemical_formula_reduced="([^"]*)"/, (_, f) => `chemical_formula_hill="${hillFormula(parseFormula(f))}"`);
  }
  const limit = Math.min(opts.limit || 25, provider.maxPage || 100);
  const url = `${provider.url}/structures?filter=${encodeURIComponent(filter)}&page_limit=${limit}&response_fields=${FIELDS}`;
  const json = await fetchRemote(url, 'json', { cors: provider.cors });
  let data = (Array.isArray(json.data) ? json.data : []).slice(0, limit);
  if (provider.noSitesQuery && opts.maxSites) data = data.filter((d) => !(d.attributes.nsites > opts.maxSites));
  const results = [];
  for (const d of data) {
    try {
      results.push({ id: d.id, provider, formula: d.attributes.chemical_formula_reduced || d.attributes.chemical_formula_descriptive, nsites: d.attributes.nsites, structure: optimadeToStructure(d, provider) });
    } catch (err) { /* skip malformed entries */ }
  }
  return { results, total: json.meta?.data_returned ?? results.length, filter };
}

export function optimadeToStructure(entry, provider) {
  const a = entry.attributes;
  const speciesMap = new Map();
  for (const sp of a.species || []) speciesMap.set(sp.name, sp.chemical_symbols?.[0]);
  const elements = a.species_at_sites.map((name) => normalizeSymbol(speciesMap.get(name) ?? name));
  const dims = a.dimension_types || [1, 1, 1];
  let cell = null;
  if (a.lattice_vectors && a.lattice_vectors.every((r) => r && r.every((x) => x != null))) cell = a.lattice_vectors;
  return new Structure({
    elements,
    positions: a.cartesian_site_positions,
    cell,
    pbc: cell ? dims.map((x) => x === 1) : null,
    name: `${a.chemical_formula_reduced || ''} (${provider.name} ${entry.id})`.trim(),
    info: { source: provider.name, id: entry.id },
  });
}

// --- PubChem ---
const PUG = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug';

export async function pubchemSearch(name) {
  const q = encodeURIComponent(name.trim());
  const json = await fetchRemote(`${PUG}/compound/name/${q}/property/MolecularFormula,MolecularWeight,IUPACName,Title/JSON`, 'json', { cors: true });
  return (json.PropertyTable?.Properties || []).slice(0, 8).map((p) => ({
    cid: p.CID, formula: p.MolecularFormula, weight: p.MolecularWeight, iupac: p.IUPACName, title: p.Title || name,
  }));
}

export async function pubchemStructure(cid, title) {
  let text, flat = false;
  try { text = await fetchRemote(`${PUG}/compound/cid/${cid}/SDF?record_type=3d`, 'text', { cors: true }); }
  catch { text = await fetchRemote(`${PUG}/compound/cid/${cid}/SDF`, 'text', { cors: true }); flat = true; }
  const frames = parseSDF(text);
  if (!frames.length) throw new Error('PubChem returned no structure');
  const s = frames[0];
  s.name = title || `CID ${cid}`;
  s.info = { source: 'PubChem', cid };
  return { structure: s, flat };
}
