// Periodic table data: symbols, names, masses, radii, colours, electronegativity,
// table placement, category and electron configuration.

const SYMBOLS = `H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr
Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os
Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv
Ts Og`.split(/\s+/);

const NAMES = `Hydrogen Helium Lithium Beryllium Boron Carbon Nitrogen Oxygen Fluorine Neon Sodium Magnesium Aluminium Silicon
Phosphorus Sulfur Chlorine Argon Potassium Calcium Scandium Titanium Vanadium Chromium Manganese Iron Cobalt Nickel Copper
Zinc Gallium Germanium Arsenic Selenium Bromine Krypton Rubidium Strontium Yttrium Zirconium Niobium Molybdenum Technetium
Ruthenium Rhodium Palladium Silver Cadmium Indium Tin Antimony Tellurium Iodine Xenon Caesium Barium Lanthanum Cerium
Praseodymium Neodymium Promethium Samarium Europium Gadolinium Terbium Dysprosium Holmium Erbium Thulium Ytterbium Lutetium
Hafnium Tantalum Tungsten Rhenium Osmium Iridium Platinum Gold Mercury Thallium Lead Bismuth Polonium Astatine Radon
Francium Radium Actinium Thorium Protactinium Uranium Neptunium Plutonium Americium Curium Berkelium Californium
Einsteinium Fermium Mendelevium Nobelium Lawrencium Rutherfordium Dubnium Seaborgium Bohrium Hassium Meitnerium
Darmstadtium Roentgenium Copernicium Nihonium Flerovium Moscovium Livermorium Tennessine Oganesson`.split(/\s+/);

const MASSES = [1.008, 4.0026, 6.94, 9.0122, 10.81, 12.011, 14.007, 15.999, 18.998, 20.180, 22.990, 24.305, 26.982,
  28.085, 30.974, 32.06, 35.45, 39.948, 39.098, 40.078, 44.956, 47.867, 50.942, 51.996, 54.938, 55.845, 58.933, 58.693,
  63.546, 65.38, 69.723, 72.630, 74.922, 78.971, 79.904, 83.798, 85.468, 87.62, 88.906, 91.224, 92.906, 95.95, 98,
  101.07, 102.91, 106.42, 107.87, 112.41, 114.82, 118.71, 121.76, 127.60, 126.90, 131.29, 132.91, 137.33, 138.91,
  140.12, 140.91, 144.24, 145, 150.36, 151.96, 157.25, 158.93, 162.50, 164.93, 167.26, 168.93, 173.05, 174.97, 178.49,
  180.95, 183.84, 186.21, 190.23, 192.22, 195.08, 196.97, 200.59, 204.38, 207.2, 208.98, 209, 210, 222, 223, 226, 227,
  232.04, 231.04, 238.03, 237, 244, 243, 247, 247, 251, 252, 257, 258, 259, 266, 267, 268, 269, 270, 277, 278, 281,
  282, 285, 286, 289, 290, 293, 294, 294];

// Covalent radii (Cordero et al. 2008), Angstrom.
const COVALENT = [0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07, 1.05,
  1.02, 1.06, 2.03, 1.76, 1.70, 1.60, 1.53, 1.39, 1.39, 1.32, 1.26, 1.24, 1.32, 1.22, 1.22, 1.20, 1.19, 1.20, 1.20,
  1.16, 2.20, 1.95, 1.90, 1.75, 1.64, 1.54, 1.47, 1.46, 1.42, 1.39, 1.45, 1.44, 1.42, 1.39, 1.39, 1.38, 1.39, 1.40,
  2.44, 2.15, 2.07, 2.04, 2.03, 2.01, 1.99, 1.98, 1.98, 1.96, 1.94, 1.92, 1.92, 1.89, 1.90, 1.87, 1.87, 1.75, 1.70,
  1.62, 1.51, 1.44, 1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.40, 1.50, 1.50, 2.60, 2.21, 2.15, 2.06, 2.00, 1.96,
  1.90, 1.87, 1.80, 1.69];

