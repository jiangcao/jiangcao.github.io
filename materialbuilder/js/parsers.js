// File readers and writers: XYZ, extended XYZ, POSCAR/CONTCAR, XDATCAR, CIF, PDB, MOL/SDF.
import { Structure, cellFromParams, v } from './structure.js';
import { normalizeSymbol } from './elements.js';

const num = (s) => parseFloat(String(s).replace(/\(.*\)$/, ''));

/** Parse file text. Returns { frames: Structure[], format }. */
export function parseStructureFile(name, text) {
  const lower = (name || '').toLowerCase();
  const base = lower.split('/').pop();
  text = text.replace(/\r\n?/g, '\n');
  let format = guessFormat(base, text);
  let frames;
  switch (format) {
    case 'xyz': frames = parseXYZ(text); break;
    case 'poscar': frames = [parsePOSCAR(text)]; break;
    case 'xdatcar': frames = parseXDATCAR(text); break;
    case 'cif': frames = parseCIF(text); break;
    case 'pdb': frames = parsePDB(text); break;
    case 'sdf': frames = parseSDF(text); break;
    default: throw new Error(`Unrecognised file format: ${name}`);
  }
  if (!frames.length || !frames[0].n) throw new Error('No atoms found in file');
  const title = name.replace(/\.[^.]+$/, '');
  frames.forEach((f) => { if (!f.name) f.name = title; });
  return { frames, format };
}

function guessFormat(base, text) {
  if (/\.(ext)?xyz$/.test(base)) return 'xyz';
  if (/\.cif$/.test(base)) return 'cif';
  if (/\.(pdb|ent)$/.test(base)) return 'pdb';
  if (/\.(sdf|mol|sd)$/.test(base)) return 'sdf';
  if (/xdatcar/.test(base)) return 'xdatcar';
  if (/(poscar|contcar)|\.vasp$|\.poscar$/.test(base)) return 'poscar';
  // sniff
  const lines = text.split('\n');
  if (/^\s*\d+\s*$/.test(lines[0] || '')) return 'xyz';
  if (/^data_/m.test(text) && /_cell_length_a/.test(text)) return 'cif';
  if (/^(ATOM|HETATM|CRYST1)/m.test(text)) return 'pdb';
  if (/V2000|V3000/.test(text)) return 'sdf';
  if (/Direct configuration=/i.test(text)) return 'xdatcar';
  if (lines.length > 7 && !isNaN(parseFloat(lines[1]))) return 'poscar';
  return 'unknown';
}

// ---------- XYZ / extended XYZ ----------
function parseKeyValues(line) {
  const out = {};
  const re = /(\w[\w:-]*)\s*=\s*("([^"]*)"|'([^']*)'|\{([^}]*)\}|(\S+))/g;
  let m;
  while ((m = re.exec(line))) {
    const val = m[3] ?? m[4] ?? m[5] ?? m[6];
    out[m[1]] = val;
  }
  return out;
}

const truthy = (s) => /^(t|true|1)$/i.test(s);

