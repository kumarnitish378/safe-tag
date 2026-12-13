// Coupon flow for manufacturer batches: admin guard, live check, free batch, part discount.
jest.mock('../../lib/db');

const request = require('supertest');
const bcrypt  = require('bcryptjs');
const prisma  = require('../../lib/db');

// The shared db mock has no session table, so logins never stick. Give this file
// a tiny in-memory one so a manufacturer can sign in once and stay signed in.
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

const app     = require('../../server');

const passwordHash = bcrypt.hashSync('Test@1234', 4);
const mockMfr = {
  id: 7, businessName: 'SafeTag', email: 'mfr@example.com', mobile: '9000000000',
  address: null, description: null, passwordHash,
  isApproved: true, isBlocked: false, createdAt: new Date(),
};
const free = { id: 1, code: 'CAR100', percentOff: 100, maxUses: 1, usedCount: 0, isActive: true };
const half = { id: 2, code: 'HALF50', percentOff: 50, maxUses: null, usedCount: 3, isActive: true };

async function mfrAgent() {
  prisma.manufacturer.findUnique.mockResolvedValue(mockMfr);
  const agent = request.agent(app);
  await agent.post('/manufacturer/login').type('form')
    .send({ email: 'mfr@example.com', password: 'Test@1234' });
  return agent;
}

function couponByCode(...list) {
  prisma.coupon.findUnique.mockImplementation(({ where }) =>
    Promise.resolve(list.find(c => c.code === where.code || c.id === where.id) || null));
}

describe('Coupon route guards', () => {
  it.each(['/admin/coupons'])('GET %s needs an admin', async (path) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/login/);
  });

  it('POST /admin/coupons needs an admin', async () => {
    const res = await request(app).post('/admin/coupons').type('form')
      .send({ code: 'CAR100', percent_off: 100 });
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/login/);
    expect(prisma.coupon.create).not.toHaveBeenCalled();
  });

  it('GET /manufacturer/coupon/check needs a manufacturer', async () => {
    const res = await request(app).get('/manufacturer/coupon/check?code=CAR100&quantity=100');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/manufacturer\/login/);
  });
});

describe('GET /manufacturer/coupon/check', () => {
  it('prices a valid coupon', async () => {
    const agent = await mfrAgent();
    couponByCode(free, half);
    const res = await agent.get('/manufacturer/coupon/check?code=half50&quantity=100');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ valid: true, code: 'HALF50', base_paise: 50000,
                                     discount_paise: 25000, total_paise: 25000 });
  });

  it('rejects an unknown, switched-off or used-up coupon', async () => {
    const agent = await mfrAgent();
    couponByCode({ ...free, usedCount: 1 }, { ...half, isActive: false });
    for (const code of ['NOPE99', 'CAR100', 'HALF50']) {
      const res = await agent.get(`/manufacturer/coupon/check?code=${code}&quantity=100`);
      expect(res.body.valid).toBe(false);
    }
  });
});

describe('POST /manufacturer/batch/new with a coupon', () => {
  beforeEach(() => {
    prisma.tag.findMany.mockResolvedValue([]);
    prisma.tag.createMany = jest.fn().mockResolvedValue({ count: 100 });
  });

  it('100% coupon: claims one use, marks the batch paid and makes the tags without payment', async () => {
    const agent = await mfrAgent();
    couponByCode(free);
    prisma.coupon.updateMany.mockResolvedValue({ count: 1 });
    prisma.tagBatch.create.mockResolvedValue({ id: 42 });

    const res = await agent.post('/manufacturer/batch/new').type('form')
      .send({ tag_type: 'vehicle', quantity: 100, batch_name: 'Car-stickers', coupon_code: 'car100' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/manufacturer/batch/42');
    expect(prisma.coupon.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1, isActive: true, usedCount: { lt: 1 } },
    }));
    expect(prisma.tagBatch.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      paidAmount: 0, paymentStatus: 'paid', couponCode: 'CAR100', discountAmount: 50000, quantity: 100,
    }) });
    expect(prisma.tag.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.tag.createMany.mock.calls[0][0].data).toHaveLength(100);
  });

  it('100% coupon taken by someone else at the same moment: no batch, no tags', async () => {
    const agent = await mfrAgent();
    couponByCode(free);
    prisma.coupon.updateMany.mockResolvedValue({ count: 0 });

    const res = await agent.post('/manufacturer/batch/new').type('form')
      .send({ tag_type: 'vehicle', quantity: 100, batch_name: 'Car-stickers', coupon_code: 'CAR100' });

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/not valid or has been used up/);
    expect(prisma.tagBatch.create).not.toHaveBeenCalled();
    expect(prisma.tag.createMany).not.toHaveBeenCalled();
  });

  it('part coupon: creates a pending batch at the discounted price', async () => {
    const agent = await mfrAgent();
    couponByCode(half);
    prisma.tagBatch.create.mockResolvedValue({ id: 43 });

    const res = await agent.post('/manufacturer/batch/new').type('form')
      .send({ tag_type: 'vehicle', quantity: 100, batch_name: 'Car-stickers', coupon_code: 'HALF50' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/manufacturer/batch/43/pay');
    expect(prisma.tagBatch.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      paidAmount: 25000, paymentStatus: 'pending', couponCode: 'HALF50', discountAmount: 25000,
    }) });
    expect(prisma.tag.createMany).not.toHaveBeenCalled();
    expect(prisma.coupon.updateMany).not.toHaveBeenCalled(); // counted only after payment
  });

  it('bad coupon: shows an error and creates nothing', async () => {
    const agent = await mfrAgent();
    couponByCode();
    const res = await agent.post('/manufacturer/batch/new').type('form')
      .send({ tag_type: 'vehicle', quantity: 100, batch_name: 'Car-stickers', coupon_code: 'NOPE99' });
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/not valid or has been used up/);
    expect(prisma.tagBatch.create).not.toHaveBeenCalled();
  });

  it('no coupon: unchanged full-price pending batch', async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.create.mockResolvedValue({ id: 44 });
    const res = await agent.post('/manufacturer/batch/new').type('form')
      .send({ tag_type: 'vehicle', quantity: 100, batch_name: 'Car-stickers' });
    expect(res.headers.location).toBe('/manufacturer/batch/44/pay');
    expect(prisma.tagBatch.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      paidAmount: 50000, paymentStatus: 'pending', couponCode: null,
    }) });
    expect(prisma.coupon.findUnique).not.toHaveBeenCalled();
  });
});

