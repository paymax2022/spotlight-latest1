// Trading module admin — Module-KYC (Trading Access Verification) + bypass register.
// Decoupled from the super-app Tier 0-3 (§16B.1). Money in kobo.

export type TradingKycStatus =
  | 'NOT_STARTED' | 'SUBMITTED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'BYPASSED' | 'EXPIRED';

export interface TradingKycRecord {
  user_id: string;
  /**
   * Optional because `kyc.Record` (backend/internal/trading/kyc/service.go) marshals nine fields and
   * none of them is a name or an address: `trading_kyc` stores no profile data. The live review queue
   * therefore has nothing to show here, which is why surfaces render `subjectLabel()` (id fallback)
   * instead of this field directly. Fixtures still populate it — that is a design preview, not a
   * server guarantee, and the split is exactly what hid the "clear" fabrication (see
   * app/admin/trading/_ui.tsx and kyc/honestRendering.test.tsx).
   */
  display_name?: string;
  email_masked?: string;
  status: TradingKycStatus;
  submitted_at: string | null;
  reviewed_at: string | null;
  reviewer_id: string | null;
  reason_code: string | null;
  bypass_expires_at: string | null;
  exposure_cap_kobo: number | null;
  // Documents / screening summary shown in the case detail (masked).
  // Absent on the live plane: `trading_kyc` has no screening columns, so an undefined flag means
  // "nobody assessed it" and must not render as clean. Renders through ScreeningCell().
  sanctions_hit?: boolean;
  pep_hit?: boolean;
  source_of_funds?: string | null;
  risk_flags?: string[];
}

export interface TradingKycEvent {
  event_type: string;
  old_status: string | null;
  new_status: string;
  actor_id: string | null;
  reason: string | null;
  created_at: string;
}

export interface TradingKycReject { reason_code: string; }
export interface TradingKycBypassRequest {
  checker_id: string;        // must differ from the initiating admin (maker)
  reason: string;
  ttl_days: number;          // ≤ 30
  exposure_cap_kobo?: number | null;
}

/**
 * What Go's four KYC write handlers answer — `handler.go`'s `AdminReview`, `AdminApprove`,
 * `AdminReject` and `AdminBypass` each end in `c.JSON(200, gin.H{keySuccess: true, keyStatus: …})`.
 * That is an acknowledgement naming the status the server applied, NOT a `TradingKycRecord`.
 * The distinction is load-bearing for the caller: a page that writes this body into case-record
 * state renders `KYC — undefined` for the frame before it reloads, because the ack has no
 * `display_name`, `email_masked` or screening flags.
 *
 * The promotion writes already had it right — `promoteStrategy`/`demoteStrategy`/`haltStrategy`
 * unwrap `d.stage` and `setReadiness` unwraps `d.strategy` — so this is the KYC half catching up,
 * not a new convention.
 */
export interface TradingWriteAck {
  success: boolean;
  status: TradingKycStatus;
}

/**
 * Mirrors `kyc.Bypass` — the compliance register rows Go serves from `trading_kyc_bypass`.
 * Nine fields: id, user_id, maker_id, checker_id, reason, exposure_cap_kobo, granted_at,
 * expires_at, revoked_at.
 *
 * There used to be an `active: boolean` here, and no code ever read it: `app/admin/trading/bypass/
 * page.tsx` derives the state from `revoked_at` + `expires_at`, which is the only source of truth
 * (Go sweeps BYPASSED → EXPIRED in `kyc.Service.ExpireDue`). A field the server does not send and
 * the client does not read is how a stale "active" badge gets invented later, so it is gone.
 * `display_name` is fixture-only, for the same reason as on `TradingKycRecord`; render it through
 * `subjectLabel()`.
 */
export interface TradingBypassEntry {
  id: string;
  user_id: string;
  display_name?: string;
  maker_id: string;
  checker_id: string;
  reason: string;
  exposure_cap_kobo: number | null;
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
}

/**
 * GET /api/v1/admin/trading/fund/health — the integrity sentinel's last verdict
 * (backend/internal/trading/wallet/sentinel.go, mirrored in
 * public.trading_fund_health).
 *
 * has_verdict is NOT redundant with halted: "nobody has swept" and "the last sweep was
 * clean" are different answers that call for different actions, and the handler's zero
 * FundHealth would otherwise serialize as a clean-looking object. Swept-at is therefore
 * only meaningful when has_verdict is true — the no-verdict payload carries Go's zero
 * time, which must never be rendered as a date.
 *
 * unit_drift, aum_drift_kobo and orphan_kobo are SIGNED: the sign names the short side.
 * The other three are counts of pairings, so they are non-negative.
 *
 * The money windows and the breaker census are typed OPTIONAL although the current handler renders
 * them on every response: frontend-admin and the Go backend ship on separate deploy lanes, so this
 * console can be served against an API that predates those keys. Every one of them therefore has an
 * explicit "this API does not report it" rendering rather than a blank, because a blank row on a
 * risk screen reads as an all-clear.
 */
