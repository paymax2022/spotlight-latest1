/**
 * Types for the shared-rides (pooling) admin console.
 *
 * Field names mirror contracts/transport.openapi.yaml `components.schemas`
 * (`Pool`, `PoolQuote`, `PoolParticipant`, `PoolInvite`, `PoolErrorCode`) VERBATIM —
 * that file is the readable detail spec and is owned by the coordinator, so anything
 * this console needs that is not in it is marked CONTRACT GAP below and requested in
 * /tmp/ride/requests/wpF-*.md rather than invented here.
 *
 * MONEY: every amount is an integer kobo (schemas `Money`: type integer / int64). No
 * float ever enters these types and no division happens here — display goes through the
 * app's existing formatter (`nairaFull` in app/admin/mobility/_ui.tsx).
 *
 * PRIVACY (brief §79, D-8): these types deliberately carry NO `pin`, NO token cleartext
 * and NO exact address. The backend does not send them; if a future payload adds one,
 * rendering it here is a defect, not a feature.
 */

export type PoolState = 'OPEN' | 'CONFIRMED' | 'IN_TRIP' | 'SETTLED' | 'CANCELLED';

/** `trip_pools.close_reason` — the six values the CHECK allows. */
export type PoolCloseReason =
  | 'LAST_SEAT'
  | 'OWNER_CLOSED'
  | 'ALL_DECLINED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'DRIVER_REPLACED';

export type ParticipantState = 'PENDING' | 'APPROVED' | 'DECLINED' | 'WITHDRAWN' | 'VOIDED';

export type ParticipantRole = 'primary' | 'joiner';

/** Enum from the migration: it decides which rail the commission rides on (D-4, D-16). */
export type ParticipantPaymentMethod = 'wallet' | 'cash' | 'external';

export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

/**
 * The 12 pooling error codes the fragment's `PoolErrorCode` enum declares, in the
 * contract's order. `src/types/poolingAdmin.drift.test.ts` fails if the two lists
 * diverge, which is how `POOL_COMMISSION_UNFUNDED` (the 402 from the cash-rail
 * commission hold — a KNOWN shortfall the driver can top up) went missing here while
 * mobile and the contract both carried it: a 402 decoded as an unknown code in the
 * console. Do not read it as `POOL_ELIGIBILITY_UNKNOWN`; that one means the balance
 * could not be READ, and the two get opposite operator instructions.
 */
export type PoolErrorCode =
  | 'POOL_NOT_FOUND'
  | 'POOL_NOT_AUTHORIZED'
  | 'POOL_FULL'
  | 'POOL_STALE_VERSION'
  | 'POOL_STATE_CONFLICT'
  | 'POOL_EXPIRED'
  | 'POOL_ROUTE_INFEASIBLE'
  | 'POOL_PAYMENT_METHOD_UNSUPPORTED'
  | 'POOL_CONSENT_REQUIRED'
  | 'POOL_COMMISSION_UNFUNDED'
  | 'POOL_ELIGIBILITY_UNKNOWN'
  | 'POOL_INVITE_INVALID';

/** schemas/PoolParticipant. */
export type PoolParticipantRow = {
  id: string;
  /** Omitted from other members' views; the admin read is the one place it appears. */
  riderId?: string;
  displayName?: string;
  initials?: string;
  role: ParticipantRole;
  state: ParticipantState;
  decision?: 'approved' | 'declined' | null;
  decidedBy?: 'driver' | 'system' | 'rider' | null;
  decidedAt?: string | null;
  /** Metres along the directed route — the leg, not an address. */
  pickupM?: number | null;
  dropoffM?: number | null;
  travelledM?: number | null;
  pickupArea?: string | null;
  dropoffArea?: string | null;
  /** F*d/D, half-up. The reference for the bonus; never collected alone. */
  initialKobo?: number | null;
  /** F*d/S allocation ("base" in the golden fixture). */
  shareKobo?: number | null;
  /** 2000 bps of initialKobo; always 0 for role='primary'. */
  bonusKobo?: number | null;
  /** share + bonus, locked at CONFIRMED. Always > 0. */
  dueKobo?: number | null;
  /** Consent ceiling; a revision above it needs fresh consent. */
  authorisedMaxKobo?: number | null;
  paymentMethod?: ParticipantPaymentMethod;
  settledAt?: string | null;
  /** settlements reference `pool:<poolId>:p:<participantId>` (D-13). */
  receiptRef?: string | null;
  joinedAt?: string;
  leftAt?: string | null;
};