// Van der Waals radii (Bondi / Alvarez), Angstrom; others estimated from covalent radius.
const VDW = { 1: 1.20, 2: 1.40, 3: 1.82, 4: 1.53, 5: 1.92, 6: 1.70, 7: 1.55, 8: 1.52, 9: 1.47, 10: 1.54, 11: 2.27,
  12: 1.73, 13: 1.84, 14: 2.10, 15: 1.80, 16: 1.80, 17: 1.75, 18: 1.88, 19: 2.75, 20: 2.31, 28: 1.63, 29: 1.40,
  30: 1.39, 31: 1.87, 32: 2.11, 33: 1.85, 34: 1.90, 35: 1.85, 36: 2.02, 37: 3.03, 38: 2.49, 46: 1.63, 47: 1.72,
  48: 1.58, 49: 1.93, 50: 2.17, 51: 2.06, 52: 2.06, 53: 1.98, 54: 2.16, 55: 3.43, 56: 2.68, 78: 1.75, 79: 1.66,
  80: 1.55, 81: 1.96, 82: 2.02, 83: 2.07, 92: 1.86 };

// Jmol colour scheme.
const COLORS = `FFFFFF D9FFFF CC80FF C2FF00 FFB5B5 6B7075 3050F8 FF0D0D 90E050 B3E3F5 AB5CF2 8AFF00 BFA6A6 F0C8A0 FF8000
FFFF30 1FF01F 80D1E3 8F40D4 3DFF00 E6E6E6 BFC2C7 A6A6AB 8A99C7 9C7AC7 E06633 F090A0 50D050 C88033 7D80B0 C28F8F 668F8F
BD80E3 FFA100 A62929 5CB8D1 702EB0 00FF00 94FFFF 94E0E0 73C2C9 54B5B5 3B9E9E 248F8F 0A7D8C 006985 C0C0C0 FFD98F A67573
668080 9E63B5 D47A00 940094 429EB0 57178F 00C900 70D4FF FFFFC7 D9FFC7 C7FFC7 A3FFC7 8FFFC7 61FFC7 45FFC7 30FFC7 1FFFC7
00FF9C 00E675 00D452 00BF38 00AB24 4DC2FF 4DA6FF 2194D6 267DAB 266696 175487 D0D0E0 FFD123 B8B8D0 A6544D 575961 9E4FB5
AB5C00 754F45 428296 420066 007D00 70ABFA 00BAFF 00A1FF 008FFF 0080FF 006BFF 545CF2 785CE3 8A4FE3 A136D4 B31FD4 B31FBA
B30DA6 BD0D87 C70066 CC0059 D1004F D90045 E00038 E6002E EB0026`.split(/\s+/);

const EN = [2.20, null, 0.98, 1.57, 2.04, 2.55, 3.04, 3.44, 3.98, null, 0.93, 1.31, 1.61, 1.90, 2.19, 2.58, 3.16, null,
  0.82, 1.00, 1.36, 1.54, 1.63, 1.66, 1.55, 1.83, 1.88, 1.91, 1.90, 1.65, 1.81, 2.01, 2.18, 2.55, 2.96, 3.00, 0.82,
  0.95, 1.22, 1.33, 1.6, 2.16, 1.9, 2.2, 2.28, 2.20, 1.93, 1.69, 1.78, 1.96, 2.05, 2.1, 2.66, 2.60, 0.79, 0.89, 1.10,
  1.12, 1.13, 1.14, 1.13, 1.17, 1.2, 1.20, 1.1, 1.22, 1.23, 1.24, 1.25, 1.1, 1.27, 1.3, 1.5, 2.36, 1.9, 2.2, 2.20,
  2.28, 2.54, 2.00, 1.62, 2.33, 2.02, 2.0, 2.2, 2.2, 0.7, 0.9, 1.1, 1.3, 1.5, 1.38, 1.36, 1.28, 1.13, 1.28, 1.3, 1.3,
  1.3, 1.3, 1.3, 1.3, 1.3];

const CATEGORY_LABELS = {
  'alkali': 'Alkali metal',
  'alkaline': 'Alkaline earth metal',
  'transition': 'Transition metal',
  'post-transition': 'Post-transition metal',
  'metalloid': 'Metalloid',
  'nonmetal': 'Reactive nonmetal',
  'halogen': 'Halogen',
  'noble': 'Noble gas',
  'lanthanide': 'Lanthanide',
  'actinide': 'Actinide',
};

