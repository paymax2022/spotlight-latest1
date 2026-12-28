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

/** `trip_pools.close_reason` — the six values the CHECK allows. Five have writers (LAST_SEAT on the last seat leaving, OWNER_CLOSED on an organiser close, ALL_DECLINED, EXPIRED from the sweep, CANCELLED from an admin void); DRIVER_REPLACED is reserved with none, so the console can only ever show it on a hand-written row (audit rank 19). */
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
   * (supabase/migrations/20273000000000_transport_trip_pooling.sql:99-101,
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
  /**
   * No `invites` here, deliberately (audit A-11 / drift D-4): `schemas/Pool` has no
   * `invites` property and `PoolView` (backend/internal/transport/pooling_service.go)
   * serialises no such field — the array exists on `PoolAdminDetail.invites` only, so the
   * detail page reads it from `detail.invites` and nothing may fall back to a pool-level
   * one that the wire never carries.
   */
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
 * They are the six per-pool predicates the backend also counts as Needs-attention
 * rows — `overviewSpecs` in backend/internal/handlers/admin_overview.go registers
 * `pooling-approvals`, `pooling-confirm`, `pooling-settlement`, `pooling-void-hold`,
 * `pooling-dead-ride`, `pooling-escrow-gap` and `pooling-invariant` (group "Travel"),
 * all of them pointing
 * their AttnHref at THIS screen, and poolExceptionRowsSQL in
 * backend/internal/transport/admin_pooling.go names the same conditions per pool.
 * `pooling-approvals` and `pooling-confirm` are the queues'
 * halves of one situation — a seat request that still needs an answer, and one that has
 * every answer but no confirmation — so a pool is in at most one of them.
 * This console RENDERS those rows; it never computes an exception count itself.
 */
export const POOL_EXCEPTION_KINDS = [
  /** A settlement flipped to settled but a participant's money was never posted (D-15). */
  'STRANDED_ESCROW',
  /** reserved_kobo / a hold journal exists with no matching capture at completion (D-16). */
  'HOLD_WITHOUT_CAPTURE',
  /** state = OPEN past join_deadline_at — warn if the sweep has not run, critical if
   *  answered commuters are aboard and only a human can end it. */
  'POOL_OPEN_PAST_JOIN_DEADLINE',
  /** Locked totals disagree with gross = F + Σ bonuses / net = gross − commission (CHECKs). */
  'POOL_ARITHMETIC_MISMATCH',
  /** The trip is cancelled or a no-show while the pool stayed CONFIRMED/IN_TRIP.
   *  Settlement refuses it on purpose, so only a void gets the money back. */
  'POOL_TRIP_NOT_RIDDEN',
  /** The ride went ahead and an approved commuter has no escrow settlement row under
   *  `pool:<pool>:p:<participant>`, so completion refuses and can never succeed. The only
   *  kind here that is not about a pool that has already ended: it fires on CONFIRMED and
   *  IN_TRIP, which is why the wallet rail needs it — those pools look healthy to every
   *  other predicate. */
  'POOL_JOINER_WITHOUT_ESCROW',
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

/**
 * `GET /admin/transport/pools` — a Pool row plus the admin-only additions.
 *
 * This is EXACTLY what `PoolAdminRow` (backend/internal/transport/admin_pooling.go) emits:
 * the embedded `PoolView`, `settlementSummary`, `exceptionCount`. Two consequences the list
 * screen has to obey (audit A-2, A-3):
 *
 *  1. NO `quote`. The list builds every row with `h.p.poolView(nil)` and `PoolView.Quote`
 *     is `json:"quote,omitempty"`, so the key is absent from every list row. Locked
 *     commission and reserved live in `quote`, i.e. on the DETAIL read only — a list
 *     column that reads `row.quote?.commissionKobo` renders `—` for all 50 rows forever.
 *  2. NO `exceptions` array. `PoolAdminRow` has no such field (the detail's
 *     `PoolAdminDetailView.Exceptions` does). `exceptionCount` is the server's own
 *     Needs-attention number, it IS sent, and `null` there means the exception read
 *     failed rather than "zero exceptions".
 */
export type AdminPoolRow = Pool & {
  settlementSummary?: PoolSettlementSummary;
  exceptionCount?: number | null;
};

/**
 * The "Needs attention" cell, as ONE decision so the table cannot invent a count.
 *
 * `null`/absent is NOT zero: the backend nulls `exceptionCount` when its own exception
 * read failed (`excErr != nil` in ListPools), and an ops column that prints 0 there talks
 * an operator out of escalating. Severity is not part of the list payload, so a positive
 * count badges as `pending` (needs a look) and never as `critical` — the detail page is
 * where a kind's severity comes from.
 */
export function exceptionCountCell(count: number | null | undefined): {
  known: boolean;
  count: number | null;
  text: string;
  badge: 'pending' | null;
  title: string;
} {
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    return {
      known: false,
      count: null,
      text: '—',
      badge: null,
      title: 'exceptionCount was not returned — the server\'s own exception read failed for this pool. Unknown, not zero.',
    };
  }
  const n = Math.trunc(count);
  if (n <= 0) {
    return { known: true, count: 0, text: '0', badge: null, title: 'The server found no Needs-attention rows on this pool.' };
  }
  return {
    known: true,
    count: n,
    text: n === 1 ? '1 exception' : `${n} exceptions`,
    badge: 'pending',
    title: 'exceptionCount, as the server computed it. Open the pool for the kinds and their severities.',
  };
}

export type PoolList = { pools?: AdminPoolRow[] };

/**
 * One page of `GET /admin/transport/pools`. The handler always answers both keys —
 * `nextCursor: null` means "this was the last page", so the loop terminates on a value
 * rather than on a missing property.
 */
export type PoolListPage = { pools: AdminPoolRow[]; nextCursor: string | null };

/**
 * What the console shows after following cursors. `truncated` is the honest version of the
 * old silent 50-row ceiling: rows exist that were not fetched, and the screen has to say so
 * instead of rendering a short table that reads like a complete answer.
 *
 * There is deliberately no `reason` here. The list 200 carries `{ pools, nextCursor }` and
 * nothing else — the server has no field explaining a truncated read, so the console derives
 * its one boolean from `nextCursor` and does not pose as quoting a server reason it never got.
 */
export type PoolListResult = {
  pools: AdminPoolRow[];
  truncated: boolean;
  /** `pages < POOL_PAGE_CEILING` ⇒ every row the filters matched came back. */
  pages: number;
  /** Rows per page the server actually used (it clamps `limit` to its own maximum). */
  limit: number | null;
};

/**
 * Query for GET /admin/transport/pools (param names as spelled in the contract —
 * `state`, `tripId`, `exceptionOnly`, `limit`, `cursor` under that path's `parameters:`
 * list). Paging is declared there (`limit` 1..200 default 50, opaque `cursor`) and the
 * handler implements it, so the console sends it (audit A-7). `limit` is clamped by the
 * server to 200; the console asks for that maximum and then follows `nextCursor`.
 */
export type PoolListFilter = {
  state?: PoolState | '';
  tripId?: string;
  /** Contract: `exceptionOnly` (boolean). Brief called it `exception_only`. */
  exceptionOnly?: boolean;
  /** Rows per page the server should return (it clamps to its own maximum of 200). */
  limit?: number;
  /** Opaque continuation token from a previous page's `nextCursor`; echo back unchanged. */
  cursor?: string | null;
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
 * `why` is the operator-facing explanation of the condition, and the pool detail renders
 * it under each badge (`app/admin/transport/pools/[id]/page.tsx`), because a queue that
 * names a fault without saying what to do next is a queue people learn to skip. Two of
 * the six kinds exist *because* the server refuses to act — `POOL_TRIP_NOT_RIDDEN` and
 * `POOL_JOINER_WITHOUT_ESCROW` — so their copy carries the only exit the console has
 * (void), and `poolingAdmin.drift.test.ts` pins that sentence rather than trusting prose.
 *
 * There is deliberately no `overviewKey` here. This file used to carry four
 * (`mobility-pooling-stranded-escrow`, `-hold-without-capture`, `-open-past-deadline`,
 * `-locked-totals`); grep said nothing outside it read the field, and none of those four
 * names is a registry key. A queue name the console invents and nobody consumes is how
 * a console drifts silently: the Operations tiles are built from GET /admin/overview at
 * runtime (src/types/adminOverview.ts), never from a client-side list, and all six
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
    why: 'state = OPEN after join_deadline_at. Two very different causes, and the server names which one it is: with nobody approved, the expiry worker has not closed it and commuters are being shown seats on a ride that is leaving; with an approved seat, the worker skips it on purpose because it holds money, and only confirming or voiding the pool ends it.',
  },
  POOL_ARITHMETIC_MISMATCH: {
    label: 'Locked totals disagree',
    severity: 'critical',
    why: 'gross ≠ F + Σ bonuses, or net ≠ gross − commission_locked — the trip_pools CHECKs should make this impossible, so it means a write bypassed them.',
  },
  POOL_TRIP_NOT_RIDDEN: {
    label: 'Ride called off',
    severity: 'critical',
    why: 'The trip is cancelled or a no-show while the pool stayed CONFIRMED or IN_TRIP, so commuters are holding pledges for a ride that will not happen. Settlement refuses to collect for it deliberately — no commission is captured and no escrow is released to that driver — which means nothing automated will ever move this money. Void the pool to return the holds.',
  },
  POOL_JOINER_WITHOUT_ESCROW: {
    label: 'Seat with no escrow',
    severity: 'critical',
    why: 'The ride went ahead and this commuter’s seat was approved, but no settlement row was ever opened under `pool:<pool>:p:<participant>`, which is the reference the pool sweeper looks up before it can take anybody’s fare. Nothing reserves money when a stranger joins on the wallet or card rail, so completion refuses with "money was never reserved for it" and the pool retries that refusal every tick. What ends it depends on whether anybody boarded: while the pool is CONFIRMED a void is the only exit, and it returns the driver’s commission hold — it does not collect the fare, because there is nothing escrowed to collect. Once the pool is riding, the void rail refuses it (the trip is not dead), so this shape has no console exit at all: it needs the escrow rail WP-C was meant to ship, or a refund after completion.',
  },
};

