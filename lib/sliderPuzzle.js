'use strict';
/**
 * Second layer of the robot check: slide the piece into the gap.
 *
 * Shown after the picture code (and Cloudflare, when its keys are set) has
 * passed, on every finder page except medical ones (an emergency helper must
 * get through fast, so medical pages stop at the picture code).
 *
 * The server paints a small scene of its own (sky, sun, hills, road, trees,
 * houses: all plain shapes, random each time) into pixels, cuts a jigsaw piece
 * out at a random spot, and sends two PNGs: the scene with a dark gap, and the
 * piece. PNGs, not SVG, so the gap's position is nowhere in the markup. A
 * second, fainter gap on a different row is a decoy (the piece only slides
 * sideways on its own row, so people are not misled). Fine pixel noise makes
 * plain edge-finding less reliable.
 *
 * The finder drags the piece; the page sends where it was let go and the path
 * of the drag (time, x). The server checks, using a signed one-use token tied
 * to the browser cookie and the tag:
 *  - the piece sits within TOLERANCE px of the gap
 *  - the drag took at least MIN_DRAG_MS and the puzzle was on screen for at
 *    least MIN_SHOW_MS
 *  - the path is believable: enough points, time moves forward, starts at the
 *    left, ends where it was let go, and the speed is not constant (scripts
 *    that move in one straight even sweep fail)
 * A wrong try gives a new puzzle, up to MAX_TRIES; after that the finder
 * starts again from the picture code.
 */
const crypto = require('crypto');
const zlib = require('zlib');

const W = 280, H = 160;          // scene size in px
const P = 52;                    // piece box size
const TOLERANCE = 6;
const TTL_MS = 2 * 60 * 1000;
const MAX_TRIES = 3;
let MIN_DRAG_MS = 350;
let MIN_SHOW_MS = 700;
const SECRET = process.env.HUMAN_CHECK_SECRET || process.env.NODE_SESSION_SECRET || 'dev-human-check-secret';

function rnd(a, b) { return a + (crypto.randomInt(0, 1000000) / 1000000) * (b - a); }
function ri(a, b) { return crypto.randomInt(a, b + 1); }
function pick(arr) { return arr[crypto.randomInt(0, arr.length)]; }
function sign(str) { return crypto.createHmac('sha256', SECRET).update(str).digest('base64url'); }
function bindHash(bind) { return crypto.createHash('sha256').update(String(bind || '')).digest('base64url').slice(0, 16); }

// ---- tiny painter (RGB buffer) ----------------------------------------------
function hex(c) { return [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)); }
function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }

function makeCanvas(w, h) { return { w, h, px: new Uint8ClampedArray(w * h * 3) }; }
function setPx(cv, x, y, c, a = 1) {
  if (x < 0 || y < 0 || x >= cv.w || y >= cv.h) return;
  const k = (y * cv.w + x) * 3;
  for (let i = 0; i < 3; i++) cv.px[k + i] = cv.px[k + i] * (1 - a) + c[i] * a;
}
function fillRect(cv, x0, y0, x1, y1, c, a = 1) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(cv.h, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(cv.w, Math.ceil(x1)); x++) setPx(cv, x, y, c, a);
}
function fillCircle(cv, cx, cy, r, c, a = 1) {
  for (let y = Math.floor(cy - r); y <= cy + r; y++)
    for (let x = Math.floor(cx - r); x <= cx + r; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) setPx(cv, x, y, c, a);
}
function fillPoly(cv, pts, c, a = 1) { // even-odd scanline
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(cv.h - 1, Math.ceil(maxY)); y++) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      if ((y1 <= y + 0.5 && y2 > y + 0.5) || (y2 <= y + 0.5 && y1 > y + 0.5)) xs.push(x1 + ((y + 0.5 - y1) / (y2 - y1)) * (x2 - x1));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2)
      for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x <= Math.min(cv.w - 1, Math.floor(xs[i + 1] - 0.5)); x++) setPx(cv, x, y, c, a);
  }
}

