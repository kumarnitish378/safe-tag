'use strict';
/**
 * Pick-the-squares picture for the robot check (see lib/humanCheck.js).
 *
 * Draws an N x N grid (3x3 or 4x4) of simple scenes: cars, bicycles, trees,
 * houses and traffic lights, each drawn by us as plain shapes (no stock photos,
 * no emojis, no text). Every tile is randomly coloured, sized, turned, flipped
 * and jittered, and all shapes from all tiles are mixed into one shuffled list
 * of paths, so no element in the SVG says which tile or thing it belongs to.
 */
const crypto = require('crypto');

const TILE = 100; // px per square inside the SVG

function rnd(a, b) { return a + (crypto.randomInt(0, 1000000) / 1000000) * (b - a); }
function pick(arr) { return arr[crypto.randomInt(0, arr.length)]; }
function f(n) { return n.toFixed(1); }
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const INK = '#1f2937';
const BODY = ['#dc2626', '#2563eb', '#0d9488', '#ea580c', '#64748b', '#7c3aed', '#ca8a04'];
const GREEN = ['#15803d', '#16a34a', '#4d7c0f', '#166534'];
const WALL = ['#fde68a', '#fecaca', '#e2e8f0', '#fed7aa', '#ddd6fe'];
const ROOF = ['#b91c1c', '#7c2d12', '#334155', '#9a3412'];
const BG = ['#f1f5f9', '#ecfeff', '#f0fdf4', '#fefce8', '#fdf2f8', '#eef2ff'];

// Shapes on a 100 x 100 tile. poly: points (closed unless open:true);
// circ: centre + radius (drawn as a jittered polygon). fill null = outline only.
const SCENES = {
  car: () => {
    const body = pick(BODY);
    return [
      { pts: [[12, 64], [15, 51], [30, 48], [38, 35], [64, 35], [75, 48], [88, 52], [90, 64]], fill: body },
      { pts: [[40, 39], [50, 39], [50, 48], [34, 48]], fill: '#e0f2fe' },
      { pts: [[54, 39], [62, 39], [70, 48], [54, 48]], fill: '#e0f2fe' },
      { c: [29, 65], r: 8.5, fill: INK }, { c: [72, 65], r: 8.5, fill: INK },
      { c: [29, 65], r: 3, fill: '#cbd5e1' }, { c: [72, 65], r: 3, fill: '#cbd5e1' },
    ];
  },
  bicycle: () => {
    const frame = pick(BODY);
    return [
      { c: [27, 64], r: 15, fill: null, w: 3 }, { c: [73, 64], r: 15, fill: null, w: 3 },
      { pts: [[27, 64], [43, 41], [66, 41], [73, 64]], open: true, fill: null, ink: frame, w: 4 },
      { pts: [[43, 41], [51, 64], [27, 64]], open: true, fill: null, ink: frame, w: 4 },
      { pts: [[51, 64], [66, 41]], open: true, fill: null, ink: frame, w: 4 },
      { pts: [[37, 34], [48, 34]], open: true, fill: null, w: 4 },
      { pts: [[43, 41], [42, 34]], open: true, fill: null, w: 3 },
      { pts: [[66, 41], [63, 31], [71, 30]], open: true, fill: null, w: 3 },
    ];
  },
  tree: () => {
    const g = pick(GREEN);
    return [
      { pts: [[45, 88], [46, 58], [54, 58], [55, 88]], fill: '#92400e' },
      { c: [50, 38], r: 20, fill: g }, { c: [35, 51], r: 14, fill: g }, { c: [65, 51], r: 14, fill: g },
    ];
  },
  house: () => [
    { pts: [[22, 50], [78, 50], [78, 87], [22, 87]], fill: pick(WALL) },
    { pts: [[15, 53], [50, 20], [85, 53]], fill: pick(ROOF) },
    { pts: [[44, 87], [44, 66], [56, 66], [56, 87]], fill: '#78350f' },
    { pts: [[27, 58], [38, 58], [38, 69], [27, 69]], fill: '#bae6fd' },
    { pts: [[62, 58], [73, 58], [73, 69], [62, 69]], fill: '#bae6fd' },
  ],
  traffic: () => [
    { pts: [[48, 92], [48, 54], [52, 54], [52, 92]], fill: INK },
    { pts: [[38, 10], [62, 10], [62, 56], [38, 56]], fill: '#111827' },
    { c: [50, 20], r: 5.5, fill: '#ef4444' }, { c: [50, 33], r: 5.5, fill: '#f59e0b' }, { c: [50, 46], r: 5.5, fill: '#22c55e' },
  ],
};
const LABELS = { car: 'cars', bicycle: 'bicycles', tree: 'trees', house: 'houses', traffic: 'traffic lights' };
const KINDS = Object.keys(SCENES);

