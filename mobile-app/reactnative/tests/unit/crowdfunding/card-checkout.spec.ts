// Pure-logic unit test for the crowdfunding card-direct helpers (issue #5) — run with:
//   npm run test:crowdfunding
//
// What this rail must never become: the "Pay with Card" button on a campaign
// contribution charging a wallet top-up and then spending that credit (the defect
// ADR-042/043 exists to stop, and the reason estate dues got its own rail). These
// guards keep the client honest about the three things it is allowed to say:
// which campaign, how much the donor chose to give, and optionally an email.
// Everything else — the 90/10 split, the fee, the escrow leg — belongs to the
// server (backend/internal/crowdfunding/paystackcheckout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildContributionCardBody,
  CF_KEY_RE,
  CF_MIN_AMOUNT_KOBO,
  CF_REFERENCE_PREFIX,
  CF_REFERENCE_RE,
  CF_UUID_RE,
  contributionCardDirectAvailable,
  contributionInitiatePath,
  contributionResolverRoute,
  contributionStatusPath,
  normalizeContributionStatus,
} from '@/features/crowdfunding/api/cardCheckout';
// The app's real key mints, so the server-contract assertions below test the values
// that are actually sent rather than a hand-written stand-in.
import { generateIdempotencyKey, newContributionIdempotencyKey } from '@/utils/idempotency';

const CAMPAIGN = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

test('the card body carries the donation the donor chose, and NOTHING else about money', () => {
  const body = buildContributionCardBody({ amountKobo: 500_000 });
  assert.deepEqual(body, { amount_kobo: 500_000 });
  for (const k of Object.keys(body)) {
    // `amount_kobo` is the ONLY money field the client may speak. The fee is taken
    // OUT of it server-side (90/10); a client-side fee/total would be a second,
    // competing quote of the same money.
    assert.ok(
      k === 'amount_kobo' || k === 'email' || k === 'callback_url',
      `unexpected field "${k}" in the initiate body`,
    );
  }
  assert.equal('platform_fee_kobo' in body, false);
  assert.equal('net_to_campaign_kobo' in body, false);
  assert.equal('total_kobo' in body, false);
  assert.equal('payment_method' in body, false, 'this rail is the card rail by construction');
  assert.equal('idempotency_key' in body, false, 'the key rides in the Idempotency-Key header');
});

test('email and callback_url appear only when given, in snake_case', () => {
  const body = buildContributionCardBody({ amountKobo: 100, email: 'a@b.test', callbackUrl: 'https://cb' });
  assert.deepEqual(body, { amount_kobo: 100, email: 'a@b.test', callback_url: 'https://cb' });
});

test('an amount the server would refuse is refused here, before any charge is opened', () => {
  // Go: initiateRequest `binding:"required,min=100"` and crowdfunding.ContributionMinimumKobo.
  assert.equal(CF_MIN_AMOUNT_KOBO, 100);
  for (const bad of [0, 99, -100, NaN, 1.5, Infinity]) {
    assert.throws(
      () => buildContributionCardBody({ amountKobo: bad as number }),
      /amount/i,
      `${String(bad)} must not be sent to a payment gateway`,
    );
  }
  assert.doesNotThrow(() => buildContributionCardBody({ amountKobo: CF_MIN_AMOUNT_KOBO }));
});

test('initiate path is the campaign-scoped BFF route the proxy exports', () => {
  assert.equal(
    contributionInitiatePath(CAMPAIGN),
    `/api/v1/crowdfunding/campaigns/${CAMPAIGN}/contribute/paystack/initiate`,
  );
  assert.throws(() => contributionInitiatePath('cf1'), /campaign id/);
  assert.throws(() => contributionInitiatePath('../../etc/passwd'), /campaign id/);
});

test('status path mirrors Go\'s GET /contributions/paystack/:reference/status', () => {
  const ref = `${CF_REFERENCE_PREFIX}crowdfunding-contribute-1700000000000-abc123de`;
  assert.equal(contributionStatusPath(ref), `/api/v1/crowdfunding/contributions/paystack/${ref}/status`);
  assert.throws(() => contributionStatusPath('bad reference!'), /reference/);
  assert.throws(() => contributionStatusPath('a'.repeat(121)), /reference/);
});

test('the reference prefix is the webhook routing key, so it must match the server', () => {
  // backend/internal/crowdfunding/paystackcheckout/model.go: ReferencePrefix.
  // webhooks.PaystackHandler walks registered prefixes and the FIRST match owns the
  // money; a drifted client-side prefix cannot misroute anything (the server derives
  // the reference itself) but a drifted ASSERTION hides the contract, so it is pinned.
  assert.equal(CF_REFERENCE_PREFIX, 'cfcontrib-');
});

test('the keys and references the app actually mints satisfy both server regexes', () => {
  const key = newContributionIdempotencyKey();
  assert.match(key, CF_KEY_RE);
  const ref = CF_REFERENCE_PREFIX + key;
  assert.ok(ref.length <= 120, `reference too long for the status proxy: ${ref.length}`);
  assert.match(ref, CF_REFERENCE_RE);
});