export function exceptionLabel(kind: PoolExceptionKind): string {
  return POOL_EXCEPTION_ROWS[kind]?.label ?? String(kind).replace(/_/g, ' ');
}

/** The condition in an operator's words, or nothing when the server invented a kind. */
export function exceptionWhy(kind: string): string {
  return POOL_EXCEPTION_ROWS[kind]?.why ?? '';
}

export function exceptionSeverity(e: PoolException): 'critical' | 'warn' {
  return e.severity ?? POOL_EXCEPTION_ROWS[e.kind]?.severity ?? 'warn';
}

/**
 * ── Refusal → operator sentence (audit A-4, A-14) ─────────────────────────────────────
 *
 * ONE copy table for both pooling screens (the list's read failures and the void dialog),
 * because the same 409 used to print "This pool is already SETTLED" whatever the state was.
 * The backend answers 409 / `POOL_STATE_CONFLICT` with messages that name the POOL'S state and,
 * for a riding pool, the state of the TRIP behind it (backend/internal/transport/admin_pooling.go,
 * `poolVoidGate`):
 *   SETTLED           — "this pool is settled — a captured commission goes back through the refund rail, not a void"
 *   CANCELLED         — "this pool was already voided"
 *   IN_TRIP, live     — "this ride is still on the road, so a void is not the way out — the pool settles when the trip completes"
 *   IN_TRIP, finished — "the trip has finished, so this pool settles with it — … the reconciliation sweep owns this step"
 *   IN_TRIP, called off — no refusal: the void IS the exit, and it runs (rank 40)
 *   an older build    — "this pool is %s and cannot be voided"
 * Four answers then, not three. The first two are terminal for a void. A live ride means the
 * operator is looking at a stale read. A finished trip whose pool is still riding is neither:
 * waiting will not resolve it, so it gets its own kind and its own instruction. `retry` says
 * which: `never` removes the affordance, `after-refresh` keeps it and tells them to re-read first.
 *
 * The classifier that picks a kind lives in `src/services/poolingAdminService.ts`
 * (`poolFailureKind`) because it needs the error class this file must not import.
 */