/** schemas/PoolQuote — the deterministic projection of the manifest. */
export type PoolQuote = {
  baseFareKobo?: number;
  routeLengthM?: number;
  grossKobo?: number;
  commissionBps?: number;
  commissionTier?: string;
  /**
   * CONTRACT GAP (naming): the fragment calls this `commissionKobo`; the column is
   * `trip_pools.commission_locked_kobo` and the CHECK is
   * `net_kobo = gross_kobo - commission_locked_kobo`
   * (supabase/migrations/20273000000000_transport_trip_pooling.sql:91-93,
   * `trip_pools_gross_ck` / `trip_pools_net_ck`).
   * This is the LOCKED COMMISSION — what the platform keeps — and it is NOT the same
   * number as `reservedKobo` below. The whole point of the review screen is that an
   * operator can tell the two apart.
   */
  commissionKobo?: number;
  /** Reservation RECORD on the pool row (`trip_pools.reserved_kobo`), not a balance. */
  reservedKobo?: number;
  netKobo?: number;
  primaryDueKobo?: number;
  joinerDueKobo?: number[];
  soloReferenceKobo?: number;
  checksum?: string;
  participants?: PoolParticipantRow[];
};

/** schemas/Pool. */
export type Pool = {
  id: string;
  tripId: string;
  state: PoolState;
  closeReason?: PoolCloseReason | null;
  seatsTotal?: number;
  /** APPROVED members only. */
  seatsTaken?: number;
  /** `vehicles.capacity` as stored — a client-declared number (D-17), shown for audit. */
  capacityRaw?: number | null;
  capacityIncludesDriver?: boolean;
  maxSeatsOffered?: number;
  bonusBps?: number;
  joinDeadlineAt?: string | null;
  maxDetourM?: number;
  maxDetourS?: number;
  consentedAt?: string | null;
  driverConsentedAt?: string | null;
  confirmedAt?: string | null;
  /** Optimistic concurrency token; the void idempotency key is derived from it. */
  stateVersion?: number;
  quote?: PoolQuote;
  /** schemas/PoolInvite — no token, and `url` is never rendered. */
  invites?: PoolInviteRow[];
};

/** schemas/PoolInvite. */
export type PoolInviteRow = {
  id: string;
  poolId?: string;
  createdBy?: string;
  status: InviteStatus;
  expiresAt: string;
  acceptedAt?: string | null;
  /**
   * Creation-only cleartext invite URL. Present in the schema and DELIBERATELY
   * UNRENDERED by this console: an operator can revoke and re-issue, they do not need
   * to read someone's join link.
   */
  url?: string;
};

/**
 * `journalEntries` was a CONTRACT GAP when this file was written — the admin detail 200
 * named it in prose and defined nothing (that request is
 * /tmp/ride/requests/wpF-journal-entries.md). It is declared now:
 * `components.schemas.PoolJournalEntry` + `PoolAdminDetail.journalEntries` in
 * contracts/transport.openapi.yaml, serialised by
 * backend/internal/transport/admin_pooling.go (`PoolJournalEntryView`), whose read
 * defaults to `[]` so an absent array here means an older backend, not an empty trail.
 * Every field of `PoolJournalEntry` stays optional because a partial answer must render
 * "—", never 0.
 *
 * `PoolJournalOperation` is what `operation` actually carries: the LEDGER POSTING TYPES
 * collapsed onto one reference, joined with "/" by `poolOperationLabel`
 * (backend/internal/transport/admin_pooling.go) — a movement reads "DEBIT/CREDIT", a
 * void's reversal "REVERSAL_DEBIT/REVERSAL_CREDIT", and a reference with no leg
 * "UNKNOWN". It is NOT the pooling movement name; `hold` / `capture` / `release` live in
 * `reference` (the D-13 namespace `trip:<tripId>:pool:<poolId>:hold|capture|release:<seq>`
 * built in pool_commission_hold.go:398-407), which the table renders in its own column.
 * The union is documentation — the wire value is a joined pair, hence `| string` below.
 */
