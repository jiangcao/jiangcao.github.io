// Colour rules for domains (by material / doping / domain) and for mesh quality.
import { MATERIAL_MAP } from './materials.js';
import { clamp } from './util.js';

export const DOMAIN_PALETTE = [
  '#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#76b7b2', '#edc948',
  '#b07aa1', '#ff9da7', '#9c755f', '#86bcb6', '#d37295', '#8cd17d',
];

export const NONSEMI_COLOR = '#d6dae0';
export const DOPING_N = ['#d6e4fb', '#1e40af'];
export const DOPING_P = ['#fde2dd', '#b91c1c'];
export const DOPING_I = '#c5cad2';

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c) => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');

export function mix(c1, c2, t) {
  const a = hex2rgb(c1);
  const b = hex2rgb(c2);
  return rgb2hex(a.map((v, i) => v + (b[i] - v) * t));
}

export function dopingColor(d) {
  if (!d || d.type === 'i' || !(d.conc > 0)) return DOPING_I;
  const t = clamp((Math.log10(d.conc) - 14) / 7, 0, 1);
  const [lo, hi] = d.type === 'n' ? DOPING_N : DOPING_P;
  return mix(lo, hi, t);
}

export function displayColor(part, colorBy, index) {
  const m = MATERIAL_MAP[part.material];
  if (colorBy === 'doping') return m?.category === 'semiconductor' ? dopingColor(part.doping) : NONSEMI_COLOR;
  if (colorBy === 'domain') return DOMAIN_PALETTE[index % DOMAIN_PALETTE.length];
  return m?.color || '#b8bec8';
}

export const QUALITY_STOPS = [
  [0, '#a50026'], [0.25, '#f46d43'], [0.5, '#fee08b'], [0.75, '#a6d96a'], [1, '#1a9850'],
];

export function qualityColor(q) {
  const x = clamp(q, 0, 1);
  for (let i = 1; i < QUALITY_STOPS.length; i++) {
    const [x1, c1] = QUALITY_STOPS[i];
    if (x <= x1) {
      const [x0, c0] = QUALITY_STOPS[i - 1];
      return mix(c0, c1, (x - x0) / (x1 - x0));
    }
  }
  return QUALITY_STOPS[QUALITY_STOPS.length - 1][1];
}

export const QUALITY_GRADIENT = `linear-gradient(90deg, ${QUALITY_STOPS.map(([x, c]) => `${c} ${x * 100}%`).join(', ')})`;
