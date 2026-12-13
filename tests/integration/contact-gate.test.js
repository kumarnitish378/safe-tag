// "I'm not a robot" check before any finder-page contact number.
// Tests run without Turnstile keys, so the built-in picture code is used.
jest.mock('../../lib/db');

const request = require('supertest');
const prisma = require('../../lib/db');
const app = require('../../server');
const humanCheck = require('../../lib/humanCheck');
const sliderPuzzle = require('../../lib/sliderPuzzle');

const NUM = '9876500000';
const B64 = Buffer.from(NUM).toString('base64');

// Solve the built-in picture code the way a person would (tests read the
// answer through a test-only hook; the API never returns it). Returns the
// agent too, because the token is tied to the browser's check cookie.
async function solve(code, agent = request.agent(app)) {
  const r = await agent.get(`/api/contact/${code}/challenge`);
  expect(r.status).toBe(200);
  return { agent, proof: { challengeToken: r.body.token, answer: humanCheck._lastAnswerForTests() } };
}
// A finger drag: starts slow, speeds up, slows down near the gap.
function humanPath(gap) {
  const path = [];
  let t = 0;
  for (let i = 0; i <= 30; i++) {
    const f = i / 30;
    const ease = f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
    path.push([t, Math.round(gap * ease * 10) / 10]);
    t += 16 + (i % 3) * 7;
  }
  return path;
}
async function solvePuzzle(agent, code, puzzle, opts = {}) {
  const gap = sliderPuzzle._lastGapForTests();
  const x = opts.x !== undefined ? opts.x : gap;
  const path = opts.path || humanPath(x);
  return agent.post(`/api/contact/${code}/puzzle`).send({ puzzleToken: puzzle.token, x, path, ...(opts.extra || {}) });
}
// Numbers step, then (for non-medical tags) the slide puzzle.
async function reveal(code, extra = {}) {
  const { agent, proof } = await solve(code);
  const first = await agent.post(`/api/contact/${code}`).send({ ...proof, ...extra });
  if (first.status !== 200 || !first.body.puzzle) return first;
  return solvePuzzle(agent, code, first.body.puzzle);
}

function genericTag(code, type, data) {
  prisma.tag.findUnique.mockResolvedValue({ tagId: code, tagType: type, isActive: true, profile: null });
  prisma.tagProfile.findUnique.mockResolvedValue({ tagId: code, data: JSON.stringify(data) });
}

