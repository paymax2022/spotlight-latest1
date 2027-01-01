// Pure result-screen contract for `app/film-academy/result.tsx`. Lives in the feature
// (not the route file) so the param grammar and the polling budget are unit-testable
// under `node --test` without importing React Native.
//
// The checkout hands this screen its params (`router.replace` sites in
// app/film-academy/enrol.tsx): the enrolment id, a state word, and — only on the
// post-payment transitions, where a reference actually exists (IM-3) — the Paystack
// reference. Everything
// here decides, WITHOUT trusting them: which state word is one of the seven the brief
// defines, whether polling is allowed at all, and what counts as a printable
// reference. The rule that drives all three is honesty
// about the subject — a verdict we cannot re-verify (no `enrolmentId`) must never be
// rendered as if a check were running, and never be allowed to poll a meaningless
// route; a missing reference must degrade to the reference-free text, never print
// `undefined`.

/** The seven state words the checkout may navigate with (brief Task 7). */
export const RESULT_STATES = [
  'approved',
  'pending',
  'declined',
  'review',
  'already_enrolled',
  'window_closed',
  'no_offer',
] as const;

export type ResultParamState = (typeof RESULT_STATES)[number];

/** What the screen actually renders: the seven served states plus an undecodable one. */
export type ResultUiState = ResultParamState | 'unknown';

/** Re-verify cadence: one check every 15s while pending (spec: ~10 min of patience). */
export const RESULT_POLL_INTERVAL_MS = 15_000;

/** Hard cap on interval ticks; past it the panel SETTLES into the pending display —
 *  still confirming, webhook may finish it — instead of polling an absent answer forever. */
export const RESULT_MAX_VERIFY_TICKS = 40;

/** Expo-router hands a repeated query param as `string[]`; anything else is not a string. */
function firstString(value: unknown): string {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v.trim() : '';
}

/** A client that stringified a missing field arrives with the literal 'undefined';
 *  polling it is polling nothing and printing it is quoting a fake, so it counts
 *  as an absent token. Used for both the id and the reference. */
function realId(value: unknown): string {
  const s = firstString(value);
  return s === 'undefined' || s === 'null' ? '' : s;
}

/**
 * Normalise route params into a renderable state, a pollable id and a printable
 * reference.
 *
 * - Unrecognised/missing `state` WITH an id -> `pending`: the id is the truth carrier,
 *   so the screen re-verifies instead of guessing a verdict from a malformed link.
 * - Unrecognised/missing `state` WITHOUT an id -> `unknown`: nothing to verify, nothing
 *   to name; the screen shows the `enrolCopyFor` fallback and never claims a check runs.
 * - `pending` WITHOUT an id also degrades to `unknown` — same reason: a "confirming"
 *   panel that could never confirm is a lie on a timer.
 * - `reference` is optional and normalised with the same care as the id (IM-3): a
 *   repeated param takes its first string, a stringified missing field
 *   ('undefined'/'null') is NOT a reference, and the result text degrades to its
 *   reference-free form instead of quoting a fake one.
 */
export function parseResultParams(params: {
  enrolmentId?: unknown;
  state?: unknown;
  reference?: unknown;
}): { enrolmentId: string; state: ResultUiState; reference: string } {
  const enrolmentId = realId(params.enrolmentId);
  // Same grammar as the id: `realId` is "a real printable token", not id-specific.
  const reference = realId(params.reference);
  const rawState = firstString(params.state);
  const known = (RESULT_STATES as readonly string[]).includes(rawState);
  if (!known) return { enrolmentId, reference, state: enrolmentId ? 'pending' : 'unknown' };
  const state = rawState as ResultParamState;
  if (state === 'pending' && !enrolmentId) return { enrolmentId, reference, state: 'unknown' };
  return { enrolmentId, reference, state };
}

/** The single polling gate (controller ruling 1): pending AND a real id — an empty
 *  `enrolmentId` from the three code-driven arrivals must never start a verify loop. */
export function isPollable(state: ResultUiState, enrolmentId: string): boolean {
  return state === 'pending' && enrolmentId !== '';
}

/**
 * The 409 read for the verify catch: a server-refused order IS the review state.
 *
 * Reads the ALREADY-NORMALISED `ApiFail` thrown by `verifyDirectEnrolment`
 * (src/features/filmAcademy/api.ts:196 — `throw asApiFail(e)`), which carries
 * `{ name, status, code }` as TOP-LEVEL properties on a plain Error and has no
 * `response` at all. So: a non-null object whose top-level numeric `status` is 409.
 *
 * Do NOT push a value from `verifyDirectEnrolment` through `asApiFail` a second time
 * before this check — `asApiFail` (direct.ts:172-178) reads only `error.response.status`
 * and is therefore not idempotent: re-wrapping a normalised failure flattens every
 * status to 0 and makes a staff refusal poll out the whole budget instead of flipping
 * to `review`.
 *
 * Total by construction: null, primitives, a missing or non-numeric status, and a
 * nested `response.status` all yield false, so a transient/network throw keeps waiting
 * for the next tick rather than crashing the catch.
 */
export function isStaffReviewFailure(e: unknown): boolean {
  if (e === null || typeof e !== 'object') return false;
  const status = (e as { status?: unknown }).status;
  return typeof status === 'number' && status === 409;
}
