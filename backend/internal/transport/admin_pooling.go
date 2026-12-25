package transport

// The ADMIN pooling rail (WP-C2). Contracts declares three operations here
// (list / detail / void) and the admin console's screen renders a fourth thing this
// file owns: the pool's LEDGER JOURNAL, which the fragment names `journalEntries`
// and which no Go code produced before this file — the screen therefore showed
// "this endpoint does not return journalEntries yet".
//
// Nothing here invents a number. Every field is a projection of a stored row:
//
//   - settlementSummary ← trip_pool_participants (paid_at / due_kobo) plus the
//     pool's own capture leg on ledger_entries;
//   - journalEntries    ← ledger_entries joined to ledger_accounts, collapsed to one
//     row per reference (the balanced pair WP-B posts);
//   - exceptions        ← the same four predicates the Operations queue registers in
//     internal/handlers/admin_overview.go's pooling rows, expressed per pool.
//
// D-13 is why the ledger read is shaped the way it is. A pool's money legs live in
// the TRIP reference namespace (`trip:<tripId>:pool:<poolId>:hold|capture|release:<seq>`)
// and are ledger-only, so nothing may claim them with a bare `trip:<id>%` sweep. An
// admin read therefore anchors on BOTH ids, and both are proven UUIDs before they are
// embedded in a LIKE pattern — isPoolID's reasoning applies verbatim: inside a
// pattern, % and _ are still wildcards even when the value is a bind parameter.
//
// Nullable is load-bearing. Every summary field is nullable and `exceptionCount`
// distinguishes "zero" from "the read failed": a console that shows 0 where the truth
// is unknown talks an operator out of an escalation.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"spotlight/backend/internal/transport/pooling"
)

// ─── wire shapes (contracts/transport.openapi.yaml, read-only) ───────────────

// PoolJournalEntryView is contracts PoolJournalEntry: one collapsed reference and its
// balanced verdict. `Operation` lists the ledger types as posted (a hold and a capture
// are DEBIT/CREDIT, a release is the REVERSAL_* pair), so an operator reads the
// primitive, not a label this package invented.
type PoolJournalEntryView struct {
	Reference      string     `json:"reference"`
	Operation      string     `json:"operation"`
	AmountKobo     *int64     `json:"amountKobo"`
	ParticipantID  *string    `json:"participantId"`
	DebitAccount   *string    `json:"debitAccount"`
	CreditAccount  *string    `json:"creditAccount"`
	IdempotencyKey string     `json:"idempotencyKey"`
	CreatedAt      *time.Time `json:"createdAt"`
	Balanced       *bool      `json:"balanced"`
}

// PoolSettlementSummaryView is contracts PoolSettlementSummary — DERIVED, never
// stored, and every field nullable, because UNKNOWN is not zero.
type PoolSettlementSummaryView struct {
	SettlementState  *string    `json:"settlementState"`
	ParticipantCount *int       `json:"participantCount"`
	SettledCount     *int       `json:"settledCount"`
	SettledKobo      *int64     `json:"settledKobo"`
	OutstandingKobo  *int64     `json:"outstandingKobo"`
	LastSettledAt    *time.Time `json:"lastSettledAt"`
}

// PoolExceptionView is contracts PoolException. The kinds are the four the schema
// enumerates and the Operations queue already counts; `Detail` never carries a PIN, an
// invite token or an exact address (brief §79).
type PoolExceptionView struct {
	Kind          string     `json:"kind"`
	Severity      *string    `json:"severity"`
	Detail        *string    `json:"detail"`
	AmountKobo    *int64     `json:"amountKobo"`
	ParticipantID *string    `json:"participantId"`
	DetectedAt    *time.Time `json:"detectedAt"`
}

// PoolAdminRow is one line of the admin list: the Pool projection with its derived
// settlement state and exception count.
type PoolAdminRow struct {
	PoolView
	SettlementSummary PoolSettlementSummaryView `json:"settlementSummary"`
	ExceptionCount    *int                      `json:"exceptionCount"`
}

// PoolAdminDetailView is contracts PoolAdminDetail — the field set the console renders,
// including `invites`, which the prose promise omitted and WP-F filed as a gap. `url`
// is empty here by construction: only the SHA-256 is stored, so the cleartext link
// exists at creation and nowhere else.
//
// No field is omitempty. The contract requires only `pool`, but a key that appears and
// disappears between responses is a screen that renders a blank cell one release and a
// crash the next: `quote` is emitted as null rather than vanishing, on the same
// "null ≠ absent" rule that makes exceptionCount nullable-but-present.
type PoolAdminDetailView struct {
	Pool              *PoolView                 `json:"pool"`
	Quote             *PoolQuoteView            `json:"quote"`
	Participants      []PoolParticipantView     `json:"participants"`
	Invites           []PoolInviteView          `json:"invites"`
	SettlementSummary PoolSettlementSummaryView `json:"settlementSummary"`
	JournalEntries    []PoolJournalEntryView    `json:"journalEntries"`
	Exceptions        []PoolExceptionView       `json:"exceptions"`
	ExceptionCount    *int                      `json:"exceptionCount"`
}

// PoolAdminListQuery is the decoded list request.
type PoolAdminListQuery struct {
	State         string
	TripID        string
	ExceptionOnly bool
	Limit         int
	Cursor        string
}

const (
	// poolAdminDefaultLimit / poolAdminMaxLimit are the contract's paging bounds.
	poolAdminDefaultLimit = 50
	poolAdminMaxLimit     = 200
	// poolJournalCap bounds one pool's ledger read. A pool posts at most one journal
	// per admission plus one capture, so a page this large means something is wrong —
	// it is a guard, not a paging scheme, and saying so beats silent truncation.
	poolJournalCap = 200
)

// The five settlement states the contract enumerates, as constants so a rename in the
// enum is a compile error here rather than a string that stops matching.
const (
	poolAdminSettleNone     = "NONE"
	poolAdminSettlePartial  = "PARTIAL"
	poolAdminSettleSettled  = "SETTLED"
	poolAdminSettleDisputed = "DISPUTED"
	poolAdminSettleUnknown  = "UNKNOWN"
)

// poolMemberAgg is one pool's participant-side settlement aggregate. `approved` is the
// population that owes money: only an APPROVED seat carries a fare the platform must
// collect, so the settlement state is measured against it, while `total` stays every seat
// ever requested — the console's members column answers "how many asked", not "how many
// owe", and the two differ for every pool where someone asked and was never accepted.
type poolMemberAgg struct {
	total       int
	approved    int
	settled     int
	settledKobo int64
	lastSettled *time.Time
}

// poolExceptionRow is a named Needs-attention row plus the pool it belongs to.
type poolExceptionRow struct {
	poolID string
	PoolExceptionView
}

