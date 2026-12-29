/**
 * Feature flags for the fintech transformation.
 *
 * All flags default to DISABLED (false) when the env var is absent or not
 * exactly 'true'. This is the safe default: unknown state = feature off.
 *
 * Each flag is a function so it re-reads process.env on every call, making
 * flags configurable in tests without module reimport.
 *
 * Usage:
 *   import { featureFlags, requireFeature } from '@/src/lib/feature-flags';
 *   if (!featureFlags.wallet()) return errorResponse('Wallet not available', 503);
 *   // or: requireFeature('wallet'); // throws ApiError(503) if disabled
 *
 * To enable in local dev add to frontend-web/.env.local:
 *   FEATURE_WALLET_ENABLED=true
 */

import { ApiError } from '@/src/lib/api/responses';

function envFlag(varName: string): boolean {
  return process.env[varName] === 'true';
}

/**
 * envFlagDefaultTrue mirrors the Go backend's getEnvBool(key, true):
 * 'true'/'1'/'yes' enable, 'false'/'0'/'no' disable, and ANYTHING else —
 * including unset — resolves to the safe default (enabled). Use only for
 * enforcement flags where "unknown" must mean "enforce", never "skip".
 */
function envFlagDefaultTrue(varName: string): boolean {
  const v = process.env[varName];
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return true;
}

