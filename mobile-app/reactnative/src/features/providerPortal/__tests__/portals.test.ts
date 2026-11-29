import test from 'node:test';
import assert from 'node:assert/strict';

import { PORTAL_ROUTES, portalRoute } from '../portals.ts';

test('every provider type has a management home', () => {
  for (const [type, route] of Object.entries(PORTAL_ROUTES)) {
    assert.ok(route.home.length > 0, `${type} has no home route`);
  }
});

test('an approved provider opens its console', () => {
  assert.equal(portalRoute('doctor', true), '/(doctor)/(tabs)');
});

test('an unapproved provider is sent to its application flow', () => {
  assert.equal(portalRoute('doctor', false), '/(doctor)/onboarding');
});

test('a provider with no self-serve application opens its console anyway', () => {
  // estate_manager is granted with the estate itself, so there is nothing to apply for.
  assert.equal(portalRoute('estate_manager', false), '/estate-admin');
});

test('a restaurant prospect is sent to the create-store funnel', () => {
  // The `restaurant` capability is derived from restaurants.owner_id, so it only
  // exists after the store is created on /food/restaurant/manage. /food/restaurant/kyb
  // needs an outlet id and cannot be the first step.
  assert.equal(portalRoute('restaurant', false), '/food/restaurant/manage');
  assert.equal(portalRoute('restaurant', true), '/food/restaurant');
});