const SKIES = [['#7dd3fc', '#e0f2fe'], ['#fdba74', '#fef3c7'], ['#a5b4fc', '#e0e7ff'], ['#5eead4', '#f0fdfa'], ['#f9a8d4', '#fdf2f8']];
const HILLS = [['#4d7c0f', '#65a30d', '#84cc16'], ['#166534', '#15803d', '#22c55e'], ['#0f766e', '#14b8a6', '#5eead4'], ['#713f12', '#a16207', '#ca8a04']];
const WALLS = ['#fde68a', '#fecaca', '#e2e8f0', '#fed7aa', '#ddd6fe', '#bfdbfe'];
const ROOFS = ['#b91c1c', '#7c2d12', '#334155', '#9a3412', '#0f766e'];

function hillLine(base, amp, seedF, seedP) {
  const pts = [[0, H]];
  for (let x = 0; x <= W; x += 8) pts.push([x, base + amp * Math.sin(x * seedF + seedP) + amp * 0.5 * Math.sin(x * seedF * 2.3 + seedP * 1.7)]);
  pts.push([W, H]);
  return pts;
}

function paintScene() {
  const cv = makeCanvas(W, H);
  const [top, bottom] = pick(SKIES).map(hex);
  for (let y = 0; y < H; y++) fillRect(cv, 0, y, W, y + 1, mix(top, bottom, y / H));
  fillCircle(cv, rnd(30, W - 30), rnd(18, 45), rnd(12, 20), hex(pick(['#fde047', '#fb923c', '#fef08a'])));
  for (let i = 0; i < ri(2, 4); i++) { // clouds
    const cx = rnd(10, W - 10), cy = rnd(12, 55);
    for (let k = 0; k < 4; k++) fillCircle(cv, cx + k * rnd(7, 11), cy + rnd(-4, 4), rnd(7, 12), [255, 255, 255], 0.85);
  }
  const hills = pick(HILLS).map(hex);
  fillPoly(cv, hillLine(rnd(70, 90), rnd(8, 16), rnd(0.015, 0.03), rnd(0, 6)), hills[2]);
  fillPoly(cv, hillLine(rnd(95, 110), rnd(6, 12), rnd(0.02, 0.04), rnd(0, 6)), hills[1]);
  // houses and trees on the middle ground
  const things = ri(4, 7);
  for (let i = 0; i < things; i++) {
    const x = rnd(5, W - 30), base = rnd(110, 125);
    if (crypto.randomInt(0, 2)) {
      const w = rnd(22, 34), h = rnd(16, 24);
      fillRect(cv, x, base - h, x + w, base, hex(pick(WALLS)));
      fillPoly(cv, [[x - 3, base - h], [x + w / 2, base - h - rnd(10, 16)], [x + w + 3, base - h]], hex(pick(ROOFS)));
      fillRect(cv, x + w * 0.4, base - h * 0.55, x + w * 0.6, base, hex('#78350f'));
      fillRect(cv, x + w * 0.1, base - h * 0.8, x + w * 0.3, base - h * 0.5, hex('#bae6fd'));
    } else {
      fillRect(cv, x + 6, base - 14, x + 10, base, hex('#92400e'));
      const g = hex(pick(['#15803d', '#166534', '#4d7c0f', '#0f766e']));
      fillCircle(cv, x + 8, base - 22, rnd(9, 13), g);
      fillCircle(cv, x + 2, base - 15, rnd(6, 8), g);
      fillCircle(cv, x + 14, base - 15, rnd(6, 8), g);
    }
  }
  fillPoly(cv, hillLine(rnd(126, 136), rnd(3, 6), rnd(0.02, 0.05), rnd(0, 6)), hills[0]);
  // road with dashes
  const ry = rnd(138, 146);
  fillRect(cv, 0, ry, W, ry + 12, hex('#475569'));
  for (let x = rnd(-10, 0); x < W; x += 22) fillRect(cv, x, ry + 5, x + 11, ry + 7, hex('#f8fafc'));
  // a car on the road
  const cx = rnd(10, W - 60), car = hex(pick(['#dc2626', '#2563eb', '#ea580c', '#7c3aed', '#0d9488']));
  fillPoly(cv, [[cx, ry + 2], [cx + 4, ry - 8], [cx + 14, ry - 9], [cx + 20, ry - 16], [cx + 36, ry - 16], [cx + 42, ry - 9], [cx + 50, ry - 7], [cx + 52, ry + 2]], car);
  fillPoly(cv, [[cx + 21, ry - 14], [cx + 28, ry - 14], [cx + 28, ry - 9], [cx + 17, ry - 9]], hex('#e0f2fe'));
  fillCircle(cv, cx + 13, ry + 3, 5, hex('#111827'));
  fillCircle(cv, cx + 40, ry + 3, 5, hex('#111827'));
  // fine noise over everything
  for (let i = 0; i < cv.px.length; i += 3) {
    const n = crypto.randomInt(0, 17) - 8;
    cv.px[i] += n; cv.px[i + 1] += n; cv.px[i + 2] += n;
  }
  return cv;
}