beforeEach(() => {
  humanCheck._resetForTests();
  humanCheck._setMinSolveMs(0);
  sliderPuzzle._resetForTests();
  sliderPuzzle._setTimingForTests(0, 0);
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

  it('refuses a wrong answer, and the code cannot be tried again', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, proof } = await solve('carAA1234');
    const wrong = proof.answer.split('').map(d => (d === '9' ? '2' : String(Number(d) + 1))).join('');
    const res = await agent.post('/api/contact/carAA1234').send({ ...proof, answer: wrong });
    expect(res.status).toBe(403);
    const again = await agent.post('/api/contact/carAA1234').send(proof); // right answer, used code
    expect(again.status).toBe(403);
  });

  it('accepts a code only once', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, proof } = await solve('carAA1234');
    expect((await agent.post('/api/contact/carAA1234').send(proof)).status).toBe(200);
    expect((await agent.post('/api/contact/carAA1234').send(proof)).status).toBe(403);
  });

  it('refuses a code used from another browser (no matching cookie)', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { proof } = await solve('carAA1234');
    const res = await request(app).post('/api/contact/carAA1234').send(proof);
    expect(res.status).toBe(403);
  });

  it('refuses an answer sent too fast after the picture', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    humanCheck._setMinSolveMs(60 * 1000);
    const res = await reveal('carAA1234');
    expect(res.status).toBe(403);
  });

  it('refuses a challenge issued for another tag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, proof } = await solve('carAA1234');
    genericTag('bagAA1234', 'lostfound', { contact: NUM });
    const res = await agent.post('/api/contact/bagAA1234').send(proof);
    expect(res.status).toBe(403);
  });

  it('refuses when the honeypot field is filled', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const res = await reveal('carAA1234', { website: 'x' });
    expect(res.status).toBe(403);
  });

  it('sends a picture with no answer in it: 6 numbers, 4 on medical tags', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const agent = request.agent(app);
    const r = await agent.get('/api/contact/carAA1234/challenge');
    expect(r.body.length).toBe(6);
    expect(r.body.question).toBeUndefined();
    expect(r.headers['set-cookie'].join(';')).toMatch(/st_hc=.*HttpOnly/i);
    const svg = Buffer.from(r.body.image.split(',')[1], 'base64').toString();
    expect(svg).toMatch(/^<svg /);
    expect(svg).not.toMatch(/<text|font/i);
    expect(JSON.stringify(r.body)).not.toContain(humanCheck._lastAnswerForTests());
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'medAA1234', tagType: 'medical', isActive: true });
    const m = await agent.get('/api/contact/medAA1234/challenge');
    expect(m.body.length).toBe(4);
  });

  it('gives no picture for an unknown tag', async () => {
    prisma.tag.findUnique.mockResolvedValue(null);
    const r = await request(app).get('/api/contact/zzzAA1234/challenge');
    expect(r.status).toBe(404);
  });

  it('returns call, SMS and WhatsApp links after the check', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const res = await reveal('carAA1234');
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
    const res = await reveal('medAA1234');
    expect(res.status).toBe(200);
    expect(res.body.contacts.primary.call).toBe(`tel:+91${NUM}`);
    expect(res.body.contacts.secondary.call).toBe('tel:+919998887776');
    expect(res.body.contacts.whatsapp).toBeUndefined();
  });

  it('serves the demo page numbers', async () => {
    const res = await reveal('DEMO');
    expect(res.status).toBe(200);
    expect(res.body.contacts.primary.call).toMatch(/^tel:\+91\d{10}$/);
  });

  it('404s a tag that went inactive after the picture', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, proof } = await solve('carAA1234');
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: false });
    const res = await agent.post('/api/contact/carAA1234').send(proof);
    expect(res.status).toBe(404);
  });

  it('limits reveals per tag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    for (let i = 0; i < humanCheck.PER_TAG_MAX; i++) {
      const ok = await reveal('carAA1234');
      expect(ok.status).toBe(200);
    }
    const res = await reveal('carAA1234');
    expect(res.status).toBe(429);
    // another tag is not affected
    genericTag('bagAA1234', 'lostfound', { contact: NUM });
    const other = await reveal('bagAA1234');
    expect(other.status).toBe(200);
  });
});

describe('humanCheck unit', () => {
  it('rejects an expired challenge token', () => {
    const { token } = humanCheck.newChallenge('carAA1234', 'b', 5);
    const answer = humanCheck._lastAnswerForTests();
    const parts = token.split('.');
    parts[2] = String(Date.now() - 1000);
    expect(humanCheck.checkChallenge('carAA1234', parts.join('.'), answer, 'b')).toBe(false);
  });
  it('accepts the right answer from the same browser', () => {
    const { token } = humanCheck.newChallenge('carAA1234', 'b', 5);
    expect(humanCheck.checkChallenge('carAA1234', token, humanCheck._lastAnswerForTests(), 'b')).toBe(true);
  });
  it('defaults to the built-in check without Turnstile keys', () => {
    expect(humanCheck.clientConfig()).toEqual({ mode: 'builtin' });
  });
});

