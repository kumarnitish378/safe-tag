jest.mock('../../lib/db');

const request = require('supertest');
const prisma = require('../../lib/db');
const app = require('../../server');
const ownerAlert = require('../../lib/ownerAlert');

const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

const medicalTag = {
  tagId: 'abc123xyz', tagType: 'medical', resolvedType: null, securityKey: null, isActive: true,
  ownerId: 7, scanCount: 3, createdAt: new Date(), activatedAt: new Date(),
  owner: { id: 7, email: 'owner@example.com', name: 'Asha Verma', isActive: true },
  profile: { name: 'Riya Verma', email: null },
  genericProfile: null,
};

const vehicleTag = {
  ...medicalTag, tagId: 'veh123abc', tagType: 'vehicle',
  profile: null,
  genericProfile: { data: JSON.stringify({ name: 'Asha', vehicleNo: 'UP16AB1234', contact: '9876543210' }) },
};

describe('owner alert on scan', () => {
  const env = { ...process.env };
  let sendMail;

  beforeEach(() => {
    ownerAlert._resetForTests();
    process.env.SMTP_USER = 'mailbox@sftg.in';
    process.env.SMTP_PASS = 'secret';
    process.env.SMTP_FROM = 'contact@sftg.in';
    sendMail = jest.fn().mockResolvedValue({});
    ownerAlert._setTransportForTests({ sendMail });
    prisma.tag.update.mockResolvedValue({});
  });
  afterEach(() => {
    process.env = { ...env };
    ownerAlert._setTransportForTests(null);
  });

  it('emails the owner when an active tag is scanned, and the page still loads', async () => {
    prisma.tag.findUnique.mockResolvedValue(medicalTag);
    const res = await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await ownerAlert._flushForTests();

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/emergency/abc123xyz');
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toEqual(expect.objectContaining({
      to: 'owner@example.com', from: '"SafeTag" <contact@sftg.in>',
    }));
  });

  it('sends only one alert for repeated scans in a short time', async () => {
    prisma.tag.findUnique.mockResolvedValue(medicalTag);
    await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await ownerAlert._flushForTests();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('ignores link previews from chat apps', async () => {
    prisma.tag.findUnique.mockResolvedValue(medicalTag);
    await request(app).get('/t/abc123xyz').set('User-Agent', 'WhatsApp/2.24.1 A');
    await ownerAlert._flushForTests();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('does not alert for a tag that is not yet activated', async () => {
    prisma.tag.findUnique.mockResolvedValue({ ...medicalTag, isActive: false, ownerId: null });
    const res = await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await ownerAlert._flushForTests();
    expect(res.headers.location).toMatch(/register\/abc123xyz/);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('still serves the page when sending fails', async () => {
    sendMail.mockRejectedValue(new Error('smtp down'));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    prisma.tag.findUnique.mockResolvedValue(medicalTag);
    const res = await request(app).get('/t/abc123xyz').set('User-Agent', PHONE_UA);
    await ownerAlert._flushForTests();
    expect(res.status).toBe(302);
    spy.mockRestore();
  });

  it('never puts the owner email in the finder page', async () => {
    prisma.tag.findUnique.mockResolvedValue(vehicleTag);
    prisma.tagProfile.findUnique.mockResolvedValue(vehicleTag.genericProfile);
    const res = await request(app).get('/t/veh123abc').set('User-Agent', PHONE_UA);
    await ownerAlert._flushForTests();
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('owner@example.com');
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('emails the owner a message a finder sends through the relay form', async () => {
    prisma.tag.findUnique.mockResolvedValue(vehicleTag);
    prisma.submission.create.mockResolvedValue({});
    const res = await request(app).post('/t/veh123abc/notify').type('form')
      .send({ message: 'Your lights are on', reply: 'Call 9000000000' });
    await ownerAlert._flushForTests();
    expect(res.headers.location).toMatch(/notified=1/);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toBe('owner@example.com');
    expect(mail.text).toContain('Your lights are on');
    expect(mail.text).toContain('Call 9000000000');
  });
});