export type PoolFailureKind =
  | 'pool-settled'
  | 'pool-cancelled'
  | 'pool-in-trip'
  | 'pool-settling'
  | 'pool-trip-unreadable'
  | 'pool-state-unknown'
  | 'flag-off'
  | 'forbidden'
  | 'no-session'
  | 'not-found'
  | 'bad-request'
  | 'stale-version'
  | 'unreachable'
  | 'unknown';

export type PoolFailureCopy = {
  title: string;
  /** What happened AND what to do next, in that order. No dead ends. */
  body: string;
  /** An in-console rail the operator can follow. Rendered as a Link, never as a fake button. */
  action?: { href: string; label: string };
  retry: 'never' | 'after-refresh' | 'yes';
};

/**
 * `{perm}` in the body is substituted by `poolFailureCopy` with the slug the failing call
 * actually needs. It cannot be baked into the table: the void needs
 * `mobility.pooling.manage`, the pool reads need `mobility.pooling.view`, and the transport
 * audit rail is gated on the general `mobility.view` — one "missing permission" string with
 * no slug in it is how an operator asks a super admin for the wrong grant. A call site that
 * genuinely cannot name the slug gets that stated, not a blank or a guessed slug.
 */
export function fillPermPlaceholders(copy: PoolFailureCopy, perm: string | null): PoolFailureCopy {
  const at = perm?.trim() || 'a permission this console does not name';
  return {
    ...copy,
    title: copy.title.split('{perm}').join(at),
    body: copy.body.split('{perm}').join(at),
  };
}