function categoryOf(z) {
  if ([3, 11, 19, 37, 55, 87].includes(z)) return 'alkali';
  if ([4, 12, 20, 38, 56, 88].includes(z)) return 'alkaline';
  if (z >= 57 && z <= 71) return 'lanthanide';
  if (z >= 89 && z <= 103) return 'actinide';
  if ([2, 10, 18, 36, 54, 86, 118].includes(z)) return 'noble';
  if ([9, 17, 35, 53, 85, 117].includes(z)) return 'halogen';
  if ([5, 14, 32, 33, 51, 52].includes(z)) return 'metalloid';
  if ([1, 6, 7, 8, 15, 16, 34].includes(z)) return 'nonmetal';
  if ((z >= 21 && z <= 30) || (z >= 39 && z <= 48) || (z >= 72 && z <= 80) || (z >= 104 && z <= 112)) return 'transition';
  return 'post-transition';
}

// Position in an 18-column table; f-block elements go on rows 9 and 10.
function placementOf(z) {
  const starts = [1, 3, 11, 19, 37, 55, 87];
  let period = 1;
  for (let p = 0; p < starts.length; p++) if (z >= starts[p]) period = p + 1;
  if (z === 1) return { period: 1, group: 1, row: 1, col: 1 };
  if (z === 2) return { period: 1, group: 18, row: 1, col: 18 };
  if (period <= 3) {
    const off = z - starts[period - 1];
    const group = off < 2 ? off + 1 : off + 11;
    return { period, group, row: period, col: group };
  }
  if (period <= 5) {
    const group = z - starts[period - 1] + 1;
    return { period, group, row: period, col: group };
  }
  const base = starts[period - 1];
  const fStart = base + 2; // La (57) / Ac (89)
  if (z < fStart) return { period, group: z - base + 1, row: period, col: z - base + 1 };
  if (z < fStart + 15) return { period, group: null, row: period + 3, col: 3 + (z - fStart) };
  const group = z - (fStart + 15) + 4;
  return { period, group, row: period, col: group };
}

// Electron configuration by Aufbau with known exceptions.
const ORBITALS = ['1s', '2s', '2p', '3s', '3p', '4s', '3d', '4p', '5s', '4d', '5p', '6s', '4f', '5d', '6p', '7s', '5f', '6d', '7p'];
const CAP = { s: 2, p: 6, d: 10, f: 14 };
const NOBLE = [[86, 'Rn'], [54, 'Xe'], [36, 'Kr'], [18, 'Ar'], [10, 'Ne'], [2, 'He']];
const CONFIG_EXCEPTIONS = {
  24: '[Ar] 3d5 4s1', 29: '[Ar] 3d10 4s1', 41: '[Kr] 4d4 5s1', 42: '[Kr] 4d5 5s1', 44: '[Kr] 4d7 5s1',
  45: '[Kr] 4d8 5s1', 46: '[Kr] 4d10', 47: '[Kr] 4d10 5s1', 57: '[Xe] 5d1 6s2', 58: '[Xe] 4f1 5d1 6s2',
  64: '[Xe] 4f7 5d1 6s2', 78: '[Xe] 4f14 5d9 6s1', 79: '[Xe] 4f14 5d10 6s1', 89: '[Rn] 6d1 7s2',
  90: '[Rn] 6d2 7s2', 91: '[Rn] 5f2 6d1 7s2', 92: '[Rn] 5f3 6d1 7s2', 93: '[Rn] 5f4 6d1 7s2', 96: '[Rn] 5f7 6d1 7s2',
  103: '[Rn] 5f14 7s2 7p1',
};

