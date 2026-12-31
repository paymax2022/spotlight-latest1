// The global home-menu button must stay off the screens in front of sign-in.
//
// src/components/HomeMenu.tsx paints a floating hamburger on every route its suppression rule does
// not name, and app/_layout.tsx mounts that host above the whole navigator. Before the redesign the
// rule was a hand-maintained set inside the component, which meant a new pre-auth screen silently
// inherited the button: the welcome hero and the Terms sheet both shipped with a white circle
// floating over the artwork, found only by looking at screenshots.
//
// So the rule is a pure function (src/lib/homeMenuSuppression.ts) and these are its cases. The
// route-tree walk at the bottom is the part that keeps it honest: a screen added under
// app/(auth)/ tomorrow fails here in half a second rather than in a browser 45 seconds later.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isHomeMenuSuppressed } from '@/lib/homeMenuSuppression';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('the screens a signed-out visitor stands on suppress the home menu', () => {
  for (const route of ['/', '/welcome', '/onboarding', '/login', '/signup', '/verify-otp',
    '/forgot-password', '/reset-code', '/reset-password', '/module-unavailable', '/home']) {
    assert.equal(isHomeMenuSuppressed(route), true, `${route} is pre-auth or is the destination itself`);
  }
});

test('the legal documents suppress it whatever document the route resolves to', () => {
  // app/legal/[doc].tsx is a dynamic route: an exact-match list would need editing for every new
  // document, and the two that exist today were missed exactly that way.
  for (const doc of ['terms', 'privacy', 'refund-policy']) {
    assert.equal(isHomeMenuSuppressed(`/legal/${doc}`), true, `/legal/${doc} is a document, not a module`);
  }
});

test('screens behind sign-in still get the button', () => {
  // Without this, "suppress" could be satisfied by returning true for everything. These are real
  // module screens whose files carry no <HomeMenuButton/> of their own, which is precisely the case
  // the floating fallback exists for.
  for (const route of ['/savings', '/association/home', '/crowdfunding', '/transfers']) {
    assert.equal(isHomeMenuSuppressed(route), false, `${route} is where getting back to the grid matters`);
  }
});

test('an unresolved route fails closed', () => {
  // The boot frame and a half-navigated deep link both report nothing. A button that appears for one
  // frame on a pre-auth screen is the bug this whole module exists to prevent; a missing button for
  // one frame on a module screen is invisible.
  assert.equal(isHomeMenuSuppressed(undefined), true);
  assert.equal(isHomeMenuSuppressed(''), true);
});

test('every screen in the auth group is named by the rule', () => {
  const dir = path.join(APP, 'app', '(auth)');
  const screens = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.tsx') && !f.startsWith('_'))
    .map((f) => `/${path.basename(f, '.tsx')}`);
  assert.ok(screens.length >= 5, `the walk found the auth screens, not an empty directory: ${screens.join(' ')}`);
  for (const screen of screens) {
    assert.equal(isHomeMenuSuppressed(screen), true, `${screen} is in app/(auth)/ but the home menu is not suppressed there`);
  }
});
