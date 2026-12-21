// Inline SVG icons. Two-tone for the ribbon, plain strokes for small tools.

const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const INK = '#2f4f7a';
const cube = (top, left, right, ink = INK) =>
  `<g stroke="${ink}"><path d="M12 2.8 20.2 7.3 12 11.8 3.8 7.3Z" fill="${top}"/>`
  + `<path d="M3.8 7.3 12 11.8V21.2L3.8 16.7Z" fill="${left}"/>`
  + `<path d="M20.2 7.3 12 11.8V21.2L20.2 16.7Z" fill="${right}"/></g>`;

const meshTri = (fill = '#d6f0e1', ink = '#1d6b45') =>
  `<g stroke="${ink}"><path d="M12 3.2 21 19.8H3Z" fill="${fill}"/><path d="M7.5 11.5h9L12 19.8Z"/></g>`;

export const ICONS = {
  // ---- objects
  block: svg(cube('#eaf2fd', '#b3cdf2', '#86abe3')),
  cylinder: svg(`<g stroke="${INK}"><path d="M5 6.6v10.8c0 1.7 3.1 3 7 3s7-1.3 7-3V6.6" fill="#b3cdf2"/><ellipse cx="12" cy="6.6" rx="7" ry="3" fill="#eaf2fd"/></g>`),
  tube: svg(`<g stroke="${INK}"><path d="M5 6.6v10.8c0 1.7 3.1 3 7 3s7-1.3 7-3V6.6" fill="#b3cdf2"/><ellipse cx="12" cy="6.6" rx="7" ry="3" fill="#eaf2fd"/><ellipse cx="12" cy="6.6" rx="3.3" ry="1.35" fill="#6d93cc"/></g>`),
  wrap: svg(`<g stroke="#7a5a12"><path d="M3 10 8 5h13l-5 5Z" fill="#fdefc4"/><path d="M16 10l5-5v11l-5 5Z" fill="#dba52e"/><path d="M3 21V10h13v11h-3.5v-7h-6v7Z" fill="#f3c95f"/></g>`),
  frame: svg(`<g stroke="#7a5a12"><path d="M3 9 8 4h13l-5 5Z" fill="#fdefc4"/><path d="M16 9l5-5v12l-5 5Z" fill="#dba52e"/><path fill-rule="evenodd" d="M3 9h13v12H3ZM6.500 12.500v5h6v-5Z" fill="#f3c95f"/></g>`),

  // ---- file
  newDoc: svg(`<g stroke="${INK}"><path d="M6 3h8l5 5v13H6Z" fill="#fff"/><path d="M14 3v5h5"/></g><path d="M12.5 12v6M9.5 15h6" stroke="#1f9d55" stroke-width="1.8"/>`),
  open: svg(`<g stroke="#8a6512"><path d="M3 8.5V6a1.5 1.5 0 0 1 1.5-1.5H9l2 2h8A1.5 1.5 0 0 1 20.500 8v.5Z" fill="#f2cd73"/><path d="M2.6 10h18.8l-1.9 9.5h-15Z" fill="#fde9b2"/></g>`),
  save: svg(`<g stroke="${INK}"><path d="M4.5 3.500h11.500l3.500 3.500v13.500h-15Z" fill="#cfe0f7"/><path d="M8 3.500v5h7v-5" fill="#fff"/><path d="M7.500 20.500v-7h9v7" fill="#fff"/></g>`),
  undo: svg(`<path d="M8.500 14 4 9.500 8.500 5"/><path d="M4 9.500h10.500a5.500 5.500 0 0 1 0 11H11"/>`),
  redo: svg(`<path d="M15.500 14 20 9.500 15.500 5"/><path d="M20 9.500H9.500a5.500 5.500 0 0 0 0 11H13"/>`),

  // ---- edit
  duplicate: svg(`<g stroke="${INK}"><rect x="8.500" y="8.500" width="12" height="12" rx="2" fill="#dce9fa"/><path d="M15.500 8.500v-3a1.500 1.500 0 0 0-1.500-1.500H5.500A1.500 1.500 0 0 0 4 5.500V14a1.500 1.500 0 0 0 1.500 1.500h3"/></g>`),
  trash: svg(`<g stroke="#b42318"><path d="M6 7.500 7 19.300A2 2 0 0 0 9 21h6a2 2 0 0 0 2-1.700L18 7.500Z" fill="#fde4e1"/><path d="M4 7.500h16M10 11.500v5.500M14 11.500v5.500M9 7.500V5a1.500 1.500 0 0 1 1.500-1.500h3A1.500 1.500 0 0 1 15 5v2.500"/></g>`),
  move: svg(`<g stroke="${INK}"><path d="M12 3v18M3 12h18"/><path d="m9.200 5.800 2.800-2.800 2.800 2.800M9.200 18.200l2.800 2.800 2.800-2.800M5.800 9.200 3 12l2.800 2.800M18.200 9.200 21 12l-2.800 2.800"/></g>`),
  focus: svg(`<path d="M3.500 8V3.500H8M16 3.500h4.500V8M20.500 16v4.500H16M8 20.500H3.500V16" stroke="#2f4f7a"/><path d="M12 6.500 17 9.300v5.400L12 17.500 7 14.700V9.300Z" fill="#b3cdf2" stroke="#2f4f7a"/><path d="M7 9.300 12 12l5-2.700M12 12v5.500" stroke="#2f4f7a"/>`),
  database: svg(`<g stroke="#2f4f7a"><path d="M4.500 6v12c0 1.700 3.400 3 7.500 3s7.500-1.300 7.500-3V6" fill="#dce9fa"/><path d="M4.500 12c0 1.700 3.400 3 7.500 3s7.500-1.300 7.500-3"/><ellipse cx="12" cy="6" rx="7.500" ry="3" fill="#eaf2fd"/></g><circle cx="18.500" cy="18.500" r="4.200" fill="#1f9d55" stroke="#fff" stroke-width="1.200"/><path d="M18.500 16.300v4.400M16.300 18.500h4.400" stroke="#fff" stroke-width="1.500"/>`),
  profile: svg(`<g stroke="#2f4f7a"><path d="M4 20h5l1-8h4l1 8h5L16 4H8Z" fill="#b3cdf2"/></g><g fill="#fff" stroke="#2f4f7a"><rect x="2.500" y="18.500" width="3" height="3"/><rect x="6.500" y="2.500" width="3" height="3"/><rect x="14.500" y="2.500" width="3" height="3"/><rect x="18.500" y="18.500" width="3" height="3"/></g>`),
  run: svg(`<path d="M7 4.500v15l12.500-7.500Z" fill="#1f9d55" stroke="#17703d"/>`),
  // wavefunction in a well: Schrödinger–Poisson study
  compute: svg(`<path d="M3.500 4v16h17V4" stroke="#2f4f7a" fill="#eef4fd"/><path d="M3.500 13.500c2.500 0 2.800-6.500 5.700-6.500s3.200 9 6 9 3-4 5.300-4" stroke="#257de0" stroke-width="1.800"/><path d="M3.500 17.500h17" stroke="#9fb3cc" stroke-dasharray="2 2"/>`),
  study: svg(`<rect x="4" y="3.500" width="16" height="17" rx="2" fill="#f4f7fb" stroke="#2f4f7a"/><path d="M7.500 9c1.300 0 1.500-3 3-3s1.700 5 3.200 5 1.500-2 2.800-2" stroke="#257de0" stroke-width="1.600"/><path d="M7.500 14.500h9M7.500 17.500h6" stroke="#8a9bb0"/>`),
  // physics interfaces: orbits around a nucleus; "+" to add one
  physics: svg(`<g stroke="#2f4f7a"><ellipse cx="12" cy="12" rx="9" ry="3.600" fill="#eef4fd"/><ellipse cx="12" cy="12" rx="9" ry="3.600" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.600" transform="rotate(-60 12 12)"/></g><circle cx="12" cy="12" r="2" fill="#257de0" stroke="#1b5fb0"/>`),
  addPhysics: svg(`<g stroke="#2f4f7a"><ellipse cx="10.500" cy="13.500" rx="7.500" ry="3" fill="#eef4fd"/><ellipse cx="10.500" cy="13.500" rx="7.500" ry="3" transform="rotate(60 10.500 13.500)"/><ellipse cx="10.500" cy="13.500" rx="7.500" ry="3" transform="rotate(-60 10.500 13.500)"/></g><circle cx="10.500" cy="13.500" r="1.700" fill="#257de0" stroke="#1b5fb0"/><circle cx="18.500" cy="5.500" r="4" fill="#1f9d55" stroke="#17703d"/><path d="M18.500 3.500v4M16.500 5.500h4" stroke="#fff" stroke-width="1.600"/>`),
  // a matrix in brackets: the k.p Hamiltonian
  matrix: svg(`<path d="M6.500 3.500H4v17h2.500M17.500 3.500H20v17h-2.500" stroke="#2f4f7a"/><g fill="#257de0" stroke="none"><rect x="7" y="6.500" width="3" height="3" rx=".6"/><rect x="14" y="14.500" width="3" height="3" rx=".6"/></g><g fill="#b3cdf2" stroke="none"><rect x="10.500" y="10.500" width="3" height="3" rx=".6"/><rect x="14" y="6.500" width="3" height="3" rx=".6"/><rect x="7" y="14.500" width="3" height="3" rx=".6"/></g>`),
  // matrices out to a file
  npz: svg(`<g stroke="#2f4f7a"><path d="M5 3h9l5 5v13H5Z" fill="#fff"/><path d="M14 3v5h5"/></g><g fill="#257de0" stroke="none"><rect x="7.500" y="11" width="2.500" height="2.500" rx=".5"/><rect x="10.800" y="14.300" width="2.500" height="2.500" rx=".5"/><rect x="14.100" y="17.600" width="2.500" height="2.500" rx=".5"/></g><g fill="#b3cdf2" stroke="none"><rect x="10.800" y="11" width="2.500" height="2.500" rx=".5"/><rect x="7.500" y="14.300" width="2.500" height="2.500" rx=".5"/></g>`),
  results: svg(`<path d="M4 4v16h16" stroke="#2f4f7a"/><path d="M6.500 16.500c2.500-7 4.500-9.500 6.500-9.500s3 3.500 6 4" stroke="#f47230" stroke-width="1.800"/><path d="M6.500 18c3-3 5-4.500 12.500-4.500" stroke="#257de0" stroke-width="1.800"/>`),
  server: svg(`<rect x="4" y="4" width="16" height="6.500" rx="1.500" fill="#eef4fd" stroke="#2f4f7a"/><rect x="4" y="13.500" width="16" height="6.500" rx="1.500" fill="#eef4fd" stroke="#2f4f7a"/><circle cx="7.500" cy="7.250" r="1" fill="#1f9d55" stroke="none"/><circle cx="7.500" cy="16.750" r="1" fill="#1f9d55" stroke="none"/><path d="M11 7.250h6M11 16.750h6" stroke="#8a9bb0"/>`),
  stop: svg(`<rect x="5.500" y="5.500" width="13" height="13" rx="2" fill="#e5484d" stroke="#a52a2e"/>`),
  book: svg(`<g stroke="#2f4f7a"><path d="M4 5.500A1.500 1.500 0 0 1 5.500 4H11v15.500H5.500A1.500 1.500 0 0 0 4 21Z" fill="#dce9fa"/><path d="M20 5.500A1.500 1.500 0 0 0 18.500 4H13v15.500h5.500A1.500 1.500 0 0 1 20 21Z" fill="#eaf2fd"/></g>`),
  python: svg(`<path d="M11.800 2.500c-4.200 0-4 1.800-4 1.800v2h4.100v.7H6.200S3.500 6.700 3.500 11s2.300 4.100 2.300 4.100h1.400v-2s-.1-2.300 2.300-2.300h4s2.200 0 2.200-2.200V4.800S16 2.500 11.800 2.500Z" fill="#3b77b8" stroke="none"/><path d="M12.200 21.500c4.200 0 4-1.800 4-1.800v-2h-4.100V17h5.700s2.700.3 2.700-4-2.300-4.100-2.300-4.100h-1.400v2s.1 2.300-2.300 2.300h-4s-2.200 0-2.200 2.200v3.800S8 21.500 12.200 21.500Z" fill="#f2c94c" stroke="none"/><circle cx="9.600" cy="4.600" r=".8" fill="#fff" stroke="none"/><circle cx="14.400" cy="19.400" r=".8" fill="#fff" stroke="none"/>`),
  export: svg(`<g stroke="#2f4f7a"><path d="M6 3h8l5 5v13H6Z" fill="#fff"/><path d="M14 3v5h5"/></g><path d="m9.500 12.500-2 2 2 2M15.500 12.500l2 2-2 2M13 11.500l-2 6" stroke="#3b77b8"/>`),
  attach: svg(`<g stroke="#b42318"><path d="M5.500 3.500v8.500a6.500 6.500 0 0 0 13 0V3.500h-4.500V12a2 2 0 0 1-4 0V3.500Z" fill="#f6c1bc"/><path d="M5.500 7.500H10M14 7.500h4.500"/></g><path d="M5.500 3.500H10v4H5.500ZM14 3.500h4.500v4H14Z" fill="#fff" stroke="#b42318"/>`),
  eye: svg(`<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12Z"/><circle cx="12" cy="12" r="2.800"/>`),
  eyeOff: svg(`<path d="M4 4l16 16"/><path d="M9.900 6A8.500 8.500 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a15 15 0 0 1-2.700 3.500M6.300 7.800A15 15 0 0 0 2.500 12S6 18.500 12 18.500a8.300 8.300 0 0 0 3.600-.8"/>`),

  // ---- templates
  tplPlanar: svg(`<g stroke="${INK}"><path d="M2.500 15h19v5.500h-19Z" fill="#b3cdf2"/><path d="M8 13.500h8V15H8Z" fill="#f0a93a" stroke="#8a5a0c"/><path d="M8 6.500h8v7H8Z" fill="#f3c95f" stroke="#7a5a12"/><path d="M5.500 10.500H8V15H5.500ZM16 10.500h2.500V15H16Z" fill="#7cc4b6" stroke="#23695c"/></g>`),
  tplFinfet: svg(`<g><path d="M2.500 17.500h19V21h-19Z" fill="#eadfbc" stroke="#857331"/><path d="M10 6h4v11.500h-4Z" fill="#b3cdf2" stroke="${INK}"/><path d="M5.500 17.500V3.500h13v14h-3V7H8.500v10.500Z" fill="#f3c95f" stroke="#7a5a12"/></g>`),
  tplGaa: svg(`<g><path d="M2 12h20" stroke="${INK}" stroke-width="4.500"/><path d="M2 12h20" stroke="#b3cdf2" stroke-width="2.500"/><ellipse cx="12" cy="12" rx="4.200" ry="8.500" fill="#f3c95f" stroke="#7a5a12"/><ellipse cx="12" cy="12" rx="1.600" ry="3.200" fill="#b3cdf2" stroke="${INK}"/></g>`),
  tplDg: svg(`<g><path d="M3 3.500h18v5H3ZM3 15.500h18v5H3Z" fill="#f3c95f" stroke="#7a5a12"/><path d="M3 8.500h18v1.300H3ZM3 14.200h18v1.300H3Z" fill="#f0a93a" stroke="#8a5a0c"/><path d="M3 9.800h18v4.400H3Z" fill="#b3cdf2" stroke="${INK}"/></g>`),
  tplHex: svg(`<g><path d="M21.500 12l-4.750 8.230h-9.500L2.500 12l4.750-8.230h9.500Z" fill="#f3c95f" stroke="#7a5a12"/><path d="M17.200 12l-2.600 4.500H9.400L6.800 12l2.600-4.500h5.200Z" fill="#f0a93a" stroke="#8a5a0c"/><path d="M15.600 12l-1.800 3.120h-3.600L8.400 12l1.800-3.120h3.600Z" fill="#93ab6c" stroke="${INK}"/></g>`),
  tplSheet: svg(`<g><path d="M2.500 19h19v2.500h-19Z" fill="#eadfbc" stroke="#857331"/><path d="M6 3.500h12V19H6Z" fill="#f3c95f" stroke="#7a5a12"/><g fill="#b3cdf2" stroke="${INK}"><rect x="8.500" y="5.500" width="7" height="2.400" rx=".4"/><rect x="8.500" y="10" width="7" height="2.400" rx=".4"/><rect x="8.500" y="14.500" width="7" height="2.400" rx=".4"/></g></g>`),

  // ---- materials / mesh
  materials: svg(`<circle cx="9" cy="14.500" r="6" fill="#7f99c9" stroke="#3d4f6b"/><circle cx="16" cy="9" r="5" fill="#e9a23b" stroke="#8a5a0c"/><ellipse cx="14.300" cy="7.200" rx="1.800" ry="1.200" fill="#fff" opacity=".6" stroke="none"/>`),
  mesh: svg(meshTri()),
  buildMesh: svg(`${meshTri()}<circle cx="18" cy="17.500" r="4.800" fill="#1f9d55" stroke="#fff" stroke-width="1.200"/><path d="m16.600 15.300 3.700 2.200-3.700 2.200Z" fill="#fff" stroke="none"/>`),
  clearMesh: svg(`${meshTri('#eef1f5', '#7b8797')}<circle cx="18" cy="17.500" r="4.800" fill="#fff" stroke="#b42318" stroke-width="1.300"/><path d="m16.200 15.700 3.600 3.600M19.800 15.700l-3.600 3.600" stroke="#b42318"/>`),
  quality: svg(`<g stroke="none"><rect x="3" y="14" width="3.800" height="7" rx=".6" fill="#f46d43"/><rect x="8" y="10" width="3.800" height="11" rx=".6" fill="#f4c545"/><rect x="13" y="4" width="3.800" height="17" rx=".6" fill="#8fce5c"/><rect x="18" y="8" width="3.800" height="13" rx=".6" fill="#1a9850"/></g>`),
  size: svg(`<g stroke="${INK}"><path d="M3 15.500 15.500 3l5.500 5.500L8.500 21Z" fill="#fdefc4"/><path d="m7 11.500 2 2M10 8.500l2 2M13 5.500l2 2"/></g>`),
  tetra: svg(`<g stroke="#1d6b45"><path d="M12 3 21 18.500 9.500 21 3 15Z" fill="#d6f0e1"/><path d="M12 3 9.500 21M3 15l18 3.500" stroke-dasharray="0"/></g>`),

  // ---- view
  zoomExtents: svg(`<path d="M3.500 8.500v-5h5M15.500 3.500h5v5M20.500 15.500v5h-5M8.500 20.500h-5v-5"/><rect x="8" y="8" width="8" height="8" rx="1" fill="#dce9fa" stroke="${INK}"/>`),
  viewIso: svg(cube('#f4f7fb', '#dfe7f1', '#c5d2e2', '#4a5a70')),
  viewFront: svg(cube('#f4f7fb', '#8bb4ee', '#dfe7f1', '#4a5a70')),
  viewTop: svg(cube('#8bb4ee', '#f4f7fb', '#dfe7f1', '#4a5a70')),
  viewSide: svg(cube('#f4f7fb', '#dfe7f1', '#8bb4ee', '#4a5a70')),
  perspective: svg(`<g stroke="${INK}"><path d="M3 5.500 14 8.500v7L3 18.500Z" fill="#dce9fa"/><path d="M14 8.500 21 6v12l-7-2.500"/></g>`),
  edges: svg(`<g stroke="#1f2937" stroke-width="1.800"><path d="M12 3 20 7.500v9L12 21 4 16.500v-9Z"/><path d="M4 7.500 12 12l8-4.500M12 12v9"/></g>`),
  wireframe: svg(`<g stroke="#4a5a70"><path d="M12 3 20 7.500v9L12 21 4 16.500v-9Z"/><path d="M4 7.500 12 12l8-4.500M12 12v9"/><path d="M12 3v9M4 16.500 12 12l8 4.500" stroke-dasharray="1.500 2.200"/></g>`),
  transparency: svg(`<g stroke="${INK}"><rect x="3.500" y="3.500" width="11.500" height="11.500" rx="1.500" fill="#b3cdf2"/><rect x="9" y="9" width="11.500" height="11.500" rx="1.500" fill="#f3c95f" fill-opacity=".5"/></g>`),
  grid: svg(`<g stroke="#4a5a70"><rect x="3.500" y="3.500" width="17" height="17" rx="1.500" fill="#f4f7fb"/><path d="M3.500 9.200h17M3.500 14.800h17M9.200 3.500v17M14.800 3.500v17"/></g>`),
  clip: svg(`<g stroke="${INK}"><path d="M12 11.800 3.800 7.300v9.400L12 21.200Z" fill="#b3cdf2"/><path d="M12 2.800 3.800 7.300 12 11.800Z" fill="#eaf2fd"/></g><path d="M12 1.800v20.400" stroke="#d1342b" stroke-width="1.800"/><path d="M12 11.800l8.200-4.500v9.400L12 21.200M12 2.800l8.200 4.500" stroke="#8a97a8" stroke-dasharray="1.500 2.200"/>`),
  camera: svg(`<g stroke="${INK}"><path d="M3 8a1.500 1.500 0 0 1 1.500-1.500H8l1.500-2.500h5L16 6.500h3.500A1.500 1.500 0 0 1 21 8v10a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 18Z" fill="#dce9fa"/><circle cx="12" cy="12.800" r="3.700" fill="#fff"/></g>`),
  palette: svg(`<g stroke="${INK}"><path d="M12 3a9 9 0 1 0 0 18c1.400 0 2-1 2-2 0-1.300-1-1.600-1-2.800 0-1 .8-1.700 2-1.700h2.500A3.500 3.500 0 0 0 21 11c0-4.400-4-8-9-8Z" fill="#fff"/></g><circle cx="7.800" cy="11.500" r="1.300" fill="#e15759" stroke="none"/><circle cx="11" cy="7.500" r="1.300" fill="#edc948" stroke="none"/><circle cx="15.800" cy="8.300" r="1.300" fill="#4e79a7" stroke="none"/>`),

  // ---- tree
  model: svg(`<g stroke="${INK}"><path d="M6 3h8l5 5v13H6Z" fill="#eaf2fd"/><path d="M14 3v5h5"/></g>`),
  component: svg(`<g stroke="#4a5a70"><rect x="3.500" y="3.500" width="17" height="17" rx="3" fill="#eef2f7"/><path d="M8 12h8M12 8v8"/></g>`),
  geometry: svg(cube('#eaf2fd', '#b3cdf2', '#86abe3')),

  // ---- misc
  expand: svg(`<path d="m7 9 5 5 5-5"/><path d="M5 5h14M5 19h14" opacity=".45"/>`),
  collapse: svg(`<path d="m7 14 5-5 5 5"/><path d="M5 5h14M5 19h14" opacity=".45"/>`),
  close: svg(`<path d="M6 6l12 12M18 6 6 18"/>`),
  target: svg(`<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.200"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>`),
  broom: svg(`<path d="M14 4 10 14M6.500 13.500l7 2.500-2 5.500H4.500Z"/>`),
  logo: `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#2563eb"/><path d="M6 23h20v3H6z" fill="#bfdbfe"/><path d="M13 9h6v14h-6z" fill="#fff"/><path d="M9 6h14v12h-3V9h-8v9H9z" fill="#fbbf24"/></svg>`,
};

/** Shaded sphere in the material's colour. */
export function matIcon(color) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.700" fill="${color}" stroke="rgba(15,23,42,.45)" stroke-width="1"/>`
    + `<path d="M12 3.300a8.700 8.700 0 0 1 0 17.400A11 11 0 0 0 12 3.300Z" fill="#000" opacity=".13"/>`
    + `<ellipse cx="9" cy="8.300" rx="3.200" ry="2.100" fill="#fff" opacity=".6" transform="rotate(-30 9 8.300)"/></svg>`;
}
