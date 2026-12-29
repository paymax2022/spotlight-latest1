// node --experimental-strip-types --test "src/features/referral/invite/__tests__/alias-rules.test.ts"
//
// Pure rules for the custom invite-door request (INVITE-001) — the client-side
// twin of backend/internal/referral/invite/alias.go. Zero imports: these are the
// rules the request screen validates BEFORE it ever talks to the API, and the
// backend re-validates everything server-side (the client check is UX, not the
// gate — the approval gate is the admin review).
//
// Why the exact shape matters here: a stored alias renders as /j/<alias>, and
// the DB CHECK plus the web resolver (frontend-web inviteLink.ts ALIAS_SHAPE)
// accept only 3–30 chars of [a-z0-9-] with no framing or doubled hyphen. A
// client that let "Chidi_Lagos!" through would just get a 400 after the round
// trip; these rules make the failure visible while the person is still typing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAliasChoice, validateAliasChoices, ALLOWED_ALIAS_PLATFORMS } from '../aliasRules.ts';

test('normalizes the alias the same way the backend does', () => {
  // Forgiving on the way in: caps, underscores, whitespace runs, doubled and
  // framing hyphens all fold to the stored shape.
  assert.equal(normalizeAliasChoice('  Chidi_Lagos  '), 'chidi-lagos');
  assert.equal(normalizeAliasChoice('chidi   lagos'), 'chidi-lagos');
  assert.equal(normalizeAliasChoice('chidi--lagos'), 'chidi-lagos');
  assert.equal(normalizeAliasChoice('-chidi-'), 'chidi');
  assert.equal(normalizeAliasChoice('CHIDI'), 'chidi');
  assert.equal(normalizeAliasChoice('chidi-lagos-2'), 'chidi-lagos-2');
});

test('rejects what the backend would reject instead of guessing', () => {
  // Punctuation that is not whitespace is a DIFFERENT door name, not a hyphen;
  // non-ASCII is never stored; below 3 or above 30 chars fails the shape.
  assert.equal(normalizeAliasChoice('chidi.lagos'), '');
  assert.equal(normalizeAliasChoice('chidi/lagos'), '');
  assert.equal(normalizeAliasChoice("chidi'eats"), '');
  assert.equal(normalizeAliasChoice('🙂'), '');
  assert.equal(normalizeAliasChoice('café'), '');
  assert.equal(normalizeAliasChoice('ab'), '');
  assert.equal(normalizeAliasChoice('a'.repeat(31)), '');
  assert.equal(normalizeAliasChoice(''), '');
  assert.equal(normalizeAliasChoice('   '), '');
});

test('at least one allowed platform with a handle is required', () => {
  assert.deepEqual(ALLOWED_ALIAS_PLATFORMS, ['instagram', 'facebook', 'x', 'youtube', 'snapchat']);

  assert.equal(validateAliasChoices([{ platform: 'instagram', handle: '@chidi.eats', followers: 1500 }]), '');
  // The five platforms the product named; case folds.
  for (const p of ['instagram', 'facebook', 'x', 'youtube', 'snapchat']) {
    assert.equal(validateAliasChoices([{ platform: p.toUpperCase(), handle: 'h' }]), '');
  }

  assert.equal(validateAliasChoices([]), 'platform_required');
  assert.equal(validateAliasChoices([{ platform: 'tiktok', handle: 'h' }]), 'platform_unknown');
  assert.equal(validateAliasChoices([{ platform: 'x' }]), 'handle_required');
  assert.equal(validateAliasChoices([{ platform: 'x', handle: '   ' }]), 'handle_required');
  assert.equal(validateAliasChoices([{ platform: 'x', handle: 'h'.repeat(65) }]), 'handle_too_long');
  assert.equal(validateAliasChoices([{ platform: 'x', handle: 'h', followers: -1 }]), 'followers_invalid');
  // Follower counts are reviewer CONTEXT — absent is fine, never a gate.
  assert.equal(validateAliasChoices([{ platform: 'youtube', handle: 'chidi' }]), '');
  // One bad entry fails the whole submission: the member fixes it and resubmits.
  assert.equal(
    validateAliasChoices([{ platform: 'instagram', handle: 'h' }, { platform: 'snapchat' }]),
    'handle_required',
  );
});
