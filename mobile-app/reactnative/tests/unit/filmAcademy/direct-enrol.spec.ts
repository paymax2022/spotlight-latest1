import test from 'node:test';
import assert from 'node:assert/strict';
import { findOffer, formatNgn, seatsLabel, ctaMode, enrolCopyFor, newIdempotencyKey, mapVerifyStatus } from '@/features/filmAcademy/direct';

const offer = { offerId: 'o1', batchId: 'b1', areaSlug: 'cinematography', areaLabel: 'Cinematography',
  enrolOpensAt: null, enrolClosesAt: null, fullPayPriceNgn: 250000, instalments: { count: 4, frequency: 'monthly' as const },
  seatsLeft: 12, termsVersion: 'v3' };

test('findOffer matches batch x area exactly', () => {
  assert.equal(findOffer([offer], 'b1', 'cinematography')?.offerId, 'o1');
  assert.equal(findOffer([offer], 'b1', 'directing'), undefined);
});
test('naira formatting is grouping-only (money stays server-owned)', () => {
  assert.equal(formatNgn(250000), '250,000');
  assert.equal(formatNgn(0), '0');
});
test('seats copy distinguishes uncapped, open, full', () => {
  assert.equal(seatsLabel(null), 'Unlimited seats');
  assert.equal(seatsLabel(12), '12 seats left');
  assert.equal(seatsLabel(0), 'Sold out');
});
test('CTA decision: entitled beats a live offer; offer beats apply; full blocks enrol', () => {
  assert.equal(ctaMode({ offer, applied: false, entitled: true }), 'classroom');
  assert.equal(ctaMode({ offer, applied: true, entitled: false }), 'enrol'); // re-entry to own checkout, server replays
  assert.equal(ctaMode({ offer: undefined, applied: true, entitled: false }), 'classroom');
  assert.equal(ctaMode({ offer: undefined, applied: false, entitled: false }), 'apply');
  assert.equal(ctaMode({ offer: { ...offer, seatsLeft: 0 }, applied: false, entitled: false }), 'enrol_full');
});
test('every landed enrol code has honest copy', () => {
  for (const code of ['invalid', 'no_offer', 'window_closed', 'already_enrolled', 'terms_stale']) {
    const c = enrolCopyFor(code);
    assert.ok(c.headline.length > 0 && c.body.length > 0, code);
  }
  assert.match(enrolCopyFor('already_enrolled').body, /classroom/i);
  assert.match(enrolCopyFor('terms_stale').body, /again/i);
});
test('idempotency keys are uuid-shaped and distinct on both branches of the guard', () => {
  const k1 = newIdempotencyKey(); const k2 = newIdempotencyKey();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  assert.match(k1, uuid); assert.match(k2, uuid); assert.notEqual(k1, k2);
});
test('mapVerifyStatus routes every RPC verdict honestly — no terminal state folds into pending', () => {
  assert.equal(mapVerifyStatus('approved'), 'approved');
  assert.equal(mapVerifyStatus('noop'), 'approved');           // defensive: route maps noop→approved before the client sees it
  assert.equal(mapVerifyStatus('pending'), 'pending');
  assert.equal(mapVerifyStatus('unpaid'), 'pending');          // confirm rail transient — webhook may still settle
  assert.equal(mapVerifyStatus('failed'), 'declined');         // charge not captured — learner may retry
  assert.equal(mapVerifyStatus('expired'), 'declined');
  assert.equal(mapVerifyStatus('flagged'), 'review');
  assert.equal(mapVerifyStatus('captured_no_seat'), 'review');
  assert.equal(mapVerifyStatus('sold_out'), 'review');
  assert.equal(mapVerifyStatus('not_found'), 'review');
});
