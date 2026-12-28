// Pure-logic unit tests for the Paystack gateway helpers.
// Run with Node's native TS type-stripping:
//   node --test src/features/payments/__tests__/paystackGateway.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAccessCode,
  buildPaystackMetadata,
  buildPaystackChargePayload,
  PAYSTACK_ALL_CHANNELS,
} from '../paystackGateway.ts';

test('extracts the access code from a standard authorization_url', () => {
  assert.equal(
    extractAccessCode('https://checkout.paystack.com/abc123XYZ'),
    'abc123XYZ',
  );
});

test('ignores a trailing slash', () => {
  assert.equal(
    extractAccessCode('https://checkout.paystack.com/abc123/'),
    'abc123',
  );
});

test('ignores query string and hash', () => {
  assert.equal(
    extractAccessCode('https://checkout.paystack.com/abc123?foo=bar#top'),
    'abc123',
  );
});

test('works without an explicit protocol', () => {
  assert.equal(extractAccessCode('checkout.paystack.com/zzz999'), 'zzz999');
});

test('returns null when the URL has a host but no code', () => {
  assert.equal(extractAccessCode('https://checkout.paystack.com/'), null);
  assert.equal(extractAccessCode('https://checkout.paystack.com'), null);
});

test('returns null for non-Paystack hosts', () => {
  assert.equal(extractAccessCode('https://example.com/abc123'), null);
  assert.equal(extractAccessCode('https://evil.test/checkout.paystack.com'), null);
});

test('returns null for empty or non-string input', () => {
  assert.equal(extractAccessCode(''), null);
  // @ts-expect-error deliberately passing a non-string
  assert.equal(extractAccessCode(undefined), null);
  // @ts-expect-error deliberately passing a non-string
  assert.equal(extractAccessCode(null), null);
});

test('always tags the charge for the gateway webhook', () => {
  const meta = buildPaystackMetadata({
    email: 'a@b.com',
    amountKobo: 1000,
    domain: 'wallet_topup',
    onSuccess: () => {},
  });
  assert.equal(meta.purpose, 'paymax_gateway');
  assert.equal(meta.domain, 'wallet_topup');
  assert.equal('custom_fields' in meta, false);
});

test('includes custom_fields only when metadataFields are provided', () => {
  const meta = buildPaystackMetadata({
    email: 'a@b.com',
    amountKobo: 1000,
    domain: 'bills',
    metadataFields: [{ display_name: 'Ref', variable_name: 'ref', value: 'X1' }],
    onSuccess: () => {},
  });
  assert.deepEqual(meta.custom_fields, [
    { display_name: 'Ref', variable_name: 'ref', value: 'X1' },
  ]);
});

// --- payment options -----------------------------------------------------------------
// The Film Academy checkout must offer every Paystack option, and the rule lives in
// the shared payload builder so the web popup (usePaystackGateway.tsx) and the
// native WebView (…​.native.tsx) can never drift apart.
test('offers every InlineJS channel when the caller asks for all options', () => {
  const payload = buildPaystackChargePayload({
    email: 'a@b.com',
    amountKobo: 25000,
    domain: 'academy_application',
    channels: PAYSTACK_ALL_CHANNELS,
    onSuccess: () => {},
  });
  assert.deepEqual([...payload.channels as string[]].sort(), [...PAYSTACK_ALL_CHANNELS].sort());
  assert.equal(payload.amount, 25000);
  assert.equal(payload.currency, 'NGN');
});

test('omits channels when the caller does not name any, so Paystack decides', () => {
  const payload = buildPaystackChargePayload({
    email: 'a@b.com',
    amountKobo: 1000,
    domain: 'wallet_topup',
    onSuccess: () => {},
  });
  assert.equal('channels' in payload, false);
});

test('drops google_pay unless card travels with it', () => {
  const payload = buildPaystackChargePayload({
    email: 'a@b.com',
    amountKobo: 1000,
    domain: 'bills',
    channels: ['google_pay', 'bank'],
    onSuccess: () => {},
  });
  assert.deepEqual(payload.channels, ['bank']);
});

test('keeps a server-minted reference and tags the charge metadata', () => {
  const payload = buildPaystackChargePayload({
    email: 'a@b.com',
    amountKobo: 1000,
    domain: 'academy_tuition',
    reference: 'academy-fee-xyz',
    channels: ['card', 'bank'],
    onSuccess: () => {},
  });
  assert.equal(payload.reference, 'academy-fee-xyz');
  assert.deepEqual(payload.metadata, { purpose: 'paymax_gateway', domain: 'academy_tuition' });
});
