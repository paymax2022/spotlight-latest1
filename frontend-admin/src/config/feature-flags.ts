/**
 * Admin-console feature flags.
 *
 * WHY THIS FILE EXISTS: frontend-admin had no feature-flag surface at all. Its
 * `NEXT_PUBLIC_*_USE_MOCK` switches (src/config/useMock.ts) choose a DATA SOURCE,
 * they do not enable a feature — and they fail OPEN in dev. The flag the ride-pooling
 * design asks the admin console to mirror
 * (docs/superpowers/specs/2026-12-21-ride-sharing-pooling-design.md §7: "Admin:
 * `featureFlags` entry mirroring `transport()`") lives in the frontend-web BFF at
 * frontend-web/src/lib/feature-flags.ts, where it gates that app's own route handlers.
 * This is the admin-console half of the same rule, with the same read semantics.
 *
 * SEMANTICS — strict, unknown state = OFF. Exactly `=== 'true'` enables a flag.
 * "1" / "yes" / "True" do NOT (docs/ops/admin-pages-to-backend-flags.md: the module
 * registry and the BFF both evaluate strictly, while Go's getEnvBool also accepts
 * 1/yes — a documented divergence). A typo'd name is inert, never accidentally on.
 *
 * ACCESS CONTROL IS NOT HERE. This flag only decides whether the console OFFERS the
 * screen. The authority for every read and write is server-side and independent:
 *   • the Go route group requires an admin session and RBAC slug
 *     `mobility.pooling.view` / `mobility.pooling.manage`
 *     (supabase/migrations/20273000000001_transport_pooling_rbac.sql:4-6),
 *   • the endpoints themselves are only mounted while the backend's
 *     FEATURE_RIDE_POOLING_ENABLED is on, so a flag-off environment answers 404 and the
 *     screens say so,
 *   • app/api/admin-proxy/[...path]/route.ts ALSO refuses `/api/finance/admin/transport/pools*`
 *     with 503 `FEATURE_DISABLED` before it attaches x-admin-api-key or forwards anything
 *     (`poolingDisabledForPath` there). That refusal is real code, not an intention: it is
 *     pinned by app/api/admin-proxy/poolingFlag.test.ts, so this comment cannot rot into
 *     a claim the proxy does not back.
 *
 * NAMING: `NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED` is the browser-visible mirror of the
 * Go flag of the same name minus the prefix (backend/internal/config/config.go registers
 * FEATURE_RIDE_POOLING_ENABLED / _SHADOW / _DISCOVERY). It is NOT covered by
 * scripts/ci/check-prod-flag-parity.sh, which reads frontend-web's flag registry only —
 * no admin-console flag may claim parity coverage from that gate.
 */

/** The strict read. Exported for tests and for callers that already hold the value. */
export function envFlag(raw: string | undefined | null): boolean {
  return raw === 'true';
}

/**
 * Members are camelCase, mirroring frontend-web's `featureFlags` object, so a reader
 * comparing the two planes sees one convention. Each member reads its env var with
 * STATIC property access: Next only inlines `process.env.NEXT_PUBLIC_X` written out in
 * full, so an indirection like `process.env[name]` would silently read `undefined` in
 * the browser bundle and every flag would be permanently off.
 */
export const featureFlags = {
  /** Shared-rides pooling admin console. OFF unless explicitly enabled. */
  pooling: (): boolean => envFlag(process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED),
};

export type FeatureName = keyof typeof featureFlags;

/** The env var behind each member, for docs and the .env.example template. */
export const FEATURE_ENV_VARS: Record<FeatureName, string> = {
  pooling: 'NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED',
};

/** Which flags are currently on, by name — for any "why is this missing" copy. */
export function enabledFeatures(): FeatureName[] {
  return (Object.keys(featureFlags) as FeatureName[]).filter((k) => featureFlags[k]());
}