export interface TradingFundHealth {
  success: boolean;
  has_verdict: boolean;
  halted: boolean;
  /** The sentinel's own triage string — every failed axis, with its counts. */
  reason: string;
  swept_at: string;
  /** A NAV-history write failure. Bookkeeping; it does NOT halt the fund. */
  snapshot_error: string;
  unit_drift: number;
  aum_drift_kobo: number;
  mints_unbacked: number;
  /** Singular on the wire: it mirrors the handler's one-field response key. */
  unposted_obligation: number;
  orphan_legs: number;
  orphan_kobo: number;
  /** The three ABSOLUTE caps. A value of 0 means the platform declared NO such cap. */
  money_limits_kobo?: { day: number; week: number; month: number };
  /**
   * Codes from risk.LossWindowBreaches — the same projection the decision path reports.
   * EMPTY IS NOT AN ALL-CLEAR: on the failure branch the handler answers risk.Codes(nil), so an
   * empty list here also means "the live read failed and no verdict was issued". Read
   * loss_windows_available to tell the two apart.
   */
  money_breaches?: string[];
  breaker_coverage?: TradingBreakerCoverage;
  /** Whether the LIVE FundRiskState read succeeded. false means the windows block is absent. */
  loss_windows_available?: boolean;
  loss_windows_error?: string;
  /** True when NONE of the three windows had a mark of its own — "has anyone been watching". */
  loss_windows_unobserved?: boolean;
  /** OMITTED entirely when loss_windows_available is false; never rendered as zeros. */
  loss_windows?: TradingWindowSet;
}

/**
 * One measured money window — backend/internal/trading/wallet/fundloss.go `LossWindow`.
 *
 * `loss_kobo` is SIGNED and `windowLossKobo` returns <= 0: negative is money lost, and 0 means the
 * fund did not lose. It does NOT mean the fund gained — a profit and a flat fund are the same number
 * on this wire, so a console must never print it with a plus.
 *
 * `covered` is the honesty field: false means no mark existed at or before the window's opening
 * instant, so the figure was taken from the OLDEST mark the fund has and describes less than its own
 * span. When even that is missing (a fund with no marks at all) the handler still serialises the
 * struct: `loss_kobo` 0, `baseline_kobo` 0, and `baseline_as_of` Go's zero time — a zero that means
 * "nobody looked", which must not render as a date or as an all-clear.
 */
export interface TradingLossWindow {
  loss_kobo: number;
  baseline_kobo: number;
  baseline_as_of: string;
  net_flow_kobo: number;
  marks: number;
  covered: boolean;
}

/** The three windows the platform's absolute caps are defined over: 24h, 7d, 30d. */
export interface TradingWindowSet {
  day: TradingLossWindow;
  week: TradingLossWindow;
  month: TradingLossWindow;
}

/**
 * Which circuit breakers this build can actually watch —
 * backend/internal/trading/circuit_coverage.go `breakerCoverageRow`, derived from the adapter the
 * handler holds rather than from a constant.
 *
 * `configured` is the policy an operator signed off, `measured` the subset with a live input, and
 * `unmeasured` carries the missing input in prose so each gap names its own dependency. `wired` is
 * why the list is the length it is: an adapter's own numbers are credited only when it both reports
 * its inputs AND attests that its fills settle money, so a short gap list next to `settles: false`
 * describes a build with nothing connected, not a fund that is safe. `venue: "none"` (nothing
 * installed) and `venue: "noop"` (the reject-all stand-in) answer identically and must stay
 * distinguishable on screen, because they call for different fixes.
 */
export interface TradingBreakerCoverage {
  configured: string[];
  measured: string[];
  unmeasured: { code: string; why: string }[];
  wired: { venue: string; settles: boolean; reports_inputs: boolean };
}

// Wire-shape note: the Go promotion handlers serialize their structs WITHOUT json
// tags, so the API returns PascalCase field names (StrategyID, Stage, …). These
// types match that wire shape so the live fetch path needs no mapping.

export type TradingStage =
  | 'not_promoted' | 'paper' | 'shadow' | 'canary' | 'live' | 'halted';

export interface StrategyPromotion {
  StrategyID: string;
  Stage: TradingStage;
  ValidationPassed: boolean;
  TrackRecordDays: number;
  CircuitTripped: boolean;
  Version: number;
  UpdatedAt: string;
}

export interface PromotionEvent {
  StrategyID: string;
  EventType: string;         // register | promote | demote | halt | readiness
  OldStage: string;
  NewStage: string;
  MakerID: string | null;
  CheckerID: string | null;
  RiskSignedOff: boolean | null;
  LegalSignedOff: boolean | null;
  Reason: string;
  CreatedAt: string;
}

export interface PromoteRequest {
  to_stage: TradingStage;
  maker_id: string;          // must differ from the acting checker (two-person)
  risk_signed_off: boolean;  // required for canary → live
  legal_signed_off: boolean; // required for canary → live
}
export interface ReadinessRequest {
  validation_passed: boolean;
  track_record_days: number;
  circuit_tripped: boolean;
}
export interface DemoteRequest { to_stage: TradingStage; reason: string; }

// The next legal forward rung from a stage (null if off-ladder / already Live).
export function nextStage(s: TradingStage): TradingStage | null {
  switch (s) {
    case 'not_promoted':
    case 'halted':
      return 'paper';
    case 'paper':
      return 'shadow';
    case 'shadow':
      return 'canary';
    case 'canary':
      return 'live';
    default:
      return null;
  }
}
// Canary/Live are real-capital ELIGIBILITY states — even so, this build executes
// nothing (no venue adapter). Used only to render an "eligibility" hint.
export function allowsRealCapital(s: TradingStage): boolean {
  return s === 'canary' || s === 'live';
}
