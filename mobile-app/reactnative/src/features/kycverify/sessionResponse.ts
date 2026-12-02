// Wire → model mapping for the KYC session endpoints, kept free of axios /
// react-native imports so it can be unit-tested under plain node
// (`npm run test:kyc-verify`), the same split draftPersistence.ts uses.
//
// WHY THIS FILE EXISTS. `GET /api/finance/kyc/session/{id}` is the only member
// route in the gateway that answers with a NAMED ENVELOPE —
//
//	c.JSON(http.StatusOK, gin.H{"session": sess, "checks": checks})
//		(backend/internal/finance/kycverify/handler.go)
//
// while POST /session, POST /consent and every POST /checks/* return their object
// bare. The shared `unwrap` helper only strips a `{ data }` wrapper, so the
// envelope reached K11 as the session: `session.status` was `undefined`, no
// terminal status ever matched, and the "Checking for updates…" screen polled a
// session the backend had ALREADY resolved (Dojah answers the data-match
// synchronously) until the member left the page. Verification is fully automated
// (ADR-PR808), so nothing else was going to move that row either.
//
// So: read the session out of the envelope here. The bare shapes stay accepted,
// because `useCreateSession` seeds the same query key with a bare session and the
// envelope-vs-bare split is a property of the route, not of the payload.

import type { CheckType, KycTier, VerificationCheck, VerificationSession } from './types';

/** The backend enum is "ID_NUMBER"/"ID_FACIAL"/…; the mobile CheckType is route-slug style. */
const CHECK_TYPE: Record<string, CheckType> = {
  ID_NUMBER: 'id-number',
  ID_FACIAL: 'facial',
  LIVENESS: 'liveness',
  DOCUMENT: 'document',
  AML: 'aml',
};

/** Map one wire Check (snake_case) to the app's VerificationCheck. */
export function mapCheck(raw: any, fallbackType: CheckType): VerificationCheck {
  return {
    id: raw?.id ?? '',
    type: CHECK_TYPE[raw?.type] ?? fallbackType,
    status: raw?.status as VerificationCheck['status'],
    reason: raw?.reason ?? null,
    matchedName: raw?.matched_name ?? null,
    matchedDob: raw?.matched_dob ?? null,
    provider: raw?.provider ?? null,
    createdAt: raw?.created_at ?? null,
  };
}

/**
 * Map the body of `GET /session/{id}` — or a bare session from POST /session —
 * to a VerificationSession whose `status` is actually readable.
 *
 * Never invents a status: an envelope carrying no session (an error body, a
 * changed contract) yields `status: undefined`, which the screens treat as
 * "still unknown" rather than as verified.
 */
export function mapSession(body: any): VerificationSession {
  // `data` guards a doubly-wrapped response; `session` is the real envelope.
  const inner = body?.data && !body.session && !body.id ? body.data : body;
  const sess = inner?.session ?? inner ?? {};
  const checks: VerificationCheck[] = Array.isArray(inner?.checks)
    ? inner.checks.map((c: any) => mapCheck(c, (CHECK_TYPE[c?.type] ?? 'id-number') as CheckType))
    : [];
  const targetTier = (sess.target_tier ?? sess.targetTier ?? 0) as KycTier;
  return {
    id: sess.id ?? '',
    status: sess.status as VerificationSession['status'],
    targetTier,
    checks,
  };
}