// ─── the exception predicates, in one place ──────────────────────────────────

// poolExceptionSQL is the boolean form of the six Needs-attention kinds, written
// against the alias `q` (public.trip_pools). The list uses it to FILTER, the detail
// uses poolExceptionRowsSQL to NAME each row, and both derive from the same six
// conditions on purpose, so a queue an operator can see and a pool they are shown
// cannot drift. Each condition is also registered as a `pooling-*` row in
// internal/handlers/admin_overview.go's overviewSpecs — the contract's PoolException
// description makes that a requirement ("a screen nobody can see is not a guard"), and
// docs/ops/admin-needs-attention-standard.md ledges the same keys.
const poolExceptionSQL = `(
		   (q.state = 'OPEN' AND q.join_deadline_at IS NOT NULL AND q.join_deadline_at < NOW())
		OR (q.state IN ('SETTLED','CANCELLED') AND q.reserved_kobo > 0)
		OR (q.state <> 'OPEN' AND (q.gross_kobo IS NULL OR q.commission_locked_kobo IS NULL
		        OR q.net_kobo IS NULL OR q.net_kobo <> q.gross_kobo - q.commission_locked_kobo
		        OR q.gross_kobo < q.fare_kobo))
		OR (q.state IN ('SETTLED','CANCELLED') AND EXISTS (
		        SELECT 1 FROM public.trip_pool_participants m
		         WHERE m.pool_id = q.id AND m.role = 'joiner' AND m.decision = 'approved'
		           AND m.due_kobo IS NOT NULL AND m.receipt_ref IS NULL))
		-- The ride behind a live pool was called off. Nothing else here matches this shape:
		-- a healthy CONFIRMED pool has intact totals, no receipt gaps and is not OPEN, so
		-- without this disjunct the settlement guard's refusal (pool_settlement.go's
		-- ErrPoolTripNotRidden) would be the only evidence it ever happened, in a log.
		OR (q.state IN ('CONFIRMED','IN_TRIP') AND EXISTS (
		        SELECT 1 FROM public.trips t
		         WHERE t.id = q.trip_id AND t.phase IN ('cancelled','no_show')))
		-- A live pool of a ride that WAS taken, on a rail that reserves money, carrying an
		-- approved commuter no escrow was ever opened for. The disjunct states the whole
		-- condition rather than a looser shape of it: poolAdminListSQL filters on this text
		-- and poolExceptionRowsSQL below labels the rows, so if the filter were the
		-- "CONFIRMED pool with an approved joiner" summary, every wallet pool would arrive in
		-- the exception-only list with no exception named under it — a count the operator
		-- cannot explain is the drift this pair exists to prevent.
		OR (q.state IN ('CONFIRMED','IN_TRIP') AND EXISTS (
		        SELECT 1 FROM public.trip_pool_participants m
		         WHERE m.pool_id = q.id AND m.role = 'joiner' AND m.state = 'APPROVED'
		           AND m.paid_at IS NULL
		           AND NOT EXISTS (SELECT 1 FROM public.settlements se
		                    WHERE se.reference = 'pool:' || q.id::text || ':p:' || m.id::text)
		           AND EXISTS (SELECT 1 FROM public.trips tt
		                    WHERE tt.id = q.trip_id AND tt.phase NOT IN ('cancelled','no_show')
		                      AND tt.payment_method <> 'cash')))
	)`

