'use strict';
/**
 * "I'm not a robot" check that guards every finder-page contact number.
 *
 * Tag pages never contain the owner's number. When a finder taps Call / SMS /
 * WhatsApp, the page asks for this check first; only a passed check makes the
 * server return the contact links (see POST /api/contact/:code in server.js).
 *
 * The picture code is always required: the server draws 4-5 distorted digits
 * as an SVG made only of paths (no text, so the answer is nowhere in the page
 * or the API response) with crossing noise lines and dots.
 *
 * When TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are both set, Cloudflare
 * Turnstile is required as well (mode 'turnstile'): the finder must type the
 * picture code AND pass Turnstile, and the server checks both. Turnstile alone
 * often passes people with no effort, so it never replaces the picture code.
 *
 * Built-in token rules (all checked on the server):
 *  - signed with an HMAC, tied to the tag and to a short-lived browser cookie
 *  - expires after CHALLENGE_TTL_MS
 *  - one use only: right or wrong, an answer uses it up (wrong = new picture)
 *  - answered no sooner than MIN_SOLVE_MS after it was issued (bots answer
 *    instantly, people need a moment to read)
 *
 * Reveal limits (in memory, per app instance):
 *  - per tag:  PER_TAG_MAX reveals per PER_TAG_WINDOW_MS
 *  - per IP is handled by express-rate-limit in server.js
 */
const crypto = require('crypto');

let   TURNSTILE_SITE_KEY   = process.env.TURNSTILE_SITE_KEY || '';
let   TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';
const SECRET = process.env.HUMAN_CHECK_SECRET || process.env.NODE_SESSION_SECRET || 'dev-human-check-secret';
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const CHALLENGE_TTL_MS  = 2 * 60 * 1000;
let   MIN_SOLVE_MS      = parseInt(process.env.HC_MIN_SOLVE_MS || '1500', 10);
const PER_TAG_MAX       = parseInt(process.env.CONTACT_REVEALS_PER_TAG || '10', 10);
const PER_TAG_WINDOW_MS = 60 * 60 * 1000;
const DIGITS = '23456789'; // no 0/1, they look like O/l

function mode() {
  return TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY ? 'turnstile' : 'builtin';
}

/** Data the page needs to show the check (never secret). */
function clientConfig() {
  return mode() === 'turnstile'
    ? { mode: 'turnstile', siteKey: TURNSTILE_SITE_KEY }
    : { mode: 'builtin' };
}

function sign(str) {
  return crypto.createHmac('sha256', SECRET).update(str).digest('base64url');
}
function bindHash(bind) {
  return crypto.createHash('sha256').update(String(bind || '')).digest('base64url').slice(0, 16);
}

// ---- picture code (SVG of paths only) ---------------------------------------
// Stroke shapes on a 10 x 16 grid (x right, y down). Several strokes per digit.
const GLYPHS = {
  2: [[[1, 4], [2, 1.5], [5, 0.5], [8, 1.5], [9, 4], [8, 7], [1, 15], [9, 15]]],
  3: [[[1, 2], [4, 0.5], [8, 1.5], [8.5, 4], [7, 6.5], [4, 7.5]],
      [[7, 6.5], [9, 9], [9, 12.5], [7, 15], [4, 15.5], [1, 14]]],
  4: [[[7, 15.5], [7, 0.5], [0.5, 11], [9.5, 11]]],
  5: [[[8.5, 0.5], [2, 0.5], [1.5, 7], [4, 6], [7, 6.5], [9, 9], [9, 12.5], [7, 15], [4, 15.5], [1, 14]]],
  6: [[[8, 1.5], [5, 0.5], [2, 2], [1, 6], [1, 11], [2, 14.5], [5, 15.5], [8, 14.5], [9, 11.5], [8, 8.5], [5, 7.5], [2, 8.5], [1, 10.5]]],
  7: [[[-0.5, 0.8], [10, 0.3], [4, 15.5]]],
  8: [[[5, 7.5], [2, 6], [1.5, 3.5], [3, 1], [5, 0.5], [7, 1], [8.5, 3.5], [8, 6], [5, 7.5]],
      [[5, 7.5], [2, 9], [1, 12], [2.5, 15], [5, 15.5], [7.5, 15], [9, 12], [8, 9], [5, 7.5]]],
  9: [[[9, 5.5], [8, 7.5], [5, 8.5], [2, 7.5], [1, 4.5], [2, 1.5], [5, 0.5], [8, 1.5], [9, 4.5], [9, 10], [8, 14], [5, 15.5], [2, 14.5]]],
};
const INKS = ['#0A2342', '#1e3a5f', '#334155', '#0f4c5c', '#3b2f63'];

