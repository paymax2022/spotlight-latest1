/**
 * The share pair for a user's OWN referral code, built from whatever the rewards
 * dashboard returned.
 *
 * It lives apart from the screen because the two rules are data rules, not layout:
 * an account with no code must produce nothing at all, and the link that goes out has
 * to carry the code that is on screen — the dashboard read and the code can come from
 * different queries, and a stale pair invites people under someone else's attribution.
 *
 * The host is a third rule and it belongs here for the same reason. A screen cannot
 * reason about which of four copy sites built its link, and every one of them used to
 * interpolate the same dead name — a host with no DNS record at all, so the person
 * receiving the invite gets "server could not be found" and the referral never happens.
 * One exported base, resolved the way the voting share resolves its web origin, is what
 * stops the four from drifting again.
 */

/**
 * The deployed web origin. `/j/<CODE>` is served by frontend-web (app/j/[slug]), which
 * is the app that carries the attribution through signup, so the invite link has to
 * point there — not at the API host and not at the app's own origin.
 */
export const INVITE_WEB_ORIGIN = 'https://www.spotlightng.com';

/**
 * Precedence for the web origin, taken as values rather than read from `process.env`
 * inside the function so the ordering is testable. The caller passes the three
 * EXPO_PUBLIC_ variables in order; a build inlines whichever ones it was given.
 * Empty-after-trim means "not configured", so a stray `EXPO_PUBLIC_SITE_URL=` in an env
 * file falls through to production instead of yielding a `/j/CODE` relative link.
 */
export function inviteWebBase(picks: {
  share?: string | null;
  web?: string | null;
  site?: string | null;
} = {}): string {
  for (const candidate of [picks.share, picks.web, picks.site]) {
    const value = typeof candidate === 'string' ? candidate.trim().replace(/\/+$/, '') : '';
    if (value) return value;
  }
  return INVITE_WEB_ORIGIN;
}

// Literals, not a loop over names: Expo replaces `process.env.EXPO_PUBLIC_*` at build
// time, and only when the member expression is written out. Same cascade
// src/features/voting/api/voting.api.ts uses for its share links.
export const REFERRAL_WEB_BASE = inviteWebBase({
  share: process.env.EXPO_PUBLIC_SHARE_BASE_URL,
  web: process.env.EXPO_PUBLIC_WEB_BASE_URL,
  site: process.env.EXPO_PUBLIC_SITE_URL,
});

/** Where a code sends the person who opens it. The web and mobile invite flows agree on this. */
export const REFERRAL_SHARE_BASE = `${REFERRAL_WEB_BASE}/j`;

export type ReferralShare = { code: string; link: string };

/**
 * `null` means there is nothing to show and nothing to share. Codes are stored
 * upper-cased and the attribution lookup resolves them that way, so a legacy row that
 * arrived in lower case is presented the way it actually resolves.
 */
export function referralShare(code?: string | null, link?: string | null): ReferralShare | null {
  const value = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!value) return null;
  const href = typeof link === 'string' ? link.trim() : '';
  return { code: value, link: href.includes(value) ? href : `${REFERRAL_SHARE_BASE}/${value}` };
}

/**
 * The bare origin an invite flow sends someone to when there is no code to attribute —
 * the sign-up door itself. Kept beside the base so a second hard-coded host cannot
 * appear in the module that fixes the first one.
 */
export const REFERRAL_WEB_HOME = REFERRAL_WEB_BASE;