// ---- piece shape ------------------------------------------------------------
// A square with a round tab on top and on the right, random which way each
// tab points (out or in), inside a P x P box.
function makeMask() {
  const s = 34, o = 9, r = 7;
  const topOut = crypto.randomInt(0, 2) === 1, rightOut = crypto.randomInt(0, 2) === 1;
  const tx = o + s * rnd(0.35, 0.65), ty = o + s * rnd(0.35, 0.65);
  return (x, y) => {
    let inside = x >= o && x < o + s && y >= o && y < o + s;
    const dTop = (x - tx) ** 2 + (y - o) ** 2 <= r * r;
    const dRight = (x - (o + s)) ** 2 + (y - ty) ** 2 <= r * r;
    if (dTop) inside = topOut ? true : (inside && false);
    if (dRight) inside = rightOut ? true : (inside && false);
    return inside;
  };
}
function edge(mask, x, y) {
  return mask(x, y) && (!mask(x - 1, y) || !mask(x + 1, y) || !mask(x, y - 1) || !mask(x, y + 1));
}

// ---- PNG --------------------------------------------------------------------
let CRC_T = null;
function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  if (!CRC_T) { CRC_T = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
  let c = 0xffffffff; for (const b of buf) c = CRC_T[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, c]);
}
function png(w, h, channels, px) {
  const raw = Buffer.alloc((w * channels + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * channels + 1)] = 0;
    for (let i = 0; i < w * channels; i++) raw[y * (w * channels + 1) + 1 + i] = px[y * w * channels + i];
  }
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const dataUri = (buf) => 'data:image/png;base64,' + buf.toString('base64');

// ---- puzzle -----------------------------------------------------------------
let lastGapForTests = null;

function newPuzzle(code, bind, tryNo = 1) {
  const scene = paintScene();
  const mask = makeMask();
  const gx = ri(Math.round(P * 1.4), W - P - 4);
  const gy = ri(6, H - P - 6);
  // decoy gap on another row, so it can't be mistaken for the slot
  const rows = [];
  for (let y = 2; y <= H - P - 2; y++) if (Math.abs(y - gy) >= 32) rows.push(y);
  const dy = rows.length ? pick(rows) : (gy > H / 2 ? 2 : H - P - 2);
  const dx = ri(10, W - P - 10);

  // piece pixels (RGBA)
  const piece = new Uint8ClampedArray(P * P * 4);
  for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) {
    if (!mask(x, y)) continue;
    const k = ((gy + y) * W + gx + x) * 3, q = (y * P + x) * 4;
    const e = edge(mask, x, y);
    piece[q] = e ? 255 : scene.px[k]; piece[q + 1] = e ? 255 : scene.px[k + 1]; piece[q + 2] = e ? 255 : scene.px[k + 2];
    piece[q + 3] = 255;
  }
  // background with the gap (dark) and the decoy (fainter)
  const bg = makeCanvas(W, H); bg.px.set(scene.px);
  for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) {
    if (!mask(x, y)) continue;
    const e = edge(mask, x, y);
    setPx(bg, gx + x, gy + y, e ? [255, 255, 255] : [15, 23, 42], e ? 0.8 : 0.55);
    setPx(bg, dx + x, dy + y, e ? [255, 255, 255] : [15, 23, 42], e ? 0.45 : 0.3);
  }
  if (process.env.NODE_ENV === 'test') lastGapForTests = gx;

  const iat = Date.now(), exp = iat + TTL_MS;
  const nonce = crypto.randomBytes(9).toString('base64url');
  const body = `${code}.${iat}.${exp}.${nonce}.${tryNo}`;
  const token = `${body}.${sign(`p.${body}.${bindHash(bind)}.${gx}`)}`;
  return { bg: dataUri(png(W, H, 3, bg.px)), piece: dataUri(png(P, P, 4, piece)), y: gy, w: W, h: H, size: P, token };
}

