// frontend-web/tests/unit/academy-direct/direct-enrol-helpers.spec.ts
import { describe, expect, it } from 'vitest';
import {
  directOfferState, splitInstalments, dueDatesFor, validateOfferInput,
} from '@/src/server/services/academy/directEnrol';

const iso = (d: Date) => d.toISOString();
const now = new Date('2027-01-15T12:00:00Z');

describe('directOfferState', () => {
  it('retires inactive offers regardless of window', () => {
    expect(directOfferState({ is_active: false, enrol_opens_at: null, enrol_closes_at: null }, now)).toBe('retired');
  });
  it('scheduled before opens, open inside, closed after', () => {
    expect(directOfferState({ is_active: true, enrol_opens_at: iso(new Date('2027-02-01T00:00:00Z')), enrol_closes_at: null }, now)).toBe('scheduled');
    expect(directOfferState({ is_active: true, enrol_opens_at: iso(new Date('2027-01-01T00:00:00Z')), enrol_closes_at: iso(new Date('2027-01-31T00:00:00Z')) }, now)).toBe('open');
    expect(directOfferState({ is_active: true, enrol_opens_at: null, enrol_closes_at: iso(new Date('2027-01-01T00:00:00Z')) }, now)).toBe('closed');
  });
  it('no dates means open', () => {
    expect(directOfferState({ is_active: true, enrol_opens_at: null, enrol_closes_at: null }, now)).toBe('open');
  });
});

describe('splitInstalments', () => {
  it('full pay is one row of the total', () => {
    expect(splitInstalments(75000, 1)).toEqual([75000]);
  });
  it('divides with remainder on the last installment', () => {
    const s = splitInstalments(100000, 3);
    expect(s).toEqual([33333.33, 33333.33, 33333.34]);
    expect(Math.round(s.reduce((a, b) => a + b, 0) * 100)).toBe(10000000);
  });
  it('rejects garbage', () => {
    expect(splitInstalments(0, 3)).toEqual([]);
    expect(splitInstalments(100, 0)).toEqual([]);
    expect(splitInstalments(100, 1.5)).toEqual([]);
  });
});

describe('dueDatesFor', () => {
  const start = new Date('2027-02-01T00:00:00Z');
  it('steps weekly', () => {
    expect(dueDatesFor(start, 3, 'weekly')).toEqual(['2027-02-01', '2027-02-08', '2027-02-15']);
  });
  it('steps biweekly', () => {
    expect(dueDatesFor(start, 2, 'biweekly')).toEqual(['2027-02-01', '2027-02-15']);
  });
  it('steps calendar months', () => {
    expect(dueDatesFor(start, 3, 'monthly')).toEqual(['2027-02-01', '2027-03-01', '2027-04-01']);
  });
});

describe('validateOfferInput', () => {
  const base = { batchId: 'b1', areaSlug: 'a1', fullPayPriceNgn: 1000 };
  it('accepts a minimal full-pay offer', () => {
    expect(validateOfferInput(base)).toEqual([]);
  });
  it('closes must be after opens', () => {
    expect(validateOfferInput({ ...base, enrolOpensAt: '2027-02-01T00:00:00Z', enrolClosesAt: '2027-01-01T00:00:00Z' }))
      .toContain('enrol_closes_at must be after enrol_opens_at');
  });
  it('price must be positive', () => {
    expect(validateOfferInput({ ...base, fullPayPriceNgn: 0 }))
      .toContain('full_pay_price_ngn must be greater than 0');
  });
  it('capacity must be positive when set', () => {
    expect(validateOfferInput({ ...base, capacity: 0 }))
      .toContain('capacity must be a positive integer (or null for unlimited)');
  });
  it('instalments need the full pair', () => {
    expect(validateOfferInput({ ...base, allowInstalments: true }))
      .toContain('instalments require a count between 2 and 12');
    expect(validateOfferInput({ ...base, allowInstalments: true, instalmentsCount: 4 }))
      .toContain("instalments require a frequency of 'weekly', 'biweekly' or 'monthly'");
    expect(validateOfferInput({ ...base, allowInstalments: true, instalmentsCount: 1, feeFrequency: 'weekly' }))
      .toContain('instalments require a count between 2 and 12');
  });
  it('instalment settings without the flag are rejected', () => {
    expect(validateOfferInput({ ...base, instalmentsCount: 3 }))
      .toContain('instalment settings are only valid when allow_instalments is true');
  });
  it('identity fields required', () => {
    expect(validateOfferInput({ ...base, batchId: '' }))
      .toContain('batchId and areaSlug are required');
  });
});