// poolExceptionRowsSQL names the same six conditions per row so the console can render
// a kind, a severity and a human sentence. $1 is the page's pool ids.
const poolExceptionRowsSQL = `
		SELECT q.id::text, 'POOL_OPEN_PAST_JOIN_DEADLINE', 'warn',
		       'the join window shut at ' || to_char(q.join_deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') ||
		       ' and the pool is still OPEN, so the expiry worker has not run',
		       q.reserved_kobo, NULL::text, q.updated_at
		  FROM public.trip_pools q
		 WHERE q.id = ANY($1::uuid[]) AND q.state = 'OPEN'
		   AND q.join_deadline_at IS NOT NULL AND q.join_deadline_at < NOW()
		   AND NOT EXISTS (SELECT 1 FROM public.trip_pool_participants m
		                    WHERE m.pool_id = q.id AND m.role = 'joiner' AND m.state = 'APPROVED')
		UNION ALL
		-- The same window-closed fact, but this pool has commuters who were ALREADY
		-- approved, so the expiry worker did run and deliberately left it alone: it never
		-- closes a pool with money behind it. Saying "the worker has not run" here sends the
		-- operator to a cron job instead of to the void button, and the pool sits unrideable
		-- with its driver hold parked. Same kind, different sentence and severity — the
		-- contract's enum is not this row's to extend.
		SELECT q.id::text, 'POOL_OPEN_PAST_JOIN_DEADLINE', 'critical',
		       'the join window shut at ' || to_char(q.join_deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') ||
		       ' with ' || (SELECT count(*)::int FROM public.trip_pool_participants m
		                      WHERE m.pool_id = q.id AND m.role = 'joiner' AND m.state = 'APPROVED') ||
		       ' approved seat(s) and the pool never confirmed: the expiry worker skips pools that hold money, so void it or the ride is lost',
		       q.reserved_kobo, NULL::text, q.updated_at
		  FROM public.trip_pools q
		 WHERE q.id = ANY($1::uuid[]) AND q.state = 'OPEN'
		   AND q.join_deadline_at IS NOT NULL AND q.join_deadline_at < NOW()
		   AND EXISTS (SELECT 1 FROM public.trip_pool_participants m
		                 WHERE m.pool_id = q.id AND m.role = 'joiner' AND m.state = 'APPROVED')
		UNION ALL
		SELECT q.id::text, 'HOLD_WITHOUT_CAPTURE', 'critical',
		       'reserved_kobo is ' || q.reserved_kobo || ' on a ' || lower(q.state) ||
		       ' pool: commission is parked with no ride left to capture it',
		       q.reserved_kobo, NULL::text, q.updated_at
		  FROM public.trip_pools q
		 WHERE q.id = ANY($1::uuid[]) AND q.state IN ('SETTLED','CANCELLED') AND q.reserved_kobo > 0
		UNION ALL
		SELECT q.id::text, 'POOL_ARITHMETIC_MISMATCH', 'critical',
		       'the locked totals disagree with gross = fare + bonuses / net = gross - commission',
		       q.commission_locked_kobo, NULL::text, q.updated_at
		  FROM public.trip_pools q
		 WHERE q.id = ANY($1::uuid[]) AND q.state <> 'OPEN'
		   AND (q.gross_kobo IS NULL OR q.commission_locked_kobo IS NULL OR q.net_kobo IS NULL
		        OR q.net_kobo <> q.gross_kobo - q.commission_locked_kobo
		        OR q.gross_kobo < q.fare_kobo)
		UNION ALL
		SELECT q.id::text, 'STRANDED_ESCROW', 'critical',
		       'an approved seat has due money and no receipt after the pool ended',
		       m.due_kobo, m.id::text, COALESCE(m.left_at, m.decided_at, m.joined_at)
		  FROM public.trip_pool_participants m
		  JOIN public.trip_pools q ON q.id = m.pool_id
		 WHERE q.id = ANY($1::uuid[]) AND q.state IN ('SETTLED','CANCELLED')
		   AND m.role = 'joiner' AND m.decision = 'approved'
		   AND m.due_kobo IS NOT NULL AND m.receipt_ref IS NULL
		UNION ALL
		-- The ride behind a live pool was called off, and settlement will not touch it.
		-- pool_settlement.go's settlePool refuses a 'cancelled'/'no_show' trip on purpose
		-- (ErrPoolTripNotRidden): captureCommission would book the driver's commission as
		-- revenue for a journey nobody made, and the escrow release would pay each
		-- commuter's pledge out to that driver. The refusal keeps the pool exactly as it is
		-- — CONFIRMED, pledged, retried every sweep tick, loudly logged — which means the
		-- only way OUT is a human with the void dialog. No other kind matches it: a healthy
		-- CONFIRMED pool has intact totals, no receipt gap, and is not OPEN.
		SELECT q.id::text, 'POOL_TRIP_NOT_RIDDEN', 'critical',
		       'the trip is ' || t.phase || ' while this pool stayed ' || lower(q.state) || ' with ' ||
		       q.reserved_kobo || ' kobo pledged: settlement refuses to collect for a ride nobody rode, ' ||
		       'so void the pool to return the holds',
		       q.reserved_kobo, NULL::text, q.updated_at
		  FROM public.trip_pools q
		  JOIN public.trips t ON t.id = q.trip_id
		 WHERE q.id = ANY($1::uuid[]) AND q.state IN ('CONFIRMED','IN_TRIP')
		   AND t.phase IN ('cancelled','no_show')
		UNION ALL
		-- The other way a live pool can never settle: the ride happened, and the money for
		-- a stranger's seat was never reserved. settlePool resolves each contributing
		-- participant's escrow BY REFERENCE — pool:<pool>:p:<participant>
		-- (pool_settlement.go:60), looked up in findPoolSettlement at :1003 against
		-- public.settlements, status 'escrowed' or 'settled'. No production code inserts a
		-- row under that reference: pool_settlement.go:899-900 calls it "the pool-namespaced
		-- escrow WP-C opened at approval", and WP-C never shipped; the journal comment
		-- at poolJournalSQL below admits the namespace "is empty today". So on any
		-- rail that is not cash, the lookup misses, findPoolSettlement's primary-rider
		-- fallback at :935 cannot help a joiner, and settlePool returns "money was never
		-- reserved for it" (:911) — the pool keeps its state, the sweep retries forever,
		-- and the only trace is a log line. cashFunded() (== payment_method = 'cash',
		-- :116) takes the receipt branch at :881 instead and needs no settlement row, so a
		-- cash seat is not an exception; dead rides are POOL_TRIP_NOT_RIDDEN above, and are
		-- excluded here so one pool is never two lines of work for the same ride.
		SELECT q.id::text, 'POOL_JOINER_WITHOUT_ESCROW', 'critical',
		       'this seat was approved for ' || m.due_kobo || ' kobo and no settlement row named ' ||
		       'pool:' || q.id || ':p:' || m.id || ' was ever opened, so nothing is reserved to ' ||
		       'collect at completion: ' ||
		       CASE WHEN q.state = 'CONFIRMED'
		            THEN 'a void from this console is the only exit, and it returns every hold'
		            ELSE 'this pool is already riding, and a void does not stop a ride that was never '
		                 || 'called off — finishing it needs the escrow rail WP-C was '
		                 || 'meant to ship, or the refund rail after completion'
		       END,
		       m.due_kobo, m.id::text, COALESCE(m.decided_at, m.joined_at)
		  FROM public.trip_pool_participants m
		  JOIN public.trip_pools q ON q.id = m.pool_id
		  JOIN public.trips t ON t.id = q.trip_id
		 WHERE q.id = ANY($1::uuid[]) AND q.state IN ('CONFIRMED','IN_TRIP')
		   AND t.phase NOT IN ('cancelled','no_show')
		   AND t.payment_method <> 'cash'
		   AND m.role = 'joiner' AND m.state = 'APPROVED' AND m.paid_at IS NULL
		   AND NOT EXISTS (SELECT 1 FROM public.settlements se
		                    WHERE se.reference = 'pool:' || q.id::text || ':p:' || m.id::text)
		 ORDER BY 1, 2`

// poolJournalSQL reads one pool's ledger trail out of the append-only entries table.
//
// Both of D-13's namespaces are read, PREFIX-ANCHORED, and only after poolJournal has
// proven both ids to be UUIDs: inside a LIKE pattern, % and _ are still wildcards even when
// the value arrives as a bind parameter, so an unguarded `trip:%` sweep could hand another
// trip's money to this pool's screen.
//
//	trip:<tripId>:pool:<poolId>:%   the hold / capture / release legs WP-B posts
//	pool:<poolId>:%                 D-13's reserved pool namespace
//
// The second is empty today — no pooling code writes a settlement row under it — and is
// read anyway, so a namespace added later shows up in the admin trail instead of vanishing
// from it. $1 trip, $2 pool, $3 cap.
const poolJournalSQL = `
		SELECT e.reference, e.type, e.amount_kobo, COALESCE(a.type,'unknown'),
		       e.idempotency_key, (e.created_at AT TIME ZONE 'UTC'),
		       NULLIF(e.metadata->>'participant_id','')
		  FROM public.ledger_entries e
		  JOIN public.ledger_accounts a ON a.id = e.account_id
		 WHERE e.reference LIKE ('trip:' || $1 || ':pool:' || $2 || ':%')
		    OR e.reference LIKE ('pool:' || $2 || ':%')
		 ORDER BY e.created_at, e.reference, e.type
		 LIMIT $3`

// poolAdminListSQL is the page query, kept as a package-level constant so the live-DB test
// can run the exact text production runs against the real schema (the poolNearbySQL
// discipline).
//
// created_at DESC, id DESC with a row-value seek: the pair is unique, so a pool created in
// the same statement as the last one seen can be neither skipped nor shown twice (the same
// shape as the scheduled-bookings list). $1 state, $2 trip, $3 exceptionOnly, $4/$5 cursor,
// $6 limit.
const poolAdminListSQL = `
		SELECT ` + poolRowCols + `,
		       (q.created_at AT TIME ZONE 'UTC') AS created_at_utc
		  FROM public.trip_pools q
		 WHERE ($1::text IS NULL OR q.state = $1)
		   AND ($2::uuid IS NULL OR q.trip_id = $2)
		   AND (NOT $3::bool OR ` + poolExceptionSQL + `)
		   AND ($4::timestamptz IS NULL OR (q.created_at, q.id) < ($4::timestamptz, $5::uuid))
		 ORDER BY q.created_at DESC, q.id DESC
		 LIMIT $6`