export function parseXYZ(text) {
  const lines = text.split('\n');
  const frames = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim()) { i++; continue; }
    const n = parseInt(lines[i], 10);
    if (!Number.isFinite(n)) throw new Error(`Bad XYZ atom count on line ${i + 1}`);
    const comment = lines[i + 1] ?? '';
    const kv = parseKeyValues(comment);
    let cell = null, pbc = null;
    if (kv.Lattice) {
      const L = kv.Lattice.trim().split(/\s+/).map(Number);
      if (L.length === 9) cell = [L.slice(0, 3), L.slice(3, 6), L.slice(6, 9)];
    }
    if (kv.pbc) pbc = kv.pbc.trim().split(/\s+/).map(truthy);
    // Properties=species:S:1:pos:R:3:...
    let spCol = 0, posCol = 1;
    if (kv.Properties) {
      const parts = kv.Properties.split(':');
      let col = 0;
      for (let k = 0; k + 2 < parts.length + 1; k += 3) {
        const [pname, , cnt] = [parts[k], parts[k + 1], parseInt(parts[k + 2], 10)];
        if (pname === 'species') spCol = col;
        if (pname === 'pos') posCol = col;
        col += cnt || 1;
      }
    }
    const info = {};
    for (const [k, val] of Object.entries(kv)) {
      if (['Lattice', 'Properties', 'pbc'].includes(k)) continue;
      const f = Number(val);
      info[k] = Number.isFinite(f) ? f : val;
    }
    if (!kv.Properties && !Object.keys(kv).length && comment.trim()) info.comment = comment.trim();
    const elements = [], positions = [];
    for (let a = 0; a < n; a++) {
      const t = (lines[i + 2 + a] || '').trim().split(/\s+/);
      if (t.length < 4) throw new Error(`Bad XYZ atom line ${i + 3 + a}`);
      elements.push(normalizeSymbol(t[spCol]));
      positions.push([+t[posCol], +t[posCol + 1], +t[posCol + 2]]);
    }
    frames.push(new Structure({ elements, positions, cell, pbc: cell ? (pbc ?? [true, true, true]) : null, info }));
    i += n + 2;
  }
  return frames;
}

// ---------- VASP ----------
function readPoscarHeader(lines, start) {
  let i = start;
  const comment = lines[i++].trim();
  const scale = parseFloat(lines[i++]);
  let cell = [0, 1, 2].map(() => lines[i++].trim().split(/\s+/).slice(0, 3).map(Number));
  let tokens = lines[i].trim().split(/\s+/);
  let species;
  if (isNaN(parseInt(tokens[0], 10))) { species = tokens.map((t) => normalizeSymbol(t.split('/')[0].split('_')[0])); i++; }
  else species = comment.split(/\s+/).filter((t) => /^[A-Z][a-z]?$/.test(t));
  const counts = lines[i++].trim().split(/\s+/).map((x) => parseInt(x, 10));
  if (species.length < counts.length) {
    // VASP 4 without species names: fall back to dummy labels
    while (species.length < counts.length) species.push('X');
  }
  if (scale < 0) {
    // negative scale = target volume
    const vol = Math.abs(cell[0][0] * (cell[1][1] * cell[2][2] - cell[1][2] * cell[2][1]) - cell[0][1] * (cell[1][0] * cell[2][2] - cell[1][2] * cell[2][0]) + cell[0][2] * (cell[1][0] * cell[2][1] - cell[1][1] * cell[2][0]));
    const f = Math.cbrt(-scale / vol);
    cell = cell.map((r) => r.map((x) => x * f));
  } else cell = cell.map((r) => r.map((x) => x * scale));
  const elements = [];
  counts.forEach((c, k) => { for (let q = 0; q < c; q++) elements.push(species[k]); });
  return { comment, cell, elements, next: i, scale: scale < 0 ? 1 : scale };
}

export function parsePOSCAR(text) {
  const lines = text.split('\n');
  const h = readPoscarHeader(lines, 0);
  let i = h.next;
  let mode = lines[i].trim();
  if (/^s/i.test(mode)) mode = lines[++i].trim();
  i++;
  const direct = /^[dD]/.test(mode);
  const s = new Structure({ cell: h.cell, pbc: [true, true, true], name: h.comment });
  for (let a = 0; a < h.elements.length; a++) {
    const t = lines[i + a].trim().split(/\s+/).slice(0, 3).map(Number);
    const p = direct ? s.toCartesian(t) : t.map((x) => x * h.scale);
    s.addAtom(h.elements[a], p);
  }
  return s;
}

