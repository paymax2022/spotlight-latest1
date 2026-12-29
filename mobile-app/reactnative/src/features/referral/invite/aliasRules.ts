// Pure rules for the custom invite-door request (INVITE-001) — the client-side
// twin of backend/internal/referral/invite/alias.go and of the
// referral_alias_requests CHECK constraints. Zero imports on purpose: this file
// must stay testable with `node --test` and free of React/Expo baggage.
//
// Posture: the client checks are UX (visible while typing, before the round
// trip). The BACKEND re-validates everything — normalization, shape, platform
// context, namespace collisions — and an admin approves before anything is
// live, so nothing here is a security gate.

/** The platforms a member can claim a presence on (the contract's closed set). */
export const ALLOWED_ALIAS_PLATFORMS: readonly string[] = Object.freeze([
  'instagram',
  'facebook',
  'x',
  'youtube',
  'snapchat',
]);

const ALIAS_MIN = 3;
const ALIAS_MAX = 30;
const HANDLE_MAX = 64;
const FOLLOWERS_MAX = 1_000_000_000; // matches the openapi maximum

/** One platform entry the member filled in. Followers are optional context. */
export interface AliasChoiceInput {
  platform: string;
  handle: string;
  followers?: number;
}

/**
 * Fold a member's chosen door name into the stored shape: trim, lowercase,
 * underscores and whitespace runs become single hyphens, doubled hyphens
 * collapse, framing hyphens drop. Returns '' when the result would not pass
 * the stored shape — punctuation that is not whitespace (a dot, a slash, an
 * apostrophe) and non-ASCII mean a different door name, not a rewrite.
 */
export function normalizeAliasChoice(raw: string): string {
  let s = (raw ?? '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/[\s_]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (s.length < ALIAS_MIN || s.length > ALIAS_MAX) return '';
  if (!/^[a-z0-9-]+$/.test(s) || s.startsWith('-') || s.endsWith('-') || s.includes('--')) return '';
  return s;
}

/**
 * Validate the reviewer-context payload. Returns '' when acceptable, else a
 * machine-readable failure code. Entries are checked in order and the first
 * failure wins, so one bad entry rejects the whole submission — the member
 * fixes it and resubmits rather than the reviewer guessing which half to trust.
 */
export function validateAliasChoices(choices: AliasChoiceInput[]): string {
  if (!Array.isArray(choices) || choices.length === 0) return 'platform_required';
  for (const c of choices) {
    const platform = (c.platform ?? '').trim().toLowerCase();
    if (!platform) return 'platform_required';
    if (!ALLOWED_ALIAS_PLATFORMS.includes(platform)) return 'platform_unknown';
    const handle = (c.handle ?? '').trim();
    if (!handle) return 'handle_required';
    if (handle.length > HANDLE_MAX) return 'handle_too_long';
    if (c.followers !== undefined && (c.followers < 0 || c.followers > FOLLOWERS_MAX)) {
      return 'followers_invalid';
    }
  }
  return '';
}

/** The failure codes as member-facing sentences (the screen shows these). */
export const ALIAS_CHOICE_ERRORS: Record<string, string> = {
  alias_invalid: 'Use 3–30 letters, numbers or hyphens.',
  platform_required: 'Add at least one social platform.',
  platform_unknown: 'Pick Instagram, Facebook, X, YouTube or Snapchat.',
  handle_required: 'Enter the handle you post under.',
  handle_too_long: 'That handle is too long.',
  followers_invalid: 'Follower count looks wrong.',
};
