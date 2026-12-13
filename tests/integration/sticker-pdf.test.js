// Sticker PDF download: owner-only, paid-only, returns a PDF of that batch's codes.
jest.mock('../../lib/db');

const request = require('supertest');
const bcrypt  = require('bcryptjs');
const prisma  = require('../../lib/db');

const sessions = new Map();
prisma.$connect = async () => {};
prisma.session = {
  findUnique: async ({ where }) => sessions.get(where.sid) || null,
  findMany:   async () => [...sessions.values()],
  create:     async ({ data }) => { sessions.set(data.sid, { ...data }); return data; },
  update:     async ({ where, data }) => {
    const row = { ...(sessions.get(where.sid) || {}), ...data }; sessions.set(where.sid, row); return row;
  },
  deleteMany: async ({ where } = {}) => {
    if (where && where.sid) sessions.delete(where.sid); return { count: 1 };
  },
};

const app = require('../../server');

const passwordHash = bcrypt.hashSync('Test@1234', 4);
const mockMfr = {
  id: 7, businessName: 'SafeTag', email: 'mfr@example.com', mobile: '9000000000',
  address: null, description: null, passwordHash,
  isApproved: true, isBlocked: false, createdAt: new Date(),
};
const paidBatch = { id: 2, manufacturerId: 7, batchName: 'Car stickers Dec', tagType: 'vehicle',
                    quantity: 3, paymentStatus: 'paid', paidAmount: 0 };
const tags = [{ tagId: 'AAAA00001' }, { tagId: 'AAAA00002' }, { tagId: 'AAAA00003' }];

async function mfrAgent() {
  prisma.manufacturer.findUnique.mockResolvedValue(mockMfr);
  const agent = request.agent(app);
  await agent.post('/manufacturer/login').type('form')
    .send({ email: 'mfr@example.com', password: 'Test@1234' });
  return agent;
}

const binary = (res, cb) => {
  const parts = [];
  res.on('data', c => parts.push(c));
  res.on('end', () => cb(null, Buffer.concat(parts)));
};

describe('GET /manufacturer/batch/:id/stickers.pdf', () => {
  it('needs a manufacturer login', async () => {
    const res = await request(app).get('/manufacturer/batch/2/stickers.pdf');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/login/);
    expect(prisma.tag.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for another manufacturer's batch and never reads its codes", async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.findFirst.mockResolvedValue(null);
    const res = await agent.get('/manufacturer/batch/99/stickers.pdf');
    expect(res.status).toBe(404);
    expect(prisma.tagBatch.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 99, manufacturerId: 7 } }));
    expect(prisma.tag.findMany).not.toHaveBeenCalled();
  });

  it('sends an unpaid batch to the payment page', async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.findFirst.mockResolvedValue({ ...paidBatch, paymentStatus: 'pending' });
    prisma.tag.findMany.mockResolvedValue([]);
    const res = await agent.get('/manufacturer/batch/2/stickers.pdf');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/manufacturer/batch/2/pay');
  });

  it('returns an A4 PDF of the batch codes for the owner', async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.findFirst.mockResolvedValue(paidBatch);
    prisma.tag.findMany.mockResolvedValue(tags);
    const res = await agent.get('/manufacturer/batch/2/stickers.pdf').buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="safetag-stickers-batch-2-Car_stickers_Dec-A4-8up\.pdf"/);
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(prisma.tag.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { batchId: 2 } }));
  });

  it('gives one sticker per page with ?layout=single', async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.findFirst.mockResolvedValue(paidBatch);
    prisma.tag.findMany.mockResolvedValue(tags);
    const res = await agent.get('/manufacturer/batch/2/stickers.pdf?layout=single').buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/one-per-page\.pdf/);
    expect((res.body.toString('latin1').match(/\/Type \/Page\b/g) || []).length).toBe(3);
  });
});
