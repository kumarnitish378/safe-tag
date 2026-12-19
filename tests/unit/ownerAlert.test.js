jest.mock('../../lib/db');

const ownerAlert = require('../../lib/ownerAlert');

const medicalTag = {
  tagId: 'abc123xyz', tagType: 'medical', resolvedType: null, isActive: true, ownerId: 7,
  owner: { id: 7, email: 'owner@example.com', name: 'Asha Verma', isActive: true },
  profile: { name: 'Riya Verma', email: 'profile@example.com' },
  genericProfile: null,
};

const lostTag = {
  tagId: 'lost12345', tagType: 'lostfound', resolvedType: null, isActive: true, ownerId: null,
  owner: null, profile: null,
  genericProfile: { data: JSON.stringify({ itemName: 'Blue trolley bag', ownerName: 'Asha', contact: '9876543210' }) },
};

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function req(ua, session = {}) {
  return { method: 'GET', session, get: (h) => (h.toLowerCase() === 'user-agent' ? ua : undefined) };
}
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

describe('ownerAlert.isBot', () => {
  it('treats link-preview fetchers and empty agents as bots', () => {
    expect(ownerAlert.isBot('')).toBe(true);
    expect(ownerAlert.isBot('WhatsApp/2.24.1 A')).toBe(true);
    expect(ownerAlert.isBot('TelegramBot (like TwitterBot)')).toBe(true);
    expect(ownerAlert.isBot('facebookexternalhit/1.1')).toBe(true);
    expect(ownerAlert.isBot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(ownerAlert.isBot('curl/8.4.0')).toBe(true);
  });
  it('lets real phone browsers through', () => {
    expect(ownerAlert.isBot(PHONE_UA)).toBe(false);
    expect(ownerAlert.isBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1')).toBe(false);
  });
});

describe('ownerAlert rate limits', () => {
  beforeEach(() => ownerAlert._resetForTests());

  it('sends one scan alert per tag per cooldown', () => {
    const t0 = 1_000_000_000_000;
    expect(ownerAlert.allowScanAlert('t1', t0)).toBe(true);
    expect(ownerAlert.allowScanAlert('t1', t0 + 60 * 1000)).toBe(false);
    expect(ownerAlert.allowScanAlert('t2', t0 + 60 * 1000)).toBe(true); // other tags unaffected
    expect(ownerAlert.allowScanAlert('t1', t0 + ownerAlert.SCAN_COOLDOWN_MS + 1)).toBe(true);
  });

  it('caps scan alerts per tag per day', () => {
    const t0 = 1_000_000_000_000;
    let sent = 0;
    for (let i = 0; i < 40; i++) {
      if (ownerAlert.allowScanAlert('t3', t0 + i * (ownerAlert.SCAN_COOLDOWN_MS + 1))) sent++;
    }
    expect(sent).toBe(ownerAlert.SCAN_DAILY_MAX);
  });

  it('caps finder-message alerts per hour', () => {
    const t0 = 1_000_000_000_000;
    let sent = 0;
    for (let i = 0; i < 20; i++) if (ownerAlert.allowMessageAlert('m1', t0 + i * 1000)) sent++;
    expect(sent).toBe(ownerAlert.MESSAGE_MAX_PER_WINDOW);
  });
});

describe('ownerAlert.recipientFor', () => {
  it('prefers the owner account email', () => {
    expect(ownerAlert.recipientFor(medicalTag)).toBe('owner@example.com');
  });
  it('falls back to the profile email', () => {
    expect(ownerAlert.recipientFor({ ...medicalTag, owner: null })).toBe('profile@example.com');
  });
  it('returns null when there is no usable email', () => {
    expect(ownerAlert.recipientFor(lostTag)).toBeNull();
    expect(ownerAlert.recipientFor({ ...medicalTag, owner: { email: 'not-an-email' }, profile: null })).toBeNull();
  });
});

describe('ownerAlert.alertsOnScan', () => {
  it('alerts for medical, lost & found, pet and vehicle tags only', () => {
    expect(ownerAlert.alertsOnScan(medicalTag)).toBe(true);
    expect(ownerAlert.alertsOnScan(lostTag)).toBe(true);
    expect(ownerAlert.alertsOnScan({ tagType: 'pet' })).toBe(true);
    expect(ownerAlert.alertsOnScan({ tagType: 'vehicle' })).toBe(true);
    expect(ownerAlert.alertsOnScan({ tagType: 'vcard' })).toBe(false);
    expect(ownerAlert.alertsOnScan({ tagType: 'catalog' })).toBe(false);
    expect(ownerAlert.alertsOnScan({ tagType: 'universal', resolvedType: 'lostfound' })).toBe(true);
  });
});

describe('ownerAlert emails', () => {
  const when = Date.UTC(2026, 11, 19, 5, 0); // 10:30 AM IST

  it('scan email names the tag, the time in IST and the dashboard, with no emojis', () => {
    const m = ownerAlert.buildScanEmail({ tag: lostTag, when, baseUrl: 'https://sftg.in' });
    expect(m.subject).toBe('Your SafeTag was just scanned');
    expect(m.text).toContain('Blue trolley bag');
    expect(m.text).toContain('tag ending 2345');
    expect(m.text).toContain('IST');
    expect(m.text).toContain('https://sftg.in/dashboard');
    expect(m.text).toContain('SafeTag Team');
    expect(m.text).not.toContain('9876543210'); // owner's own number never echoed
    expect(EMOJI.test(m.text + m.subject)).toBe(false);
  });

  it('medical scan email speaks about an emergency ID, not a lost item', () => {
    const m = ownerAlert.buildScanEmail({ tag: medicalTag, when, baseUrl: 'https://sftg.in' });
    expect(m.text).toContain('Hi Asha');
    expect(m.text).toContain('emergency ID');
    expect(m.text).not.toContain('found your item');
  });

  it('message email carries the finder words and escapes them in HTML', () => {
    const m = ownerAlert.buildMessageEmail({
      tag: lostTag, when, baseUrl: 'https://sftg.in',
      message: 'Found your bag at <b>gate 4</b>', reply: 'Call me on 9000000000',
    });
    expect(m.text).toContain('Found your bag at <b>gate 4</b>');
    expect(m.text).toContain('Call me on 9000000000');
    expect(m.html).toContain('&lt;b&gt;gate 4&lt;/b&gt;');
    expect(m.html).not.toContain('<b>gate 4</b>');
    expect(EMOJI.test(m.text + m.subject)).toBe(false);
  });
});

describe('ownerAlert.smtpConfig', () => {
  it('is off without credentials', () => {
    expect(ownerAlert.smtpConfig({})).toBeNull();
  });
  it('sends from SMTP_FROM and uses SSL on port 465', () => {
    const c = ownerAlert.smtpConfig({
      SMTP_HOST: 'smtp.zoho.in', SMTP_PORT: '465', SMTP_USER: 'mailbox@sftg.in', SMTP_PASS: 'x', SMTP_FROM: 'contact@sftg.in',
    });
    expect(c.host).toBe('smtp.zoho.in');
    expect(c.secure).toBe(true);
    expect(c.from).toBe('"SafeTag" <contact@sftg.in>');
  });
  it('falls back to SMTP_USER as the sender', () => {
    const c = ownerAlert.smtpConfig({ SMTP_USER: 'a@b.in', SMTP_PASS: 'x' });
    expect(c.from).toBe('"SafeTag" <a@b.in>');
    expect(c.secure).toBe(false);
  });
});

describe('ownerAlert.sendScanAlert', () => {
  const env = { ...process.env };
  let sendMail;
  let prisma;

  beforeEach(() => {
    ownerAlert._resetForTests();
    process.env.SMTP_USER = 'mailbox@sftg.in';
    process.env.SMTP_PASS = 'secret';
    process.env.SMTP_FROM = 'contact@sftg.in';
    sendMail = jest.fn().mockResolvedValue({});
    ownerAlert._setTransportForTests({ sendMail });
    prisma = { tag: { findUnique: jest.fn().mockResolvedValue(medicalTag) } };
  });
  afterEach(() => {
    process.env = { ...env };
    ownerAlert._setTransportForTests(null);
  });

  it('emails the owner once, then holds repeats back', async () => {
    const r1 = await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA), baseUrl: 'https://sftg.in' });
    const r2 = await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA), baseUrl: 'https://sftg.in' });
    expect(r1.sent).toBe(true);
    expect(r2).toEqual({ sent: false, reason: 'rate-limited' });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toEqual(expect.objectContaining({
      to: 'owner@example.com', from: '"SafeTag" <contact@sftg.in>', subject: 'Your SafeTag was just scanned',
    }));
  });

  it('does not alert for bots, HEAD requests or the owner themselves', async () => {
    expect((await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req('WhatsApp/2.24') })).reason).toBe('bot');
    expect((await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: { ...req(PHONE_UA), method: 'HEAD' } })).reason).toBe('head');
    expect((await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA, { user: { id: 7 } }) })).reason).toBe('owner');
    expect((await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA, { ownTags: ['abc123xyz'] }) })).reason).toBe('owner');
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('does nothing without SMTP settings', async () => {
    delete process.env.SMTP_USER;
    const r = await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA) });
    expect(r.reason).toBe('no-smtp');
    expect(prisma.tag.findUnique).not.toHaveBeenCalled();
  });

  it('never throws when sending fails', async () => {
    sendMail.mockRejectedValue(new Error('smtp down'));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const r = await ownerAlert.sendScanAlert({ prisma, tag: medicalTag, req: req(PHONE_UA) });
    expect(r).toEqual({ sent: false, reason: 'error' });
    spy.mockRestore();
  });

  it('remembers tags activated in this session', () => {
    const s = {};
    ownerAlert.rememberOwnTag(s, 'abc123xyz');
    ownerAlert.rememberOwnTag(s, 'abc123xyz');
    expect(s.ownTags).toEqual(['abc123xyz']);
  });
});
