// Talks to the Go backend at EXPO_PUBLIC_API_BASE_URL → /api/finance/kyc via the
// shared axios `api` client (bearer auth injected by the request interceptor).
// Iron rule: every check POST carries a fresh Idempotency-Key header so a retried
// SDK capture flows use the server-issued token from /sdk-token.

import { api } from '@/api/client';
import { USE_MOCK } from './constants';
import { idNumberRequestBody, type IdNumberCheckInput } from './idNumberRequest';
import { mapCheck, mapSession } from './sessionResponse';
import type {
  VerificationSession,
  VerificationCheck,
  SdkToken,
  CheckType,
  ConsentScope,
  KycTier,
  IdType,
  DocType,
} from './types';

// Terminal-status rules live in a client-free module so the node --test lane can
// import them without axios; re-exported here for existing api-surface callers.
export { CHECK_TERMINAL, SESSION_TERMINAL, isSessionSettled, isSessionReview } from './statusRules';


const BASE = '/api/finance/kyc';

// Deterministic PASSED results so the whole step-up flow is walkable without the
// Go gateway. Flip EXPO_PUBLIC_KYC_VERIFY_USE_MOCK=false for the real backend.
const mockDelay = (ms = 900) => new Promise((r) => setTimeout(r, ms));

function mockPassedCheck(type: CheckType, opts?: { name?: string; dob?: string }): VerificationCheck {
  return {
    id: `chk_${type}_${Date.now()}`,
    type,
    status: 'PASSED',
    reason: null,
    matchedName: opts?.name ?? null,
    matchedDob: opts?.dob ?? null,
    provider: 'dojah',
    createdAt: new Date().toISOString(),
  };
}

/** Unwrap the common { data } envelope used across the backend. */
const unwrap = <T>(res: { data: { data?: T } & T }): T => (res.data?.data ?? res.data) as T;

/**
 * Fresh Idempotency-Key per check attempt. Uses crypto.randomUUID where
 * available (RN 0.71+ / Hermes), falling back to a timestamp+random uuid-v4-ish
 * string so the header is always present even on older runtimes.
 */