function circlePts(cx, cy, r) {
  const n = 16, out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** Shapes of one scene placed in tile (col,row), as path entries. */
function placeScene(kind, col, row) {
  const s = rnd(0.68, 0.92), rot = rnd(-0.26, 0.26), flip = crypto.randomInt(0, 2) ? -1 : 1;
  const ox = col * TILE + TILE / 2 + rnd(-7, 7), oy = row * TILE + TILE / 2 + rnd(-7, 7);
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const tf = ([x, y]) => {
    const px = (x - 50 + rnd(-1.4, 1.4)) * s * flip, py = (y - 50 + rnd(-1.4, 1.4)) * s;
    return [ox + px * cos - py * sin, oy + px * sin + py * cos];
  };
  return SCENES[kind]().map((sh) => {
    const raw = sh.c ? circlePts(sh.c[0], sh.c[1], sh.r) : sh.pts;
    const pts = raw.map(tf);
    const closed = !sh.open;
    let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 1; i < pts.length; i++) d += `L${f(pts[i][0])} ${f(pts[i][1])}`;
    if (closed) d += 'Z';
    return { d, fill: sh.fill || 'none', ink: sh.ink || INK, w: (sh.w || 2) * s };
  });
}

/**
 * New grid. size 3 or 4. Returns { svg, kind, label, answer } where answer is
 * the sorted list of square numbers (0 = top left, row by row) that show `kind`.
 */
function makeGrid(size) {
  const n = size === 3 ? 3 : 4;
  const total = n * n;
  const kind = pick(KINDS);
  const others = KINDS.filter(k => k !== kind);
  const hits = n === 3 ? crypto.randomInt(2, 4) : crypto.randomInt(3, 6); // 2-3 or 3-5 squares
  const order = shuffle([...Array(total).keys()]);
  const targets = new Set(order.slice(0, hits));
  const W = n * TILE;
  const shapes = [];
  let tiles = '';
  for (let i = 0; i < total; i++) {
    const col = i % n, row = Math.floor(i / n);
    tiles += `<rect x="${col * TILE}" y="${row * TILE}" width="${TILE}" height="${TILE}" fill="${pick(BG)}"/>`;
    shapes.push(...placeScene(targets.has(i) ? kind : pick(others), col, row));
  }
  // noise: a few thin curves across the whole picture, and dots
  for (let i = 0; i < 5; i++) {
    shapes.push({
      d: `M${f(rnd(-5, 10))} ${f(rnd(0, W))}C${f(rnd(W * 0.2, W * 0.4))} ${f(rnd(0, W))} ${f(rnd(W * 0.6, W * 0.8))} ${f(rnd(0, W))} ${f(rnd(W - 10, W + 5))} ${f(rnd(0, W))}`,
      fill: 'none', ink: pick(['#94a3b8', '#64748b', '#0f766e']), w: rnd(0.8, 1.6),
    });
  }
  shuffle(shapes);
  let dots = '';
  for (let i = 0; i < total * 6; i++) dots += `<circle cx="${f(rnd(0, W))}" cy="${f(rnd(0, W))}" r="${f(rnd(0.6, 1.8))}" fill="#64748b" opacity="${f(rnd(0.25, 0.6))}"/>`;
  let lines = '';
  for (let k = 1; k < n; k++) {
    lines += `<path d="M${k * TILE} 0V${W}M0 ${k * TILE}H${W}" stroke="#ffffff" stroke-width="4"/>`;
  }
  const body = shapes.map(p => `<path d="${p.d}" fill="${p.fill}" stroke="${p.ink}" stroke-width="${f(p.w)}"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}">${tiles}${dots}` +
    `<g stroke-linecap="round" stroke-linejoin="round">${body}</g>${lines}</svg>`;
  return { svg, kind, label: LABELS[kind], answer: [...targets].sort((a, b) => a - b) };
}

module.exports = { makeGrid, LABELS };
