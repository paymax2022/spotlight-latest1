// Behaviour: refusing an admission decision is explained to the person who tapped, about the
// person the decision concerns. Run with npm run test:mobility
//
// `poolErrorMessage` is written for the join path, where the caller IS the commuter whose
// ceiling and balance are in question. On the decide path the caller is answering for somebody
// else, and three refusals name money that is not theirs:
//
//   POOL_CONSENT_REQUIRED — the exceeded ceiling is the joiner's, written at join from the
//   preview they were shown (`pooling_service.go:3193-3197`).
//   POOL_COMMISSION_UNFUNDED / POOL_ELIGIBILITY_UNKNOWN — the hold moves against the driver's
//   wallet (`pooling_service.go:2744-2748`), so an organiser who approves a seat is being told
//   to top up a balance they neither own nor can see.
//   POOL_NOT_AUTHORIZED — "you are not a passenger" is wrong for the organiser, who is.
//
// This one is a pure function, so it is tested as behaviour rather than as a source guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpError } from './poolingGolden.ts';
import { poolErrorMessage, poolDecideErrorMessage } from '../poolingWire.ts';

const shared = ['POOL_FULL', 'POOL_STALE_VERSION', 'POOL_STATE_CONFLICT', 'POOL_EXPIRED',
  'POOL_ROUTE_INFEASIBLE', 'POOL_PAYMENT_METHOD_UNSUPPORTED', 'POOL_INVITE_INVALID',
  'PIN_MISMATCH', 'PIN_LOCKED'];

test('the three money-shaped refusals change voice on the decide path', () => {
  const consent = httpError(422, 'POOL_CONSENT_REQUIRED', 'above the authorised ceiling');
  assert.notEqual(poolDecideErrorMessage(consent), poolErrorMessage(consent));
  assert.match(poolDecideErrorMessage(consent), /Their new share/, 'it is the joiner’s share');
  assert.doesNotMatch(poolDecideErrorMessage(consent), /you agreed/, 'not the approver’s');

  const unfunded = httpError(402, 'POOL_COMMISSION_UNFUNDED', 'wallet short');
  assert.notEqual(poolDecideErrorMessage(unfunded), poolErrorMessage(unfunded));
  assert.match(poolDecideErrorMessage(unfunded), /Nothing was reserved/);
  assert.doesNotMatch(poolDecideErrorMessage(unfunded), /top up/i, 'the caller has no balance to top up');

  const unknown = httpError(503, 'POOL_ELIGIBILITY_UNKNOWN', 'balance unreadable');
  assert.notEqual(poolDecideErrorMessage(unknown), poolErrorMessage(unknown));
  assert.doesNotMatch(poolDecideErrorMessage(unknown), /your balance/i);

  const notYou = httpError(403, 'POOL_NOT_AUTHORIZED', 'not the organiser or driver');
  assert.notEqual(poolDecideErrorMessage(notYou), poolErrorMessage(notYou));
  assert.match(poolDecideErrorMessage(notYou), /answer requests/i);
});

test('decide copy never narrates the driver’s finances to a rider', () => {
  for (const code of ['POOL_COMMISSION_UNFUNDED', 'POOL_ELIGIBILITY_UNKNOWN', 'POOL_CONSENT_REQUIRED']) {
    const said = poolDecideErrorMessage(httpError(409, code, 'x'));
    assert.doesNotMatch(said, /driver/i, `${code}: whose wallet is not the point here`);
    assert.doesNotMatch(said, /POOL_/, `${code}: the raw enum stays off the screen`);
  }
});

test('every other refusal keeps the shared wording', () => {
  for (const code of shared) {
    const e = httpError(409, code, 'server said so');
    assert.equal(poolDecideErrorMessage(e), poolErrorMessage(e), `${code} has no decide-specific voice`);
  }
});

test('an unmapped code still shows the server message, invented by nobody', () => {
  assert.equal(poolDecideErrorMessage(httpError(500, 'POOLbrand_new', 'upstream said no')), 'upstream said no');
  assert.equal(poolDecideErrorMessage(new Error('plain failure')), 'plain failure');
});