export function newIdempotencyKey(): string {
  const g = globalThis as unknown as { crypto?: { randomUUID?: () => string } };
  if (typeof g.crypto?.randomUUID === 'function') return g.crypto.randomUUID();
  // RFC-4122-ish v4 fallback (non-crypto; fine for an idempotency token).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const idem = () => ({ headers: { 'Idempotency-Key': newIdempotencyKey() } });

/**
 * POST /session — start a step-up session for a target tier. Bare object on the
 * wire (unlike GET /session/{id}), mapped through the same module so both shapes
 * reach the UI as one VerificationSession.
 */
export async function createSession(targetTier: KycTier): Promise<VerificationSession> {
  if (USE_MOCK) {
    await mockDelay(400);
    return { id: `vs_${Date.now()}`, status: 'TIER_PENDING', targetTier };
  }
  return mapSession(
    unwrap<unknown>(await api.post(`${BASE}/session`, { target_tier: targetTier })),
  );
}

/**
 * GET /ids/used — ID types (lowercase, e.g. "bvn") that already PASSED an
 * ID-number check for a tier below `targetTier`. A higher tier must be verified
 * with a different ID, so these are not offered again (the server enforces it too).
 */
export async function getUsedIdTypes(targetTier: KycTier): Promise<string[]> {
  if (USE_MOCK) return [];
  const res = await api.get(`${BASE}/ids/used`, { params: { target_tier: targetTier } });
  const list = (res.data?.data ?? res.data)?.id_types;
  return Array.isArray(list) ? list.map((t: unknown) => String(t).toLowerCase()) : [];
}

/** GET /session/{id} — session + its checks (used for polling K11 → K12/K13). */
export async function getSession(id: string): Promise<VerificationSession> {
  if (USE_MOCK) {
    await mockDelay(400);
    return { id, status: 'TIER_VERIFIED', targetTier: 1, checks: [] };
  }
  // THIS ROUTE IS NOT BARE. handler.go answers
  // gin.H{"session": sess, "checks": checks}, so a plain `unwrap` hands the
  // envelope to the caller and `session.status` is undefined — which is what made
  // K11 poll a already-settled session forever ("Checking for updates…" with no
  // way out). mapSession reads the session out of the named envelope.
  return mapSession(unwrap<unknown>(await api.get(`${BASE}/session/${id}`)));
}

/** POST /consent — record explicit NDPA/CBN consent for a scope + version. */
export async function postConsent(scope: ConsentScope, version: string): Promise<{ ok: true }> {
  if (USE_MOCK) {
    await mockDelay(250);
    return { ok: true };
  }
  await api.post(`${BASE}/consent`, { scope, version });
  return { ok: true };
}

// IdNumberCheckInput is defined in the alias-free ./idNumberRequest module (so
// the request shape is unit-testable without the axios client) and re-exported
// here for callers that import it from the api surface.
export type { IdNumberCheckInput };

/**
 * POST /checks/id-number — data match against government records. The request
 * carries ONLY the session + ID number: the provider (Dojah) returns the
 * verified legal name + DOB, which the backend echoes back as matched_name/
 * matched_dob for the user to AFFIRM, and persists server-side. The client
 * never collects or sends the name/DOB itself.
 */
export async function checkIdNumber(input: IdNumberCheckInput): Promise<VerificationCheck> {
  if (USE_MOCK) {
    await mockDelay();
    // Mirror the real backend now that it echoes the matched identity: return a
    // deterministic name/DOB so the verifying screen shows the value the user
    // affirms by continuing.
    return mockPassedCheck('id-number', { name: 'Amara Okonkwo', dob: '1992-07-14' });
  }
  return mapCheck(
    unwrap<any>(await api.post(`${BASE}/checks/id-number`, idNumberRequestBody(input), idem())),
    'id-number',
  );
}

/** POST /checks/facial — face match between selfie and ID photo. */
export async function checkFacial(input: {
  sessionId: string;
  idType: IdType;
  idNumber: string;
  selfieB64: string;
}): Promise<VerificationCheck> {
  if (USE_MOCK) {
    await mockDelay();
    return mockPassedCheck('facial');
  }
  return mapCheck(
    unwrap<any>(
      await api.post(
        `${BASE}/checks/facial`,
        {
          session_id: input.sessionId,
          id_type: input.idType,
          id_number: input.idNumber,
          selfie_b64: input.selfieB64,
        },
        idem(),
      ),
    ),
    'facial',
  );
}

/** POST /checks/liveness — anti-spoof liveness on a captured selfie. */
export async function checkLiveness(input: {
  sessionId: string;
  selfieB64: string;
}): Promise<VerificationCheck> {
  if (USE_MOCK) {
    await mockDelay();
    return mockPassedCheck('liveness');
  }
  return mapCheck(
    unwrap<any>(
      await api.post(
        `${BASE}/checks/liveness`,
        { session_id: input.sessionId, selfie_b64: input.selfieB64 },
        idem(),
      ),
    ),
    'liveness',
  );
}

/** POST /checks/document — OCR + authenticity on a captured ID document. */
export async function checkDocument(input: {
  sessionId: string;
  docType: DocType;
  frontB64: string;
  backB64?: string;
}): Promise<VerificationCheck> {
  if (USE_MOCK) {
    await mockDelay();
    return mockPassedCheck('document');
  }
  return mapCheck(
    unwrap<any>(
      await api.post(
        `${BASE}/checks/document`,
        {
          session_id: input.sessionId,
          doc_type: input.docType,
          front_b64: input.frontB64,
          back_b64: input.backB64,
        },
        idem(),
      ),
    ),
    'document',
  );
}

/** POST /checks/aml — AML / sanctions / address screening (Tier 3 EDD). */
export async function checkAml(sessionId: string): Promise<VerificationCheck> {
  if (USE_MOCK) {
    await mockDelay();
    return mockPassedCheck('aml');
  }
  return mapCheck(
    unwrap<any>(await api.post(`${BASE}/checks/aml`, { session_id: sessionId }, idem())),
    'aml',
  );
}

/** POST /sdk-token — short-lived token for embedding a provider capture SDK. */
export async function getSdkToken(provider: string): Promise<SdkToken> {
  if (USE_MOCK) {
    await mockDelay(200);
    return { token: `mock-${provider}-token`, expiresAt: new Date(Date.now() + 600_000).toISOString(), provider };
  }
  const raw = unwrap<{ token: string; expires_at: string }>(
    await api.post(`${BASE}/sdk-token`, { provider }),
  );
  return { token: raw.token, expiresAt: raw.expires_at, provider };
}