function rnd(a, b) { return a + (crypto.randomInt(0, 1000000) / 1000000) * (b - a); }
function pick(arr) { return arr[crypto.randomInt(0, arr.length)]; }
function f(n) { return n.toFixed(1); }

// Smooth path through points (quadratic curves via midpoints).
function smoothPath(pts) {
  if (pts.length < 3) return `M${f(pts[0][0])} ${f(pts[0][1])}L${f(pts[1][0])} ${f(pts[1][1])}`;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
  }
  const last = pts[pts.length - 1];
  return d + `L${f(last[0])} ${f(last[1])}`;
}

function drawCode(answer) {
  const n = answer.length;
  const W = 40 * n + 20, H = 72;
  const waveA = rnd(2, 4.5), waveF = rnd(0.03, 0.06), waveP = rnd(0, 6.3);
  const paths = [];
  const cell = (W - 20) / n;
  for (let i = 0; i < n; i++) {
    const s = rnd(2.7, 3.4);                 // grid unit -> px
    const rot = rnd(-0.31, 0.31);            // about +-18 degrees
    const skew = rnd(-0.28, 0.28);
    const cx = 10 + cell * (i + 0.5) + rnd(-4, 4);
    const cy = H / 2 + rnd(-5, 5);
    const ink = pick(INKS), sw = rnd(2.6, 3.6);
    for (const stroke of GLYPHS[answer[i]]) {
      const pts = stroke.map(([x, y]) => {
        let px = (x - 5 + rnd(-0.55, 0.55)) * s, py = (y - 8 + rnd(-0.55, 0.55)) * s;
        px += py * skew;
        const rx = px * Math.cos(rot) - py * Math.sin(rot);
        const ry = px * Math.sin(rot) + py * Math.cos(rot);
        const X = cx + rx;
        return [X, cy + ry + waveA * Math.sin(X * waveF + waveP)];
      });
      // split long strokes into overlapping pieces so no path is a whole digit
      const step = pts.length > 6 ? Math.ceil(pts.length / 2) : pts.length;
      for (let k = 0; k < pts.length - 1; k += step) {
        paths.push({ d: smoothPath(pts.slice(k, Math.min(pts.length, k + step + 1))), ink, sw });
      }
    }
  }
  // noise: curves across the picture in the same inks, some as thick as digits
  for (let i = 0; i < 4; i++) {
    const y0 = rnd(10, H - 10), y1 = rnd(10, H - 10);
    const d = `M${f(rnd(-5, 15))} ${f(y0)}C${f(rnd(W * 0.2, W * 0.4))} ${f(rnd(0, H))} ${f(rnd(W * 0.6, W * 0.8))} ${f(rnd(0, H))} ${f(rnd(W - 15, W + 5))} ${f(y1)}`;
    paths.push({ d, ink: pick(INKS), sw: i === 0 ? rnd(2.2, 2.8) : rnd(1.1, 1.8) });
  }
  for (let i = 0; i < 3; i++) { // short decoy hooks
    const x = rnd(10, W - 10), y = rnd(10, H - 10);
    paths.push({ d: `M${f(x)} ${f(y)}q${f(rnd(-10, 10))} ${f(rnd(-12, 12))} ${f(rnd(-14, 14))} ${f(rnd(-6, 6))}`, ink: pick(INKS), sw: rnd(1.2, 2) });
  }
  // shuffle so the drawing order says nothing
  for (let i = paths.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [paths[i], paths[j]] = [paths[j], paths[i]]; }
  let dots = '';
  for (let i = 0; i < 45; i++) dots += `<circle cx="${f(rnd(0, W))}" cy="${f(rnd(0, H))}" r="${f(rnd(0.6, 1.6))}" fill="${pick(INKS)}" opacity="${f(rnd(0.3, 0.8))}"/>`;
  const body = paths.map(p => `<path d="${p.d}" stroke="${p.ink}" stroke-width="${f(p.sw)}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" rx="10" fill="#f1f5f9"/>${dots}` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
}

let lastAnswerForTests = null;

/**
 * Built-in challenge for one tag. `bind` is the browser's check cookie value;
 * `length` is 4 (medical, so helpers get through fast) or 5.
 * Returns { image (SVG data URI), length, token }. The answer is never returned.
 */
function newChallenge(code, bind, length) {
  const len = length === 4 ? 4 : 5;
  let answer = '';
  for (let i = 0; i < len; i++) answer += DIGITS[crypto.randomInt(0, DIGITS.length)];
  if (process.env.NODE_ENV === 'test') lastAnswerForTests = answer;
  const iat = Date.now();
  const exp = iat + CHALLENGE_TTL_MS;
  const nonce = crypto.randomBytes(9).toString('base64url');
  const body = `${code}.${iat}.${exp}.${nonce}`;
  const token = `${body}.${sign(`${body}.${bindHash(bind)}.${answer}`)}`;
  const image = 'data:image/svg+xml;base64,' + Buffer.from(drawCode(answer)).toString('base64');
  return { image, length: len, token };
}

// one-use nonces: nonce -> expiry
const usedNonces = new Map();
function useNonce(nonce, exp) {
  const now = Date.now();
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, exp);
  if (usedNonces.size > 20000) for (const [k, e] of usedNonces) if (e < now) usedNonces.delete(k);
  return true;
}

