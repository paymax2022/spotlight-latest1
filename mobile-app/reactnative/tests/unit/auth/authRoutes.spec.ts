// Which screens a person with NO session is allowed to stand on.
//
// app/_layout.tsx's AuthGate bounces a signed-out user to sign-in from "everywhere
// except (auth)" — which is right for /properties and wrong for the three screens whose
// entire job is to get you TO sign-in. Before /welcome existed, the splash and the
// onboarding carousel were only spared because they were special-cased inline; the same
// trap would have silently bounced every visitor off the new welcome screen, and off the
// Terms modal that the sign-up form links to.
//
// The classification is a pure function of (segments, pathname) so it can be tested
// without mounting a navigator, and so both the cold-boot case (router not resolved yet,
// segments empty, address bar already correct) and the settled case agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLandingRoute, isLegalRoute, isPreAuthRoute } from '@/lib/authRoutes';

test('the welcome, onboarding and splash screens are landing routes', () => {
  assert.equal(isLandingRoute(['welcome']), true);
  assert.equal(isLandingRoute(['onboarding']), true);
  assert.equal(isLandingRoute([]), true, 'an unresolved cold boot starts at the splash');
});

test('a legal document is reachable with no session', () => {
  // The Terms modal is opened FROM the sign-up form, by someone who has no account yet.
  assert.equal(isLegalRoute(['legal', 'terms']), true);
  assert.equal(isLegalRoute([] as string[], '/legal/terms'), true);
});

test('a landing route is not a legal route and vice versa', () => {
  // They differ in one important way: a signed-in user on a landing route is pushed to
  // the home grid, while a signed-in user reading the Terms from Settings stays put.
  assert.equal(isLegalRoute(['welcome']), false);
  assert.equal(isLandingRoute(['legal', 'terms']), false);
});

test('a module route is neither, so the auth gate still guards it', () => {
  assert.equal(isPreAuthRoute(['properties']), false);
  assert.equal(isPreAuthRoute(['wallet', 'transactions']), false);
  assert.equal(isPreAuthRoute(['(auth)', 'login']), false, 'the auth stack has its own handling');
});

test('the gate exemption covers BOTH sets, not just the landing flow', () => {
  // app/_layout.tsx asks isPreAuthRoute the single question "may a signed-out visitor
  // stand here?", so a union that quietly drops a member bounces that screen even though
  // every per-set test above still passes. Each side is asserted HERE as well.
  assert.equal(isPreAuthRoute(['welcome']), true);
  assert.equal(isPreAuthRoute(['legal', 'terms']), true, 'the Terms modal left the exemption');
  assert.equal(isPreAuthRoute([] as string[], '/legal/privacy'), true);
});

test('a deep link on cold boot is judged from the address bar, not assumed to be the splash', () => {
  // Segments are still empty while the router resolves, but window.location already
  // names /properties. Treating that as the splash would leave an expired-session visitor
  // sitting on a screen they cannot use, instead of at sign-in with a returnTo.
  assert.equal(isPreAuthRoute([], '/properties'), false);
  assert.equal(isPreAuthRoute([], '/properties/'), false);
  assert.equal(isLandingRoute([], '/properties'), false);
});

test('the address bar cannot be fooled by a protocol-relative path', () => {
  // "//evil.example" arrives as a pathname beginning with two slashes; it names no
  // route in this app and must not be read as one.
  assert.equal(isPreAuthRoute([], '//evil.example/legal'), false);
});

test('a settled route wins over the address bar when they disagree', () => {
  // On web the address bar can lag a client-side replace by one frame.
  assert.equal(isLandingRoute(['welcome'], '/properties'), true);
  assert.equal(isLegalRoute(['legal', 'privacy'], '/welcome'), true);
});