export type PoolJournalOperation = 'DEBIT' | 'CREDIT' | 'REVERSAL_DEBIT' | 'REVERSAL_CREDIT' | 'UNKNOWN';

export type PoolJournalEntry = {
  reference?: string;
  operation?: PoolJournalOperation | string;
  amountKobo?: number | null;
  /** Which participant's approval/drop caused this line, when the answer exists. */
  participantId?: string | null;
  /** `commission_hold` standing account vs the driver wallet (D-16). */
  debitAccount?: string | null;
  creditAccount?: string | null;
  idempotencyKey?: string | null;
  createdAt?: string | null;
  /** Server's own verdict on the line; the console never recomputes it. */
  balanced?: boolean | null;
};

/**
 * CONTRACT GAP — the list 200 says "{ pools: [Pool + settlementSummary] }" without
 * defining `settlementSummary`. Requested in wpF-settlement-summary.md.
 */
export type PoolSettlementSummary = {
  /** Console column header. null/absent renders "—", never 0 (UNKNOWN ≠ ZERO). */
  settlementState?: 'NONE' | 'PARTIAL' | 'SETTLED' | 'DISPUTED' | 'UNKNOWN' | string | null;
  participantCount?: number | null;
  settledCount?: number | null;
  settledKobo?: number | null;
  outstandingKobo?: number | null;
  lastSettledAt?: string | null;
};

/**
 * The exception kinds the console knows how to label. Forward-compatible on purpose:
 * an unrecognised `kind` from the server still renders (see exceptionLabel()).
 *
 * They are the four per-pool predicates the backend also counts as Needs-attention
 * rows — `overviewSpecs` in backend/internal/handlers/admin_overview.go:280-329
 * registers `pooling-approvals`, `pooling-settlement`, `pooling-void-hold` and
 * `pooling-invariant` (group "Travel"), all four pointing their AttnHref at THIS
 * screen, and poolExceptionRowsSQL in backend/internal/transport/admin_pooling.go names
 * the same conditions per pool. That request is /tmp/ride/requests/wpF-overview.md.
 * This console RENDERS those rows; it never computes an exception count itself.
 */
export const POOL_EXCEPTION_KINDS = [
  /** A settlement flipped to settled but a participant's money was never posted (D-15). */
  'STRANDED_ESCROW',
  /** reserved_kobo / a hold journal exists with no matching capture at completion (D-16). */
  'HOLD_WITHOUT_CAPTURE',
  /** state = OPEN past join_deadline_at — the expiry worker did not run (D-5 wait timeout). */
  'POOL_OPEN_PAST_JOIN_DEADLINE',
  /** Locked totals disagree with gross = F + Σ bonuses / net = gross − commission (CHECKs). */
  'POOL_ARITHMETIC_MISMATCH',
] as const;

export type PoolExceptionKind = (typeof POOL_EXCEPTION_KINDS)[number] | (string & {});

export type PoolException = {
  kind: PoolExceptionKind;
  severity?: 'critical' | 'warn';
  detail?: string;
  amountKobo?: number | null;
  participantId?: string | null;
  detectedAt?: string | null;
};

export type PoolDetail = {
  pool?: Pool;
  quote?: PoolQuote;
  participants?: PoolParticipantRow[];
  journalEntries?: PoolJournalEntry[];
  exceptions?: PoolException[];
  invites?: PoolInviteRow[];
};

/** GET /admin/transport/pools — a Pool row plus the admin-only additions. */
export type AdminPoolRow = Pool & {
  settlementSummary?: PoolSettlementSummary;
  exceptions?: PoolException[];
  exceptionCount?: number | null;
};

export type PoolList = { pools?: AdminPoolRow[] };