function configOf(z) {
  if (CONFIG_EXCEPTIONS[z]) return CONFIG_EXCEPTIONS[z];
  let core = 0, coreLabel = '';
  for (const [nz, sym] of NOBLE) if (z > nz) { core = nz; coreLabel = `[${sym}]`; break; }
  let left = z;
  const parts = [];
  let filled = 0;
  for (const orb of ORBITALS) {
    if (left <= 0) break;
    const n = Math.min(CAP[orb[1]], left);
    left -= n;
    filled += n;
    if (filled > core) parts.push(`${orb}${n}`);
  }
  // order by shell for readability
  parts.sort((a, b) => (parseInt(a) - parseInt(b)) || ('spdf'.indexOf(a[1]) - 'spdf'.indexOf(b[1])));
  return [coreLabel, ...parts].filter(Boolean).join(' ');
}

function typicalValence(z) {
  const special = { 1: 1, 5: 3, 6: 4, 7: 3, 8: 2, 9: 1, 14: 4, 15: 3, 16: 2, 17: 1, 32: 4, 33: 3, 34: 2, 35: 1, 53: 1 };
  if (special[z] !== undefined) return special[z];
  const { group } = placementOf(z);
  if (group === 1) return 1;
  if (group === 2) return 2;
  if (group === 13) return 3;
  if (group === 14) return 4;
  if (group === 15) return 3;
  if (group === 16) return 2;
  if (group === 17) return 1;
  if (group === 18) return 0;
  return 6; // transition metals, f-block: octahedral as a reasonable default
}

// Lone pairs of the neutral, normally-bonded atom (for VSEPR geometry when building).
function lonePairsOf(z) {
  const { group } = placementOf(z);
  if (!group || group < 13 || group === 18) return 0;
  return Math.max(0, Math.round((group - 10 - typicalValence(z)) / 2));
}

export const ELEMENTS = SYMBOLS.map((symbol, i) => {
  const z = i + 1;
  const covalent = COVALENT[i] ?? 1.6;
  return {
    z,
    symbol,
    name: NAMES[i],
    mass: MASSES[i],
    covalent,
    vdw: VDW[z] ?? Math.min(2.6, covalent + 0.75),
    color: '#' + (COLORS[i] ?? 'FF1493'),
    en: EN[i] ?? null,
    category: categoryOf(z),
    categoryLabel: CATEGORY_LABELS[categoryOf(z)],
    ...placementOf(z),
    config: configOf(z),
    valence: typicalValence(z),
    lonePairs: lonePairsOf(z),
  };
});

// Extra pseudo-element for unknown species (index 0).
const DUMMY = { z: 0, symbol: 'X', name: 'Dummy', mass: 0, covalent: 0.7, vdw: 1.2, color: '#ff4fd8', en: null,
  category: 'post-transition', categoryLabel: 'Unknown', period: 0, group: null, row: 0, col: 0, config: '', valence: 1 };

const BY_SYMBOL = new Map(ELEMENTS.map((e) => [e.symbol.toLowerCase(), e]));

export function element(symbol) {
  if (symbol == null) return DUMMY;
  if (typeof symbol === 'number') return ELEMENTS[symbol - 1] ?? DUMMY;
  return BY_SYMBOL.get(String(symbol).toLowerCase()) ?? DUMMY;
}

/** Normalise a species label like "Si1", "FE", "O2-", "26" to an element symbol. */
export function normalizeSymbol(label) {
  if (label == null) return 'X';
  const s = String(label).trim();
  if (/^\d+$/.test(s)) return ELEMENTS[parseInt(s, 10) - 1]?.symbol ?? 'X';
  const m = s.match(/^([A-Za-z])([a-z]?)/);
  if (!m) return 'X';
  const two = (m[1].toUpperCase() + (m[2] || '')).trim();
  if (m[2] && BY_SYMBOL.has(two.toLowerCase())) return ELEMENTS[BY_SYMBOL.get(two.toLowerCase()).z - 1].symbol;
  // handle all-caps labels like "FE" or "CL"
  const caps = s.slice(0, 2);
  if (/^[A-Z]{2}/.test(caps) && BY_SYMBOL.has(caps.toLowerCase())) return element(caps).symbol;
  const one = m[1].toUpperCase();
  return BY_SYMBOL.has(one.toLowerCase()) ? one : 'X';
}

export const CATEGORIES = CATEGORY_LABELS;
