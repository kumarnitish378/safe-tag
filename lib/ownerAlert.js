// Owner alerts: email the tag owner when their tag is scanned, and when a
// finder leaves a message on the tag page.
//
// Privacy: the alert goes only to the owner. Nothing about the owner (number,
// email) is ever shown to the finder, and nothing about the finder (IP,
// device) is put in the email. A finder's own words are passed on only when
// they chose to send a message.
//
// Sending needs SMTP settings in the environment (see smtpConfig). With none
// set, alerts are skipped quietly and the scan works as before.

const tagTypes = require('./tagTypes');

// One scan alert per tag per 15 minutes, at most 8 a day, so a tag that is
// scanned again and again (or by a prankster) can't flood the owner's inbox.
const SCAN_COOLDOWN_MS = 15 * 60 * 1000;
const SCAN_DAILY_MAX = 8;
// Finder messages are what the owner most wants, so they get a looser limit.
const MESSAGE_WINDOW_MS = 60 * 60 * 1000;
const MESSAGE_MAX_PER_WINDOW = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const scanLog = new Map();     // tagId -> [timestamps] of scan alerts sent
const messageLog = new Map();  // tagId -> [timestamps] of message alerts sent

// Link-preview fetchers and scripts open the tag URL without a person behind
// them (pasting a tag link in a chat, a search crawler). They must not alert.
const BOT_UA = /bot\b|bot\/|crawler|spider|slurp|facebookexternalhit|facebot|^whatsapp\/|preview|headless|curl\/|wget\/|python-requests|go-http-client|axios\//i;

// Only tags where a scan usually means "someone found this" alert on scan.
// Business cards, catalogs, social pages, links and surveys are meant to be
// scanned by many people, so a scan there is not news to the owner.
const SCAN_ALERT_PRIVACY = new Set(['reveal-on-scan', 'contact-relay']);
function alertsOnScan(tag) {
  const type = tagTypes.effectiveType(tag);
  if (tagTypes.isMedical(type)) return true;
  const def = tagTypes.getType(type);
  return !!(def && SCAN_ALERT_PRIVACY.has(def.privacy));
}

function isBot(userAgent) {
  const ua = String(userAgent || '').trim();
  if (!ua) return true;
  return BOT_UA.test(ua);
}

function takeSlot(log, tagId, now, windowMs, maxInWindow, cooldownMs) {
  const list = (log.get(tagId) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxInWindow) { log.set(tagId, list); return false; }
  if (cooldownMs && list.length && now - list[list.length - 1] < cooldownMs) {
    log.set(tagId, list);
    return false;
  }
  list.push(now);
  log.set(tagId, list);
  if (log.size > 50000) { // keep memory bounded
    for (const [k, v] of log) if (!v.some((t) => now - t < windowMs)) log.delete(k);
  }
  return true;
}

function allowScanAlert(tagId, now = Date.now()) {
  return takeSlot(scanLog, tagId, now, DAY_MS, SCAN_DAILY_MAX, SCAN_COOLDOWN_MS);
}