export function parseXDATCAR(text) {
  const lines = text.split('\n');
  const frames = [];
  let h = readPoscarHeader(lines, 0);
  let i = h.next;
  while (i < lines.length) {
    const line = lines[i];
    if (/configuration/i.test(line)) {
      i++;
      const s = new Structure({ cell: h.cell, pbc: [true, true, true], name: h.comment });
      for (let a = 0; a < h.elements.length; a++) {
        const t = lines[i + a].trim().split(/\s+/).slice(0, 3).map(Number);
        s.addAtom(h.elements[a], s.toCartesian(t));
      }
      s.info.step = parseInt((line.match(/=\s*(\d+)/) || [])[1] || frames.length + 1, 10);
      frames.push(s);
      i += h.elements.length;
    } else if (line.trim() && i + 1 < lines.length && !isNaN(parseFloat(lines[i + 1])) && lines[i + 1].trim().split(/\s+/).length === 1) {
      // variable-cell XDATCAR repeats the header
      h = readPoscarHeader(lines, i);
      i = h.next;
    } else i++;
  }
  return frames;
}

// ---------- CIF ----------
function cifTokens(line) {
  const out = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function applySymop(op, f) {
  const parts = op.toLowerCase().replace(/\s/g, '').split(',');
  return parts.map((expr) => {
    let val = 0;
    const re = /([+-]?)(\d*\.?\d+(?:\/\d+)?)?\*?([xyz])?/g;
    let m;
    while ((m = re.exec(expr)) && m[0] !== '') {
      const sign = m[1] === '-' ? -1 : 1;
      let coef = 1;
      if (m[2]) coef = m[2].includes('/') ? m[2].split('/').reduce((a, b) => +a / +b) : +m[2];
      if (m[3]) val += sign * coef * f['xyz'.indexOf(m[3])];
      else if (m[2]) val += sign * coef;
    }
    return val;
  });
}

export function parseCIF(text) {
  const blocks = text.split(/^data_/m).slice(1);
  const frames = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const tags = {};
    const loops = [];
    let i = 1;
    while (i < lines.length) {
      let line = lines[i].trim();
      if (!line || line.startsWith('#')) { i++; continue; }
      if (/^loop_/i.test(line)) {
        const headers = [];
        i++;
        while (i < lines.length && lines[i].trim().startsWith('_')) headers.push(lines[i++].trim().split(/\s+/)[0].toLowerCase());
        const rows = [];
        let buf = [];
        if (!headers.length) continue;
        while (i < lines.length) {
          const l = lines[i].trim();
          if (!l || l.startsWith('_') || /^loop_/i.test(l) || l.startsWith('data_')) break;
          if (l.startsWith('#')) { i++; continue; }
          if (l.startsWith(';')) { // multi-line text field
            let txt = l.slice(1); i++;
            while (i < lines.length && !lines[i].startsWith(';')) txt += ' ' + lines[i++].trim();
            i++; buf.push(txt);
          } else { buf.push(...cifTokens(l)); i++; }
          while (buf.length >= headers.length) rows.push(buf.splice(0, headers.length));
        }
        loops.push({ headers, rows });
        continue;
      }
      if (line.startsWith('_')) {
        const toks = cifTokens(line);
        if (toks.length >= 2) tags[toks[0].toLowerCase()] = toks[1];
        else if (lines[i + 1] && !lines[i + 1].trim().startsWith('_')) {
          const nxt = lines[i + 1].trim();
          if (nxt.startsWith(';')) {
            let txt = nxt.slice(1); i += 2;
            while (i < lines.length && !lines[i].startsWith(';')) txt += ' ' + lines[i++].trim();
            tags[toks[0].toLowerCase()] = txt;
          } else { tags[toks[0].toLowerCase()] = cifTokens(nxt)[0]; i++; }
        }
      }
      i++;
    }
    const a = num(tags._cell_length_a), b = num(tags._cell_length_b), c = num(tags._cell_length_c);
    if (!Number.isFinite(a)) continue;
    const cell = cellFromParams(a, b, c, num(tags._cell_angle_alpha ?? 90), num(tags._cell_angle_beta ?? 90), num(tags._cell_angle_gamma ?? 90));
    const findLoop = (tag) => loops.find((l) => l.headers.includes(tag));
    const symLoop = findLoop('_symmetry_equiv_pos_as_xyz') || findLoop('_space_group_symop_operation_xyz');
    let ops = ['x,y,z'];
    if (symLoop) {
      const col = symLoop.headers.findIndex((h) => h === '_symmetry_equiv_pos_as_xyz' || h === '_space_group_symop_operation_xyz');
      ops = symLoop.rows.map((r) => r[col]);
    }
    const atomLoop = findLoop('_atom_site_fract_x');
    const s = new Structure({ cell, pbc: [true, true, true], name: (lines[0] || '').trim() });
    if (atomLoop) {
      const H = atomLoop.headers;
      const ci = (t) => H.indexOf(t);
      const cType = ci('_atom_site_type_symbol'), cLabel = ci('_atom_site_label');
      const cx = ci('_atom_site_fract_x'), cy = ci('_atom_site_fract_y'), cz = ci('_atom_site_fract_z');
      const cOcc = ci('_atom_site_occupancy');
      const seen = [];
      for (const r of atomLoop.rows) {
        const el = normalizeSymbol(cType >= 0 ? r[cType] : r[cLabel]);
        const f0 = [num(r[cx]), num(r[cy]), num(r[cz])];
        if (cOcc >= 0 && num(r[cOcc]) < 0.5 && Number.isFinite(num(r[cOcc]))) continue; // drop minority disorder sites
        for (const op of ops) {
          const f = applySymop(op, f0).map((x) => x - Math.floor(x + 1e-6));
          const p = s.toCartesian(f);
          let dup = false;
          for (const q of seen) {
            const d = f.map((x, k) => { const t = x - q[k]; return t - Math.round(t); });
            if (v.len(s.toCartesian(d)) < 0.3) { dup = true; break; }
          }
          if (dup) continue;
          seen.push(f);
          s.addAtom(el, p);
        }
      }
    }
    if (s.n) frames.push(s);
  }
  return frames;
}

