// Ready-made molecules and crystals for teaching.
import { Structure, cellFromParams, saturateWithHydrogen } from './structure.js';

function crystal(name, cell, sites) {
  const s = new Structure({ cell, pbc: [true, true, true], name });
  for (const [el, f] of sites) s.addAtom(el, s.toCartesian(f));
  return s;
}

function cubic(name, a, basis, sites) {
  const all = [];
  for (const [el, f] of sites) for (const b of basis) all.push([el, f.map((x, k) => (x + b[k]) % 1)]);
  return crystal(name, cellFromParams(a, a, a, 90, 90, 90), all);
}

const FCC = [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]];
const BCC = [[0, 0, 0], [0.5, 0.5, 0.5]];

function skeleton(name, atoms) {
  const s = new Structure({ name });
  for (const [el, p] of atoms) s.addAtom(el, p);
  saturateWithHydrogen(s);
  return s;
}

function ring(el, n, r, extra = []) {
  const atoms = [];
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / n;
    atoms.push([typeof el === 'function' ? el(k) : el, [r * Math.cos(t), r * Math.sin(t), 0]]);
  }
  return atoms.concat(extra);
}

const d2r = Math.PI / 180;
const tet = 109.47 * d2r;

export const MOLECULES = [
  { id: 'h2o', label: 'Water', formula: 'H₂O', make: () => skeleton('Water', [['O', [0, 0, 0]]]) },
  { id: 'ch4', label: 'Methane', formula: 'CH₄', make: () => skeleton('Methane', [['C', [0, 0, 0]]]) },
  { id: 'nh3', label: 'Ammonia', formula: 'NH₃', make: () => skeleton('Ammonia', [['N', [0, 0, 0]]]) },
  { id: 'co2', label: 'Carbon dioxide', formula: 'CO₂', make: () => skeleton('Carbon dioxide', [['C', [0, 0, 0]], ['O', [1.16, 0, 0]], ['O', [-1.16, 0, 0]]]) },
  { id: 'c2h4', label: 'Ethylene', formula: 'C₂H₄', make: () => skeleton('Ethylene', [['C', [0, 0, 0]], ['C', [1.34, 0, 0]]]) },
  { id: 'c2h2', label: 'Acetylene', formula: 'C₂H₂', make: () => skeleton('Acetylene', [['C', [0, 0, 0]], ['C', [1.20, 0, 0]]]) },
  { id: 'ch2o', label: 'Formaldehyde', formula: 'CH₂O', make: () => skeleton('Formaldehyde', [['C', [0, 0, 0]], ['O', [1.21, 0, 0]]]) },
  { id: 'etoh', label: 'Ethanol', formula: 'C₂H₅OH', make: () => skeleton('Ethanol', [['C', [0, 0, 0]], ['C', [1.52, 0, 0]], ['O', [1.52 - 1.43 * Math.cos(tet), 1.43 * Math.sin(tet), 0]]]) },
  { id: 'acoh', label: 'Acetic acid', formula: 'CH₃COOH', make: () => skeleton('Acetic acid', [['C', [0, 0, 0]], ['C', [1.51, 0, 0]], ['O', [1.51 + 1.21 * Math.cos(60 * d2r), 1.21 * Math.sin(60 * d2r), 0]], ['O', [1.51 + 1.36 * Math.cos(60 * d2r), -1.36 * Math.sin(60 * d2r), 0]]]) },
  { id: 'c6h6', label: 'Benzene', formula: 'C₆H₆', make: () => skeleton('Benzene', ring('C', 6, 1.39)) },
  { id: 'pyr', label: 'Pyridine', formula: 'C₅H₅N', make: () => skeleton('Pyridine', ring((k) => (k === 0 ? 'N' : 'C'), 6, 1.38)) },
  { id: 'c6h12', label: 'Cyclohexane', formula: 'C₆H₁₂', make: () => {
    const atoms = [];
    for (let k = 0; k < 6; k++) { const t = (2 * Math.PI * k) / 6; atoms.push(['C', [1.47 * Math.cos(t), 1.47 * Math.sin(t), k % 2 ? 0.25 : -0.25]]); }
    return skeleton('Cyclohexane', atoms);
  } },
];