// ─── GET /admin/transport/pools ──────────────────────────────────────────────
// ListPools pages pools newest-first with their derived settlement state. An empty page
// is a valid answer, not an error, and every derived field is null when its own read
// failed rather than when the pool has no money — the contract's "null ≠ 0" rule,
// which is what makes the console's "—" mean something.
func (a *AdminService) ListPools(ctx context.Context, in PoolAdminListQuery) ([]PoolAdminRow, *string, error) {
	limit := in.Limit
	if limit <= 0 {
		limit = poolAdminDefaultLimit
	}
	if limit > poolAdminMaxLimit {
		limit = poolAdminMaxLimit
	}
	state := strings.ToUpper(strings.TrimSpace(in.State))
	if state != "" && !isPoolState(state) {
		return nil, nil, codedErr(http.StatusBadRequest, CodeInvalidState, "unknown pool state "+state)
	}
	tripID, err := poolTripParam(in.TripID)
	if err != nil {
		return nil, nil, err
	}
	cursorAt, cursorID, err := decodePoolCursor(in.Cursor)
	if err != nil {
		return nil, nil, codedErr(http.StatusBadRequest, CodeInvalidState, "that page cursor is not one this endpoint issued")
	}

	rows, err := a.svc.db.Query(ctx, poolAdminListSQL, state, tripID, in.ExceptionOnly, cursorAt, cursorID, limit)
	if err != nil {
		return nil, nil, fmt.Errorf("transport: pooling admin: list pools: %w", err)
	}
	type listed struct {
		p       *poolRow
		created time.Time
	}
	var hits []listed
	for rows.Next() {
		p := &poolRow{}
		var l listed
		if err := rows.Scan(append(poolScanArgs(p), &l.created)...); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("transport: pooling admin: scan pool row: %w", err)
		}
		l.p = p
		hits = append(hits, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("transport: pooling admin: list pools: %w", err)
	}
	if len(hits) == 0 {
		return []PoolAdminRow{}, nil, nil
	}

	ids := make([]string, 0, len(hits))
	refs := make([]poolCaptureRef, 0, len(hits))
	for _, h := range hits {
		ids = append(ids, h.p.ID)
		refs = append(refs, poolCaptureRef{poolID: h.p.ID, tripID: h.p.TripID})
	}
	counts, countsOK := a.poolParticipantAggregates(ctx, a.svc.db, ids)
	captured, capturedOK := a.poolCapturedKobo(ctx, a.svc.db, refs)
	excs, excErr := a.poolExceptions(ctx, a.svc.db, ids)
	excCount, excHasCritical := groupPoolExceptions(ids, excs, excErr)

	out := make([]PoolAdminRow, 0, len(hits))
	for _, h := range hits {
		row := PoolAdminRow{PoolView: h.p.poolView(nil)}
		var agg poolMemberAgg
		if countsOK {
			agg = counts[h.p.ID]
		}
		row.SettlementSummary = poolSettlementSummary(poolSummaryInput{
			p:           h.p,
			agg:         agg,
			aggOK:       countsOK,
			capsOK:      capturedOK,
			captured:    captured[h.p.ID],
			hasCritical: excHasCritical[h.p.ID],
			excOK:       excErr == nil,
		})
		if excErr == nil {
			n := excCount[h.p.ID]
			row.ExceptionCount = &n
		}
		out = append(out, row)
	}
	var next *string
	if len(hits) == limit {
		last := hits[len(hits)-1]
		next = poolStr(encodePoolCursor(last.created, last.p.ID))
	}
	return out, next, nil
}

// poolParticipantAggregates answers "how many seats, how many paid" for a page in ONE
// grouped read. ok=false means the read failed, which the caller must show as UNKNOWN
// rather than as an empty settlement.
func (a *AdminService) poolParticipantAggregates(ctx context.Context, ex poolExecutor, poolIDs []string) (map[string]poolMemberAgg, bool) {
	ids, err := poolUUIDs(poolIDs)
	if err != nil {
		return nil, false
	}
	const q = `
		SELECT m.pool_id::text,
		       count(*)::int,
		       count(*) FILTER (WHERE m.state = 'APPROVED')::int,
		       count(*) FILTER (WHERE m.paid_at IS NOT NULL)::int,
		       COALESCE(SUM(m.due_kobo) FILTER (WHERE m.paid_at IS NOT NULL), 0)::bigint,
		       MAX(m.paid_at)
		  FROM public.trip_pool_participants m
		 WHERE m.pool_id = ANY($1::uuid[])
		 GROUP BY m.pool_id`
	rows, err := ex.Query(ctx, q, ids)
	if err != nil {
		return nil, false
	}
	defer rows.Close()
	out := map[string]poolMemberAgg{}
	for rows.Next() {
		var id string
		var m poolMemberAgg
		var last *time.Time
		if err := rows.Scan(&id, &m.total, &m.approved, &m.settled, &m.settledKobo, &last); err != nil {
			return nil, false
		}
		m.lastSettled = utcPtr(last)
		out[id] = m
	}
	if rows.Err() != nil {
		return nil, false
	}
	return out, true
}

// poolCaptureRef is one pool's capture-leg reference coordinate.
type poolCaptureRef struct {
	poolID string
	tripID string
}

// poolCapturedKobo reads each pool's capture leg. The reference is spelled out in
// full (`trip:<tripId>:pool:<poolId>:capture`), so this read involves no wildcard at
// all and no other trip's row can be pulled in — D-13's discipline applied to a page.
//
// It counts the DEBIT leg only. `ledger_entries.amount_kobo` is always positive and the
// direction comes from `type` (ledger/service.go:486), and PostJournal writes TWO rows per
// capture — DEBIT on AccountCommissionHold and CREDIT on paymax_revenue, both under this
// reference — so an unfiltered SUM returns twice the kobo that was captured. The figures
// this feeds are `settlementState` and `outstandingKobo = locked − captured`. Without the
// filter a completed pool reads captured = 2 × locked, which today hides itself twice over:
// poolOutstandingKobo clamps the resulting negative to 0, and the SETTLED verdict asks
// `captured >= locked`, which a doubled figure satisfies even when nothing was captured at
// all. So the visible symptom is nothing, and that is exactly why the filter belongs here
// rather than in a clamp: the number is a money figure that the console shows and a future
// verdict may compare, and it would be wrong the whole time.
func (a *AdminService) poolCapturedKobo(ctx context.Context, ex poolExecutor, refs []poolCaptureRef) (map[string]int64, bool) {
	byRef := map[string]string{}
	plain := make([]string, 0, len(refs))
	for _, r := range refs {
		if !isPoolID(r.poolID) || !validTripRef(r.tripID) {
			continue
		}
		ref := poolCaptureReference(r.tripID, r.poolID)
		plain = append(plain, ref)
		byRef[ref] = r.poolID
	}
	if len(plain) == 0 {
		return map[string]int64{}, true
	}
	const q = `
		SELECT e.reference, COALESCE(SUM(e.amount_kobo), 0)::bigint
		  FROM public.ledger_entries e
		 WHERE e.reference = ANY($1::text[])
		   AND e.type = 'DEBIT'
		 GROUP BY e.reference`
	rows, err := ex.Query(ctx, q, plain)
	if err != nil {
		return nil, false
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var ref string
		var kobo int64
		if err := rows.Scan(&ref, &kobo); err != nil {
			return nil, false
		}
		if id, ok := byRef[ref]; ok {
			out[id] += kobo
		}
	}
	if rows.Err() != nil {
		return nil, false
	}
	return out, true
}

