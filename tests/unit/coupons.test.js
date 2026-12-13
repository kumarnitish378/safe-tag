const {
  normaliseCouponCode,
  isValidCouponCode,
  couponUsable,
  applyCouponDiscount,
  formatCoupon,
  calcBatchPrice,
} = require('../../lib/helpers');

describe('normaliseCouponCode / isValidCouponCode', () => {
  it('trims and upper-cases', () => {
    expect(normaliseCouponCode('  car100 ')).toBe('CAR100');
    expect(normaliseCouponCode(undefined)).toBe('');
  });

  it('accepts 3–32 letters, digits and dashes only', () => {
    expect(isValidCouponCode('CAR100')).toBe(true);
    expect(isValidCouponCode('NEW-YEAR-50')).toBe(true);
    expect(isValidCouponCode('AB')).toBe(false);
    expect(isValidCouponCode('A'.repeat(33))).toBe(false);
    expect(isValidCouponCode('CAR 100')).toBe(false);
    expect(isValidCouponCode("X';--")).toBe(false);
  });
});

describe('couponUsable', () => {
  const base = { isActive: true, maxUses: 5, usedCount: 0 };
  it('is true while active with uses left', () => {
    expect(couponUsable(base)).toBe(true);
    expect(couponUsable({ ...base, maxUses: null, usedCount: 999 })).toBe(true);
  });
  it('is false when missing, switched off or used up', () => {
    expect(couponUsable(null)).toBe(false);
    expect(couponUsable({ ...base, isActive: false })).toBe(false);
    expect(couponUsable({ ...base, usedCount: 5 })).toBe(false);
  });
});

describe('applyCouponDiscount', () => {
  const p100 = calcBatchPrice(100); // 50000 paise = Rs 500

  it('makes a batch free at 100%', () => {
    expect(applyCouponDiscount(p100, 100)).toEqual({ discount: 50000, total: 0 });
  });

  it('takes a part discount', () => {
    expect(applyCouponDiscount(p100, 50)).toEqual({ discount: 25000, total: 25000 });
    expect(applyCouponDiscount(p100, 10)).toEqual({ discount: 5000, total: 45000 });
  });

  it('never leaves a paid total below Rs 1 (Razorpay minimum)', () => {
    expect(applyCouponDiscount(500, 99)).toEqual({ discount: 400, total: 100 });
    expect(applyCouponDiscount(50, 90).total).toBe(50); // already under Rs 1: no discount
  });

  it('clamps bad percentages', () => {
    expect(applyCouponDiscount(p100, 0).total).toBe(p100);
    expect(applyCouponDiscount(p100, 150).total).toBe(0);
    expect(applyCouponDiscount(p100, 'abc').total).toBe(p100);
  });
});

describe('formatCoupon', () => {
  it('maps fields and works out is_usable', () => {
    const f = formatCoupon({ id: 1, code: 'CAR100', percentOff: 100, maxUses: 1, usedCount: 1,
                             isActive: true, createdAt: new Date('2026-12-13T00:00:00Z') });
    expect(f).toMatchObject({ code: 'CAR100', percent_off: 100, max_uses: 1, used_count: 1, is_usable: false });
  });
});
