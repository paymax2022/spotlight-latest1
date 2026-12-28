// /call/[module]/[id] is one screen for six modules, so the route params have to be
// turned into a validated target before anything is posted. Two rules matter: an
// unknown module never reaches the network, and a mode the backend would refuse
// (anything but voice/video) silently becomes voice instead of producing a 400.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { callHref } from '../navigate.ts';
import { parseCallRoute } from '../route.ts';

test('a known module and id become a target', () => {
  assert.deepEqual(parseCallRoute({ module: 'food', id: 'order-9' }, {}), {
    kind: 'food',
    id: 'order-9',
    mode: 'voice',
  });
  assert.deepEqual(parseCallRoute({ module: 'connect', id: 'conv-9' }, { mode: 'video' }), {
    kind: 'connect',
    id: 'conv-9',
    mode: 'video',
  });
});

test('the driver rides the ride label', () => {
  assert.equal(parseCallRoute({ module: 'ride-driver', id: 't' }, {})?.kind, 'ride-driver');
});

test('an absent or unsupported mode is a voice call', () => {
  assert.equal(parseCallRoute({ module: 'lab', id: 'o' }, { mode: '' })?.mode, 'voice');
  assert.equal(parseCallRoute({ module: 'lab', id: 'o' }, { mode: 'hologram' })?.mode, 'voice');
  assert.equal(parseCallRoute({ module: 'lab', id: 'o' }, undefined)?.mode, 'voice');
});

test('an unknown module or a missing id is not a call', () => {
  assert.equal(parseCallRoute({ module: 'telemedicine', id: 'x' }, {}), null);
  assert.equal(parseCallRoute({ module: 'food', id: '' }, {}), null);
  assert.equal(parseCallRoute({ module: 'food' }, {}), null);
  assert.equal(parseCallRoute(undefined, undefined), null);
  assert.equal(parseCallRoute({ module: 'FOOD', id: 'x' }, {}), null);
});

test('surrounding spaces are not part of an id', () => {
  assert.equal(parseCallRoute({ module: 'ride', id: '  trip-1 ' }, {})?.id, 'trip-1');
});

test('a screen asks for a call with one href, video only when it says so', () => {
  assert.equal(callHref('ride', 'trip-1'), '/call/ride/trip-1?mode=voice');
  assert.equal(callHref('connect', 'conv-1', 'video'), '/call/connect/conv-1?mode=video');
});

test('a peer name is carried for the screen title, and cannot break the query', () => {
  assert.equal(callHref('food', 'o-1', 'voice', 'Ada & Co'), '/call/food/o-1?mode=voice&peer=Ada%20%26%20Co');
  assert.equal(callHref('food', 'o-1', 'video', 'Chidi'), '/call/food/o-1?mode=video&peer=Chidi');
});

test('an id is escaped in the href too', () => {
  assert.equal(callHref('lab', 'a/b'), '/call/lab/a%2Fb?mode=voice');
});