/**
 * Query for GET /admin/transport/pools (param names as spelled in the fragment —
 * `state`, `tripId`, `exceptionOnly` under that path's `parameters:` list). No paging
 * fields, because the fragment declares none: see
 * /tmp/ride/requests/wpF-list-query-params.md.
 */
export type PoolListFilter = {
  state?: PoolState | '';
  tripId?: string;
  /** Fragment: `exceptionOnly` (boolean). Brief called it `exception_only`. */
  exceptionOnly?: boolean;
};

/** POST /admin/transport/pools/{id}/void — 200 body. */
export type PoolVoidResult = {
  pool?: Pool;
  releasedKobo?: number | null;
};

/** POST /pools/{id}/void body: `reason` is REQUIRED, minLength 3 / maxLength 500
 * (`requestBody.content.application/json.schema` under that path). */
export const VOID_REASON_MIN = 3;
export const VOID_REASON_MAX = 500;

/** Every state the filter dropdown offers, in ladder order. */
export const POOL_STATES: PoolState[] = ['OPEN', 'CONFIRMED', 'IN_TRIP', 'SETTLED', 'CANCELLED'];
export const PARTICIPANT_STATES: ParticipantState[] = [
  'PENDING',
  'APPROVED',
  'DECLINED',
  'WITHDRAWN',
  'VOIDED',
];

/**
 * Copy + severity for each exception kind — the two fields the pool screens render, via
 * exceptionLabel() / exceptionSeverity() in app/admin/transport/pools.
 *
 * `why` travels with the row but is NOT rendered yet: it is the operator-facing
 * explanation of the condition, and a badge title is its natural home. That is a UI
 * follow-up, not a naming defect — unlike a registry key, `why` is prose this console
 * owns, so nothing upstream can rename it out from under it.
 *
 * There is deliberately no `overviewKey` here. This file used to carry four
 * (`mobility-pooling-stranded-escrow`, `-hold-without-capture`, `-open-past-deadline`,
 * `-locked-totals`); grep said nothing outside it read the field, and none of those four
 * names is a registry key. A queue name the console invents and nobody consumes is how
 * a console drifts silently: the Operations tiles are built from GET /admin/overview at
 * runtime (src/types/adminOverview.ts), never from a client-side list, and all four
 * pooling rows link INTO this screen rather than out of it, so there was nothing honest
 * to wire the value to. The kind → queue correspondence is stated in the comment above
 * and pinned by src/types/poolingAdmin.drift.test.ts, which fails if a `pooling-*` key
 * literal reappears here without existing in the backend registry.
 */
export const POOL_EXCEPTION_ROWS: Record<string, { label: string; severity: 'critical' | 'warn'; why: string }> = {
  STRANDED_ESCROW: {
    label: 'Stranded escrow',
    severity: 'critical',
    why: 'A settlement row says settled while a participant posting was skipped — that money is parked in the escrow account with no error surfaced (design D-15).',
  },
  HOLD_WITHOUT_CAPTURE: {
    label: 'Hold without capture',
    severity: 'critical',
    why: 'A commission hold exists on the driver wallet with no capture at completion, so the driver is short a balance the platform never took (design D-16).',
  },
  POOL_OPEN_PAST_JOIN_DEADLINE: {
    label: 'Pool open past join deadline',
    severity: 'warn',
    why: 'state = OPEN after join_deadline_at: the expiry worker did not close it, so commuters are still being shown seats on a ride that is leaving.',
  },
  POOL_ARITHMETIC_MISMATCH: {
    label: 'Locked totals disagree',
    severity: 'critical',
    why: 'gross ≠ F + Σ bonuses, or net ≠ gross − commission_locked — the trip_pools CHECKs should make this impossible, so it means a write bypassed them.',
  },
};

export function exceptionLabel(kind: PoolExceptionKind): string {
  return POOL_EXCEPTION_ROWS[kind]?.label ?? String(kind).replace(/_/g, ' ');
}

export function exceptionSeverity(e: PoolException): 'critical' | 'warn' {
  return e.severity ?? POOL_EXCEPTION_ROWS[e.kind]?.severity ?? 'warn';
}
