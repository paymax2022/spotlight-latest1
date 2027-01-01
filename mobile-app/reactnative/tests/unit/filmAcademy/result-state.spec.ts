import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESULT_STATES, RESULT_POLL_INTERVAL_MS, RESULT_MAX_VERIFY_TICKS,
  parseResultParams, isPollable, isStaffReviewFailure,
} from '@/features/filmAcademy/resultState';

test('parseResultParams passes through all seven brief states with a real id', () => {
  for (const state of RESULT_STATES) {
    assert.deepEqual(parseResultParams({ enrolmentId: 'e1', state }), { enrolmentId: 'e1', state, reference: '' });
  }
});

test('the three code-driven arrivals keep their state with an empty id (display-only, ruling 1)', () => {
  for (const state of ['already_enrolled', 'window_closed', 'no_offer'] as const) {
    const p = parseResultParams({ enrolmentId: '', state });
    assert.equal(p.state, state);
    assert.equal(isPollable(p.state, p.enrolmentId), false, state);
  }
});

test('pending without an enrolmentId degrades to unknown and is never pollable', () => {
  const p = parseResultParams({ enrolmentId: '', state: 'pending' });
  assert.equal(p.state, 'unknown');
  assert.equal(isPollable('pending', ''), false);
});

test('cold entry with no params is unknown; an id alone routes to a verifiable pending', () => {
  assert.deepEqual(parseResultParams({}), { enrolmentId: '', state: 'unknown', reference: '' });
  assert.deepEqual(parseResultParams({ enrolmentId: 'e1' }), { enrolmentId: 'e1', state: 'pending', reference: '' });
  assert.equal(isPollable('pending', 'e1'), true);
});

test('junk params normalise: arrays take the first string, the literal undefined id counts as absent', () => {
  assert.deepEqual(parseResultParams({ enrolmentId: ['e1', 'e2'], state: ['approved', 'declined'] }),
    { enrolmentId: 'e1', state: 'approved', reference: '' });
  assert.deepEqual(parseResultParams({ enrolmentId: { toString: 1 }, state: 42 }),
    { enrolmentId: '', state: 'unknown', reference: '' });
  assert.deepEqual(parseResultParams({ enrolmentId: 'undefined', state: 'pending' }),
    { enrolmentId: '', state: 'unknown', reference: '' });
  assert.deepEqual(parseResultParams({ enrolmentId: '   e1  ', state: ' review ' }),
    { enrolmentId: 'e1', state: 'review', reference: '' });
});

// ── C3 / IM-3: the result screen must be able to quote the Paystack reference ──
// Web prints it in all four post-payment states; mobile could not because
// `parseResultParams` only read `enrolmentId`/`state`. Money recorded + access
// denied (`declined` here never happens post-capture, but `review` and a capped
// `pending` both end with a human carrying the reference), so the param grammar
// gains an optional reference, normalised with the SAME care as the id: a
// stringified missing field is not a reference and must never print.

test('parseResultParams threads an optional reference, normalised empty-safe', () => {
  assert.deepEqual(parseResultParams({ enrolmentId: 'e1', state: 'declined', reference: 'acad-ref-7' }),
    { enrolmentId: 'e1', state: 'declined', reference: 'acad-ref-7' });
  // missing / literal-'undefined' / junk all degrade to '' — the screen keeps
  // its current text instead of printing `Reference undefined`.
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'pending' }).reference, '');
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'review', reference: 'undefined' }).reference, '');
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'review', reference: 'null' }).reference, '');
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'approved', reference: 42 }).reference, '');
  // first string of a repeated param, trimmed — same grammar as `state`
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'pending', reference: ['acadX', 'acadY'] }).reference, 'acadX');
  assert.equal(parseResultParams({ enrolmentId: 'e1', state: 'pending', reference: '  acad9  ' }).reference, 'acad9');
});

test('isPollable is false for every terminal and code state; the budget is 15s x 40 ticks', () => {
  for (const state of ['approved', 'declined', 'review', 'already_enrolled', 'window_closed', 'no_offer', 'unknown'] as const) {
    assert.equal(isPollable(state, 'e1'), false, state);
  }
  assert.equal(RESULT_POLL_INTERVAL_MS, 15_000);
  assert.equal(RESULT_MAX_VERIFY_TICKS, 40);
});

// ── isStaffReviewFailure: the 409 read that a double wrap used to flatten to 0 ──
// `verifyDirectEnrolment` throws asApiFail's OUTPUT (api.ts:196) — a plain Error with
// { name, status, code } TOP-LEVEL and no `response`. Passing that through asApiFail
// again reads error.response.status, gets undefined, and yields status 0: the staff
// refusal would never flip to `review` and the order would poll all 40 ticks into a
// dishonest "still confirming". These cases pin the read to the shape the api really
// throws, and keep it total so a junk throw cannot TypeError inside the catch.

test('isStaffReviewFailure is true for a top-level numeric 409, including the thrown ApiFail shape', () => {
  assert.equal(isStaffReviewFailure({ status: 409 }), true);
  assert.equal(isStaffReviewFailure({ name: 'ApiFail', status: 409, code: 'staff_review' }), true);
  // what api.ts:196 actually delivers: an Error instance with the fields attached
  const fail = Object.assign(new Error('This order cannot settle'), { name: 'ApiFail', status: 409, code: 'staff_review' });
  assert.equal(isStaffReviewFailure(fail), true, 'Error instance with status 409');
  assert.equal(isStaffReviewFailure({ status: 409, extra: 1 }), true, 'extra fields are ignored');
});

test('isStaffReviewFailure is false for non-objects, non-numeric statuses and nested response only', () => {
  const notReview: Array<[unknown, string]> = [
    [null, 'null throw'],
    [undefined, 'undefined throw'],
    ['boom', 'string throw'],
    [0, 'number throw'],
    [409, 'bare 409 number throw'],
    [{}, 'object without status'],
    [{ status: '409' }, 'string status'],
    [{ status: 0 }, 'network-status ApiFail'],
    [{ response: { status: 409 } }, 'nested response (the double-wrap shape)'],
    [new Error('socket hang up'), 'bare Error without a status'],
  ];
  for (const [value, label] of notReview) {
    assert.equal(isStaffReviewFailure(value), false, label);
  }
});