function allowMessageAlert(tagId, now = Date.now()) {
  return takeSlot(messageLog, tagId, now, MESSAGE_WINDOW_MS, MESSAGE_MAX_PER_WINDOW, 0);
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
function cleanEmail(v) {
  const e = String(v || '').trim();
  return e && e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

function parseData(gp) {
  if (!gp || !gp.data) return {};
  try { return JSON.parse(gp.data) || {}; } catch (e) { return {}; }
}

// Where the alert goes: the email on the owner's SafeTag account first, then
// an email saved on the tag's own profile.
function recipientFor(tag) {
  if (!tag) return null;
  const fromAccount = tag.owner && tag.owner.isActive !== false ? cleanEmail(tag.owner.email) : null;
  if (fromAccount) return fromAccount;
  if (tag.profile && cleanEmail(tag.profile.email)) return cleanEmail(tag.profile.email);
  const p = parseData(tag.genericProfile);
  return cleanEmail(p.email);
}

function firstName(tag) {
  const full = (tag.owner && tag.owner.name)
    || (tag.profile && tag.profile.name)
    || parseData(tag.genericProfile).ownerName
    || '';
  return String(full).trim().split(/\s+/)[0] || '';
}

// A short name that tells the owner which of their tags it was, e.g.
// "Blue trolley bag (Lost & Found tag ending 2345)".
function tagLabel(tag) {
  const type = tagTypes.effectiveType(tag);
  const def = tagTypes.getType(type);
  const p = parseData(tag.genericProfile);
  const thing = (tag.profile && tag.profile.name)
    || p.itemName || p.petName || p.vehicleNo || p.business || p.name || '';
  const kind = tagTypes.isMedical(type) ? 'Emergency ID' : (def ? def.label : 'SafeTag');
  const code = String(tag.tagId || '');
  const ending = code.length > 4 ? code.slice(-4) : code;
  const ref = `${kind} tag ending ${ending}`;
  return thing ? `${String(thing).slice(0, 60)} (${ref})` : ref;
}

function formatWhen(date) {
  return new Date(date).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }) + ' IST';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function htmlFrom(paragraphs) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.5;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,sans-serif;color:#0f172a;font-size:15px;">`
    + `<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:10px;padding:24px;">${body}</div>`
    + `</body></html>`;
}

function buildScanEmail({ tag, when, baseUrl }) {
  const name = firstName(tag);
  const label = tagLabel(tag);
  const dashboard = `${String(baseUrl || '').replace(/\/$/, '')}/dashboard`;
  const paragraphs = [
    `Hi ${name || 'there'},`,
    `Your SafeTag for ${label} was scanned on ${formatWhen(when)}.`,
    tagTypes.isMedical(tagTypes.effectiveType(tag))
      ? `If it wasn't you or your family, someone may be checking this emergency ID, perhaps to help. Keep your phone close, as they can call the emergency contacts from the tag page.`
      : `If it wasn't you, someone may have found your item. Keep your phone close, as they can reach you through the Call, SMS and WhatsApp buttons on the tag page.`,
    `See your tags and any messages finders left in your dashboard:\n${dashboard}`,
    `To keep your inbox calm, we send at most one scan alert for each tag every 15 minutes.`,
    `SafeTag Team`,
  ];
  return {
    subject: 'Your SafeTag was just scanned',
    text: paragraphs.join('\n\n'),
    html: htmlFrom(paragraphs),
  };
}

function buildMessageEmail({ tag, when, baseUrl, message, reply }) {
  const name = firstName(tag);
  const label = tagLabel(tag);
  const dashboard = `${String(baseUrl || '').replace(/\/$/, '')}/dashboard`;
  const paragraphs = [
    `Hi ${name || 'there'},`,
    `Someone who scanned your SafeTag for ${label} left you a message on ${formatWhen(when)}.`,
  ];
  if (message) paragraphs.push(`Their message:\n${message}`);
  if (reply) paragraphs.push(`How to reach them, in their words:\n${reply}`);
  paragraphs.push(
    `This came from a person who scanned your tag, so check it before you share anything personal or pay anyone.`,
    `All messages are also saved in your dashboard:\n${dashboard}`,
    `SafeTag Team`,
  );
  return {
    subject: 'A finder left a message on your SafeTag',
    text: paragraphs.join('\n\n'),
    html: htmlFrom(paragraphs),
  };
}

// SMTP settings, read when an alert is sent so a change on Render applies at
// the next restart. SMTP_FROM is the address people see (contact@sftg.in);
// SMTP_USER is the mailbox that signs in to send it.
function smtpConfig(env = process.env) {
  const user = (env.SMTP_USER || '').trim();
  const pass = env.SMTP_PASS || '';
  if (!user || !pass) return null;
  const port = parseInt(env.SMTP_PORT || '587', 10);
  const fromAddress = cleanEmail(env.SMTP_FROM) || user;
  return {
    host: env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    user,
    pass,
    from: `"SafeTag" <${fromAddress}>`,
  };
}

let transportOverride = null;
let cachedTransport = null;
let cachedKey = '';
function getTransport(cfg) {
  if (transportOverride) return transportOverride;
  const key = `${cfg.host}|${cfg.port}|${cfg.user}`;
  if (!cachedTransport || cachedKey !== key) {
    const nodemailer = require('nodemailer');
    cachedTransport = nodemailer.createTransport({
      host: cfg.host, port: cfg.port, secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.pass },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    });
    cachedKey = key;
  }
  return cachedTransport;
}