// ---------- PDB ----------
export function parsePDB(text) {
  const frames = [];
  let cur = null, cell = null;
  const flush = () => { if (cur && cur.n) frames.push(cur); cur = null; };
  for (const line of text.split('\n')) {
    const rec = line.slice(0, 6).trim();
    if (rec === 'CRYST1') {
      const p = [6, 15, 24, 33, 40, 47].map((s, k) => parseFloat(line.slice(s, s + (k < 3 ? 9 : 7))));
      if (p[0] > 1.5) cell = cellFromParams(...p);
    } else if (rec === 'MODEL') { flush(); }
    else if (rec === 'ATOM' || rec === 'HETATM') {
      if (!cur) cur = new Structure({ cell, pbc: cell ? [true, true, true] : null });
      let el = line.slice(76, 78).trim();
      if (!el) el = line.slice(12, 16).trim().replace(/[^A-Za-z]/g, '').slice(0, 1);
      cur.addAtom(normalizeSymbol(el), [parseFloat(line.slice(30, 38)), parseFloat(line.slice(38, 46)), parseFloat(line.slice(46, 54))]);
    } else if (rec === 'ENDMDL') flush();
  }
  flush();
  return frames;
}

// ---------- MOL / SDF ----------
export function parseSDF(text) {
  const frames = [];
  for (const rec of text.split(/^\$\$\$\$/m)) {
    const lines = rec.replace(/^\n+/, '').split('\n');
    if (lines.length < 4) continue;
    const name = lines[0].trim();
    const counts = lines[3];
    const s = new Structure({ name });
    if (/V3000/.test(counts)) {
      let inAtoms = false;
      for (const l of lines) {
        if (/BEGIN ATOM/.test(l)) { inAtoms = true; continue; }
        if (/END ATOM/.test(l)) break;
        if (inAtoms) {
          const t = l.replace(/^M\s+V30\s+/, '').trim().split(/\s+/);
          s.addAtom(t[1], [+t[2], +t[3], +t[4]]);
        }
      }
    } else {
      const na = parseInt(counts.slice(0, 3), 10);
      for (let a = 0; a < na; a++) {
        const l = lines[4 + a];
        const x = parseFloat(l.slice(0, 10)), y = parseFloat(l.slice(10, 20)), z = parseFloat(l.slice(20, 30));
        s.addAtom(l.slice(31, 34).trim(), [x, y, z]);
      }
    }
    if (s.n) frames.push(s);
  }
  return frames;
}

