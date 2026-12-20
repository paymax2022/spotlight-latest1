/**
 * HLT-006 — edge surface: auth gates + flag-gated modules.
 *
 * (a) Anonymous probes on the mounted health surfaces → 401 before any
 *     handler runs (the finance group carries mapsAuth + requireUserID; the
 *     admin groups carry RequireAuthContext + per-route RBAC).
 * (b) Flag-gated modules — the canonical local stack's flag state is pinned
 *     where each flag lives (docker-compose.yml api `environment:` sets
 *     TRIAGE + PHARMACY_SYMPTOM_SEARCH true; backend/.env sets
 *     HEALTH_INTAKE + DOCTOR true; NUTRITION and DOCTOR_EMERGENCY_DISPATCH
 *     are unset = default OFF). Contract, per state:
 *       OFF  → route NOT mounted: every probe must 404 (route absent).
 *       ON   → route mounted and fail-closed guarded: an admin-RBAC probe
 *              must refuse a member token (401/403) and a member probe must
 *              never 5xx — a 500 here means a mounted-but-broken chain.
 * (c) AuthZ probe: a non-admin member token on the admin RBAC surfaces → 403.
 */

import { expect, test } from '@playwright/test';

import { goFetch, goTrueToken, provisionVerifiedUser } from './helpers';

const MEMBER_PROBES: Array<[string, string]> = [
  ['GET', '/api/finance/health/providers/applications'],
  ['POST', '/api/finance/health/records'],
  ['GET', '/api/finance/health/consent'],
  ['POST', '/api/finance/health/appointments'],
  ['GET', '/api/finance/health/pharmacy/products'],
  ['POST', '/api/finance/health/pharmacy/orders'],
  ['GET', '/api/finance/health/lab/tests'],
  ['POST', '/api/finance/health/lab/orders'],
  ['GET', '/api/finance/health/vet/pets'],
  ['POST', '/api/finance/health/vet/appointments'],
  ['POST', '/api/finance/support/sessions'],
];

const ADMIN_PROBES: Array<[string, string]> = [
  ['GET', '/api/health/pharmacy/admin/orders'],
  ['GET', '/api/health/lab/admin/orders'],
  ['GET', '/api/health/vet/admin/appointments'],
  ['POST', '/api/health/admin/intake/schemas'],
];

// [method, path, flag] — flag state as configured by docker-compose.yml +
// backend/.env on the canonical local stack (see docblock b).
const UNMOUNTED_PROBES: Array<[string, string, string]> = [
  ['GET', '/api/finance/nutrition/dishes/any', 'FEATURE_NUTRITION_ENABLED'],
  ['GET', '/api/nutrition/admin/payouts', 'FEATURE_NUTRITION_ENABLED'],
  // The doctor console group mounts with FEATURE_DOCTOR_ENABLED, but the
  // dispatch trio is registered ONLY under its own sub-flag (finance_routes.go).
  ['POST', '/api/v1/doctor/emergency/escalate/ambulance', 'FEATURE_DOCTOR_EMERGENCY_DISPATCH_ENABLED'],
];

const MOUNTED_ADMIN_PROBES: Array<[string, string, string]> = [
  ['GET', '/api/health/triage/admin/escalations', 'FEATURE_HEALTH_TRIAGE_ENABLED'],
  ['GET', '/api/health/pharmacy/admin/symptom/metrics', 'FEATURE_PHARMACY_SYMPTOM_SEARCH_ENABLED'],
  ['GET', '/api/health/doctor/admin/verification/queue', 'FEATURE_DOCTOR_ENABLED'],
];

const MOUNTED_MEMBER_PROBES: Array<[string, string, string]> = [
  ['POST', '/api/finance/health/triage/sessions', 'FEATURE_HEALTH_TRIAGE_ENABLED'],
  ['GET', '/api/finance/health/triage/profiles', 'FEATURE_HEALTH_TRIAGE_ENABLED'],
  ['GET', '/api/finance/health/intake/appointments/any/doctor-summary', 'FEATURE_HEALTH_INTAKE_ENABLED'],
  ['POST', '/api/finance/health/pharmacy/symptom-search', 'FEATURE_PHARMACY_SYMPTOM_SEARCH_ENABLED'],
  ['GET', '/api/v1/doctor/profile', 'FEATURE_DOCTOR_ENABLED'],
  ['GET', '/api/v1/doctor/appointments', 'FEATURE_DOCTOR_ENABLED'],
];

test.describe('HLT-006 edge: auth gates + flag-gated routes', () => {
  test('anonymous requests are refused 401 on every mounted health surface', async ({ request }) => {
    for (const [method, path] of MEMBER_PROBES) {
      const res = await goFetch(request, path, { method });
      expect(res.status, `${method} ${path} should refuse anonymous`).toBe(401);
    }
    for (const [method, path] of ADMIN_PROBES) {
      const res = await goFetch(request, path, { method });
      expect(res.status, `${method} ${path} should refuse anonymous`).toBe(401);
    }
  });

  test('a non-admin member token is refused 403 on the admin RBAC surfaces', async ({ request }) => {
    const member = await provisionVerifiedUser(request, 'hlt006');
    const token = await goTrueToken(request, member.email, member.password);
    for (const [method, path] of ADMIN_PROBES) {
      const res = await goFetch(request, path, { method, token });
      expect(res.status, `${method} ${path} should refuse non-admin`).toBe(403);
    }
  });

  test('flag state decides the surface: off = 404 absent, on = guarded (never 5xx)', async ({ request }) => {
    const member = await provisionVerifiedUser(request, 'hlt006-f');
    const token = await goTrueToken(request, member.email, member.password);
    for (const [method, path, flag] of UNMOUNTED_PROBES) {
      const res = await goFetch(request, path, { method, token });
      expect(res.status, `${method} ${path} (${flag} off) must 404 — got ${res.status}`).toBe(404);
    }
    for (const [method, path, flag] of MOUNTED_ADMIN_PROBES) {
      const res = await goFetch(request, path, { method, token });
      expect([401, 403], `${method} ${path} (${flag} on) must refuse a member`).toContain(res.status);
    }
    for (const [method, path, flag] of MOUNTED_MEMBER_PROBES) {
      const res = await goFetch(request, path, { method, token });
      expect(res.status, `${method} ${path} (${flag} on) must not 5xx`).toBeLessThan(500);
    }
  });
});
