// Pure-logic unit test for the Estate Dues card-direct helpers — run with:
//   node --experimental-strip-types --test src/features/dues/__tests__/cardDirect.test.ts
//
// These are the guards that keep the rail honest: the client must never speak an
// amount, the paths must be the ones frontend-web actually exports, and the
// idempotency key we mint must survive the server's own regex (the reference is
// DERIVED from it, so a rejected key is a rejected checkout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDuesCardDirectBody,
  duesCardDirectAvailable,
  DUES_KEY_RE,
  DUES_REFERENCE_RE,
  ESTATE_UUID_RE,
  estateDuesInitiatePath,
  estateDuesResolverRoute,
  estateDuesStatusPath,
  normalizeDuesStatus,
} from '../cardDirect.ts';
// The app's real key mint, so the server-contract assertion below tests the
// value that is actually sent rather than a hand-written stand-in.
import { generateIdempotencyKey } from '../../../utils/idempotency.ts';

const ESTATE = '3f2a1b0c-9d8e-4f70-8a6b-2c1d0e9f8a7b';
const INVOICE = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

test('the card-direct body NEVER carries an amount — the server owns the price', () => {
  for (const body of [
    buildDuesCardDirectBody(),
    buildDuesCardDirectBody({ email: 'a@b.test', callbackUrl: 'https://cb' }),
  ]) {
    for (const k of Object.keys(body)) {
      assert.ok(!/amount|total|price|kobo|fee/i.test(k), `unexpected money field "${k}"`);
    }
    assert.equal('payment_method' in body, false);
    assert.equal('invoice_id' in body, false, 'the invoice is a PATH parameter, never a body field');
  }
});

test('gateway-only fields appear only when given, and callback_url is snake_case', () => {
  assert.deepEqual(buildDuesCardDirectBody(), {});
  const body = buildDuesCardDirectBody({ email: 'a@b.test', callbackUrl: 'https://cb' });
  assert.deepEqual(body, { email: 'a@b.test', callback_url: 'https://cb' });
});

test('initiate path is the estate-scoped BFF route the proxy exports', () => {
  assert.equal(
    estateDuesInitiatePath(ESTATE, INVOICE),
    `/api/v1/estate/${ESTATE}/dues/invoices/${INVOICE}/pay/paystack/initiate`,
  );
});

test('status path mirrors Go\'s GET /:id/dues/paystack/:reference/status', () => {
  const ref = 'duespay-idem_1700000000000_abc123';
  assert.equal(estateDuesStatusPath(ESTATE, ref), `/api/v1/estate/${ESTATE}/dues/paystack/${ref}/status`);
});

test('a malformed estate or invoice id fails loudly instead of building a 400-ing path', () => {
  assert.throws(() => estateDuesInitiatePath('', INVOICE), /estate id/);
  assert.throws(() => estateDuesInitiatePath(ESTATE, 'not-a-uuid'), /invoice id/);
  assert.throws(() => estateDuesStatusPath('../evil', 'ok_ref'), /estate id/);
  assert.throws(() => estateDuesStatusPath(ESTATE, 'bad reference!'), /reference/);
  assert.throws(() => estateDuesResolverRoute('nope', 'duespay-1'), /estate id/);
});

test('the resolver route is the screen this feature mounts', () => {
  const ref = 'duespay-1';
  assert.equal(estateDuesResolverRoute(ESTATE, ref), `/dues/paystack/${ESTATE}/${ref}`);
});

test('an invoice without a usable estateId is not card-payable', () => {
  assert.equal(duesCardDirectAvailable({ id: INVOICE, estateId: ESTATE }), true);
  assert.equal(duesCardDirectAvailable({ id: INVOICE, estateId: null }), false);
  assert.equal(duesCardDirectAvailable({ id: INVOICE, estateId: '' }), false);
  assert.equal(duesCardDirectAvailable({ id: INVOICE, estateId: 'est_amber_court' }), false);
  assert.equal(duesCardDirectAvailable({ id: '', estateId: ESTATE }), false);
});

test('the keys the app actually mints satisfy the server regex', () => {
  const key = generateIdempotencyKey();
  assert.match(key, DUES_KEY_RE);
  // Reference = Go's ReferencePrefix + key; both proxies bound it at 120 chars and
  // the status proxy only admits [A-Za-z0-9_-].
  const ref = `duespay-${key}`;
  assert.ok(ref.length <= 120, `reference too long for REFERENCE_RE: ${ref.length}`);
  assert.match(ref, DUES_REFERENCE_RE);
});

test('normalizeDuesStatus maps paymentId but never invents a confirmed state', () => {
  assert.deepEqual(
    normalizeDuesStatus({ reference: 'duespay-1', status: 'pending' }),
    { reference: 'duespay-1', status: 'pending', amountKobo: undefined, paymentId: undefined },
  );
  const paid = normalizeDuesStatus({ reference: 'duespay-1', status: 'confirmed', amountKobo: 750_000, paymentId: 'pay-9' });
  assert.equal(paid.status, 'confirmed');
  assert.equal(paid.paymentId, 'pay-9');
  assert.equal(paid.amountKobo, 750_000);
});

test('the UUID guard the client uses is the one the BFF route applies', () => {
  assert.equal(ESTATE_UUID_RE.test(ESTATE), true);
  assert.equal(ESTATE_UUID_RE.test('est_amber_court'), false);
});

// Wiring guards. The whole point of this rail is that the dues "Pay with Card /
// Transfer" button charges THE INVOICE through Paystack and never moves the money
// through the wallet. `usePurchasePayment` only takes the direct path when the
// caller supplies `onCard`; without it, the same button silently falls back to
// startCardTopup → webhook credit → wallet debit — the exact defect this file
// exists to prevent, and one no amount of pure-helper testing can see. So the
// screen itself is asserted structurally, the way scripts/smoke-payment-routes.mjs
// asserts route wiring. (Not added to that script: no CI lane runs it — the two
// comments in .github/workflows/ci.yml about `test:modules` / `test:voting` being
// "referenced by nothing" are why this guard lives in a lane that DOES run.)
const pkgRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const readSource = (rel: string) => readFileSync(join(pkgRoot, rel), 'utf8');

test('the dues screen wires the card rail to the direct charge, not the top-up', () => {
  const screen = readSource('app/dues/index.tsx');
  assert.ok(screen.includes('onCard:'), 'app/dues/index.tsx must supply onCard, or the card button becomes a wallet top-up');
  assert.ok(screen.includes('initiateDuesPaystack'), 'the card rail must call the estate Paystack initiate route');
  assert.ok(screen.includes('estateDuesResolverRoute'), 'a resolved card payment must land on the resolver screen');
  assert.ok(!screen.includes('startCardTopup'), 'the dues screen must never import the wallet top-up rail');
  assert.ok(screen.includes("domain: 'estate_dues'"), 'the intent must be filed as estate_dues, not an anonymous top-up');
});

test('the resolver route is registered and reuses the shared status screen', () => {
  const layout = readSource('app/dues/_layout.tsx');
  assert.ok(
    layout.includes('paystack/[estateId]/[reference]'),
    'app/dues/_layout.tsx must register the resolver, or router.replace lands on a 404',
  );
  const resolver = readSource('app/dues/paystack/[estateId]/[reference].tsx');
  assert.ok(resolver.includes('CardDirectStatusScreen'), 'the resolver must reuse the shared card-direct status screen');
  assert.ok(resolver.includes('getDuesPaystackStatus'), 'the resolver must poll the estate status endpoint');
});