// poolExceptions returns the named Needs-attention rows for a page of pools.
func (a *AdminService) poolExceptions(ctx context.Context, ex poolExecutor, poolIDs []string) ([]poolExceptionRow, error) {
	if len(poolIDs) == 0 {
		return nil, nil
	}
	ids, err := poolUUIDs(poolIDs)
	if err != nil {
		return nil, err
	}
	rows, err := ex.Query(ctx, poolExceptionRowsSQL, ids)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling admin: exception rows: %w", err)
	}
	defer rows.Close()
	var out []poolExceptionRow
	for rows.Next() {
		var (
			r        poolExceptionRow
			kind     string
			severity string
			detail   string
			amount   *int64
			part     *string
			detected *time.Time
		)
		if err := rows.Scan(&r.poolID, &kind, &severity, &detail, &amount, &part, &detected); err != nil {
			return nil, fmt.Errorf("transport: pooling admin: scan exception row: %w", err)
		}
		r.Kind = kind
		r.Severity = poolStr(severity)
		r.Detail = poolStr(detail)
		r.AmountKobo = amount
		r.ParticipantID = part
		r.DetectedAt = utcPtr(detected)
		out = append(out, r)
	}
	return out, rows.Err()
}

// groupPoolExceptions turns exception rows into the two answers the console needs:
// how many per pool (a count, nullable upstream) and whether any is critical (which is
// what makes a settlement DISPUTED). A failed read leaves both maps empty and the
// caller reports UNKNOWN.
func groupPoolExceptions(ids []string, excs []poolExceptionRow, err error) (map[string]int, map[string]bool) {
	counts := map[string]int{}
	critical := map[string]bool{}
	if err != nil {
		return counts, critical
	}
	for _, e := range excs {
		counts[e.poolID]++
		if e.Severity != nil && *e.Severity == "critical" {
			critical[e.poolID] = true
		}
	}
	return counts, critical
}

// ─── GET /admin/transport/pools/{id} ─────────────────────────────────────────

// PoolDetail is the whole picture for one pool: the frozen row, the manifest the engine
// prices from it, the invites still live, the settlement summary, the LEDGER JOURNAL and
// the Needs-attention rows.
//
// The journal is read from ledger_entries rather than reconstructed from
// trip_pools.reserved_kobo, because the column is a record of a reservation and the
// journal is the money: a pool whose two disagree is exactly the case an operator came
// to look at, and a projection of the column would hide it.
func (a *AdminService) PoolDetail(ctx context.Context, poolID string) (*PoolAdminDetailView, error) {
	p, err := a.svc.loadPoolByID(ctx, a.svc.db, poolID)
	if err != nil {
		return nil, err
	}
	members, err := a.svc.poolParticipants(ctx, a.svc.db, p.ID)
	if err != nil {
		return nil, err
	}
	q, err := quoteRunOf(p, members)
	if err != nil {
		return nil, err
	}
	// identified=true: the admin plane is the one reader that gets rider ids, which is
	// what makes a support conversation about a specific seat possible at all.
	view := quoteViewOf(p, q, members, poolViewer{userID: "admin", identified: true, fullNames: true, paymentMethod: p.paymentMethod}, nil)
	pool := p.poolView(view)

	invites, err := a.poolInvites(ctx, a.svc.db, p.ID)
	if err != nil {
		return nil, err
	}
	journal, journalErr := a.poolJournal(ctx, a.svc.db, p)
	excs, excErr := a.poolExceptions(ctx, a.svc.db, []string{p.ID})
	agg, aggOK := a.poolParticipantAggregates(ctx, a.svc.db, []string{p.ID})
	caps, capsOK := a.poolCapturedKobo(ctx, a.svc.db, []poolCaptureRef{{poolID: p.ID, tripID: p.TripID}})

	out := &PoolAdminDetailView{
		Pool:           &pool,
		Quote:          view,
		Participants:   view.Participants,
		Invites:        invites,
		JournalEntries: []PoolJournalEntryView{},
		Exceptions:     []PoolExceptionView{},
	}
	if journalErr == nil {
		// A failed journal read must not fail the whole detail (the manifest is still
		// worth seeing) and must not read as an empty trail either: the summary below
		// carries the reason.
		out.JournalEntries = journal
	}
	var critical bool
	for _, e := range excs {
		if e.Severity != nil && *e.Severity == "critical" {
			critical = true
			break
		}
	}
	out.SettlementSummary = poolSettlementSummary(poolSummaryInput{
		p:           p,
		agg:         agg[p.ID],
		aggOK:       aggOK,
		capsOK:      capsOK,
		captured:    caps[p.ID],
		hasCritical: critical,
		excOK:       excErr == nil,
	})
	if excErr == nil {
		n := len(excs)
		out.ExceptionCount = &n
		for _, e := range excs {
			out.Exceptions = append(out.Exceptions, e.PoolExceptionView)
		}
	}
	return out, nil
}

// poolInvites lists a pool's invitations for the operator. `url` stays empty: the
// cleartext token was never stored, so nobody can re-derive it — which is the point.
func (a *AdminService) poolInvites(ctx context.Context, ex poolExecutor, poolID string) ([]PoolInviteView, error) {
	rows, err := ex.Query(ctx, `SELECT `+inviteCols+`
		 FROM public.trip_pool_invites WHERE pool_id=$1 ORDER BY created_at DESC`, poolID)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling admin: invites of %s: %w", poolID, err)
	}
	defer rows.Close()
	out := []PoolInviteView{}
	for rows.Next() {
		var r inviteRow
		if err := rows.Scan(&r.ID, &r.PoolID, &r.CreatedBy, &r.Status, &r.ExpiresAt, &r.AcceptedAt, &r.CreatedAt); err != nil {
			return nil, fmt.Errorf("transport: pooling admin: scan invite of %s: %w", poolID, err)
		}
		out = append(out, r.view(""))
	}
	return out, rows.Err()
}