async function loadTag(prisma, tagId) {
  return prisma.tag.findUnique({
    where: { tagId },
    include: { owner: true, profile: true, genericProfile: true },
  });
}

// Tags the visitor activated in this browser session (the owner checking
// their own tag right after setting it up) don't alert.
function rememberOwnTag(session, tagId) {
  if (!session) return;
  const list = Array.isArray(session.ownTags) ? session.ownTags : [];
  if (!list.includes(tagId)) list.push(tagId);
  session.ownTags = list.slice(-20);
}

function isOwnerVisit(req, tag) {
  const s = req && req.session;
  if (!s) return false;
  if (Array.isArray(s.ownTags) && s.ownTags.includes(tag.tagId)) return true;
  return !!(s.user && tag.ownerId && s.user.id === tag.ownerId);
}

const pending = new Set();
function track(p) {
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

async function sendScanAlert({ prisma, tag, req, baseUrl, now = Date.now() }) {
  try {
    if (!tag || !tag.isActive) return { sent: false, reason: 'inactive' };
    if (!alertsOnScan(tag)) return { sent: false, reason: 'type' };
    if (req && req.method === 'HEAD') return { sent: false, reason: 'head' };
    if (isBot(req && req.get ? req.get('user-agent') : '')) return { sent: false, reason: 'bot' };
    if (isOwnerVisit(req, tag)) return { sent: false, reason: 'owner' };
    const cfg = smtpConfig();
    if (!cfg) return { sent: false, reason: 'no-smtp' };
    const full = await loadTag(prisma, tag.tagId);
    const to = recipientFor(full);
    if (!to) return { sent: false, reason: 'no-recipient' };
    if (!allowScanAlert(tag.tagId, now)) return { sent: false, reason: 'rate-limited' };
    const mail = buildScanEmail({ tag: full, when: now, baseUrl });
    await getTransport(cfg).sendMail({ from: cfg.from, to, ...mail });
    return { sent: true };
  } catch (e) {
    console.error('Owner scan alert error:', e.message);
    return { sent: false, reason: 'error' };
  }
}

async function sendMessageAlert({ prisma, tagId, message, reply, baseUrl, now = Date.now() }) {
  try {
    const cfg = smtpConfig();
    if (!cfg) return { sent: false, reason: 'no-smtp' };
    const full = await loadTag(prisma, tagId);
    if (!full || !full.isActive) return { sent: false, reason: 'inactive' };
    const to = recipientFor(full);
    if (!to) return { sent: false, reason: 'no-recipient' };
    if (!allowMessageAlert(tagId, now)) return { sent: false, reason: 'rate-limited' };
    const mail = buildMessageEmail({ tag: full, when: now, baseUrl, message, reply });
    await getTransport(cfg).sendMail({ from: cfg.from, to, ...mail });
    return { sent: true };
  } catch (e) {
    console.error('Owner message alert error:', e.message);
    return { sent: false, reason: 'error' };
  }
}

// Fire-and-forget wrappers for routes: never delay or break the page.
function onScan(args) { return track(sendScanAlert(args)); }
function onMessage(args) { return track(sendMessageAlert(args)); }

async function _flushForTests() { await Promise.all([...pending]); }
function _resetForTests() { scanLog.clear(); messageLog.clear(); pending.clear(); cachedTransport = null; cachedKey = ''; }
function _setTransportForTests(t) { transportOverride = t || null; }

module.exports = {
  SCAN_COOLDOWN_MS, SCAN_DAILY_MAX, MESSAGE_MAX_PER_WINDOW,
  isBot, alertsOnScan, allowScanAlert, allowMessageAlert, recipientFor, tagLabel,
  buildScanEmail, buildMessageEmail, smtpConfig, rememberOwnTag, isOwnerVisit,
  sendScanAlert, sendMessageAlert, onScan, onMessage,
  _flushForTests, _resetForTests, _setTransportForTests,
};