// ---------- writers ----------
const f8 = (x) => x.toFixed(8).padStart(14);
const f6 = (x) => x.toFixed(6).padStart(12);

export function toXYZ(s) {
  const lines = [String(s.n), s.name || s.formula()];
  s.elements.forEach((e, i) => lines.push(`${e.padEnd(3)} ${s.positions[i].map(f8).join(' ')}`));
  return lines.join('\n') + '\n';
}

export function toExtXYZ(frames) {
  const out = [];
  for (const s of frames) {
    const kv = [];
    if (s.cell) kv.push(`Lattice="${s.cell.flat().map((x) => x.toFixed(8)).join(' ')}"`);
    kv.push('Properties=species:S:1:pos:R:3');
    for (const [k, val] of Object.entries(s.info || {})) {
      if (/^\w+$/.test(k) && (typeof val === 'number' || /^[\w.+-]+$/.test(String(val)))) kv.push(`${k}=${val}`);
    }
    if (s.cell) kv.push(`pbc="${s.pbc.map((b) => (b ? 'T' : 'F')).join(' ')}"`);
    out.push(String(s.n), kv.join(' '));
    s.elements.forEach((e, i) => out.push(`${e.padEnd(3)} ${s.positions[i].map(f8).join(' ')}`));
  }
  return out.join('\n') + '\n';
}

export function toPOSCAR(s) {
  if (!s.cell) throw new Error('POSCAR needs a unit cell. Add a cell first (Structure tab).');
  const order = [];
  s.elements.forEach((e) => { if (!order.includes(e)) order.push(e); });
  const lines = [s.name || s.formula(), '1.0'];
  s.cell.forEach((r) => lines.push('  ' + r.map(f8).join(' ')));
  lines.push('  ' + order.join('  '));
  lines.push('  ' + order.map((e) => s.elements.filter((x) => x === e).length).join('  '));
  lines.push('Direct');
  for (const e of order) {
    s.elements.forEach((x, i) => {
      if (x !== e) return;
      lines.push('  ' + s.toFractional(s.positions[i]).map(f8).join(' '));
    });
  }
  return lines.join('\n') + '\n';
}

export function toCIF(s) {
  if (!s.cell) throw new Error('CIF needs a unit cell. Add a cell first (Structure tab).');
  const p = (() => {
    const [a, b, c] = s.cell;
    const L = (x) => Math.hypot(...x);
    const ang = (x, y) => (Math.acos((x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / (L(x) * L(y))) * 180) / Math.PI;
    return { a: L(a), b: L(b), c: L(c), alpha: ang(b, c), beta: ang(a, c), gamma: ang(a, b) };
  })();
  const lines = [`data_${(s.name || s.formula()).replace(/\s+/g, '_')}`,
    `_chemical_formula_sum '${s.formula()}'`,
    `_cell_length_a ${p.a.toFixed(6)}`, `_cell_length_b ${p.b.toFixed(6)}`, `_cell_length_c ${p.c.toFixed(6)}`,
    `_cell_angle_alpha ${p.alpha.toFixed(4)}`, `_cell_angle_beta ${p.beta.toFixed(4)}`, `_cell_angle_gamma ${p.gamma.toFixed(4)}`,
    `_symmetry_space_group_name_H-M 'P 1'`, 'loop_', '_symmetry_equiv_pos_as_xyz', "'x, y, z'",
    'loop_', '_atom_site_label', '_atom_site_type_symbol', '_atom_site_fract_x', '_atom_site_fract_y', '_atom_site_fract_z'];
  const cnt = {};
  s.elements.forEach((e, i) => {
    cnt[e] = (cnt[e] || 0) + 1;
    lines.push(`${e}${cnt[e]} ${e} ${s.toFractional(s.positions[i]).map(f6).join(' ')}`);
  });
  return lines.join('\n') + '\n';
}