// poolJournal reads a pool's ledger trail and collapses each reference's two legs into
// one row: an operator thinks in movements ("₦500 was held"), and the pair is what makes
// the movement balanced. A reference whose legs do not net is reported balanced=false
// rather than hidden — that IS the exception.
//
// Which namespaces are read, and why both are prefix-anchored behind a UUID check, is
// documented on poolJournalSQL itself; this function is the guard that makes that anchoring
// safe and the fold that makes it readable.
func (a *AdminService) poolJournal(ctx context.Context, ex poolExecutor, p *poolRow) ([]PoolJournalEntryView, error) {
	if !isPoolID(p.ID) || !validTripRef(p.TripID) {
		return nil, pooling.NewError(pooling.CodeNotFound, "no pool with that id")
	}
	rows, err := ex.Query(ctx, poolJournalSQL, p.TripID, p.ID, poolJournalCap)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling admin: journal of %s: %w", p.ID, err)
	}
	defer rows.Close()

	// The fold follows the ledger's own sign rule (ledger/repository.go:127):
	// CREDIT / REVERSAL_DEBIT read +balance, DEBIT / REVERSAL_CREDIT read −balance.
	// The −balance side of a reference is that movement's debit account, whichever of
	// the two posting primitives produced it.
	type leg struct {
		account string
		amount  int64
		credit  bool
		typ     string
		key     string
	}
	type group struct {
		legs    []leg
		created time.Time
		part    *string
		key     string
	}
	groups := map[string]*group{}
	var order []string
	for rows.Next() {
		var (
			ref, accType, typ, key string
			amount                 int64
			created                time.Time
			part                   *string
		)
		if err := rows.Scan(&ref, &typ, &amount, &accType, &key, &created, &part); err != nil {
			return nil, fmt.Errorf("transport: pooling admin: scan journal leg: %w", err)
		}
		g := groups[ref]
		if g == nil {
			g = &group{created: created, key: key}
			groups[ref] = g
			order = append(order, ref)
		}
		debitSide := typ == "DEBIT" || typ == "REVERSAL_CREDIT"
		g.legs = append(g.legs, leg{account: accType, amount: amount, credit: !debitSide, typ: typ, key: key})
		if created.Before(g.created) {
			g.created = created
		}
		if part != nil && g.part == nil {
			g.part = part
		}
		// The debit leg is the one whose key the caller of PostJournal minted first;
		// for a reversal pair the REVERSAL_DEBIT key is the counterpart. Either way the
		// operator gets A key, not a concatenation of both.
		if !debitSide {
			g.key = key
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling admin: journal of %s: %w", p.ID, err)
	}

	out := make([]PoolJournalEntryView, 0, len(order))
	for _, ref := range order {
		g := groups[ref]
		var debited, credited int64
		var debitAcc, creditAcc *string
		ops := map[string]bool{}
		for _, l := range g.legs {
			ops[l.typ] = true
			if l.credit {
				credited += l.amount
				if creditAcc == nil {
					creditAcc = poolStr(l.account)
				}
			} else {
				debited += l.amount
				if debitAcc == nil {
					debitAcc = poolStr(l.account)
				}
			}
		}
		amount := debited
		if amount == 0 {
			amount = credited
		}
		balanced := len(g.legs) >= 2 && debited == credited && debited > 0
		out = append(out, PoolJournalEntryView{
			Reference:      ref,
			Operation:      poolOperationLabel(ops),
			AmountKobo:     poolInt64(amount),
			ParticipantID:  g.part,
			DebitAccount:   debitAcc,
			CreditAccount:  creditAcc,
			IdempotencyKey: g.key,
			CreatedAt:      poolTime(g.created),
			Balanced:       &balanced,
		})
	}
	return out, nil
}

// poolOperationLabel names a movement by the ledger types that were posted, in a fixed
// order, so a hold, a capture and a release are three different strings and a replay of
// any one of them is not.
func poolOperationLabel(types map[string]bool) string {
	var parts []string
	for _, t := range []string{"DEBIT", "CREDIT", "REVERSAL_DEBIT", "REVERSAL_CREDIT"} {
		if types[t] {
			parts = append(parts, t)
		}
	}
	if len(parts) == 0 {
		return "UNKNOWN"
	}
	return strings.Join(parts, "/")
}

// poolSummaryInput is what one pool's settlement answer is derived from, with a bool
// beside every read that can fail — because "0" and "unknown" are different facts.
type poolSummaryInput struct {
	p           *poolRow
	agg         poolMemberAgg
	aggOK       bool
	capsOK      bool
	captured    int64
	hasCritical bool
	excOK       bool
}

// poolSettlementSummary is the single rule behind both the list's column and the
// detail's summary. A failed read is UNKNOWN with the money fields left null; a pool
// with nothing settled is NONE; a pool with a critical exception is DISPUTED whoever it
// is, because the platform cannot vouch for the number it is showing.
func poolSettlementSummary(in poolSummaryInput) PoolSettlementSummaryView {
	sum := PoolSettlementSummaryView{}
	if in.aggOK {
		sum.ParticipantCount = poolInt(in.agg.total)
		sum.SettledCount = poolInt(in.agg.settled)
		sum.SettledKobo = poolInt64(in.agg.settledKobo)
		sum.LastSettledAt = in.agg.lastSettled
	}
	if in.capsOK {
		sum.OutstandingKobo = poolOutstandingKobo(in.p, in.captured)
	}
	state := poolAdminSettleUnknown
	switch {
	case !in.aggOK || !in.capsOK || !in.excOK:
	case in.hasCritical:
		state = poolAdminSettleDisputed
	case in.p.State == "OPEN" || in.p.State == "CONFIRMED":
		// The ride has not been settled yet, by definition.
		state = poolAdminSettleNone
	case in.captured > 0 && in.agg.settled > 0:
		// Every seat that OWES money is settled and the whole locked commission is
		// captured. Measured against `approved`, not `total`: a request that was never
		// accepted owes nothing, so a pool that rode out with an unanswered request on it
		// is fully settled — comparing against every seat ever requested would hold such a
		// pool at PARTIAL forever, which is the ordinary case, not the exceptional one.
		if in.agg.settled >= in.agg.approved &&
			(in.p.CommissionLockedKobo == nil || in.captured >= *in.p.CommissionLockedKobo) {
			state = poolAdminSettleSettled
		} else {
			state = poolAdminSettlePartial
		}
	case in.captured > 0 || in.agg.settled > 0:
		state = poolAdminSettlePartial
	default:
		state = poolAdminSettleNone
	}
	sum.SettlementState = poolStr(state)
	return sum
}

