// Pure-logic unit tests for the Paystack gateway helpers.
// Run with Node's native TS type-stripping:
//   node --test src/features/payments/__tests__/paystackGateway.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAccessCode,
  buildPaystackMetadata,
  paystackKeyClass,
  paystackKeyMismatch,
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

// D4 (docs/e2e/results/prod-payment-verification-2026-12-02.md): Expo bakes
// EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY at BUILD time from whatever .env.<NODE_ENV> is
// on the machine, and no eas.json profile injected it — so a store binary could
// ship carrying a pk_test_ key (or none) and only find out when a customer tried
// to pay. These two pure functions are the guard's decidable core: the build
// script (scripts/check-paystack-key.mjs) and the runtime hooks both call them,
// so neither can drift from the other's rule.

test('classifies a key by mode without looking at its body', () => {
  assert.equal(paystackKeyClass('pk_live_ABCDEF123456'), 'live');
  assert.equal(paystackKeyClass('pk_test_ABCDEF123456'), 'test');
  assert.equal(paystackKeyClass('  pk_live_X  '), 'live'); // trimmed, not re-cased
  assert.equal(paystackKeyClass(''), 'missing');
  assert.equal(paystackKeyClass(undefined), 'missing');
  assert.equal(paystackKeyClass(null), 'missing');
  assert.equal(paystackKeyClass('sk_live_NOPE'), 'unrecognised');
  // A placeholder is not a key. 'pk_test' / 'pk_test_' carry the right shape but no
  // body, and treating them as a real test key would let a copied-from-example
  // value pass the staging build gate.
  assert.equal(paystackKeyClass('pk_test'), 'unrecognised');
  assert.equal(paystackKeyClass('pk_test_'), 'unrecognised');
  assert.equal(paystackKeyClass('CHANGE_ME'), 'unrecognised');
});

test('a production build may only carry a live key', () => {
  assert.equal(paystackKeyMismatch('pk_live_X', 'production'), null);
  assert.match(paystackKeyMismatch('pk_test_X', 'production'), /pk_test_/);
  assert.match(paystackKeyMismatch('', 'production'), /not baked/);
  assert.match(paystackKeyMismatch('garbage', 'production'), /unrecognised/);
  assert.equal(paystackKeyMismatch('pk_live_X', 'PROD'), null); // env casing is not a safety boundary
  assert.match(paystackKeyMismatch('pk_test_X', 'prod'), /pk_test_/);
});

test('a non-production build may not carry a live key', () => {
  // The mirror image: staging/QA traffic must never reach the live merchant
  // account, and a tester's ₦10 purchase there is a real charge.
  assert.match(paystackKeyMismatch('pk_live_X', 'staging'), /pk_live_/);
  assert.match(paystackKeyMismatch('pk_live_X', 'development'), /pk_live_/);
  assert.match(paystackKeyMismatch('pk_live_X', undefined), /pk_live_/);
  assert.equal(paystackKeyMismatch('pk_test_X', 'staging'), null);
  // Absent is tolerated off-production: the gateway already fails closed at
  // open() with "Paystack key missing", and a dev without payments must not be
  // blocked from building.
  assert.equal(paystackKeyMismatch('', 'development'), null);
  assert.equal(paystackKeyMismatch('garbage', 'development'), null);
});

test('the mismatch message never repeats the key', () => {
  const secretish = 'pk_test_SUPERSECRETVALUE123';
  const message = paystackKeyMismatch(secretish, 'production') ?? '';
  assert.equal(message.includes('SUPERSECRETVALUE123'), false);
  assert.equal(message.includes(secretish), false);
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
