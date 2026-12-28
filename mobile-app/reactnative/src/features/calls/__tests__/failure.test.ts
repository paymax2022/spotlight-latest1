// A call endpoint can refuse for six different reasons, and an app that shows
// "Something went wrong" for all six sends the user nowhere. Each status the
// backend can answer with has its own sentence here, phrased around the object the
// user is holding (trip, order, match) rather than the code that produced it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { callErrorMessage, describeCallFailure } from '../failure.ts';

test('503 says the feature is not on this build, not that the user did something wrong', () => {
  assert.match(describeCallFailure(503, 'this trip'), /not available on this build/i);
});

test('409 says the window closed — the same answer for a finished order and a moderated chat', () => {
  assert.match(describeCallFailure(409, 'this order'), /closed/i);
});

test('403 says who is allowed, without naming the other person', () => {
  assert.match(describeCallFailure(403, 'this trip'), /Only the people in this trip/i);
});

test('404 admits the thing is missing', () => {
  assert.match(describeCallFailure(404, 'this order'), /could not find this order/i);
});

test('400 is a mode the product does not support', () => {
  assert.match(describeCallFailure(400, 'this trip'), /not supported/i);
});

test('no status at all is a network failure, and says so', () => {
  assert.match(describeCallFailure(undefined, 'this trip'), /connection/i);
});

test('anything else keeps the server wording when it has any', () => {
  assert.equal(describeCallFailure(500, 'this trip', 'LiveKit is busy'), 'LiveKit is busy');
  assert.match(describeCallFailure(502, 'this trip'), /could not start/i);
});

test('an axios-shaped error is read for its status, and a non-error never crashes', () => {
  assert.match(callErrorMessage({ response: { status: 503 } }, 'this order'), /not available on this build/i);
  assert.match(callErrorMessage({ response: { status: 403, data: { error: 'no' } } }, 'this order'), /Only the people/i);
  assert.match(callErrorMessage(new Error('Network Error'), 'this order'), /connection/i);
  assert.match(callErrorMessage('boom', 'this order'), /connection/i);
});