// Paystack's own rule for a transaction reference: "Only -, ., = and alphanumeric
// characters are allowed" (https://paystack.com/docs/api/errors/transaction).
// Written here as an INDEPENDENT literal, not derived from CF_KEY_RE, so the two
// can disagree and the test says which one is wrong — the same reason
// backend/internal/restaurant/paystackcheckout/reference_test.go:14 repeats it.
const paystackSafeRef = /^[A-Za-z0-9.=-]+$/;

test('the card rail mints a key Paystack accepts as a transaction reference', () => {
  // The server derives reference = 'cfcontrib-' + key and hands it straight to
  // initialize_transaction, so a character outside the gateway allowlist is not a
  // cosmetic issue: Paystack refuses the whole charge with "Invalid character in
  // transaction reference" and the donor cannot pay by card at all.
  const key = newContributionIdempotencyKey();
  assert.match(key, paystackSafeRef, `card-rail key ${key} uses a character Paystack rejects`);
  assert.match(CF_REFERENCE_PREFIX + key, paystackSafeRef);
  assert.match(key, /^[a-z0-9-]+$/, 'a plain lowercase form keeps the reference URL-safe without encoding');
});

test('the generic underscore mint is NOT legal on the card rail', () => {
  // generateIdempotencyKey() predates the card rails and emits "idem_<ms>_<base36>".
  // It stays correct for wallet/ledger mutations (no gateway reference is derived
  // from it), but this file's regexes guard the CARD rail, so they must refuse it —
  // otherwise summary.tsx could be "simplified" back to the generic helper and the
  // checkout would fail at Paystack instead of here.
  const generic = generateIdempotencyKey();
  assert.match(generic, /^idem_\d+_[a-z0-9]+$/, 'the generic mint is the underscore form');
  assert.doesNotMatch(generic, paystackSafeRef, 'the gateway would refuse this reference');
  assert.doesNotMatch(generic, CF_KEY_RE, 'CF_KEY_RE must not admit it');
  assert.doesNotMatch(CF_REFERENCE_PREFIX + generic, CF_REFERENCE_RE, 'the status proxy must not admit it');
});

test('the card branch mints the gateway-safe key, not the generic underscore one', () => {
  // Scoped to the card branch on purpose: generateIdempotencyKey() legitimately
  // still appears once in this screen (the WALLET rail below it), so a whole-file
  // `includes` check would prove nothing either way.
  const screen = readSource('../../../app/crowdfunding/contribute/[id]/summary.tsx');
  const walletAt = screen.indexOf('checkout.start({');
  const card = screen.slice(screen.indexOf('paystackCheckout.start({'), walletAt);
  assert.ok(card.length > 40, 'the card branch must exist for this to test anything');
  assert.ok(
    card.includes('idempotencyKey: newContributionIdempotencyKey()'),
    'the card rail must mint the hyphen key — the generic one is refused by Paystack',
  );
  assert.ok(!card.includes('generateIdempotencyKey()'), 'the underscore mint must not reach a card charge');
  assert.ok(
    screen.slice(walletAt).includes('idempotencyKey: generateIdempotencyKey()'),
    'the wallet rail keeps its own key helper — no gateway reference comes from it',
  );
});

test('the resolver route carries the campaign so confirmation can land on the receipt', () => {
  const ref = 'cfcontrib-1';
  assert.equal(contributionResolverRoute(ref, CAMPAIGN), `/crowdfunding/paystack/${ref}?campaignId=${CAMPAIGN}`);
  assert.equal(contributionResolverRoute(ref), `/crowdfunding/paystack/${ref}`);
  assert.throws(() => contributionResolverRoute('../evil'), /reference/);
});

test('a campaign id that is not a UUID is not card-payable', () => {
  // Fixture campaigns are 'cf1'-style ids; the BFF answers 400 for them. Say so
  // instead of opening a checkout that cannot exist.
  assert.equal(contributionCardDirectAvailable(CAMPAIGN), true);
  assert.equal(contributionCardDirectAvailable('cf1'), false);
  assert.equal(contributionCardDirectAvailable(''), false);
  assert.equal(contributionCardDirectAvailable(undefined), false);
  assert.equal(CF_UUID_RE.test(CAMPAIGN), true);
});

test('normalizeContributionStatus maps contributionId but never invents a confirmed state', () => {
  assert.deepEqual(
    normalizeContributionStatus({ reference: 'cfcontrib-1', status: 'pending' }),
    { reference: 'cfcontrib-1', status: 'pending', amountKobo: undefined, contributionId: undefined },
  );
  const paid = normalizeContributionStatus({ reference: 'cfcontrib-1', status: 'confirmed', contributionId: 'c-9', amountKobo: 500_000 });
  assert.equal(paid.status, 'confirmed');
  assert.equal(paid.contributionId, 'c-9');
  assert.equal(paid.amountKobo, 500_000);
});

