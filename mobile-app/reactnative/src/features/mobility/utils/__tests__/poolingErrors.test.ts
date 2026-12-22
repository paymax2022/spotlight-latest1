// Behaviour: a lost concurrency race refetches, it never retries blind, and every
// refusal is explained without inventing a reason. Run with npm run test:mobility
//
// The pool row is mutated by three parties at once (host, commuters, driver).
// `expected_version` loses sometimes; POOL_FULL happens on the last seat. Both
// mean "your copy is stale" — replaying the same body would double-charge or
// seat a rider twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpError } from './poolingGolden.ts';
import {
  toPoolError,
  isPoolStaleError,
  isPoolFullError,
  isPoolRefetchError,
  poolErrorMessage,
} from '../poolingWire.ts';

test('POOL_STALE_VERSION is recognised and carries the server’s current version', () => {
  const e = httpError(409, 'POOL_STALE_VERSION', 'version conflict', 7);
  assert.equal(isPoolStaleError(e), true);
  assert.equal(isPoolRefetchError(e), true, 'the caller must refetch');
  assert.equal(toPoolError(e).currentVersion, 7, 'so the next mutation sends 7, not 6');
});

test('POOL_FULL is recognised, POOL_STALE is not "full", and both refetch', () => {
  const full = httpError(409, 'POOL_FULL', 'no seats', 9);
  assert.equal(isPoolFullError(full), true);
  assert.equal(isPoolStaleError(full), false, 'the copy is stale, but the message differs');
  assert.equal(isPoolRefetchError(full), true);
});

test('POOL_STATE_CONFLICT also means "re-read the pool"', () => {
  const e = httpError(409, 'POOL_STATE_CONFLICT', 'already started');
  assert.equal(isPoolRefetchError(e), true);
  assert.equal(isPoolStaleError(e), false);
});

test('a refusal that is NOT a race is left alone — no pointless refetch storm', () => {
  for (const code of ['POOL_NOT_FOUND', 'POOL_NOT_AUTHORIZED', 'POOL_EXPIRED', 'POOL_ROUTE_INFEASIBLE']) {
    const e = httpError(403, code, 'no');
    assert.equal(isPoolRefetchError(e), false, `${code} must not trigger a refresh loop`);
  }
});

test('the copy for every refusal the contract can return is specific', () => {
  const expected: Record<string, string> = {
    POOL_FULL: 'filled up',
    POOL_STALE_VERSION: 'changed while you were deciding',
    POOL_STATE_CONFLICT: 'already moved on',
    POOL_EXPIRED: 'join window',
    POOL_ROUTE_INFEASIBLE: 'detour',
    POOL_PAYMENT_METHOD_UNSUPPORTED: 'paid for with that method',
    POOL_ELIGIBILITY_UNKNOWN: 'could not read your balance',
    POOL_CONSENT_REQUIRED: 'fresh consent',
    POOL_COMMISSION_UNFUNDED: 'top up',
    POOL_NOT_AUTHORIZED: 'not a passenger',
    POOL_NOT_FOUND: 'no longer available',
    POOL_INVITE_INVALID: 'expired, revoked',
  };
  for (const [code, needle] of Object.entries(expected)) {
    const msg = poolErrorMessage(httpError(409, code, 'raw server text'));
    assert.ok(msg.toLowerCase().includes(needle.toLowerCase()), `${code}: "${msg}" should say "${needle}"`);
    assert.notEqual(msg, 'raw server text', `${code}: the wire string is not shown to a rider`);
  }
});

test('a known shortfall and a failed balance read are told apart', () => {
  // Contract :361-363: POOL_ELIGIBILITY_UNKNOWN "means the driver's balance could
  // not be READ — it never means 'too small'". Collapsing the two sends a driver to
  // the wallet screen for a backend read failure.
  const unfunded = poolErrorMessage(httpError(402, 'POOL_COMMISSION_UNFUNDED', 'INSUFFICIENT_COMMISSION'));
  const unknown = poolErrorMessage(httpError(422, 'POOL_ELIGIBILITY_UNKNOWN', 'balance read failed'));
  assert.notEqual(unfunded, unknown);
  assert.match(unfunded, /top up/i);
  assert.ok(!/not be read/i.test(unfunded), 'the shortfall copy does not describe a read failure');
  assert.match(unknown, /could not be read|could not read/i);
  assert.ok(!/top up/i.test(unknown), 'a failed read must not be sold as a shortfall');
});

test('nothing is ever rendered as a bare "Error" or as an empty string', () => {
  // The last two are codes the client does not name: one is a future POOL_* addition,
  // one matches no prefix at all. Both must still say something.
  const codes = [
    'POOL_FULL',
    'POOL_STALE_VERSION',
    'PIN_MISMATCH',
    'POOL_REASSIGNED_AWAY',
    'HANDOVER_REQUIRED',
    undefined,
  ];
  for (const code of codes) {
    const msg = poolErrorMessage(httpError(409, String(code), 'x'.repeat(0) || ''));
    assert.ok(msg.trim().length > 3, `${code}: got "${msg}"`);
    assert.notEqual(msg, 'Error');
  }
  // A blank `error` string from the wire is the case that used to render nothing.
  assert.equal(
    poolErrorMessage(httpError(500, undefined as unknown as string, '   ')),
    'Something went wrong with this shared ride.',
  );
  // A malformed PIN is a client-side shape check, and the server's answer for a wrong
  // one is PIN_MISMATCH (pooling.mock.ts:409 refuses a non-4-digit PIN that way) — the
  // copy must still tell the driver what to ask for. 'INVALID_PIN' used to have its own
  // case here; no Go handler emits it, so it is gone (see poolingWireCodes.test.ts).
  assert.match(poolErrorMessage(httpError(422, 'PIN_MISMATCH', '')), /handover PIN/i);
});

test('the handover PIN refusals distinguish mismatch, cooldown and lock', () => {
  // 422 mismatch, 429 cooldown, 423 locked (the live solo PIN shape).
  assert.ok(poolErrorMessage(httpError(422, 'PIN_MISMATCH', 'bad pin')).toLowerCase().includes('wrong pin'));
  const cooldown = poolErrorMessage(httpError(429, 'PIN_LOCKED', 'slow down'));
  const locked = poolErrorMessage(httpError(423, 'PIN_LOCKED', 'locked'));
  assert.notEqual(cooldown, locked, 'a driver must know whether waiting helps');
  assert.ok(cooldown.toLowerCase().includes('cooldown'), cooldown);
  assert.ok(locked.toLowerCase().includes('support'), locked);
});

test('an error copy never echoes a PIN or a raw server token back to the screen', () => {
  const msg = poolErrorMessage(httpError(422, 'PIN_MISMATCH', 'pin 1234 rejected for rider 08012345678'));
  assert.ok(!msg.includes('1234'), 'no PIN in the message');
  assert.ok(!msg.includes('08012345678'), 'no phone in the message');
});

test('a network-shaped failure degrades to its own message, not a crash', () => {
  for (const value of [undefined, null, 'a string', {}, new Error('Network Error'), { response: {} }]) {
    const e = toPoolError(value);
    assert.ok(e instanceof Error);
    assert.ok(poolErrorMessage(value).length > 3);
  }
});