export const featureFlags = {
  /** EPIC 1 & 3 — Wallet, ledger, topup, virtual accounts */
  wallet: () => envFlag('FEATURE_WALLET_ENABLED'),

  /** EPIC 2 — KYC tiers and document verification */
  kyc: () => envFlag('FEATURE_KYC_ENABLED'),

  /** EPIC 3 — Paystack Dedicated Virtual Account auto-provisioning */
  virtualAccounts: () => envFlag('FEATURE_VIRTUAL_ACCOUNTS_ENABLED'),

  /** EPIC 4 — Vote bridge: idempotency fix + KYC gate on vote paths */
  votesBridge: () => envFlag('VOTES_BRIDGE_ENABLED'),

  /** EPIC 5 — Referral codes and ledger rewards (§7A house system) */
  referrals: () => envFlag('FEATURE_REFERRALS_ENABLED'),

  /**
   * Direct Referral Rewards ENGINE — MIRRORS the Go backend's
   * FEATURE_REFERRAL_REWARDS_ENABLED (config.go → FeatureReferralRewardsEnabled
   * gates RegisterReferralRewards at finance_routes.go:468, which mounts the
   * user API at /v1/referrals/* on the ROOT engine, independently of the §7A
   * block above). The BFF proxy /api/v1/referrals/* must gate on THIS flag, not
   * referrals: an environment running the engine without §7A used to answer 503
   * on the Earn hub while its upstream was healthy (same class as E2E-SOC-036).
   */
  referralRewards: () => envFlag('FEATURE_REFERRAL_REWARDS_ENABLED'),

  /** Micro-insurance / Protection module (MyCover + Octamile via gateway) */
  insurance: () => envFlag('FEATURE_INSURANCE_ENABLED'),

  /** Hotel Booking / Stays module (Property Suite, dual-rail supply gateway) */
  stays: () => envFlag('FEATURE_STAYS_ENABLED'),

  /** Top-5 expansion modules (no-new-licence; existing wallet/ledger rails) */
  events: () => envFlag('FEATURE_EVENTS_ENABLED'),
  socialPay: () => envFlag('FEATURE_SOCIAL_PAY_ENABLED'),

  /**
   * P2P escrow marketplace — MIRRORS the Go backend's FEATURE_P2P_MARKET_ENABLED
   * (backend/internal/config/config.go → FeatureP2PMarketEnabled gates
   * RegisterP2PMarket in finance_routes.go, which mounts BOTH /api/finance/p2p/*
   * AND the shared spray engine at /api/finance/p2p/spray*). The BFF routes
   * /api/v1/p2p/* and /api/v1/spray/* must gate on THIS flag, not socialPay:
   * socialPay-off + p2pMarket-on used to 503 healthy upstreams, and
   * socialPay-on + p2pMarket-off proxied into an unmounted 404 (E2E-SOC-036).
   */
  p2pMarket: () => envFlag('FEATURE_P2P_MARKET_ENABLED'),
  savings: () => envFlag('FEATURE_SAVINGS_ENABLED'),
  creators: () => envFlag('FEATURE_CREATORS_ENABLED'),
  loyalty: () => envFlag('FEATURE_LOYALTY_ENABLED'),

  /** Health verticals (marketplace; licensed partners deliver care) */
  health: () => envFlag('FEATURE_HEALTH_ENABLED'),
  healthPharmacy: () => envFlag('FEATURE_HEALTH_PHARMACY_ENABLED'),
  healthLab: () => envFlag('FEATURE_HEALTH_LAB_ENABLED'),
  healthVet: () => envFlag('FEATURE_HEALTH_VET_ENABLED'),

  /** EPIC 6 — Fintech admin RBAC (maker-checker) */
  fintechAdmin: () => envFlag('FEATURE_FINTECH_ADMIN_ENABLED'),

  /**
   * Block 7 — Per-tier daily wallet and vote limits (fail-closed enforcement).
   *
   * DEFAULTS ON — mirrors Go's getEnvBool("FEATURE_TIER_LIMITS_ENABLED", true)
   * in backend/internal/config/config.go and the Iron Rule that every money
   * mutation passes tier checks fail-closed. The two sides diverged on prod:
   * unset meant "enforced" in Go but "bypassed" here, so BFF wallet sends ran
   * with only a balance check while the Go rail enforced tiers (wave-6, M02).
   * Set 'false' only as a deliberate local/dev opt-out — note the Go rail
   * ignores this flag entirely (tiers.Service enforces unconditionally), so an
   * explicit false still leaves Go enforcing.
   */
  tierLimits: () => envFlagDefaultTrue('FEATURE_TIER_LIMITS_ENABLED'),

  /**
   * ADR-042 — let an UNVERIFIED (Tier 0) account pay by card at checkout, under a
   * capped rolling allowance, instead of being refused outright.
   *
   * This relaxes a KYC gate, so it defaults off like every other flag and should
   * only be turned on deliberately.
   *
   * ⚠️ DO NOT ENABLE YET. A ledger-auditor review found blockers that make the
   * relaxation unsafe and non-functional as it stands:
   *   - [FIXED, ADR-045] the card rail credited ledger type 'wallet' while the Go
   *     modules debit 'user_wallet'. One plane now: both mutate 'user_wallet';
   *   - [PARTLY ADDRESSED] the Tier-0 cash-out ban this relaxation depends on
   *     lives behind FEATURE_TIER_LIMITS_ENABLED. Both .env examples now ship it
   *     true, but examples are templates — CONFIRM the real value in the deploy
   *     environment before relying on the ban;
   *   - the funding cap is a read-then-insert with no lock, so concurrent
   *     requests exceed it.
   * See ADR-042 / ADR-043 and the review notes before flipping this.
   */
  checkoutTopupTier0: () => envFlag('FEATURE_CHECKOUT_TOPUP_TIER0'),

  /** Utility bills engine — provider routing, wallet debit, receipts */
  utilityPayments: () => envFlag('FEATURE_UTILITY_PAYMENTS_ENABLED'),

  /**
   * Utility bills pay/validate cutover (migration Phase 2): proxy these two
   * routes to the Go-native money path (backend FEATURE_UTILITY_BILLS_ENABLED)
   * instead of this app's own src/server/utility/service.ts. Independent of
   * utilityPayments — this picks WHICH implementation answers the request, not
   * whether the module is available at all. Off by default; every request
   * falls back to the local implementation whenever this is off, so an unset
   * flag is strictly safe and the cutover stays reversible per-request.
   */
  utilityBillsGoProxy: () => envFlag('FEATURE_UTILITY_BILLS_GO_PROXY_ENABLED'),

  /** Block 10 — Spotlight-to-Spotlight instant wallet transfer */
  walletTransfers: () => envFlag('FEATURE_WALLET_TRANSFERS_ENABLED'),

  /** Block 11 — Wallet-to-bank account transfer via Paystack Transfers */
  walletBankTransfers: () => envFlag('FEATURE_BANK_TRANSFERS_ENABLED'),

  /**
   * Block 12 — Saved beneficiaries for repeat bank transfers.
   *
   * Gates on FEATURE_BANK_TRANSFERS_ENABLED, NOT the retired
   * FEATURE_BENEFICIARIES_ENABLED. Three layers must agree or the module shows
   * as visible while its API 503s (or vice-versa): the Go handler serves
   * /api/finance/transfers/beneficiaries under bankEnabled (handler.go —
   * beneficiaries ride the bank-transfer rail), and platform_modules.env_flag
   * for 'beneficiaries' was corrected to FEATURE_BANK_TRANSFERS_ENABLED by
   * migration 20270320000000 (AUD-OPS-001). The BFF was the odd one out —
   * FEATURE_BENEFICIARIES_ENABLED is now unread everywhere and safe to remove
   * from env files.
   */
  beneficiaries: () => envFlag('FEATURE_BANK_TRANSFERS_ENABLED'),

  /** P3 Lane B — Community groups with wallet-backed dues payments */
  groups: () => envFlag('FEATURE_GROUPS_ENABLED'),

  /** P3 Lane D — Estate access control and private elections */
  estate: () => envFlag('FEATURE_ESTATE_ENABLED'),

  /** ESTD-D027 — maker-checker (two-admin approval) on high-risk estate admin
   * actions + versioned approval thresholds. Mirrors the Go backend's
   * FEATURE_ESTATE_DUAL_CONTROL_ENABLED; with it off the approval routes 503
   * (and the Go routes are not mounted). */
  estateDualControl: () => envFlag('FEATURE_ESTATE_DUAL_CONTROL_ENABLED'),

  /** Paystack-funded (card/bank-transfer) estate dues checkout — the card
   * sibling of the wallet-only /api/v1/estate/dues/[id]/pay. Mirrors the Go
   * backend's FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED
   * (backend/internal/config/config.go), which does not merely disable the
   * handler: finance_routes.go registers those two routes inside
   * `if paystackClient != nil && cfg.Feature…`, so with the flag off the paths
   * are absent from the gin tree and answer 404. The BFF gate is therefore a
   * shape guarantee (a clean 503 instead of a proxied 404), not the only gate. */
  estateDuesPaystackCheckout: () => envFlag('FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED'),

  /** P3 Lane E — Crowdfunding campaigns with escrow and goal tracking */
  crowdfunding: () => envFlag('FEATURE_CROWDFUNDING_ENABLED'),

  /** Card/bank-transfer campaign contributions (issue #5). Mirrors the Go backend's
   * FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED, which gates NEW checkouts only:
   * Go keeps both routes mounted whenever it has a Paystack client and answers the
   * initiate call 404 checkout_disabled, while the status read and the cfcontrib-
   * webhook confirmer stay live so a capture made before a flip-off can still be read
   * and confirmed. So this gate is a shape guarantee (a clean 503 instead of a proxied
   * 404) and the place the option is hidden — not the money gate. The rail never debits
   * a wallet, so the KYC-tier gate does not apply — the rule that rejected
   * FEATURE_CHECKOUT_TOPUP_TIER0 (ADR-042/043). */
  crowdfundingPaystackCheckout: () => envFlag('FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED'),

  /** P3 Lane F — Restaurant and food delivery with rider dispatch */
  restaurant: () => envFlag('FEATURE_RESTAURANT_ENABLED'),

  /** Paystack-funded (card/bank-transfer) food checkout — no wallet, no KYC-tier gate.
   * Mirrors the Go backend's FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED; the Go route
   * itself is ALSO gated (404s when its own flag is off), so this only controls whether
   * the mobile client is offered the option at all. */
  restaurantPaystackCheckout: () => envFlag('FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED'),

  /** P3 Lane G — Telemedicine: doctors, appointments, prescriptions */
  telemedicine: () => envFlag('FEATURE_TELEMEDICINE_ENABLED'),

  /** Provider-facing doctor console (/api/v1/doctor/*) — MIRRORS the Go
   * backend's FEATURE_DOCTOR_ENABLED, which unmounts the whole surface when
   * off. BFF leaf routes under that prefix must check this or they answer
   * validation errors on a dark module (error-shape oracle) while every
   * sibling path correctly 404s upstream. */
  doctor: () => envFlag('FEATURE_DOCTOR_ENABLED'),

  /** Transport — ride-hailing: drivers, trips, fare settlement */
  transport: () => envFlag('FEATURE_TRANSPORT_ENABLED'),

  /** AI Customer Care — chat sessions, AI reply, escalation to agent */
  aiCare: () => envFlag('FEATURE_AICARE_ENABLED'),

  /** P3 Lane H — Wallet-paid votes via Go vote-bridge debit endpoint */
  voteBridge: () => envFlag('FEATURE_VOTE_BRIDGE_ENABLED'),

  /** FX orchestration (/api/v1/fx/*) — the Go mount gate is
   *  FEATURE_FX_ORCHESTRATION_ENABLED; FEATURE_FX_ENABLED gates the legacy
   *  /api/finance/fx mount (a different surface). Kept as a fallback so
   *  deployments that only ever set the legacy var don't 503 — new
   *  deployments should set the orchestration flag (platform_modules.fx
   *  points at it too). */
  fx: () => envFlag('FEATURE_FX_ORCHESTRATION_ENABLED') || envFlag('FEATURE_FX_ENABLED'),

  /** Realtor — property graph, listings, inspections, leases, shortlet, AI assist */
  realtor: () => envFlag('FEATURE_REALTOR_ENABLED'),

  /** Dispute management — users raise tickets; admin resolves */
  disputes: () => envFlag('FEATURE_DISPUTES_ENABLED'),

  /** Post-transaction ratings for doctors, riders, restaurants, etc. */
  ratings: () => envFlag('FEATURE_RATINGS_ENABLED'),

  /** Group / Association membership — dues, directory, meetings, chat, AI notes */
  association: () => envFlag('FEATURE_ASSOCIATION_ENABLED'),

  /**
   * Server-issued OTP codes by email — MIRRORS the Go backend's
   * FEATURE_OTP_EMAIL_ENABLED (backend/internal/config/config.go). While it is
   * off, reset and verification emails carry only Supabase's link/code and
   * code-entry UI that submits to Go's OTP endpoints is an unsatisfiable dead
   * end — surfaces that offer it must hide it (E2E-AUTH-010). Keep the two
   * envs in step when enabling.
   */
  otpEmail: () => envFlag('FEATURE_OTP_EMAIL_ENABLED'),

  /**
   * Film Academy assessment slice (PRD BK-06/07 + BK-10) — the shared question
   * bank, SME review queue, and server-scored exams. Gates the learner
   * /api/academy/exams* surface and the admin /api/admin/academy/questions* +
   * exam-authoring routes. Off by default: the 256 starter questions import as
   * DRAFT and stay non-exam-eligible until SME approval, so an unset flag is
   * strictly safe and the whole plane stays reversible until the bank is reviewed.
   */
  filmAcademyAssessment: () => envFlag('FEATURE_FILM_ACADEMY_ASSESSMENT_ENABLED'),

  /**
   * TMFA topic mastery curriculum (`film_courses` / `film_topics`): the learner
   * path, topic detail, topic quizzes and the admin publication/media console.
   * Separate from the stage-exam flag because the path and teaching articles can
   * be prepared and reviewed before any topic quiz is published. Off by default;
   * every endpoint 503s while unset.
   */
  filmAcademyTopics: () => envFlag('FEATURE_FILM_ACADEMY_TOPICS_ENABLED'),

  /**
   * Film Academy pilot delivery — an audited exception that opens ONE course's
   * sequence for real learners while the curriculum is still unreviewed, so the
   * path, quizzes and holds can be exercised before faculty sign-off. It is not
   * a publication shortcut: it only substitutes for the "topic published" and
   * "reviewed question pool" preconditions, and the service ignores it entirely
   * under NODE_ENV=production. Off by default.
   */
  filmAcademyPilotDelivery: () => envFlag('FEATURE_FILM_ACADEMY_PILOT_DELIVERY_ENABLED'),

  /**
   * Locality villages — the admin CRUD behind /api/admin/villages*, i.e. the only
   * way to curate the village tier of the state -> LGA -> village cascade without
   * shipping a migration per quarter.
   *
   * Deliberately narrower than it looks: this gates the admin curation surface — the
   * writes to /api/admin/villages* and the list read the console needs to show them —
   * not the applicant's reads. The public
   * pickers (/api/registration/villages, /api/registration/lgas) and the locality
   * fields on contests and applications stay ungated, because they widen surfaces
   * that are already live and unflagged — a default-off gate on a read would
   * reproduce the E2E-SOC-036 class of bug (503 to an applicant because of an
   * environment variable that only an admin feature needs). With the flag off an
   * environment simply keeps whatever `public.villages` already holds: uncurated
   * LGAs answer mode=free_text, so nothing anywhere can be blocked by it.
   */
  localityVillages: () => envFlag('FEATURE_LOCALITY_VILLAGES_ENABLED'),
} as const;

export type FeatureName = keyof typeof featureFlags;

/**
 * Throws ApiError(503) when the requested feature flag is disabled.
 * Use at the top of route handlers to gate entire endpoints.
 *
 * Example:
 *   requireFeature('wallet');
 */
export function requireFeature(name: FeatureName): void {
  if (!featureFlags[name]()) {
    throw new ApiError(
      `Feature '${name}' is not available in this environment.`,
      503,
    );
  }
}
