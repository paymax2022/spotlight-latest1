import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESULT_STATES, RESULT_POLL_INTERVAL_MS, RESULT_MAX_VERIFY_TICKS,
  parseResultParams, isPollable,
} from '@/features/filmAcademy/resultState';

test('parseResultParams passes through all seven brief states with a real id', () => {
  for (const state of RESULT_STATES) {
    assert.deepEqual(parseResultParams({ enrolmentId: 'e1', state }), { enrolmentId: 'e1', state });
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
  assert.deepEqual(parseResultParams({}), { enrolmentId: '', state: 'unknown' });
  assert.deepEqual(parseResultParams({ enrolmentId: 'e1' }), { enrolmentId: 'e1', state: 'pending' });
  assert.equal(isPollable('pending', 'e1'), true);
});

test('junk params normalise: arrays take the first string, the literal undefined id counts as absent', () => {
  assert.deepEqual(parseResultParams({ enrolmentId: ['e1', 'e2'], state: ['approved', 'declined'] }),
    { enrolmentId: 'e1', state: 'approved' });
  assert.deepEqual(parseResultParams({ enrolmentId: { toString: 1 }, state: 42 }),
    { enrolmentId: '', state: 'unknown' });
  assert.deepEqual(parseResultParams({ enrolmentId: 'undefined', state: 'pending' }),
    { enrolmentId: '', state: 'unknown' });
  assert.deepEqual(parseResultParams({ enrolmentId: '   e1  ', state: ' review ' }),
    { enrolmentId: 'e1', state: 'review' });
});

test('isPollable is false for every terminal and code state; the budget is 15s x 40 ticks', () => {
  for (const state of ['approved', 'declined', 'review', 'already_enrolled', 'window_closed', 'no_offer', 'unknown'] as const) {
    assert.equal(isPollable(state, 'e1'), false, state);
  }
  assert.equal(RESULT_POLL_INTERVAL_MS, 15_000);
  assert.equal(RESULT_MAX_VERIFY_TICKS, 40);
});
