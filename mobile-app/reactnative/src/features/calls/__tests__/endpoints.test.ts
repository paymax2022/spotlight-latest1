// The call endpoints are the contract between six Go handlers and one screen.
// These assertions are the mobile half of that contract: the exact path each kind
// posts to, the complete set of kinds, and the id escaping that keeps a caller
// inside its own resource.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CALL_KINDS, callUrl, isCallKind, callLabel, callActionLabel } from '../endpoints.ts';

test('each call kind posts to the endpoint the backend mounts', () => {
  assert.equal(callUrl('ride', 'trip-1'), '/api/finance/mobility/trips/trip-1/call');
  assert.equal(callUrl('ride-driver', 'trip-1'), '/api/finance/driver/trips/trip-1/call');
  assert.equal(callUrl('food', 'order-1'), '/api/finance/restaurant/orders/order-1/call');
  assert.equal(callUrl('pharmacy', 'order-1'), '/api/finance/health/pharmacy/orders/order-1/call');
  assert.equal(callUrl('lab', 'order-1'), '/api/finance/health/lab/orders/order-1/call');
  assert.equal(callUrl('connect', 'conv-1'), '/api/v1/connect/conversations/conv-1/call');
});

test('the app knows exactly the kinds the backend serves', () => {
  assert.deepEqual([...CALL_KINDS].sort(), ['connect', 'food', 'lab', 'pharmacy', 'ride', 'ride-driver']);
});

test('the priced consult verticals are not call kinds', () => {
  // Telemedicine and vet sessions carry their own paid room through
  // /api/v1/consult/sessions/:id/join; a second door would bypass the billing
  // gate, so the rail must not offer them.
  assert.equal(isCallKind('telemedicine'), false);
  assert.equal(isCallKind('vet'), false);
  assert.equal(isCallKind(''), false);
  assert.equal(isCallKind(undefined), false);
});

test('an id cannot escape its own path segment', () => {
  assert.equal(callUrl('ride', '../x'), '/api/finance/mobility/trips/..%2Fx/call');
  assert.equal(callUrl('connect', 'a/b'), '/api/v1/connect/conversations/a%2Fb/call');
});

test('each kind has a subject for the error copy', () => {
  assert.equal(callLabel('ride'), 'this trip');
  assert.equal(callLabel('ride-driver'), 'this trip');
  assert.equal(callLabel('food'), 'this order');
  assert.equal(callLabel('pharmacy'), 'this order');
  assert.equal(callLabel('lab'), 'this order');
  assert.equal(callLabel('connect'), 'this match');
});

test('the button says who the user is calling, from whose side', () => {
  assert.equal(callActionLabel('ride'), 'Call driver');
  assert.equal(callActionLabel('ride-driver'), 'Call rider');
  assert.equal(callActionLabel('food'), 'Call about this order');
  assert.equal(callActionLabel('pharmacy'), 'Call about this order');
  assert.equal(callActionLabel('lab'), 'Call about this order');
  assert.equal(callActionLabel('connect'), 'Call');
});