export const CRYSTALS = [
  { id: 'si', label: 'Silicon (diamond)', formula: 'Si', make: () => cubic('Si diamond', 5.431, FCC, [['Si', [0, 0, 0]], ['Si', [0.25, 0.25, 0.25]]]) },
  { id: 'diamond', label: 'Diamond', formula: 'C', make: () => cubic('Diamond', 3.567, FCC, [['C', [0, 0, 0]], ['C', [0.25, 0.25, 0.25]]]) },
  { id: 'cu', label: 'Copper (fcc)', formula: 'Cu', make: () => cubic('Cu fcc', 3.615, FCC, [['Cu', [0, 0, 0]]]) },
  { id: 'fe', label: 'Iron (bcc)', formula: 'Fe', make: () => cubic('Fe bcc', 2.8665, BCC, [['Fe', [0, 0, 0]]]) },
  { id: 'mg', label: 'Magnesium (hcp)', formula: 'Mg', make: () => crystal('Mg hcp', cellFromParams(3.209, 3.209, 5.211, 90, 90, 120), [['Mg', [1 / 3, 2 / 3, 0.25]], ['Mg', [2 / 3, 1 / 3, 0.75]]]) },
  { id: 'nacl', label: 'Rock salt', formula: 'NaCl', make: () => cubic('NaCl rocksalt', 5.64, FCC, [['Na', [0, 0, 0]], ['Cl', [0.5, 0.5, 0.5]]]) },
  { id: 'cscl', label: 'Caesium chloride', formula: 'CsCl', make: () => crystal('CsCl', cellFromParams(4.12, 4.12, 4.12, 90, 90, 90), [['Cs', [0, 0, 0]], ['Cl', [0.5, 0.5, 0.5]]]) },
  { id: 'zns', label: 'Zinc blende', formula: 'ZnS', make: () => cubic('ZnS zincblende', 5.41, FCC, [['Zn', [0, 0, 0]], ['S', [0.25, 0.25, 0.25]]]) },
  { id: 'zno', label: 'Wurtzite', formula: 'ZnO', make: () => {
    const u = 0.382;
    return crystal('ZnO wurtzite', cellFromParams(3.25, 3.25, 5.207, 90, 90, 120), [['Zn', [1 / 3, 2 / 3, 0]], ['Zn', [2 / 3, 1 / 3, 0.5]], ['O', [1 / 3, 2 / 3, u]], ['O', [2 / 3, 1 / 3, 0.5 + u]]]);
  } },
  { id: 'tio2', label: 'Rutile', formula: 'TiO₂', make: () => {
    const u = 0.305;
    return crystal('TiO2 rutile', cellFromParams(4.594, 4.594, 2.959, 90, 90, 90), [['Ti', [0, 0, 0]], ['Ti', [0.5, 0.5, 0.5]], ['O', [u, u, 0]], ['O', [1 - u, 1 - u, 0]], ['O', [0.5 + u, 0.5 - u, 0.5]], ['O', [0.5 - u, 0.5 + u, 0.5]]]);
  } },
  { id: 'srtio3', label: 'Perovskite', formula: 'SrTiO₃', make: () => crystal('SrTiO3 perovskite', cellFromParams(3.905, 3.905, 3.905, 90, 90, 90), [['Sr', [0, 0, 0]], ['Ti', [0.5, 0.5, 0.5]], ['O', [0.5, 0.5, 0]], ['O', [0.5, 0, 0.5]], ['O', [0, 0.5, 0.5]]]) },
  { id: 'graphene', label: 'Graphene', formula: 'C', make: () => {
    const s = crystal('Graphene', cellFromParams(2.46, 2.46, 12, 90, 90, 120), [['C', [1 / 3, 2 / 3, 0.5]], ['C', [2 / 3, 1 / 3, 0.5]]]);
    s.pbc = [true, true, false];
    return s;
  } },
  { id: 'hbn', label: 'Hexagonal BN', formula: 'BN', make: () => {
    const s = crystal('h-BN monolayer', cellFromParams(2.504, 2.504, 12, 90, 90, 120), [['B', [1 / 3, 2 / 3, 0.5]], ['N', [2 / 3, 1 / 3, 0.5]]]);
    s.pbc = [true, true, false];
    return s;
  } },
  { id: 'ice', label: 'Empty periodic box (10 Å)', formula: '—', make: () => new Structure({ cell: cellFromParams(10, 10, 10, 90, 90, 90), pbc: [true, true, true], name: 'Empty box' }) },
];