// poolOutstandingKobo is the contract's own definition — locked minus captured —
// clamped at zero, because a pool cannot owe back more than it locked. A pool that never
// locked anything (still OPEN) reports null, not 0: there is no settled commission to be
// outstanding.
func poolOutstandingKobo(p *poolRow, captured int64) *int64 {
	if p.CommissionLockedKobo == nil {
		return nil
	}
	v := *p.CommissionLockedKobo - captured
	if v < 0 {
		v = 0
	}
	return poolInt64(v)
}

// ─── POST /admin/transport/pools/{id}/void ───────────────────────────────────

// poolUnreadableRideRefusal is the void's answer when the ride behind a riding pool cannot be
// read. It is one constant because two places have to say it: the gate, for a caller that hands
// in the empty phase, and the handler, for the read that actually failed. The sentence carries no
// trip id and no state token — respondPoolErr writes `reason` straight into the body's `error`
// field, so anything interpolated here is printed to an operator (rank 13) and, on a uuid, would
// print an identifier that means nothing without the database open.
const poolUnreadableRideRefusal = "the ride behind this pool could not be read, so nothing is being voided"

// errPoolTripUnreadable marks a loadTripPhase failure as "the ride was not readable" rather than
// "the request was malformed". Wrapped, so the pgx cause still reaches the log and errors.Is still
// answers; unwrapped, respondPoolErr would answer 500 with httperr's generic sentence, and an
// operator clicking void on a riding pool would read "something went wrong" for what is really
// "we cannot see the ride this pool belongs to".
var errPoolTripUnreadable = errors.New("transport: pooling: the ride behind this pool could not be read")

// poolVoidGate is the void's state policy as one pure decision, so it can be pinned without a
// database: it returns the pool states cancelPoolTx may lawfully move FROM, or the sentence the
// operator reads instead. An empty fromStates means "refuse with refusal".
//
// tripPhase is only consulted for IN_TRIP, and it is the SAME predicate settlement uses to
// refuse (poolTripIsDead, pool_settlement.go:438) rather than a second list of phases invented
// here: the void is admissible for a riding pool exactly when the money rail has already decided
// the ride will never settle. A pool in any state this function has not been told about is
// refused rather than guessed at, because a void moves money.
func poolVoidGate(state, tripPhase string) (fromStates []string, refusal string) {
	switch state {
	case "OPEN", "CONFIRMED":
		return poolPreRideStates, ""
	case "IN_TRIP":
		if poolTripIsDead(tripPhase) {
			return poolDeadRideStates, ""
		}
		// The ride went ahead. Say which half of "wait" the operator is in, because the two need
		// different patience: a ride still under way settles when it finishes, and a finished trip
		// whose pool is still riding means the settlement step has not landed. The second is the
		// shape POOL_JOINER_WITHOUT_ESCROW raises (see poolExceptionRowsSQL), and it is why this
		// branch stays a refusal even though the console's own sentence for it names a void: on
		// any rail that is not cash, the escrow row a completion needs was never shipped (WP-C),
		// so the sweep retries forever — and widening the void to cover it would let an operator
		// cancel a commission the ride has already earned, seconds before the sweep captures it.
		// That decision belongs to the money owner, not to this gate.
		switch tripPhase {
		case string(PhaseCompleted):
			return nil, "the trip has finished, so this pool settles with it — a void would take back money the ride earned, and the reconciliation sweep owns this step"
		case "":
			return nil, poolUnreadableRideRefusal
		default:
			return nil, "this ride is still on the road, so a void is not the way out — the pool settles when the trip completes"
		}
	case "SETTLED":
		return nil, "this pool is settled — a captured commission goes back through the refund rail, not a void"
	case "CANCELLED":
		return nil, "this pool was already voided"
	default:
		return nil, fmt.Sprintf("this pool's state (%s) is not one a void can act on", state)
	}
}

// loadTripPhase reads the one trips column the void needs. The FK at
// 20273000000000_transport_trip_pooling.sql:34 is `trip_id NOT NULL … ON DELETE CASCADE`, so a
// pool with no trip row cannot exist; a miss here is a broken read, not a missing ride, and it
// is returned as an error rather than answered with a guess that would authorise a money move.
//
// The error joins errPoolTripUnreadable because VoidPool's caller renders refusals by error type:
// a pooling.Error answers with its own sentence, anything else is a generic 500. The gate's third
// IN_TRIP answer ("could not be read") therefore needs this join to be reachable at all, and the
// admin console's pool-trip-unreadable copy keys on that sentence (frontend-admin
// src/services/poolingAdminService.ts, stateConflictKind).
func (s *Service) loadTripPhase(ctx context.Context, ex poolExecutor, tripID string) (string, error) {
	var phase string
	if err := ex.QueryRow(ctx, `SELECT phase FROM public.trips WHERE id=$1`, tripID).Scan(&phase); err != nil {
		return "", fmt.Errorf("%w: trip %s: %w", errPoolTripUnreadable, tripID, err)
	}
	return phase, nil
}