// ---------------------------------------------------------------------------
// Wiring guards. Helper tests cannot see the two ways this rail breaks silently:
// the screen routing the card tap through usePurchasePayment (top-up-then-spend),
// and the API functions answering a checkout URL invented from fixtures. Both are
// asserted structurally, the way src/features/dues/__tests__/cardDirect.test.ts
// asserts the estate dues rail.
// ---------------------------------------------------------------------------

// Path math, not URL objects: this app's tsconfig loads both the DOM lib and
// @types/node, so `new URL(...)` is the DOM interface and hands node's
// fileURLToPath/existsSync an argument they will not accept (TS2345 on the whole-app
// tsc lane). tests/unit/lib/bannerLayout.spec.ts:21 and stays/goLiveChecklist.spec.ts:13
// already read sibling files the string way; this is the same convention.
const HERE = dirname(fileURLToPath(import.meta.url));
const readSource = (rel: string) => readFileSync(resolve(HERE, rel), 'utf8');

test('the summary screen routes the card rails through the server-initiated checkout', () => {
  const screen = readSource('../../../app/crowdfunding/contribute/[id]/summary.tsx');
  assert.ok(screen.includes('useGatewayCheckout'), 'without it the card tap becomes a wallet top-up');
  // Call sites, not names: an unused import satisfies `includes` while the button
  // still does the wrong thing.
  assert.ok(screen.includes('paystackCheckout.start({'), 'the card branch must START the server-initiated checkout');
  assert.ok(screen.includes('initiateContributionPaystack({'), 'the card rail must call the campaign Paystack initiate route');
  assert.ok(screen.includes('router.replace(contributionResolverRoute('), 'a resolved card payment must land on the resolver screen');
  assert.ok(/if \(method !== 'WALLET'\)/.test(screen), 'the non-wallet methods must be the ones taking the direct rail');
  assert.ok(!screen.includes('startCardTopup'), 'the contribution screen must never import the wallet top-up rail');
  assert.ok(screen.includes("domain: 'crowdfunding'"), 'the intent must be filed as crowdfunding, not an anonymous top-up');
  // The wallet rail must survive this change: WALLET is still a real option and
  // still posts to campaigns/:id/contribute.
  assert.ok(screen.includes('initiate.mutateAsync'), 'the wallet contribution path must stay on the escrow endpoint');
});

test('the API layer refuses to fabricate a card checkout in fixture mode', () => {
  const api = readSource('../../../src/features/crowdfunding/api/crowdfunding.api.ts');
  const at = (name: string) => {
    const i = api.indexOf(`export async function ${name}`);
    assert.ok(i >= 0, `${name} must exist for the screen to call`);
    return api.slice(i, api.indexOf('export async function', i + 1) === -1 ? undefined : api.indexOf('export async function', i + 1));
  };
  const initiateFn = at('initiateContributionPaystack');
  const statusFn = at('getContributionPaystackStatus');
  // Each money-facing call refuses fixture mode on its OWN line. Asserted per
  // function because a shared `notInFixtureMode` string anywhere in the section
  // would satisfy a whole-file `includes` while one of the two happily mocked.
  assert.ok(initiateFn.includes('throw notInFixtureMode('), 'fixture mode must not return a checkout URL');
  assert.ok(statusFn.includes('throw notInFixtureMode('), 'fixture mode must not report a payment status it did not read');
  // And each speaks the helper-built path with the idempotency header attached:
  // the header is what the server derives the reference from.
  assert.ok(initiateFn.includes('contributionInitiatePath('), 'the initiate call must use the contract path helper');
  assert.ok(statusFn.includes('contributionStatusPath('), 'the status call must use the contract path helper');
  assert.ok(initiateFn.includes('idem(req.idempotencyKey)'), 'the key must ride in the Idempotency-Key header the server reads');
});

test('the resolver screen is registered and reuses the shared status screen', () => {
  const layout = readSource('../../../app/crowdfunding/_layout.tsx');
  assert.ok(
    /Stack\.Screen name="paystack\/\[reference\]"/.test(layout),
    'app/crowdfunding/_layout.tsx must REGISTER the resolver route, or router.replace lands on a 404',
  );
  const file = '../../../app/crowdfunding/paystack/[reference].tsx';
  assert.ok(existsSync(resolve(HERE, file)), `${file} must exist`);
  const resolver = readSource(file);
  assert.ok(resolver.includes('CardDirectStatusScreen'), 'the resolver must reuse the shared card-direct status screen');
  assert.ok(/fetchStatus=\{[^}]*getContributionPaystackStatus\(/.test(resolver), 'the resolver must POLL the contribution status endpoint, not a stub');
  // Auto-return to the contribution status/receipt screen (issue #5 step 4).
  assert.ok(/contribute\/\$\{[A-Za-z]+\}\/success/.test(resolver), 'a confirmed card donation must reach the success/receipt screen');
});

test('the live flag is documented where a developer reads it', () => {
  // USE_MOCK defaults to true in crowdfunding.api.ts, so an undocumented flag means
  // the card rail looks broken (it refuses fixture mode) on a fresh checkout.
  const example = readSource('../../../.env.example');
  assert.match(example, /^EXPO_PUBLIC_CF_USE_MOCK=false$/m);
});