export const POOL_FAILURE_COPY: Record<PoolFailureKind, PoolFailureCopy> = {
  'pool-settled': {
    title: 'This pool is already SETTLED — void is not the way out',
    // `settlement.Refund(ctx, settlementID, reason)` (backend/internal/finance/settlement/service.go:532)
    // takes no amount, which is the whole reason this is an escalation and not a click: the rail unwinds
    // an escrow, it cannot return one commuter's share. The pool-awareness of that rail is WP-F's open
    // question and is stated as a limit rather than as a scratch file an operator cannot open.
    body: 'The commission was already captured, so it is revenue and a void cannot undo it. Nothing was changed by this attempt. A settled commission goes back through the refund rail, not a void — and that rail unwinds a whole settlement rather than one seat, so it needs the money owner to decide. Open it with this pool\'s settlement reference; do not void and recreate.',
    action: { href: '/admin/finance/disputes', label: 'Open the refund rail' },
    retry: 'never',
  },
  'pool-cancelled': {
    title: 'This pool was already voided',
    body: 'It is CANCELLED, so the reservation was already released and the reversal rows are already posted — a second void would try to return money that is back. Nothing was changed by this attempt. Open the pool to see who voided it and why.',
    action: { href: '/admin/transport/pools', label: 'Back to the pool list' },
    retry: 'never',
  },
  'pool-in-trip': {
    title: 'This pool is already on the road — a void does not stop a ride',
    body: 'A void ends a pool BEFORE the ride runs, or AFTER it was called off. While the trip is live the state machine owns the exit, so there is nothing to void yet and no second void to try — reload the pool and follow the ride on dispatch. If the trip has since been cancelled or marked a no-show, this dialog is the answer and the void will go through once you reload; if the trip completed, the pool settles with it and the refund rail owns anything after that.',
    action: { href: '/admin/mobility/dispatch', label: 'Follow the trip on dispatch' },
    retry: 'after-refresh',
  },
  // The void refused an IN_TRIP pool whose TRIP is already 'completed'. Nothing here is stale and
  // nothing here is finished: the settlement step is the one that has not landed, and a void would
  // take back a commission the ride has earned. The operator's job is to read the exception queue,
  // not to retry the same dialog — POOL_JOINER_WITHOUT_ESCROW is the shape with no automatic exit
  // at all, and the sweep's retry is the only thing that moves money otherwise.
  'pool-settling': {
    title: 'The trip finished; this pool settles with it, not with a void',
    body: 'The ride is over, so the settlement rail owns this pool: it captures the commission and returns any leftover hold when the sweep next runs. A void would pull back money the ride has already earned, so the service refused it and nothing was changed. Reload the pool; if it is still IN_TRIP after the next sweep tick, read its exceptions — a seat approved with no escrow row behind it has no automatic exit and needs the refund rail or the escrow rail, not this dialog.',
    action: { href: '/admin/transport/pools', label: 'Reload the pool list' },
    retry: 'after-refresh',
  },
  // The void asked the ride whether it was over and the read failed. Distinct from `pool-in-trip`
  // in the only way an operator cares about: `pool-in-trip` is patience (the ride is running and
  // will settle), this one is not — waiting does not repair a broken read, and the console must not
  // send someone to dispatch with "wait for the ride" when the truth is "we cannot see the ride".
  // backend/internal/transport/admin_pooling.go writes it from two places now: the gate's empty-phase
  // case, and VoidPool mapping a failed loadTripPhase onto the same constant.
  'pool-trip-unreadable': {
    title: 'The ride behind this pool could not be read',
    body: 'This pool says commuters are on their way, and voiding a riding pool first has to prove the ride is over — so the service refused rather than guess, and nothing was voided. Retrying this dialog cannot help, because the read is the problem: open the trip on dispatch and read it there. If the trip turns out to be cancelled or a no-show, reload this pool and the void goes through.',
    action: { href: '/admin/mobility/dispatch', label: 'Read the trip on dispatch' },
    retry: 'after-refresh',
  },
  'pool-state-unknown': {
    title: 'The pool is in a state a void cannot act on',
    body: 'The backend refused because of the pool\'s current state rather than anything about the request. Nothing was changed. Reload the pool and read its state before trying again.',
    retry: 'after-refresh',
  },
  'flag-off': {
    title: 'Pooling is switched off in this deployment',
    body: 'The admin proxy refuses pooling traffic while FEATURE_RIDE_POOLING_ENABLED is off, so no money mutation can go through this console here. Nothing was changed.',
    retry: 'never',
  },
  forbidden: {
    title: 'Your role lacks the permission this call needs',
    body: 'This call needs {perm}, and the backend said your role does not hold it — the server, not this console, decides that. Nothing was changed. Signing in again will not help; a super admin has to grant the permission.',
    retry: 'yes',
  },
  'no-session': {
    title: 'Your admin session is not valid',
    body: 'The console could not authenticate this request, so nothing was read or changed. Sign in again and retry.',
    action: { href: '/admin/login', label: 'Sign in' },
    retry: 'after-refresh',
  },
  'not-found': {
    title: 'No pool with that id',
    body: 'The pool does not exist on this environment, or it was deleted. Check the id you came from; nothing was changed.',
    retry: 'yes',
  },
  'bad-request': {
    title: 'The request was refused before it ran',
    body: 'The backend rejected the parameters (for a void, that is the reason field: 3–500 characters, required). Nothing was changed; fix what the message names and send it again.',
    retry: 'yes',
  },
  'stale-version': {
    title: 'Someone else changed this pool first',
    body: 'The pool has moved on since this screen read it. Nothing was changed by this attempt — reload the pool so the numbers, and the state version the retry is keyed by, are the current ones.',
    retry: 'after-refresh',
  },
  unreachable: {
    title: 'Could not reach the pooling service',
    body: 'The request never got an answer, so the effect is unknown rather than absent. Reload the pool before trying any mutation again; the void is keyed by an idempotency header, but nothing here promises the backend deduped it.',
    retry: 'after-refresh',
  },
  // `retry: 'after-refresh'`, not 'yes'. A 500 on this rail does NOT prove nothing happened:
  // VoidPool releases the holds inside one transaction and then re-reads the pool to build the
  // response (admin_pooling.go, after poolTx returns), so a read that fails after the commit answers
  // with a generic 500 while the void has already landed. A plain "try again" label is how a
  // double release gets looked for in the wrong place; the Go side does not dedupe the
  // Idempotency-Key (it records it), so the reload IS the check.
  unknown: {
    title: 'The request was refused',
    body: 'The service answered with a failure this console has no specific wording for, so the raw answer is printed below rather than a guess. Do not assume nothing happened and do not assume it did: reload this pool and read its state and hold trail before sending anything again.',
    action: { href: '/admin/transport/pools', label: 'Reload the pool list' },
    retry: 'after-refresh',
  },
};

