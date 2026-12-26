// The doctor onboarding Contact card must show the number the account signed up
// with instead of asking for it again.
// npm run test:doctor-mapping
//
// Why the card was empty: getProfileDraft backfilled `personalInfo.phone` from
// `session.user.phone`, and ADR-053 says that column is never written here —
// backend/internal/marketplace/repository_account.go: "user_profiles is the only
// place a phone actually lives — auth.users.phone is empty for every row on this
// deployment". So the fallback always resolved to '' while the email fallback
// (auth.users.email, a real column) worked, which is why only Phone looked broken.
//
// `preferredPhone` is the decision that was untested and therefore unfixed:
// which candidate wins, and what "blank" means for a field a read-only input
// saves as ''.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preferredPhone } from '@/features/doctor/mapping';

test('the first phone on file wins, in priority order', () => {
  assert.equal(preferredPhone('08031234567', '07066666666', '08099999999'), '+2348031234567');
  assert.equal(preferredPhone('', '07066666666', '08099999999'), '+2347066666666');
  assert.equal(preferredPhone(undefined, null, '08099999999'), '+2348099999999');
});

test('a blank saved by the read-only field counts as absent, not as an answer', () => {
  assert.equal(preferredPhone('', '   ', '08099999999'), '+2348099999999');
  assert.equal(preferredPhone('', null, undefined), '');
});

test('a complete Nigerian number is normalised to E.164, the shape the input stores', () => {
  // toE164(x) || x is the rule app/services/airtime.tsx and data.tsx already use.
  assert.equal(preferredPhone('08031234567'), '+2348031234567');
  assert.equal(preferredPhone('0803 123 4567'), '+2348031234567');
  assert.equal(preferredPhone('+2348031234567'), '+2348031234567');
  assert.equal(preferredPhone('+234 803 123 4567'), '+2348031234567');
});

test('anything that is not a full Nigerian number is passed through, never re-stitched', () => {
  // Registration stores the phone verbatim (health_triage_routes.go: "Stored
  // phones are not normalised"). A partial or foreign number must still show what
  // is on file — inventing a +234 prefix would save a number the user never gave.
  assert.equal(preferredPhone('0803'), '0803');
  assert.equal(preferredPhone('+1 415 555 0123'), '+1 415 555 0123');
  assert.equal(preferredPhone('not a phone'), 'not a phone');
});
