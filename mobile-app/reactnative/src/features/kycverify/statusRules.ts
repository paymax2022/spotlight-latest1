// Terminal-status rules for the KYC flow, kept free of the axios client so the
// screens and the node --test lane can import them directly (same split as
// idNumberRequest.ts / sessionResponse.ts). api.ts re-exports these so callers
// that import from the api surface keep working.

import type { CheckStatus, SessionStatus } from './types';

/** A check whose provider has answered for good — no webhook can change it. */
export const CHECK_TERMINAL: CheckStatus[] = ['PASSED', 'FAILED', 'REVIEW'];

/**
 * A session the member can stop polling. TIER_VERIFIED/APPROVED → K12,
 * TIER_FAILED/REJECTED → K13; anything else means the flow still owes an answer.
 */
export const SESSION_TERMINAL: SessionStatus[] = [
  'TIER_VERIFIED',
  'APPROVED',
  'TIER_FAILED',
  'REJECTED',
];

export function isSessionSettled(status: SessionStatus | undefined): boolean {
  return SESSION_TERMINAL.includes(status as SessionStatus);
}

export function isSessionReview(status: SessionStatus): boolean {
  return status === 'NEEDS_REVIEW' || status === 'TIER_PENDING';
}