// VoidPool is the human exit for a pool the state machine cannot leave by itself. It
// runs the SAME edge as A's close and the driver's decline — s.cancelPoolTx — because a
// voided pool must look identical to an expired one in the settlement sweep, the admin
// queue and the ledger: members VOIDED, unanswered requests DECLINED by 'system',
// invites EXPIRED, every outstanding hold released by balanced reversal entries under
// one key per (pool, seq).
//
// It never deletes money history. The releases are new REVERSAL_* rows with their own
// references, so the original hold lines survive underneath them — which is why the
// detail screen keeps showing a voided pool's whole trail.
//
// A SETTLED pool is refused: its commission has already moved to revenue, and the way
// back from there is the existing refund rail, not a void. A CANCELLED pool is refused
// too, because a second void would post a second release for money already returned.
//
// An IN_TRIP pool is refused WHILE ITS RIDE IS LIVE and voided when it is dead, because the
// two cases need opposite answers. A riding pool has commuters in the car: nothing here may
// dismantle the ride they are on, and the pool settles on its own when the trip completes.
// A pool whose trip is cancelled or no_show can never complete, so settlement refuses it
// forever (poolTripIsDead → ErrPoolTripNotRidden, pool_settlement.go:438 and :829) and the
// hold stays parked — which is the exact row this console already raises as the critical
// exception POOL_TRIP_NOT_RIDDEN and the exact advice it prints under it: "void the pool to
// return the holds" is what admin_pooling.go's own exception sentence says (see
// poolExceptionRowsSQL at :269-278). Before rank 13 of the 2026-12-25 audit put the
// IN_TRIP edge into the handover rail no pool could reach this state, so that sentence and
// this guard could not disagree; now they can, and they must not.
//
// A riding pool whose trip CANNOT BE READ is the third answer, and it is a 409 rather than the 500
// an unmapped error gets, because the two send an operator to different places: a 500 says retry the
// console, a 409 with this sentence says go and look at the ride. It is never answered with the live
// or completed sentence, either — those assert something about the trip this read could not establish.
//
// The pooling feature flag gates this route's MOUNT, not its logic (design §7:
// FEATURE_RIDE_POOLING_ENABLED "gates route mounting"). Nothing in the admin rail calls
// poolFeatureEnabled, and that is deliberate: turning the feature off stops NEW pooled
// rides, it cannot make the money an existing pool still parks disappear, and an operator
// on an instance where the rail is mounted must be able to reach a pool that predates the
// rollout. With the flag fully off the reconcile sweep is the other exit, which is what
// the rollback runbook relies on.
func (a *AdminService) VoidPool(ctx context.Context, adminID, poolID, reason, idemKey string) (*PoolView, int64, error) {
	reason = strings.TrimSpace(reason)
	if len(reason) < 3 {
		return nil, 0, codedErr(http.StatusBadRequest, CodeInvalidState, "a void needs a reason of at least 3 characters")
	}
	if len(reason) > 500 {
		return nil, 0, codedErr(http.StatusBadRequest, CodeInvalidState, "that void reason is too long (500 characters)")
	}
	if _, err := uuid.Parse(poolID); err != nil {
		return nil, 0, pooling.NewError(pooling.CodeNotFound, "no pool with that id")
	}

	var released int64
	err := a.svc.poolTx(ctx, poolID, func(tx pgx.Tx) error {
		p, err := a.svc.loadPoolByID(ctx, tx, poolID)
		if err != nil {
			return err
		}
		// A riding pool's answer depends on the ride, so read it — inside the pool's advisory lock,
		// and on a phase table where 'cancelled' and 'no_show' have no outgoing edges at all
		// (model.go:47-55), which means a dead ride cannot come back to life between this read and
		// the CAS below. The worst a race can do is make this attempt refuse, which the operator
		// re-reads.
		phase := ""
		if p.State == "IN_TRIP" {
			phase, err = a.svc.loadTripPhase(ctx, tx, p.TripID)
			if err != nil {
				// Not a 500 with a generic sentence, and not a guess that the ride is live: this is the
				// gate's own third answer, so the operator gets the one fact they can act on — the read
				// failed, nothing was voided, go and look at the ride. The pgx cause is kept by the join
				// and reaches the log below.
				if errors.Is(err, errPoolTripUnreadable) {
					log.Printf("[transport] POOL_VOID_RIDE_UNREADABLE pool=%s err=%v", poolID, err)
					return pooling.NewError(pooling.CodeStateConflict, "%s", poolUnreadableRideRefusal)
				}
				return err
			}
		}
		from, refusal := poolVoidGate(p.State, phase)
		if len(from) == 0 {
			return pooling.NewError(pooling.CodeStateConflict, "%s", refusal)
		}
		members, err := a.svc.poolParticipants(ctx, tx, poolID)
		if err != nil {
			return err
		}
		q, err := quoteRunOf(p, members)
		if err != nil {
			return err
		}
		// close_reason carries 'CANCELLED': the column's CHECK is a closed set the
		// contract shares, and it is the one value that means "an operator stopped it".
		// The operator's own words go to the audit row, verbatim, which is what the
		// contract asks for and why a void with no reason is refused, not defaulted.
		got, err := a.svc.cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, "CANCELLED", adminID, reason, from)
		if err != nil {
			return err
		}
		released = got
		return poolAudit(ctx, tx, adminID, "pool.admin_void", poolID,
			map[string]any{"state": p.State, "reserved_kobo": p.ReservedKobo},
			map[string]any{"state": "CANCELLED", "released_kobo": got,
				"idempotency_key": strings.TrimSpace(idemKey)}, reason)
	})
	if err != nil {
		return nil, 0, err
	}
	p2, err := a.svc.loadPoolByID(ctx, a.svc.db, poolID)
	if err != nil {
		return nil, 0, err
	}
	m2, err := a.svc.poolParticipants(ctx, a.svc.db, poolID)
	if err != nil {
		return nil, 0, err
	}
	q2, err := quoteRunOf(p2, m2)
	if err != nil {
		return nil, 0, err
	}
	view := quoteViewOf(p2, q2, m2, poolViewer{userID: adminID, identified: true, fullNames: true, paymentMethod: p2.paymentMethod}, nil)
	pool := p2.poolView(view)
	return &pool, released, nil
}

// ─── small shared bits ───────────────────────────────────────────────────────

// validTripRef guards the trip id before it is embedded in a LIKE pattern, for the same
// reason isPoolID guards the pool id: a wildcard inside a pattern still wilds.
func validTripRef(tripID string) bool {
	_, err := uuid.Parse(tripID)
	return err == nil
}

func isPoolState(s string) bool {
	switch s {
	case "OPEN", "CONFIRMED", "IN_TRIP", "SETTLED", "CANCELLED":
		return true
	}
	return false
}

// poolTripParam accepts a trip filter only as a UUID: an unknown filter is the
// contract's empty page, and a malformed one is a client bug worth a 400.
func poolTripParam(s string) (*string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil
	}
	if _, err := uuid.Parse(s); err != nil {
		return nil, codedErr(http.StatusBadRequest, CodeNotFound, "no trip with that id")
	}
	return &s, nil
}

func poolUUIDs(ids []string) ([]uuid.UUID, error) {
	out := make([]uuid.UUID, 0, len(ids))
	for _, s := range ids {
		v, err := uuid.Parse(s)
		if err != nil {
			return nil, fmt.Errorf("transport: pooling admin: pool id %q is not a uuid", s)
		}
		out = append(out, v)
	}
	return out, nil
}

// The cursor is opaque to the client but not encrypted: it IS the sort key, so replaying
// an old one gets an old page, which is what a cursor means.
func encodePoolCursor(createdAt time.Time, id string) string {
	return createdAt.UTC().Format(time.RFC3339Nano) + "~" + id
}

func decodePoolCursor(s string) (*time.Time, *string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil, nil
	}
	at, id, ok := strings.Cut(s, "~")
	if !ok {
		return nil, nil, errors.New("pool cursor: no separator")
	}
	if _, err := uuid.Parse(id); err != nil {
		return nil, nil, fmt.Errorf("pool cursor: id: %w", err)
	}
	t, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		return nil, nil, fmt.Errorf("pool cursor: time: %w", err)
	}
	v := t.UTC()
	return &v, &id, nil
}

func poolStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func poolInt(i int) *int { return &i }

func poolInt64(i int64) *int64 { return &i }

func poolTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	v := t.UTC()
	return &v
}