/**
 * ── Access states (audit A-13) ─────────────────────────────────────────────────────────
 *
 * The old hook collapsed "no cached profile at all" and "a profile that lacks the slug"
 * into one `denied`, so a logged-out operator was told to ask a super admin for a grant
 * they already had. Five answers now, derived from a PURE function so the branch is a
 * test rather than a screenshot:
 *   flag-off   — the console is not deployed here (no fetch is made)
 *   checking   — nothing has been read yet (never flash a refusal)
 *   signed-out — no usable cached profile: the instruction is SIGN IN (`cache` says whether
 *                the key was absent or unreadable, which are different sentences)
 *   denied     — a real cached profile without `mobility.pooling.view`: ask for the grant
 *   ok         — cached profile holds the read slug
 *
 * THIS IS NOT AUTHZ. `spotlight_admin_user` is a display cache written by
 * src/features/auth/adminAuth.ts and removable by anyone with devtools; Go is the authority
 * on every request. A generous cache cannot buy data — the read comes back 403, which the
 * `poolFailureKind` mapping above turns into the same honest sentence. All this picks is
 * which instruction the operator reads first.
 */
export type PoolAccessState = 'checking' | 'flag-off' | 'signed-out' | 'denied' | 'ok';

/** Exported so a spec can fail when a state is added without copy. */
export const POOL_ACCESS_STATES: PoolAccessState[] = ['checking', 'flag-off', 'signed-out', 'denied', 'ok'];

