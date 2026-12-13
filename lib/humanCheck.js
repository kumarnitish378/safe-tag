'use strict';
/**
 * "I'm not a robot" check that guards every finder-page contact number.
 *
 * Tag pages never contain the owner's number. When a finder taps Call / SMS /
 * WhatsApp, the page asks for this check first; only a passed check makes the
 * server return the contact links (see POST /api/contact/:code in server.js).
 *
 * Two modes, picked from environment variables:
 *  - Cloudflare Turnstile (free) when TURNSTILE_SITE_KEY and
 *    TURNSTILE_SECRET_KEY are both set. The server verifies the token with
 *    Cloudflare's siteverify API.
 *  - Built-in fallback otherwise: a small sum ("4 + 7") signed with an HMAC
 *    so the server stays stateless and the answer is never in the page.
 *
 * Reveal limits (in memory, per app instance):
 *  - per tag:  PER_TAG_MAX reveals per PER_TAG_WINDOW_MS
 *  - per IP is handled by express-rate-limit in server.js
 */
const crypto = require('crypto');

const TURNSTILE_SITE_KEY   = process.env.TURNSTILE_SITE_KEY || '';
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';
const SECRET = process.env.HUMAN_CHECK_SECRET || process.env.NODE_SESSION_SECRET || 'dev-human-check-secret';
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const CHALLENGE_TTL_MS  = 5 * 60 * 1000;
const PER_TAG_MAX       = parseInt(process.env.CONTACT_REVEALS_PER_TAG || '20', 10);
const PER_TAG_WINDOW_MS = 60 * 60 * 1000;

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

/** Built-in challenge for one tag: a question and a signed token. */
function newChallenge(code) {
  const a = crypto.randomInt(2, 10);
  const b = crypto.randomInt(2, 10);
  const exp = Date.now() + CHALLENGE_TTL_MS;
  const nonce = crypto.randomBytes(6).toString('base64url');
  const body = `${code}.${exp}.${nonce}`;
  return { question: `${a} + ${b}`, token: `${body}.${sign(`${body}.${a + b}`)}` };
}

function checkChallenge(code, token, answer) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return false;
  const [tCode, exp, nonce, mac] = parts;
  if (tCode !== code || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const ans = String(answer || '').trim();
  if (!/^\d{1,3}$/.test(ans)) return false;
  const expected = Buffer.from(sign(`${tCode}.${exp}.${nonce}.${Number(ans)}`));
  const given = Buffer.from(mac);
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
async function verify(code, body, ip) {
  body = body || {};
  if (mode() === 'turnstile') return checkTurnstile(body.turnstileToken, ip);
  return checkChallenge(code, body.challengeToken, body.answer);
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

function _resetForTests() { reveals.clear(); }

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
  allowReveal, linksFor, digits, PER_TAG_MAX, _resetForTests,
};