function checkChallenge(code, token, answer, bind) {
  const parts = String(token || '').split('.');
  if (parts.length !== 5) return false;
  const [tCode, iat, exp, nonce, mac] = parts;
  if (tCode !== code || !/^\d+$/.test(iat) || !/^\d+$/.test(exp)) return false;
  const now = Date.now();
  if (Number(exp) < now) return false;
  const expected = Buffer.from(sign(`${tCode}.${iat}.${exp}.${nonce}.${bindHash(bind)}.${String(answer || '').trim()}`));
  const given = Buffer.from(mac);
  // any attempt on a genuine token uses it up, right or wrong
  const genuineShape = /^[A-Za-z0-9_-]{8,20}$/.test(nonce);
  if (!genuineShape || !useNonce(nonce, Number(exp))) return false;
  if (now - Number(iat) < MIN_SOLVE_MS) return false;
  if (!/^\d{4,5}$/.test(String(answer || '').trim())) return false;
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

async function checkTurnstile(token, ip) {
  if (!token) return false;
  try {
    const form = new URLSearchParams({ secret: TURNSTILE_SECRET_KEY, response: String(token) });
    if (ip) form.set('remoteip', ip);
    const r = await fetch(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    return !!(j && j.success);
  } catch (e) {
    console.warn('[human-check] Turnstile verify failed:', e.message);
    return false;
  }
}

/** True when the request body carries a passed check for this tag. */
async function verify(code, body, ip, bind) {
  body = body || {};
  // Picture code first (local, cheap); it is needed in both modes.
  if (!checkChallenge(code, body.challengeToken, body.answer, bind)) return false;
  if (mode() === 'turnstile') return checkTurnstile(body.turnstileToken, ip);
  return true;
}

// ---- per-tag reveal limit -----------------------------------------------------
const reveals = new Map(); // code -> [timestamps]

function allowReveal(code) {
  const now = Date.now();
  const list = (reveals.get(code) || []).filter(t => now - t < PER_TAG_WINDOW_MS);
  if (list.length >= PER_TAG_MAX) { reveals.set(code, list); return false; }
  list.push(now);
  reveals.set(code, list);
  if (reveals.size > 50000) { // keep memory bounded
    for (const [k, v] of reveals) if (!v.some(t => now - t < PER_TAG_WINDOW_MS)) reveals.delete(k);
  }
  return true;
}

function _resetForTests() { reveals.clear(); usedNonces.clear(); }
function _setMinSolveMs(ms) { MIN_SOLVE_MS = ms; }
function _setTurnstileForTests(site, secret) { TURNSTILE_SITE_KEY = site || ''; TURNSTILE_SECRET_KEY = secret || ''; }
function _lastAnswerForTests() { return lastAnswerForTests; }

// ---- contact links ------------------------------------------------------------
function digits(n) {
  const d = String(n || '').replace(/\D/g, '');
  const ten = d.length > 10 ? d.slice(-10) : d;
  return /^\d{10}$/.test(ten) ? ten : '';
}

/** Links for one number. Pages add their own ?text= / ?body= message. */
function linksFor(n) {
  const d = digits(n);
  if (!d) return null;
  return { call: `tel:+91${d}`, sms: `sms:+91${d}`, wa: `https://wa.me/91${d}`, display: `+91 ${d}` };
}

module.exports = {
  mode, clientConfig, newChallenge, checkChallenge, verify,
  allowReveal, linksFor, digits, PER_TAG_MAX, _resetForTests, _setMinSolveMs, _lastAnswerForTests, _setTurnstileForTests,
};