describe('POST /manufacturer/batch/:id/pay-verify with a part coupon', () => {
  it('counts the coupon use once the batch is paid', async () => {
    const agent = await mfrAgent();
    prisma.tagBatch.findFirst.mockResolvedValue({ id: 43, quantity: 2, batchName: 'B', tagType: 'vehicle',
                                                  couponCode: 'HALF50', paymentStatus: 'pending' });
    prisma.tagBatch.update.mockResolvedValue({});
    prisma.coupon.updateMany.mockResolvedValue({ count: 1 });
    prisma.tag.findMany.mockResolvedValue([]);
    prisma.tag.createMany = jest.fn().mockResolvedValue({ count: 2 });

    const res = await agent.post('/manufacturer/batch/43/pay-verify').type('form').send({});
    expect(res.headers.location).toBe('/manufacturer/batch/43');
    expect(prisma.coupon.updateMany).toHaveBeenCalledWith({
      where: { code: 'HALF50' }, data: { usedCount: { increment: 1 } },
    });
  });
});

describe('Admin coupons page', () => {
  async function adminAgent() {
    prisma.user.findUnique.mockResolvedValue({
      id: 1, email: 'admin@example.com', mobile: '9876543210', name: 'Admin',
      passwordHash, isAdmin: true, isActive: true, createdAt: new Date(),
    });
    const agent = request.agent(app);
    await agent.post('/login').type('form').send({ email: 'admin@example.com', password: 'Test@1234' });
    return agent;
  }

  it('lists coupons', async () => {
    const agent = await adminAgent();
    prisma.coupon.findMany.mockResolvedValue([{ ...free, createdAt: new Date() }]);
    const res = await agent.get('/admin/coupons');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/CAR100/);
    expect(res.text).toMatch(/Create coupon/);
  });

  it('creates a 100% coupon with a use limit', async () => {
    const agent = await adminAgent();
    prisma.coupon.findUnique.mockResolvedValue(null);
    prisma.coupon.create.mockResolvedValue({});
    const res = await agent.post('/admin/coupons').type('form')
      .send({ code: 'car100', percent_off: '100', max_uses: '1' });
    expect(res.headers.location).toBe('/admin/coupons');
    expect(prisma.coupon.create).toHaveBeenCalledWith({ data: { code: 'CAR100', percentOff: 100, maxUses: 1 } });
  });

  it('refuses a bad percent or a duplicate code', async () => {
    const agent = await adminAgent();
    prisma.coupon.findMany.mockResolvedValue([]);
    prisma.coupon.findUnique.mockResolvedValue({ id: 9, code: 'CAR100' });
    const res = await agent.post('/admin/coupons').type('form')
      .send({ code: 'CAR100', percent_off: '150' });
    expect(res.status).toBe(400);
    expect(res.text).toMatch(/already exists/);
    expect(res.text).toMatch(/1–100/);
    expect(prisma.coupon.create).not.toHaveBeenCalled();
  });

  it('switches a coupon off', async () => {
    const agent = await adminAgent();
    prisma.coupon.findUnique.mockResolvedValue({ ...free });
    prisma.coupon.update.mockResolvedValue({});
    await agent.post('/admin/coupons/1/toggle').type('form').send({});
    expect(prisma.coupon.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { isActive: false } });
  });
});