const usedNonces = new Map();
function useNonce(nonce, exp) {
  const now = Date.now();
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, exp);
  if (usedNonces.size > 20000) for (const [k, e] of usedNonces) if (e < now) usedNonces.delete(k);
  return true;
}

/** Is the drag path believable? path = [[ms, x], ...] from the start of the drag. */
function pathLooksHuman(path, x) {
  if (!Array.isArray(path) || path.length < 6 || path.length > 600) return false;
  let prevT = -1;
  for (const p of path) {
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
    if (p[0] < prevT) return false;
    prevT = p[0];
  }
  const dur = path[path.length - 1][0] - path[0][0];
  if (dur < MIN_DRAG_MS || dur > 60000) return false;
  if (path[0][1] > 12) return false;
  if (Math.abs(path[path.length - 1][1] - x) > 4) return false;
  const speeds = [];
  for (let i = 1; i < path.length; i++) {
    const dt = path[i][0] - path[i - 1][0];
    if (dt > 0) speeds.push((path[i][1] - path[i - 1][1]) / dt);
  }
  if (speeds.length < 4) return false;
  const mean = speeds.reduce((s, v) => s + v, 0) / speeds.length;
  const sd = Math.sqrt(speeds.reduce((s, v) => s + (v - mean) ** 2, 0) / speeds.length);
  return Math.abs(mean) > 0 && sd / Math.abs(mean) > 0.15; // one even sweep = script
}

/** Returns { ok, tryNo } ; tryNo is 0 when the token itself is bad. */
function checkPuzzle(code, token, x, path, bind) {
  const parts = String(token || '').split('.');
  if (parts.length !== 6) return { ok: false, tryNo: 0 };
  const [tCode, iat, exp, nonce, tryStr, mac] = parts;
  if (tCode !== code || !/^\d+$/.test(iat) || !/^\d+$/.test(exp) || !/^[1-9]$/.test(tryStr)) return { ok: false, tryNo: 0 };
  if (!/^[A-Za-z0-9_-]{8,20}$/.test(nonce)) return { ok: false, tryNo: 0 };
  const now = Date.now();
  if (Number(exp) < now) return { ok: false, tryNo: 0 };
  const tryNo = Number(tryStr);
  const xs = Number(x);
  if (!Number.isFinite(xs) || xs < 0 || xs > W) { useNonce(nonce, Number(exp)); return { ok: false, tryNo }; }
  // find the gap the token was signed for, without the gap being in the token
  const bh = bindHash(bind);
  let gap = -1;
  const lo = Math.max(0, Math.floor(xs) - TOLERANCE), hi = Math.min(W, Math.ceil(xs) + TOLERANCE);
  for (let g = lo; g <= hi; g++) {
    const exp2 = Buffer.from(sign(`p.${tCode}.${iat}.${exp}.${nonce}.${tryStr}.${bh}.${g}`));
    const given = Buffer.from(mac);
    if (exp2.length === given.length && crypto.timingSafeEqual(exp2, given)) { gap = g; break; }
  }
  if (!useNonce(nonce, Number(exp))) return { ok: false, tryNo: 0 };
  if (now - Number(iat) < MIN_SHOW_MS) return { ok: false, tryNo };
  if (gap < 0) return { ok: false, tryNo };
  if (!pathLooksHuman(path, xs)) return { ok: false, tryNo };
  return { ok: true, tryNo };
}

module.exports = {
  newPuzzle, checkPuzzle, pathLooksHuman, MAX_TRIES,
  _lastGapForTests: () => lastGapForTests,
  _setTimingForTests: (drag, show) => { MIN_DRAG_MS = drag; MIN_SHOW_MS = show; },
  _resetForTests: () => { usedNonces.clear(); lastGapForTests = null; },
};