export type PoolAccess = {
  state: PoolAccessState;
  canView: boolean;
  canManage: boolean;
  /** Why a refusal says what it says; only `ok`/`denied` imply a profile was readable. */
  cache: 'unknown' | 'absent' | 'unreadable' | 'parsed';
};

export const POOL_PERMS = {
  view: 'mobility.pooling.view',
  manage: 'mobility.pooling.manage',
};

/** The localStorage key the auth module writes; named here so the reader has one source. */
export const ADMIN_USER_CACHE_KEY = 'spotlight_admin_user';

/** What the cache read produced, before any permission is consulted. */
export type AdminUserCache = { cache: 'absent' | 'unreadable' | 'parsed'; user: RawAdminUser | null };

/** Loose on purpose: the cache is untrusted input, so its shape is checked, not assumed. */
export type RawAdminUser = { roles?: unknown; permissions?: unknown };

/** Absent, corrupt, or a shape the auth module never writes all count as "no session". */
export function readAdminUserCache(raw: string | null | undefined): AdminUserCache {
  if (raw === null || raw === undefined || raw.trim() === '') return { cache: 'absent', user: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { cache: 'unreadable', user: null };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { cache: 'unreadable', user: null };
  const u = parsed as RawAdminUser;
  if (!Array.isArray(u.roles) || !Array.isArray(u.permissions)) return { cache: 'unreadable', user: null };
  return { cache: 'parsed', user: u };
}

/** `hasPermission` re-implemented over the loose shape, with the same three rules. */
function holds(user: RawAdminUser | null, perm: string): boolean {
  if (!user) return false;
  if ((user.roles as string[]).includes('super-admin')) return true;
  if ((user.permissions as string[]).includes('*')) return true;
  return (user.permissions as string[]).includes(perm);
}

/** The whole access decision, as a pure function of (flag, cache text). */
export function poolAccessFromCache(input: { flagOn: boolean; raw: string | null | undefined }): PoolAccess {
  if (!input.flagOn) return { state: 'flag-off', canView: false, canManage: false, cache: 'unknown' };
  const { cache, user } = readAdminUserCache(input.raw);
  if (cache !== 'parsed') return { state: 'signed-out', canView: false, canManage: false, cache };
  if (!holds(user, POOL_PERMS.view)) return { state: 'denied', canView: false, canManage: false, cache };
  return { state: 'ok', canView: true, canManage: holds(user, POOL_PERMS.manage), cache };
}

/**
 * ── Transport audit feed (audit A-8) ───────────────────────────────────────────────────
 *
 * `GET /api/finance/admin/transport/audit` is the console's only way to read back the row
 * a void writes. Two facts shape the screen, both from the Go side (read-only here:
 * backend/internal/transport/admin_handler.go `AuditFeed`, backend/internal/transport/admin.go
 * `AuditFeed`):
 *   • the rows are SNAKE_CASE (`admin_id`, `entity_type`, `entity_id`, `old_value`,
 *     `new_value`, `reason`, `created_at`) — this is one of the few admin rails that never
 *     went camelCase, so the type says so instead of pretending;
 *   • the read takes NO parameters and is `ORDER BY created_at DESC LIMIT 200` over EVERY
 *     transport entity. The console therefore selects the pool's own rows client-side and
 *     must say that an absence here is not proof of an unaudited void.
 */
export type TransportAuditRow = {
  id?: string;
  admin_id?: string | null;
  action?: string;
  entity_type?: string;
  entity_id?: string | null;
  old_value?: unknown;
  new_value?: unknown;
  /** Free text the operator typed at the time; nullable, and the whole point of the card. */
  reason?: string | null;
  created_at?: string | null;
};

/** The `entity_type` a pool void is written under (`poolAudit(..., "trip_pool", poolID, ...)`). */
export const POOL_AUDIT_ENTITY_TYPE = 'trip_pool';

/** The action name the void posts; anything else in the feed is another operator's edit. */
export const POOL_VOID_AUDIT_ACTION = 'pool.admin_void';

/**
 * A transport-audit read, kept apart from its rows because "no rows" and "no list" are
 * different sentences to an operator. Go answers `{ audit: [...] }` and serialises an empty
 * log as `audit: null`, so a present-but-null key IS the answer "nothing here yet", while an
 * absent key means this build does not serve the shape this screen expects.
 */
export type TransportAuditFeed = {
  rows: TransportAuditRow[];
  /** The endpoint answered with a list-shaped `audit` key (array or null). */
  returned: boolean;
};

/** Newest-first selection of one pool's rows. Exact id match — never a prefix or a contains. */
export function poolAuditRows(rows: TransportAuditRow[] | null | undefined, poolId: string): TransportAuditRow[] {
  if (!Array.isArray(rows)) return [];
  const id = (poolId ?? '').trim();
  if (!id) return [];
  return rows.filter((r) => r && r.entity_type === POOL_AUDIT_ENTITY_TYPE && (r.entity_id ?? '').trim() === id);
}

/**
 * Did the feed come back full? Go's read is a fixed `LIMIT 200` with no filter, so a window
 * of exactly the cap means rows exist that this answer does not contain — which is the
 * difference between "this pool was voided once" and "this pool was voided at least once".
 */
export function auditFeedCapped(rowCount: number | null | undefined): boolean {
  return typeof rowCount === 'number' && Number.isFinite(rowCount) && rowCount >= AUDIT_FEED_WINDOW;
}

/** The hard window the transport audit endpoint returns. Not a console policy — the Go read's own LIMIT. */
export const AUDIT_FEED_WINDOW = 200;
