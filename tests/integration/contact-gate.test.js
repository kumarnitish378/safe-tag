// "I'm not a robot" check before any finder-page contact number.
// Tests run without Turnstile keys, so the built-in sum challenge is used.
jest.mock('../../lib/db');

const request = require('supertest');
const prisma = require('../../lib/db');
const app = require('../../server');
const humanCheck = require('../../lib/humanCheck');

const NUM = '9876500000';
const B64 = Buffer.from(NUM).toString('base64');

// Solve the built-in challenge the way a person would.
async function solve(code) {
  const r = await request(app).get(`/api/contact/${code}/challenge`);
  expect(r.status).toBe(200);
  const [a, b] = r.body.question.split('+').map(x => parseInt(x, 10));
  return { challengeToken: r.body.token, answer: String(a + b) };
}

function genericTag(code, type, data) {
  prisma.tag.findUnique.mockResolvedValue({ tagId: code, tagType: type, isActive: true, profile: null });
  prisma.tagProfile.findUnique.mockResolvedValue({ tagId: code, data: JSON.stringify(data) });
}

beforeEach(() => {
  humanCheck._resetForTests();
  prisma.tag.update.mockResolvedValue({});
});

describe('No owner number in any finder page', () => {
  const pages = [
    ['vehicle',   'carAA1234', { name: 'Asha', vehicleNo: 'KA01AB1234', contact: NUM }, ['call', 'sms', 'wa']],
    ['lostfound', 'bagAA1234', { itemName: 'Grey trolley', contact: NUM },              ['call', 'sms', 'wa']],
    ['pet',       'petAA1234', { petName: 'Bruno', ownerName: 'Ravi', contact: NUM },   ['call', 'wa']],
    ['vcard',     'crdAA1234', { name: 'Ravi Traders', phone: NUM },                    ['call', 'wa']],
    ['catalog',   'catAA1234', { name: 'Shop', phone: NUM, whatsapp: NUM },             ['call', 'wa']],
    ['social',    'socAA1234', { name: 'Ravi', whatsapp: NUM },                         ['wa']],
  ];
  it.each(pages)('%s page shows the buttons but not the number', async (type, code, data, acts) => {
    genericTag(code, type, data);
    const res = await request(app).get(`/t/${code}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(NUM);
    expect(res.text).not.toContain(B64);
    expect(res.text).not.toMatch(/tel:\+?\d|wa\.me\/\d|sms:\+?\d/);
    for (const a of acts) expect(res.text).toMatch(new RegExp(`data-hc-act="${a}"`));
    expect(res.text).toMatch(/id="hcOverlay"/);
  });

  it('demo emergency page has no number either', async () => {
    const res = await request(app).get('/demo');
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(/tel:\+?\d|wa\.me\/\d/);
    expect(res.text).not.toContain(Buffer.from('7004969879').toString('base64'));
    expect(res.text).toMatch(/data-hc-field="primary"/);
  });
});

describe('POST /api/contact/:code', () => {
  it('refuses without a passed check', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const res = await request(app).post('/api/contact/carAA1234').send({});
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(NUM);
  });

  it('refuses a wrong answer', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const proof = await solve('carAA1234');
    proof.answer = String(Number(proof.answer) + 1);
    const res = await request(app).post('/api/contact/carAA1234').send(proof);
    expect(res.status).toBe(403);
  });

  it('refuses a challenge issued for another tag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const proof = await solve('bagAA1234');
    const res = await request(app).post('/api/contact/carAA1234').send(proof);
    expect(res.status).toBe(403);
  });

  it('refuses when the honeypot field is filled', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const proof = await solve('carAA1234');
    const res = await request(app).post('/api/contact/carAA1234').send({ ...proof, website: 'x' });
    expect(res.status).toBe(403);
  });

  it('returns call, SMS and WhatsApp links after the check', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const res = await request(app).post('/api/contact/carAA1234').send(await solve('carAA1234'));
    expect(res.status).toBe(200);
    expect(res.body.contacts.contact).toEqual({
      call: `tel:+91${NUM}`, sms: `sms:+91${NUM}`, wa: `https://wa.me/91${NUM}`, display: `+91 ${NUM}`,
    });
  });

  it('returns the medical page numbers after the check', async () => {
    prisma.tag.findUnique.mockResolvedValue({
      tagId: 'medAA1234', tagType: 'medical', isActive: true,
      profile: { mobilePrimary: NUM, mobileSecondary: '9998887776', ownerWhatsapp: null },
    });
    const res = await request(app).post('/api/contact/medAA1234').send(await solve('medAA1234'));
    expect(res.status).toBe(200);
    expect(res.body.contacts.primary.call).toBe(`tel:+91${NUM}`);
    expect(res.body.contacts.secondary.call).toBe('tel:+919998887776');
    expect(res.body.contacts.whatsapp).toBeUndefined();
  });

  it('serves the demo page numbers', async () => {
    const res = await request(app).post('/api/contact/DEMO').send(await solve('DEMO'));
    expect(res.status).toBe(200);
    expect(res.body.contacts.primary.call).toMatch(/^tel:\+91\d{10}$/);
  });

  it('404s an inactive or unknown tag', async () => {
    prisma.tag.findUnique.mockResolvedValue(null);
    const res = await request(app).post('/api/contact/zzzAA1234').send(await solve('zzzAA1234'));
    expect(res.status).toBe(404);
  });

  it('limits reveals per tag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    for (let i = 0; i < humanCheck.PER_TAG_MAX; i++) {
      const ok = await request(app).post('/api/contact/carAA1234').send(await solve('carAA1234'));
      expect(ok.status).toBe(200);
    }
    const res = await request(app).post('/api/contact/carAA1234').send(await solve('carAA1234'));
    expect(res.status).toBe(429);
    // another tag is not affected
    genericTag('bagAA1234', 'lostfound', { contact: NUM });
    const other = await request(app).post('/api/contact/bagAA1234').send(await solve('bagAA1234'));
    expect(other.status).toBe(200);
  });
});

describe('humanCheck unit', () => {
  it('rejects an expired challenge token', () => {
    const { token } = humanCheck.newChallenge('carAA1234');
    const parts = token.split('.');
    parts[1] = String(Date.now() - 1000);
    expect(humanCheck.checkChallenge('carAA1234', parts.join('.'), '5')).toBe(false);
  });
  it('defaults to the built-in check without Turnstile keys', () => {
    expect(humanCheck.clientConfig()).toEqual({ mode: 'builtin' });
  });
});