describe('With Cloudflare keys set: picture code AND Cloudflare are both needed', () => {
  const realFetch = global.fetch;
  let cfSays;
  beforeEach(() => {
    humanCheck._setTurnstileForTests('site-key-test', 'secret-test');
    cfSays = true;
    global.fetch = jest.fn(async () => ({ json: async () => ({ success: cfSays }) }));
    genericTag('carAA1234', 'vehicle', { contact: NUM });
  });
  afterEach(() => {
    humanCheck._setTurnstileForTests('', '');
    global.fetch = realFetch;
  });

  it('still gives a picture, and the page asks for both', async () => {
    const r = await request(app).get('/api/contact/carAA1234/challenge');
    expect(r.status).toBe(200);
    expect(r.body.length).toBe(6);
    expect(humanCheck.clientConfig()).toEqual({ mode: 'turnstile', siteKey: 'site-key-test' });
  });

  it('passes with the right picture code and a good Cloudflare token', async () => {
    const res = await reveal('carAA1234', { turnstileToken: 'cf-ok' });
    expect(res.status).toBe(200);
    expect(res.body.contacts.contact.call).toBe(`tel:+91${NUM}`);
  });

  it('refuses Cloudflare alone, with no picture code', async () => {
    const res = await request(app).post('/api/contact/carAA1234').send({ turnstileToken: 'cf-ok' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(NUM);
  });

  it('refuses the right picture code without a Cloudflare token', async () => {
    const res = await reveal('carAA1234');
    expect(res.status).toBe(403);
  });

  it('refuses the right picture code when Cloudflare says no', async () => {
    cfSays = false;
    const res = await reveal('carAA1234', { turnstileToken: 'cf-bad' });
    expect(res.status).toBe(403);
  });

  it('does not ask Cloudflare when the picture code is wrong', async () => {
    const { agent, proof } = await solve('carAA1234');
    const res = await agent.post('/api/contact/carAA1234').send({ ...proof, answer: '00000', turnstileToken: 'cf-ok' });
    expect(res.status).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('harder picture code', () => {
  it('uses 6 numbers from all ten digits, 4 on medical, and draws a fresh picture each time', () => {
    const seen = new Set();
    const images = new Set();
    for (let i = 0; i < 60; i++) {
      const c = humanCheck.newChallenge('carAA1234', 'b', 6);
      const a = humanCheck._lastAnswerForTests();
      expect(a).toMatch(/^\d{6}$/);
      a.split('').forEach(d => seen.add(d));
      images.add(c.image);
      const svg = Buffer.from(c.image.split(',')[1], 'base64').toString();
      expect(svg).not.toMatch(/<text|font|<g [^>]*transform/i);
    }
    expect(seen.has('0') && seen.has('1')).toBe(true);
    expect(images.size).toBe(60);
    humanCheck.newChallenge('medAA1234', 'b', 4);
    expect(humanCheck._lastAnswerForTests()).toMatch(/^\d{4}$/);
  });
  it('accepts a 6-number answer that starts with 0', () => {
    let token, answer;
    for (let i = 0; i < 400 && !(answer || '').startsWith('0'); i++) {
      ({ token } = humanCheck.newChallenge('carAA1234', 'b', 6));
      answer = humanCheck._lastAnswerForTests();
    }
    expect(answer.startsWith('0')).toBe(true);
    expect(humanCheck.checkChallenge('carAA1234', token, answer, 'b')).toBe(true);
  });
});

describe('Second layer: slide the piece into the gap', () => {
  async function toPuzzle(code = 'carAA1234') {
    const { agent, proof } = await solve(code);
    const first = await agent.post(`/api/contact/${code}`).send(proof);
    return { agent, first };
  }

  it('non-medical tags get a puzzle after the numbers, with no number and no gap in it', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { first } = await toPuzzle();
    expect(first.status).toBe(200);
    expect(first.body.contacts).toBeUndefined();
    const p = first.body.puzzle;
    expect(p.bg).toMatch(/^data:image\/png;base64,/);
    expect(p.piece).toMatch(/^data:image\/png;base64,/);
    expect(p.w).toBe(280);
    const text = JSON.stringify(first.body);
    expect(text).not.toContain(NUM);
    expect(p.x).toBeUndefined();
    expect(p.gap).toBeUndefined();
    expect(p.token.split('.').some(part => part === String(sliderPuzzle._lastGapForTests()))).toBe(false);
  });

  it.each([['lostfound', 'bagAA1234'], ['pet', 'petAA1234'], ['vcard', 'crdAA1234'], ['catalog', 'catAA1234'], ['social', 'socAA1234']])(
    '%s tags also need the puzzle', async (type, code) => {
      genericTag(code, type, { contact: NUM, phone: NUM, whatsapp: NUM });
      const { first } = await toPuzzle(code);
      expect(first.body.puzzle).toBeDefined();
      expect(first.body.contacts).toBeUndefined();
    });

  it('medical and demo pages skip the puzzle (quick for emergencies)', async () => {
    prisma.tag.findUnique.mockResolvedValue({
      tagId: 'medAA1234', tagType: 'medical', isActive: true,
      profile: { mobilePrimary: NUM, mobileSecondary: null, ownerWhatsapp: null },
    });
    const { first } = await toPuzzle('medAA1234');
    expect(first.body.puzzle).toBeUndefined();
    expect(first.body.contacts.primary.call).toBe(`tel:+91${NUM}`);
  });

  it('gives the links when the piece lands in the gap with a human-like drag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, first } = await toPuzzle();
    const res = await solvePuzzle(agent, 'carAA1234', first.body.puzzle, { x: sliderPuzzle._lastGapForTests() + 3 });
    expect(res.status).toBe(200);
    expect(res.body.contacts.contact.call).toBe(`tel:+91${NUM}`);
  });

  it('a miss gives a new puzzle, and after 3 misses the finder starts again', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, first } = await toPuzzle();
    let puzzle = first.body.puzzle;
    for (let i = 1; i < sliderPuzzle.MAX_TRIES; i++) {
      const gap = sliderPuzzle._lastGapForTests();
      const r = await solvePuzzle(agent, 'carAA1234', puzzle, { x: gap > 140 ? gap - 40 : gap + 40 });
      expect(r.status).toBe(403);
      expect(r.body.puzzle).toBeDefined();
      expect(JSON.stringify(r.body)).not.toContain(NUM);
      puzzle = r.body.puzzle;
    }
    const gap = sliderPuzzle._lastGapForTests();
    const last = await solvePuzzle(agent, 'carAA1234', puzzle, { x: gap > 140 ? gap - 40 : gap + 40 });
    expect(last.status).toBe(403);
    expect(last.body.restart).toBe(true);
    expect(last.body.puzzle).toBeUndefined();
  });

  it('refuses an even, straight-line drag (script-like)', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, first } = await toPuzzle();
    const gap = sliderPuzzle._lastGapForTests();
    const path = [];
    for (let i = 0; i <= 20; i++) path.push([i * 20, Math.round((gap * i / 20) * 10) / 10]);
    const res = await solvePuzzle(agent, 'carAA1234', first.body.puzzle, { path });
    expect(res.status).toBe(403);
  });

  it('refuses a jump with no drag, and an instant drag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    let { agent, first } = await toPuzzle();
    const gap = sliderPuzzle._lastGapForTests();
    let res = await solvePuzzle(agent, 'carAA1234', first.body.puzzle, { path: [[0, 0], [5, gap]] });
    expect(res.status).toBe(403);
    sliderPuzzle._setTimingForTests(350, 0);
    ({ agent, first } = await toPuzzle());
    const fast = humanPath(sliderPuzzle._lastGapForTests()).map(([t, x]) => [Math.round(t / 4), x]);
    res = await solvePuzzle(agent, 'carAA1234', first.body.puzzle, { path: fast });
    expect(res.status).toBe(403);
  });

  it('a puzzle can be used only once', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { agent, first } = await toPuzzle();
    expect((await solvePuzzle(agent, 'carAA1234', first.body.puzzle)).status).toBe(200);
    const again = await solvePuzzle(agent, 'carAA1234', first.body.puzzle);
    expect(again.status).toBe(403);
    expect(again.body.contacts).toBeUndefined();
  });

  it('refuses a puzzle from another browser or for another tag', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const { first } = await toPuzzle();
    const gap = sliderPuzzle._lastGapForTests();
    const other = await request(app).post('/api/contact/carAA1234/puzzle')
      .send({ puzzleToken: first.body.puzzle.token, x: gap, path: humanPath(gap) });
    expect(other.status).toBe(403);
    expect(other.body.contacts).toBeUndefined();

    const b = await toPuzzle();
    genericTag('bagAA1234', 'lostfound', { contact: NUM });
    const g2 = sliderPuzzle._lastGapForTests();
    const wrongTag = await b.agent.post('/api/contact/bagAA1234/puzzle')
      .send({ puzzleToken: b.first.body.puzzle.token, x: g2, path: humanPath(g2) });
    expect(wrongTag.status).toBe(403);
    expect(wrongTag.body.contacts).toBeUndefined();
  });

  it('refuses an answer sent too soon after the puzzle appears', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    sliderPuzzle._setTimingForTests(0, 60 * 1000);
    const { agent, first } = await toPuzzle();
    const res = await solvePuzzle(agent, 'carAA1234', first.body.puzzle);
    expect(res.status).toBe(403);
  });

  it('cannot get a puzzle without passing the numbers first', async () => {
    genericTag('carAA1234', 'vehicle', { contact: NUM });
    const res = await request(app).post('/api/contact/carAA1234/puzzle').send({ puzzleToken: 'x', x: 10, path: [] });
    expect(res.status).toBe(403);
    expect(res.body.puzzle).toBeUndefined();
  });

  it('draws the gap in a new place on new pictures', () => {
    const gaps = new Set(), bgs = new Set();
    for (let i = 0; i < 25; i++) {
      const p = sliderPuzzle.newPuzzle('carAA1234', 'b', 1);
      gaps.add(sliderPuzzle._lastGapForTests() + ':' + p.y);
      bgs.add(p.bg);
    }
    expect(gaps.size).toBeGreaterThan(18);
    expect(bgs.size).toBe(25);
  });
});
