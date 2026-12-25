package transport

// Pooling settlement (WP-D): per-participant money records, the stranded-escrow
// guard, and the two pooling sweeps the reconciler tick runs.
//
// DESIGN D-15 — pooling gets NO new arithmetic. Every leg below is produced by
// settlement.ComputeLegs (internal/finance/settlement/service.go:745) from the
// shares of the green pooling engine (internal/transport/pooling):
//
//	ProviderPct = 1.0, PlatformPct = 0, RiderPct = 0
//	ServiceFeeKobo = this participant's allocated slice of commission_locked
//	TipKobo        = QuoteResult.PrimaryExcessKobo() — A ONLY
//
// With those percentages the terms evaluate to 0 kobo, so each leg is integer
// exact and the platform leg is precisely the allocated commission. The provider
// legs then sum to gross − commission_locked with no residual, which
// pool_settlement_test.go proves over all 1,000 rows of the sweep fixture.
// A second leg function would be the D-11 failure mode, so there is none here.
//
// D-16/D-17 — the driver's commission reservation is the cash rail's, owned by
// WP-B; this file only settles. A contributing participant with no escrow
// settlement row is therefore an INVARIANT BREAK (nothing was reserved, or a crash
// lost the row): it is returned as an error and surfaces as an Operations →
// Needs attention row (internal/handlers/admin_overview.go), never as a log line.
//
// NAMING — the ledger reference namespace is pool:<poolID>:p:<participantID>
// (D-13), deliberately outside the `trip:` prefix the existing settlement sweeps
// LIKE-match, so no solo sweep can claim a commuter's money. A's own fare keeps
// `trip:<tripID>`: she is still the escrow the ride was booked under, and her
// released share rides the rider leg because Split.Validate refuses a fixed rider
// leg with no rider. Receipts and copy must name that amount a released share of
// the fare, never a tip.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/transport/pooling"
)

// poolExecutor is the seam every pooling money statement runs through. Both
// *pgxpool.Pool (production) and pgx.Tx (the live-DB tests, which MUST seed and
// roll back — supabase_db_spotlight is a shared developer database) satisfy it,
// so no pooling sweep needs to know which one it is driving.
type poolExecutor interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// poolSettlementReference is D-13's namespace for one participant's settlement.
func poolSettlementReference(poolID, participantID string) string {
	return "pool:" + poolID + ":p:" + participantID
}

// poolTripReference is A's settlement reference — the solo trip escrow, unchanged
// by pooling, so a pool that never gained a joiner settles byte-identically to
// today's ride (D-13's third bullet).
func poolTripReference(tripID string) string {
	return "trip:" + tripID
}

// poolLeg is one participant's settlement instruction: the escrowed amount this
// leg releases, the Split that divides it, and the legs ComputeLegs returned (kept
// so the pool reconciles without recomputing anything).
type poolLeg struct {
	PoolID        string
	ParticipantID string
	RiderID       string
	Reference     string
	TotalKobo     int64
	Split         settlement.Split
	ProviderKobo  int64
	PlatformKobo  int64
	RiderKobo     int64

	// SettlementID is filled in while the leg is driven: it is the settlement row
	// this participant's money moved through, which the receipt mirrors so support
	// can jump from a participant row straight to the journal.
	SettlementID string
}

// poolManifest is a frozen pool row plus its membership, primary first and then
// joiners in approval order.
type poolManifest struct {
	PoolID        string
	TripID        string
	DriverID      *string
	State         string
	FareKobo      int64
	RouteLengthM  int64
	CommissionBps int64
	ReservedKobo  int64
	// PaymentMethod is the ride's own rail, read off the trip. It decides HOW a
	// participant's money is closed: the escrow rail releases a settlement row per
	// leg (D-15), the cash rail has none — the platform was secured from the
	// driver's wallet at confirm (D-16) and completion captures it.
	PaymentMethod string
	// TripPhase is the ride's own phase, read off the same join that reads its rail. The
	// pool's state says what the POOL decided; only the trip says whether anyone rode.
	// settlePool refuses on the dead phases for that reason (ErrPoolTripNotRidden).
	TripPhase string
	Members   []poolMember
}

// cashFunded reports the rail this pool's ride was paid on. It is the same predicate
// poolRow.cashFunded uses, so a pool and its trip can never disagree about the rail.
func (m *poolManifest) cashFunded() bool { return isCashPayment(m.PaymentMethod) }

// poolMember is one trip_pool_participants row. HasStops distinguishes a NULL
// pickup/dropoff (legal only on the primary row) from a zero metre offset.
type poolMember struct {
	ParticipantID string
	RiderID       string
	Role          pooling.Role
	State         pooling.MemberState
	PickupM       int64
	DropoffM      int64
	HasStops      bool
	DueKobo       int64
	Paid          bool
}

const (
	poolSettleSQL  = "SELECT id FROM public.settlements WHERE reference = $1 AND status = 'escrowed'"
	poolSettledSQL = "SELECT id FROM public.settlements WHERE reference = $1 AND status = 'settled'"
	poolReceiptSQL = `UPDATE public.trip_pool_participants SET settlement_id = $2, paid_at = NOW(), receipt_ref = $3 WHERE id = $1 AND paid_at IS NULL`
	// poolCashReceiptSQL closes a CASH participant's money record. A cash ride has no
	// settlement row at all (settleTrip's own comment: "Cash trips have no escrow"), so
	// settlement_id stays NULL rather than being faked with an empty string — the column
	// is a uuid, and a receipt that names a settlement which never existed would send
	// support to the wrong row. The platform's kobo for this pool is the capture journal.
	poolCashReceiptSQL = `UPDATE public.trip_pool_participants SET paid_at = NOW(), receipt_ref = $2 WHERE id = $1 AND paid_at IS NULL`
	poolUnsettledSQL   = `SELECT count(*) FROM public.trip_pool_participants m
		JOIN public.trip_pools q ON q.id = m.pool_id
		WHERE q.trip_id = $1 AND m.state = 'APPROVED' AND m.paid_at IS NULL`
)

// loadPoolManifest reads one pool and its membership. Approval order is
// (decided_at, joined_at, id): the engine documents the joiner list as the
// immutable driver-approval order because that order IS the largest-remainder
// tie-break, so re-sorting it silently moves the odd kobo between commuters.
func loadPoolManifest(ctx context.Context, ex poolExecutor, poolID string) (*poolManifest, error) {
	// The trip is joined because two of the ride's facts decide what may happen to this
	// pool's money: which rail paid for it, and whether the ride took place at all.
	m := &poolManifest{}
	err := ex.QueryRow(ctx, `
		SELECT q.id, q.trip_id, q.driver_id, q.state, q.fare_kobo, q.route_length_m,
		       q.commission_bps, q.reserved_kobo, t.payment_method, t.phase
		FROM public.trip_pools q
		JOIN public.trips t ON t.id = q.trip_id
		WHERE q.id = $1`, poolID).Scan(
		&m.PoolID, &m.TripID, &m.DriverID, &m.State,
		&m.FareKobo, &m.RouteLengthM, &m.CommissionBps, &m.ReservedKobo, &m.PaymentMethod, &m.TripPhase)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: load pool %s: %w", poolID, err)
	}
	rows, err := ex.Query(ctx, `
		SELECT id, rider_id, role, state, pickup_m, dropoff_m, due_kobo, paid_at IS NOT NULL
		FROM public.trip_pool_participants
		WHERE pool_id = $1
		ORDER BY (decided_at IS NULL), decided_at, joined_at, id`, poolID)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: load participants of %s: %w", poolID, err)
	}
	defer rows.Close()
	for rows.Next() {
		var mem poolMember
		var pickup, dropoff, due *int64
		if err := rows.Scan(&mem.ParticipantID, &mem.RiderID, &mem.Role, &mem.State,
			&pickup, &dropoff, &due, &mem.Paid); err != nil {
			return nil, fmt.Errorf("transport: pooling: scan participant of %s: %w", poolID, err)
		}
		if pickup != nil && dropoff != nil {
			mem.HasStops, mem.PickupM, mem.DropoffM = true, *pickup, *dropoff
		}
		if due != nil {
			mem.DueKobo = *due
		}
		m.Members = append(m.Members, mem)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("transport: pooling: participants of %s: %w", poolID, err)
	}
	if len(m.Members) == 0 {
		return nil, fmt.Errorf("transport: pooling: pool %s has no membership row", poolID)
	}
	return m, nil
}

// quoteInput projects the stored manifest onto the engine's input. Nothing here
// computes money: F, D, commission_bps and each leg's metres are the snapshot the
// pool row froze at open (§3), which is what makes a mid-pool config change unable
// to move a committed share.
func (m *poolManifest) quoteInput() (pooling.QuoteInput, error) {
	in := pooling.QuoteInput{
		FareKobo:      m.FareKobo,
		RouteLengthM:  m.RouteLengthM,
		CommissionBps: m.CommissionBps,
	}
	for _, mem := range m.Members {
		switch mem.Role {
		case pooling.RolePrimary:
			if in.PrimaryRiderID != "" {
				return in, fmt.Errorf("transport: pooling: pool %s has two primary rows", m.PoolID)
			}
			in.PrimaryRiderID = mem.RiderID
		case pooling.RoleJoiner:
			if !mem.HasStops {
				return in, fmt.Errorf("transport: pooling: participant %s of pool %s has no projected stops",
					mem.ParticipantID, m.PoolID)
			}
			in.Joiners = append(in.Joiners, pooling.Leg{
				RiderID: mem.RiderID, State: mem.State,
				PickupM: mem.PickupM, DropoffM: mem.DropoffM,
			})
		default:
			return in, fmt.Errorf("transport: pooling: participant %s has unknown role %q",
				mem.ParticipantID, string(mem.Role))
		}
	}
	if in.PrimaryRiderID == "" {
		return in, fmt.Errorf("transport: pooling: pool %s has no primary participant", m.PoolID)
	}
	return in, nil
}

// planPoolLegs is the whole of D-15's wiring.
//
// The commission is ONE number for the pool (applied to gross, never per share),
// so it must be allocated across participants before it can become anybody's
// ServiceFeeKobo. pooling.SplitFare is the repo's only largest-remainder splitter
// and it sums exactly, which is what makes Σ platform == commission_locked and
// therefore Σ provider == gross − commission_locked — no residual, no new rule.
// Weights are each participant's own due, in manifest order, so the tie-break
// falls to A first and then approval order (the same order the fare was split in).
//
// A's leg settles the escrow she actually funded — the fare F, not her share —
// and hands the difference F − share back to her on the rider leg. That is what
// keeps the identity true: the driver receives (F − excess) − commission_A, which
// is A's share net of her slice of the commission.
func planPoolLegs(driverUserID, poolID string, q *pooling.QuoteResult, participantIDs map[string]string) ([]poolLeg, error) {
	if q == nil {
		return nil, errors.New("transport: pooling: nil quote")
	}
	// Tripwire first: a failure here means the engine produced a manifest it
	// cannot vouch for, so no money may move on it.
	if err := q.AssertInvariants(); err != nil {
		return nil, fmt.Errorf("transport: pooling: manifest rejected: %w", err)
	}
	if driverUserID == "" {
		return nil, errors.New("transport: pooling: no driver user id to pay")
	}
	weights := make([]int64, 0, len(q.Participants))
	shares := make([]pooling.Share, 0, len(q.Participants))
	for _, p := range q.Participants {
		if !p.Contributes {
			continue // PENDING / DECLINED / WITHDRAWN / VOIDED owe nothing
		}
		weights = append(weights, p.DueKobo)
		shares = append(shares, p)
	}
	if len(shares) == 0 {
		return nil, errors.New("transport: pooling: no contributing participant to settle")
	}
	allocated, err := pooling.SplitFare(q.CommissionKobo, weights)
	if err != nil {
		return nil, fmt.Errorf("transport: pooling: allocate commission: %w", err)
	}

	excess := q.PrimaryExcessKobo()
	legs := make([]poolLeg, 0, len(shares))
	var sumProvider, sumPlatform, sumRider int64
	for i, p := range shares {
		participantID, ok := participantIDs[p.RiderID]
		if !ok || participantID == "" {
			return nil, fmt.Errorf("transport: pooling: no participant row for rider %s", p.RiderID)
		}
		total, riderID := p.DueKobo, p.RiderID
		sp := settlement.Split{ProviderID: driverUserID, ProviderPct: 1.0}
		if p.Role == pooling.RolePrimary {
			total = q.FareKobo // A funded the fare, not her share
			if excess > 0 {
				sp.RiderID = &riderID // Split.Validate: a fixed rider leg needs a rider
			}
		}
		sp.ServiceFeeKobo = allocated[i]
		sp.TipKobo = 0
		if sp.RiderID != nil {
			sp.TipKobo = excess
		}
		// ComputeLegs is the same function Settle moves money by, so the plan and
		// the journal can never disagree about a kobo.
		lg, err := settlement.ComputeLegs(total, sp)
		if err != nil {
			return nil, fmt.Errorf("transport: pooling: legs for participant %s: %w", participantID, err)
		}
		legs = append(legs, poolLeg{
			PoolID: poolID, ParticipantID: participantID, RiderID: riderID,
			Reference: poolSettlementReference(poolID, participantID),
			TotalKobo: total, Split: sp,
			ProviderKobo: lg.ProviderKobo, PlatformKobo: lg.PlatformKobo, RiderKobo: lg.RiderKobo,
		})
		sumProvider += lg.ProviderKobo
		sumPlatform += lg.PlatformKobo
		sumRider += lg.RiderKobo
	}
	// THE identity (design D-15, T09's assertion). Any residual here is money that
	// would silently vanish into, or be conjured out of, the escrow account.
	if sumProvider != q.GrossKobo-q.CommissionKobo {
		return nil, fmt.Errorf("transport: pooling: Σ provider legs %d != gross %d − commission %d (residual %d)",
			sumProvider, q.GrossKobo, q.CommissionKobo, sumProvider-(q.GrossKobo-q.CommissionKobo))
	}
	if sumPlatform != q.CommissionKobo {
		return nil, fmt.Errorf("transport: pooling: Σ platform legs %d != commission locked %d", sumPlatform, q.CommissionKobo)
	}
	if sumRider != excess {
		return nil, fmt.Errorf("transport: pooling: Σ rider legs %d != released share %d", sumRider, excess)
	}
	return legs, nil
}

// plan settles nothing: it reads the stored manifest, re-prices it with the
// engine, and returns the legs plus the quote they came from. Re-pricing from the
// frozen snapshot (rather than trusting stored due_kobo) is what makes the sweep
// safe to re-run after a crash: it can only ever reproduce the same numbers.
func (m *poolManifest) plan(driverUserID string) ([]poolLeg, *pooling.QuoteResult, error) {
	in, err := m.quoteInput()
	if err != nil {
		return nil, nil, err
	}
	q, err := pooling.Quote(in)
	if err != nil {
		return nil, nil, fmt.Errorf("transport: pooling: price pool %s: %w", m.PoolID, err)
	}
	ids := make(map[string]string, len(m.Members))
	for _, mem := range m.Members {
		if _, dup := ids[mem.RiderID]; dup {
			return nil, nil, fmt.Errorf("transport: pooling: pool %s has two rows for rider %s", m.PoolID, mem.RiderID)
		}
		ids[mem.RiderID] = mem.ParticipantID
	}
	legs, err := planPoolLegs(driverUserID, m.PoolID, q, ids)
	if err != nil {
		return nil, nil, err
	}
	return legs, q, nil
}

// poolUnsettledParticipants counts the APPROVED members of a trip's pool that
// still have no money record. A read failure is an answer, not a zero: callers
// must not flip anything on an unknown count.
func poolUnsettledParticipants(ctx context.Context, ex poolExecutor, tripID string) (int, error) {
	var n int
	if err := ex.QueryRow(ctx, poolUnsettledSQL, tripID).Scan(&n); err != nil {
		return 0, fmt.Errorf("transport: pooling: count unsettled participants of trip %s: %w", tripID, err)
	}
	return n, nil
}

// ErrPoolParticipantsUnsettled is the stranded-escrow refusal: the pooled trip
// reached the end of its ride, but at least one commuter's money record is
// missing. Flipping trips.settlement_status anyway is exactly the defect D-15
// records, so the caller keeps the trip non-settled (which is also what makes the
// Needs attention row count it) and returns this.
var ErrPoolParticipantsUnsettled = errors.New("transport: pooling: participants still unsettled")

// ErrPoolTripNotRidden is the dead-ride refusal: the trip behind this pool ended without
// happening. settlePool collects — it captures the driver's held commission into platform
// revenue and releases each commuter's escrow to the driver — so running it on a cancelled or
// no-show ride takes money for a journey nobody made.
//
// Why a refusal rather than a teardown. CancelRide (mobility_service.go) refunds the TRIP and
// never touches trip_pools: the solo rail does not know a pool exists, so the pool survives as
// CONFIRMED with its seats and its hold. What that pool should become next — release every
// hold, refund each commuter's pledge, mark the seats VOIDED, or wait for a human — is the
// product's answer, not a sweeper's guess, and this file's own doctrine is that a per-pool
// failure stays visible to Needs attention instead of being quietly resolved by whoever
// noticed it last. So the money does not move, the pool stays exactly as it is (still listed,
// still retried, still loud in the log), and Operations decides with the void dialog. The
// queue that says so is `pooling-dead-ride` (internal/handlers/admin_overview.go), whose
// predicate matches this exact shape — a CONFIRMED or IN_TRIP pool on a 'cancelled' or
// 'no_show' trip — and poolExceptionRowsSQL names it POOL_TRIP_NOT_RIDDEN on the pool's own
// detail row. Without that pair the refusal is only a log line, and a guard nobody can see is
// not a guard.
var ErrPoolTripNotRidden = errors.New("transport: pooling: the ride behind this pool never happened")

// ErrPoolVoidedBeforeSettlement is the other half of the same question. ErrPoolTripNotRidden asks
// whether the RIDE happened; this asks whether anyone already finished this POOL's money. It fires
// when an operator voided the pool between the sweep listing it and the work reaching it: the void
// voided the seats, released the holds and wrote balanced REVERSAL journals, so capturing the
// commission here would book the same fare twice — once as revenue, once as a release — and leave
// the pool's audit row saying "voided" underneath a SETTLED state.
//
// The sentence is deliberately prose with no state token, because settleTrip's failure path is a
// driver-facing edge: dispatch.go:317 keeps the error in a log and a settlement_pending marker, and
// service.go:520 wraps it into whatever the completion call returns. The state belongs in the log
// line beside it, not in the answer.
var ErrPoolVoidedBeforeSettlement = errors.New("transport: pooling: this pool was already voided, so its money is reconciled")

// poolSettleMirrorStates are the pool states settlement may write SETTLED from: the three the ride
// can still move through. 'CANCELLED' is absent because a void owns that row, and an unlisted state
// is absent because a money rail may not guess at one it has never been told about.
//
// It is ONE list with two readers on purpose — the same argument poolVoidGate makes about
// poolTripIsDead. settlePool asks it before any kobo moves, and settlePoolMirror puts it in the
// UPDATE's WHERE clause, so the read and the write cannot drift into agreeing about different sets.
var poolSettleMirrorStates = []string{"OPEN", "CONFIRMED", "IN_TRIP"}

// poolSettleOwns answers "may this rail still move this pool's money". 'SETTLED' answers yes: the
// row is this rail's own finished work, and a crash between the mirror flip and markPoolTripSettled
// has to converge on retry rather than fail forever — the sweep re-drives the pool, the mirror no-ops,
// and the trip gets the marker it is missing. Anything else is judged by the list above.
func poolSettleOwns(state string) bool {
	if state == "SETTLED" {
		return true
	}
	for _, allowed := range poolSettleMirrorStates {
		if allowed == state {
			return true
		}
	}
	return false
}

// poolTripIsDead names the trip phases that settle a pooled ride's money CANNOT be driven
// through: the ride is over, and it did not take place. Every other phase — including
// 'safety_hold', which is a ride under investigation rather than a cancelled one — is left to
// the normal rails, because refusing there would strand real money in a pool nobody can close.
func poolTripIsDead(phase string) bool {
	switch phase {
	case string(PhaseCancelled), string(PhaseNoShow):
		return true
	default:
		return false
	}
}

// markPoolTripSettled is the pooling-aware form of the crash-safety mirror write the ride
// reconciler makes (`ReconcileStuckSettlements`, service.go). Two differences from the
// `_, _ =` shape that site kept until rank 15 of the 2026-12-25 audit closed it:
//
//   - it REFUSES while any participant row of the pool is unsettled, and
//   - every error is returned, so a half-applied flip is never invisible.
//
// A trip with no pool has nothing to reconcile and flips as before. Returns
// whether this call wrote the mirror (false = already settled, or refused).
func markPoolTripSettled(ctx context.Context, ex poolExecutor, tripID string) (bool, error) {
	n, err := poolUnsettledParticipants(ctx, ex, tripID)
	if err != nil {
		return false, err
	}
	if n > 0 {
		return false, fmt.Errorf("%w: trip %s has %d participant row(s) without a money record",
			ErrPoolParticipantsUnsettled, tripID, n)
	}
	tag, err := ex.Exec(ctx, `
		UPDATE trips SET settlement_status='settled', updated_at=NOW()
		WHERE id=$1 AND settlement_status <> 'settled'`, tripID)
	if err != nil {
		return false, fmt.Errorf("transport: pooling: mark trip %s settled: %w", tripID, err)
	}
	return tag.RowsAffected() > 0, nil
}

// recordPoolReceipt writes ONE participant's money record: the settlement it
// settled, when, and the receipt reference. Guarded on paid_at IS NULL so a
// retried sweep (or a sweep racing the live completion path) cannot move a
// receipt onto a participant who already has one — the receipt is the operator's
// word that this commuter's money is done, so it must be written once.
func recordPoolReceipt(ctx context.Context, ex poolExecutor, leg poolLeg) (bool, error) {
	tag, err := ex.Exec(ctx, poolReceiptSQL, leg.ParticipantID, leg.SettlementID, leg.ReceiptRef())
	if err != nil {
		return false, fmt.Errorf("transport: pooling: receipt for participant %s: %w", leg.ParticipantID, err)
	}
	return tag.RowsAffected() > 0, nil
}

// recordPoolCashReceipt is the cash rail's version of the same money record. It writes
// the receipt and the timestamp but NO settlement_id: the rider paid the driver out of
// band, so there is no settlement row to point at. The platform's share of a cash pool is
// the capture journal, written once for the whole pool by captureCommission at completion.
func recordPoolCashReceipt(ctx context.Context, ex poolExecutor, leg poolLeg) (bool, error) {
	tag, err := ex.Exec(ctx, poolCashReceiptSQL, leg.ParticipantID, leg.ReceiptRef())
	if err != nil {
		return false, fmt.Errorf("transport: pooling: cash receipt for participant %s: %w", leg.ParticipantID, err)
	}
	return tag.RowsAffected() > 0, nil
}

// ReceiptRef is the participant's receipt handle: the D-13 reference, which is
// already unique per (pool, participant) and therefore replay-stable.
func (l poolLeg) ReceiptRef() string { return l.Reference }

// settlePoolMirror records the locked totals on the pool row and marks it SETTLED.
// Guarded on the state it is leaving so two reconciler instances (or the live
// path racing the sweep) cannot both write, and so the CHECK that requires the
// totals to be present at SETTLED is satisfied by the same statement that flips.
//
// It retires the reservation record (`reserved_kobo = 0`) in the same statement that
// flips, which is what cancelPoolTx already does for a dead pool (its guarded UPDATE in
// pooling_service.go sets state, close_reason, the three totals and reserved_kobo at once).
// Without it a SETTLED pool carries a reservation that no longer exists: on the cash rail
// the hold has just become revenue, and on the escrow rail the pledge has just been carved
// out of the escrowed gross (D-15/D-16). Both are exactly what admin Needs
// attention kind HOLD_WITHOUT_CAPTURE reports — its predicate is
// `state IN ('SETTLED','CANCELLED') AND reserved_kobo > 0` (admin_pooling.go:172) —
// so leaving the column set turns every healthy settled pool into a critical
// exception — a false alarm this file's own completion test caught on staging.
// The ledger keeps the traceability D-5 asks for: hold:/release:/commission: keys
// are per-pool and survive this write.
//
// The guard is the shared list, not the negation of one state. `state <> 'SETTLED'` admitted
// CANCELLED, so the sweep could walk a voided pool back into SETTLED and post the commission on top
// of the release journals cancelPoolTx had written — the double leg ErrPoolVoidedBeforeSettlement
// exists to prevent. A 0-row answer means the row is not this rail's to flip, and settlePool checks
// it instead of discarding it.
func settlePoolMirror(ctx context.Context, ex poolExecutor, poolID string, q *pooling.QuoteResult, fromStates []string) (bool, error) {
	tag, err := ex.Exec(ctx, `
		UPDATE public.trip_pools
		   SET state='SETTLED', gross_kobo=$2, commission_locked_kobo=$3, net_kobo=$4,
		       reserved_kobo = 0,
		       confirmed_at = COALESCE(confirmed_at, NOW()), state_version = state_version + 1, updated_at = NOW()
		 WHERE id=$1 AND state = ANY($5::text[])`,
		poolID, q.GrossKobo, q.CommissionKobo, q.NetKobo, fromStates)
	if err != nil {
		return false, fmt.Errorf("transport: pooling: settle pool %s: %w", poolID, err)
	}
	return tag.RowsAffected() > 0, nil
}

// ─── sweep 1: pools whose join window closed ────────────────────────────────
//
// Idempotent: the UPDATE is guarded on state='OPEN' AND the same deadline
// predicate the candidate list used, so a second pass — or a pass racing the
// driver's own close — writes 0 rows and counts nothing.
// Multi-instance safe: that same guarded UPDATE is the arbiter, so two pods
// ticking at once cannot both expire one pool (and therefore cannot both release
// the same reservation). No advisory lock, no cron framework.
//
// Only an UNCONFIRMED pool with nobody approved is expired here. A pool that
// already carries approved commuters has money behind it — holds, escrows, a
// driver who accepted — and closing it is the void path's job, not a sweeper's.
// Those pools stay OPEN and land in Needs attention instead.

// expireStalePools cancels OPEN pools whose join window closed a full grace ago
// (the margin is what stops the sweep from closing a pool under a join that is
// mid-flight at the deadline) and declines the requests nobody answered.
func expireStalePools(ctx context.Context, ex poolExecutor, grace time.Duration) (int, []string, error) {
	rows, err := ex.Query(ctx, `
		SELECT q.id, q.fare_kobo
		FROM public.trip_pools q
		WHERE q.state = 'OPEN'
		  AND q.join_deadline_at IS NOT NULL
		  AND q.join_deadline_at < NOW() - $1::interval
		  AND NOT EXISTS (SELECT 1 FROM public.trip_pool_participants m
		                   WHERE m.pool_id = q.id AND m.state = 'APPROVED' AND m.role = 'joiner')
		ORDER BY q.join_deadline_at
		LIMIT 200`, formatInterval(grace))
	if err != nil {
		return 0, nil, fmt.Errorf("transport: pooling: list stale pools: %w", err)
	}
	type stale struct {
		id   string
		fare int64
	}
	var candidates []stale
	for rows.Next() {
		var s stale
		if err := rows.Scan(&s.id, &s.fare); err != nil {
			rows.Close()
			return 0, nil, fmt.Errorf("transport: pooling: scan stale pools: %w", err)
		}
		candidates = append(candidates, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, nil, fmt.Errorf("transport: pooling: stale pools: %w", err)
	}

	expired := 0
	var done []string
	for _, s := range candidates {
		// `fare` is the whole manifest nobody joined, so gross = F. The money columns say what cancelPoolTx says for the same fact: a pool that
		// never carried a commuter earned nothing, so the locked commission is 0 and
		// net = gross. Locking `commission` here read as revenue the capture rail will
		// never post — the admin verdict then reports PARTIAL forever, with outstanding
		// = the whole lock, on a ride nobody took, and poolOutstandingKobo counts money
		// that no settlement will ever justify. trip_pools_net_ck wants
		// net = gross - locked, which 0 satisfies.
		tag, err := ex.Exec(ctx, `
			UPDATE public.trip_pools
			   SET state='CANCELLED', close_reason='EXPIRED', gross_kobo=$2,
			           commission_locked_kobo=0, net_kobo=$2,
			           state_version = state_version + 1, updated_at = NOW()
			 WHERE id=$1 AND state='OPEN' AND join_deadline_at < NOW() - $3::interval`,
			s.id, s.fare, formatInterval(grace))
		if err != nil {
			return expired, nil, fmt.Errorf("transport: pooling: expire pool %s: %w", s.id, err)
		}
		if tag.RowsAffected() == 0 {
			continue // closed by the driver, or by another instance, in the meantime
		}
		done = append(done, s.id)
		// The requests nobody answered are now moot. Guarded on state='PENDING' so
		// a decision that landed between the two statements is never overwritten.
		if _, err := ex.Exec(ctx, `
			UPDATE public.trip_pool_participants
			   SET state='DECLINED', decision='declined', decided_by='system', decided_at = NOW(),
			           state_version = state_version + 1
			 WHERE pool_id=$1 AND state='PENDING'`, s.id); err != nil {
			return expired, done, fmt.Errorf("transport: pooling: decline stale requests of pool %s: %w", s.id, err)
		}
		expired++
	}
	return expired, done, nil
}

// ExpireStalePools is the Service seam the reconciler tick calls: close the stale
// pools, then unwind the money of the ones THIS pass closed.
func (s *Service) ExpireStalePools(ctx context.Context, grace time.Duration) (int, error) {
	if s == nil || s.db == nil {
		return 0, nil
	}
	n, done, err := expireStalePools(ctx, s.db, grace)
	for _, poolID := range done {
		// One pool's ledger refusal must not strand the other 199 in the batch, and the
		// count already committed is the truth either way. The failure is not swallowed:
		// unwindExpiredPoolReservation marks the pool for Operations itself, and a failed
		// unwind leaves reserved_kobo > 0 on a CANCELLED pool, which poolExceptionSQL
		// reports as critical HOLD_WITHOUT_CAPTURE — visible, not silent.
		if uErr := s.unwindExpiredPoolReservation(ctx, poolID); uErr != nil {
			log.Printf("[transport] POOL_EXPIRE_UNWIND_FAILED pool=%s err=%v", poolID, uErr)
		}
	}
	return n, err
}

// unwindExpiredPoolReservation returns the commission hold an expired pool parked,
// and only then clears the row's record of it.
//
// Why the sweep needs this at all: accept-sharing moves the fare commission from the
// driver's wallet into AccountCommissionHold and writes the amount to
// reserved_kobo (pool_commission_hold.go). A pool that expires with nobody aboard
// settles nothing, so neither captureCommission nor cancelPoolTx's release ever runs —
// the reservation just sits in the hold account under a key nobody will reverse. That
// is not hypothetical: staging carried three EXPIRED pools at 102 038 kobo each with
// reserved_kobo unchanged, commission_locked set to the same figure, and zero release
// legs on the ledger. cancelPoolTx has always reconciled on the void path; expiry was
// the one exit that closed a pool and left the money behind.
//
// Money moves outside any transaction, exactly as the other releases do (the ledger
// opens its own), which is why this runs after the sweep committed and why it re-reads
// the row instead of trusting the caller's projection.
func (s *Service) unwindExpiredPoolReservation(ctx context.Context, poolID string) error {
	p, err := s.loadPoolByID(ctx, s.db, poolID)
	if err != nil {
		log.Printf("[transport] POOL_EXPIRE_UNWIND_READ_FAILED pool=%s err=%v", poolID, err)
		return err
	}
	if p.State != "CANCELLED" {
		return nil // someone else moved it (a void, a delete); not ours to unwind
	}
	if p.ReservedKobo <= 0 {
		return nil // nothing was ever funded — the ordinary case for an expired pool
	}
	driverUser, err := s.poolDriverUser(ctx, p)
	if err != nil {
		log.Printf("[transport] POOL_EXPIRE_UNWIND_DRIVER_FAILED pool=%s err=%v", poolID, err)
		return err
	}
	if p.cashFunded() {
		if driverUser == "" {
			// A cash hold with no driver account cannot be reversed by anyone: the wallet
			// is the counterparty. Leave reserved_kobo as the truth (it is what the ledger
			// still says) and put it in front of Operations.
			s.markPoolCompensationFailed(ctx, p.ID, p.TripID, "commission_release", "",
				p.ReservedKobo, p.StateVersion,
				errors.New("transport: pooling: expired pool has no driver recorded"), nil)
			return errors.New("transport: pooling: expired pool has no driver recorded")
		}
		// seq is the pool's own version, the same value cancelPoolTx passes for the same
		// transition: one release key per (pool, version), so a retried tick — or a tick
		// racing another pod — converges on one reversal instead of paying the driver
		// back twice.
		if err := s.releaseCommission(ctx, p.TripID, p.ID, driverUser, p.ReservedKobo, p.StateVersion); err != nil {
			s.markPoolCompensationFailed(ctx, p.ID, p.TripID, "commission_release", driverUser,
				p.ReservedKobo, p.StateVersion, err, nil)
			return err
		}
	}
	// The money is back (or, on the escrow rail, never left the pledge), so the row may
	// say so. Guarded on the amount read above rather than writing 0 blindly: a writer
	// that changed the reservation between the read and here loses this UPDATE instead
	// of being overwritten. state_version deliberately does not move — this is the money
	// half of the expiry transition the sweep already recorded, not a new state change.
	tag, err := s.db.Exec(ctx, `
		UPDATE public.trip_pools SET reserved_kobo = 0, updated_at = NOW()
		 WHERE id=$1 AND state='CANCELLED' AND reserved_kobo=$2`, p.ID, p.ReservedKobo)
	if err != nil {
		s.markPoolCompensationFailed(ctx, p.ID, p.TripID, "commission_release", driverUser,
			p.ReservedKobo, p.StateVersion, err, nil)
		return err
	}
	if tag.RowsAffected() == 0 {
		log.Printf("[transport] POOL_EXPIRE_UNWIND_LOST pool=%s (the reservation changed under the unwind)", poolID)
	}
	return nil
}

// ─── sweep 2: finished pools whose money never landed ───────────────────────
//
// Idempotent: a participant is only re-driven while paid_at IS NULL, Settle
// refuses anything no longer 'escrowed', and every ledger pair Settle posts is
// ON CONFLICT (idempotency_key) DO NOTHING — so a re-run converges instead of
// double-paying. Overlapping instances serialise on Settle's own
// SELECT ... FOR UPDATE of the settlement row.
// Multi-instance safe: the receipt UPDATE is guarded on paid_at IS NULL, so the
// loser of a race writes 0 rows and reports nothing, and the pool mirror UPDATE
// is guarded on state <> 'SETTLED'.
// A per-pool failure never aborts the sweep: it is logged and the pool stays
// visible to its Needs attention row, which is the operator's queue for it.
// The dead-ride refusal (ErrPoolTripNotRidden) is deliberately in that class, and
// `pooling-dead-ride` in internal/handlers/admin_overview.go is the row that holds it.
// The selector below asks only how stale the approved membership is, so it does
// pick up a CONFIRMED pool sitting on a cancelled ride; settlePool then says no,
// and the pool keeps its state, its hold and its row in the queue rather than
// being quietly skipped over. Skipping it in the SQL would have made a pool
// whose riders are still holding escrow invisible to the one screen built to
// find exactly that.

// reconcileStrandedPoolSettlements re-drives settlement for pools whose ride is
// over, actually took place, and whose participants still have no money record.
// A pool on a cancelled or no-show ride is loaded by this query and refused
// inside settlePool, which logs POOL_SETTLE_REFUSED_DEAD_TRIP and returns — the
// teardown such a pool needs is a void, and voiding someone's ride is an
// operator's call, not a sweeper's guess.
// The driver user id is read per pool from drivers.user_id — the assignment of
// record — because a driver swap mid-pool must pay the driver who drove.
func (s *Service) reconcileStrandedPoolSettlements(ctx context.Context, ex poolExecutor, grace time.Duration) (int, error) {
	if s.settlement == nil {
		return 0, errors.New("transport: pooling: settlement service not wired")
	}
	rows, err := ex.Query(ctx, `
		SELECT DISTINCT q.id
		FROM public.trip_pools q
		JOIN public.trips t ON t.id = q.trip_id
		JOIN public.trip_pool_participants m ON m.pool_id = q.id
		WHERE q.state IN ('CONFIRMED','IN_TRIP','SETTLED')
		  AND m.state = 'APPROVED' AND m.paid_at IS NULL
		  AND t.updated_at < NOW() - $1::interval
		ORDER BY q.id
		LIMIT 50`, formatInterval(grace))
	if err != nil {
		return 0, fmt.Errorf("transport: pooling: list stranded pools: %w", err)
	}
	var poolIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("transport: pooling: scan stranded pools: %w", err)
		}
		poolIDs = append(poolIDs, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("transport: pooling: stranded pools: %w", err)
	}

	drove := 0
	for _, id := range poolIDs {
		if err := s.settlePool(ctx, ex, id); err != nil {
			// One stranded pool must not abort the sweep — but say so, and let the
			// Needs attention row carry it. The `_, _ =` the reconciler used to write
			// on its mirror is the habit this file exists to not copy.
			log.Printf("[transport] pooling: reconcile pool=%s failed: %v", id, err)
			continue
		}
		drove++
	}
	return drove, nil
}

// loadPoolState re-reads the single column that decides whether settlement still owns the pool.
// It exists for the 0-row mirror answer, where "the row moved" is not one fact but two opposite
// ones, and guessing between them would either strand a finished pool or walk a voided one back.
func loadPoolState(ctx context.Context, ex poolExecutor, poolID string) (string, error) {
	var state string
	if err := ex.QueryRow(ctx, `SELECT state FROM public.trip_pools WHERE id=$1`, poolID).Scan(&state); err != nil {
		return "", fmt.Errorf("transport: pooling: state of pool %s: %w", poolID, err)
	}
	return state, nil
}

// settlePool drives ONE pool to a settled state: re-price the frozen manifest,
// settle every unpaid participant through settlement.Settle, write each
// participant's receipt, and only then flip the pool and the trip mirror.
//
// It refuses before any of that when the ride behind the pool did not happen
// (ErrPoolTripNotRidden), because every step above takes money.
func (s *Service) settlePool(ctx context.Context, ex poolExecutor, poolID string) error {
	m, err := loadPoolManifest(ctx, ex, poolID)
	if err != nil {
		return err
	}
	// The ride has to have happened. This is the one predicate the stranded sweep does NOT
	// carry in its own SQL — it selects on staleness (`t.updated_at < NOW() - grace`), which a
	// cancelled trip satisfies as soon as it is merely old — and CancelRide leaves trip_pools
	// alone, so a pool whose ride was called off sits CONFIRMED with its seats aboard and its
	// hold funded. Left to itself the sweep would then do the opposite of a refund: take the
	// driver's commission as revenue for a journey nobody made, and release each commuter's
	// escrow to that driver.
	//
	// Refusing keeps the money where it is and the pool where Operations can see it: the sweep
	// re-lists it every tick, this line is the alert, and the fix is the void dialog, which is
	// the one place a human decides what a called-off ride owes everybody.
	if poolTripIsDead(m.TripPhase) {
		log.Printf("[transport] POOL_SETTLE_REFUSED_DEAD_TRIP pool=%s trip=%s trip_phase=%s reserved_kobo=%d — the ride was %s, so no commission is captured and no escrow is released; void the pool to settle it",
			poolID, m.TripID, m.TripPhase, m.ReservedKobo, m.TripPhase)
		return fmt.Errorf("%w: pool %s is on trip %s, which is %q", ErrPoolTripNotRidden, poolID, m.TripID, m.TripPhase)
	}
	// … and the POOL has to still be this rail's. The sweep's own SQL excludes CANCELLED
	// (reconcileStrandedPoolSettlements:713, SettlePooledTrip:895), so this only fires on the
	// interleaving that SQL cannot see: the row was live when it was listed and an operator voided
	// it before the work ran. Refusing here, rather than at the mirror, is the point — the capture
	// journal below and the receipts after it are the money the void already reconciled.
	if !poolSettleOwns(m.State) {
		log.Printf("[transport] POOL_SETTLE_REFUSED_VOIDED pool=%s trip=%s state=%s reserved_kobo=%d — an operator voided this pool, so no commission is captured and no receipt is written; the release journals the void posted are the answer",
			poolID, m.TripID, m.State, m.ReservedKobo)
		return fmt.Errorf("%w: pool %s of trip %s", ErrPoolVoidedBeforeSettlement, poolID, m.TripID)
	}
	var driverUserID string
	if m.DriverID != nil {
		// trips.driver_id is the assignment of record; trip_pools.driver_id is the
		// snapshot of who consented, kept separate precisely so a swap is detectable.
		// Money follows the snapshot driver — the one whose hold funded this pool.
		if err := ex.QueryRow(ctx, `SELECT user_id FROM public.drivers WHERE id=$1`, *m.DriverID).Scan(&driverUserID); err != nil {
			return fmt.Errorf("transport: pooling: driver of pool %s: %w", poolID, err)
		}
	}
	if driverUserID == "" {
		return fmt.Errorf("transport: pooling: pool %s has no driver account to pay", poolID)
	}
	legs, q, err := m.plan(driverUserID)
	if err != nil {
		return err
	}
	unpaid := make(map[string]bool, len(m.Members))
	for _, mem := range m.Members {
		unpaid[mem.ParticipantID] = mem.State == pooling.StateApproved && !mem.Paid
	}

	// The cash rail collects ONCE, here. When the last seat confirmed, reserveCommission
	// moved the manifest's commission out of the driver's wallet and into
	// AccountCommissionHold (D-16); this is the edge that turns that hold into platform
	// revenue. Without it the hold is stranded forever AND the driver is charged a second
	// time by settleCashTrip's cash_fee leg — which is why settleTrip routes a pooled trip
	// here instead of running its solo rails (pool_commission_hold.go documents the rule:
	// "a POOLED trip must never also run settleCashTrip"). It is idempotent under
	// commission:pool:<poolID>, so a crash between this line and the receipts below
	// re-drives through the sweep without posting a second journal.
	if m.cashFunded() {
		if _, err := s.captureCommission(ctx, m.TripID, m.PoolID, driverUserID, q.CommissionKobo); err != nil {
			return err
		}
	}

	for _, leg := range legs {
		if !unpaid[leg.ParticipantID] {
			continue
		}
		if m.cashFunded() {
			// A cash rider paid the driver directly; no settlement row was ever opened
			// for them (settlePool would otherwise refuse with "money was never reserved
			// for it", which is true of the rider and irrelevant to the rail). The
			// participant's money record is the receipt, and the platform's kobo is the
			// capture journal above.
			if _, err := recordPoolCashReceipt(ctx, ex, leg); err != nil {
				return err
			}
			continue
		}
		settledID, status, err := findPoolSettlement(ctx, ex, leg.Reference, leg.RiderID, m)
		if err != nil {
			return err
		}
		leg.SettlementID = settledID
		switch status {
		case poolSettlementEscrowed, poolSettlementPrimary:
			// A's own fare rides the trip escrow she funded (D-13); a joiner's is the
			// pool-namespaced escrow WP-C opened at approval. Both go through the same
			// Settle call with this participant's own Split.
			if err := s.settlement.Settle(ctx, settledID, leg.Split); err != nil {
				return fmt.Errorf("transport: pooling: settle %s: %w", leg.Reference, err)
			}
		case poolSettlementSettled:
			// A crash landed between Settle's commit and the receipt write. The money
			// is already where it belongs; only the record is missing, so converge on
			// the existing row rather than posting a second journal.
			log.Printf("[transport] pooling: %s already settled, writing the missing receipt only", leg.Reference)
		default:
			return fmt.Errorf("transport: pooling: participant %s of pool %s has no escrow settlement (%s) — money was never reserved for it",
				leg.ParticipantID, poolID, leg.Reference)
		}
		if _, err := recordPoolReceipt(ctx, ex, leg); err != nil {
			return err
		}
	}

	flipped, err := settlePoolMirror(ctx, ex, poolID, q, poolSettleMirrorStates)
	if err != nil {
		return err
	}
	if !flipped && m.State != "SETTLED" {
		// The row moved between the manifest read and the write. Re-read to say which of the two
		// answers this is, because they are opposite: an already-SETTLED pool is this rail's own
		// crash-recovery convergence, and a pool a void took over must not have the legs above
		// treated as settled. Reading it again is one query on the rare path, and the alternative
		// is reporting success for a flip that did not happen.
		state, err := loadPoolState(ctx, ex, poolID)
		if err != nil {
			return err
		}
		if !poolSettleOwns(state) {
			log.Printf("[transport] POOL_SETTLE_RACED_VOID pool=%s state=%s — the legs above were written before the void landed; the pool row keeps the void's answer",
				poolID, state)
			return fmt.Errorf("%w: pool %s", ErrPoolVoidedBeforeSettlement, poolID)
		}
		log.Printf("[transport] pooling: pool %s was already settled, converging on the existing mirror row", poolID)
	}
	// The trip mirror goes through the guard: 0 remaining unpaid participants is a
	// precondition, not an assumption. need==0 pools are not in this sweep's list
	// at all, so reaching here with a participant still unpaid means someone joined
	// mid-sweep and the pool must not flip.
	if n, err := poolUnsettledParticipants(ctx, ex, m.TripID); err != nil {
		return err
	} else if n > 0 {
		return fmt.Errorf("%w: pool %s settled %d of %d", ErrPoolParticipantsUnsettled, poolID, len(legs)-n, len(legs))
	}
	if _, err := markPoolTripSettled(ctx, ex, m.TripID); err != nil {
		return err
	}
	return nil
}

// SettlePooledTrip is the completion edge for a trip that carries a live pool. It returns
// handled=false when the trip has no pool to close, in which case the caller runs the solo
// rails exactly as before; handled=true means the pooling rail owns this trip's money and
// the solo escrow loop and the cash_fee debit must NOT run.
//
// Which pools count as live is the same set the stranded sweep selects
// (CONFIRMED / IN_TRIP / SETTLED): those are the pools whose commission hold or escrow is
// real. A CANCELLED or EXPIRED pool holds nothing — cancelPoolTx reconciled the reservation
// to zero and voided the seats — so its ride, if it happened anyway, is an ordinary solo
// ride and the solo rails are the correct ones.
//
// Called by settleTrip, and idempotent the way settlePool is: the capture key is
// per-pool, each receipt is guarded on paid_at IS NULL, and the pool mirror is guarded on
// state <> 'SETTLED'. Errors are returned, never discarded — a pooled trip whose money did
// not close must land in settlement_pending so the reconciler re-drives it.
func (s *Service) SettlePooledTrip(ctx context.Context, tripID string) (handled bool, err error) {
	if s == nil || s.db == nil {
		return false, nil
	}
	var poolID string
	if err := s.db.QueryRow(ctx, `
		SELECT id
		FROM public.trip_pools
		WHERE trip_id = $1 AND state IN ('CONFIRMED','IN_TRIP','SETTLED')`, tripID).Scan(&poolID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("transport: pooling: pool of trip %s: %w", tripID, err)
	}
	if s.settlement == nil {
		return true, errors.New("transport: pooling: settlement service not wired")
	}
	return true, s.settlePool(ctx, s.db, poolID)
}

type poolSettlementState int

const (
	poolSettlementMissing poolSettlementState = iota
	poolSettlementEscrowed
	poolSettlementSettled
	poolSettlementPrimary
)

// findPoolSettlement resolves the settlement row one participant's money sits in.
// A joiner's is the pool-namespaced escrow WP-C created at approval; A's is the
// trip escrow the ride was booked under, which is also the row whose reference the
// solo `trip:` sweeps already know.
func findPoolSettlement(ctx context.Context, ex poolExecutor, ref, primaryRiderID string, m *poolManifest) (string, poolSettlementState, error) {
	var id string
	err := ex.QueryRow(ctx, poolSettleSQL, ref).Scan(&id)
	if err == nil {
		return id, poolSettlementEscrowed, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", poolSettlementMissing, fmt.Errorf("transport: pooling: look up escrow %s: %w", ref, err)
	}
	if err := ex.QueryRow(ctx, poolSettledSQL, ref).Scan(&id); err == nil {
		return id, poolSettlementSettled, nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return "", poolSettlementMissing, fmt.Errorf("transport: pooling: look up settled %s: %w", ref, err)
	}
	// A's fare was escrowed under trip:<tripID> at booking, not under a pool: key.
	if riderID := m.PrimaryRiderID(); riderID != "" && riderID == primaryRiderID {
		if err := ex.QueryRow(ctx, poolSettleSQL, poolTripReference(m.TripID)).Scan(&id); err == nil {
			return id, poolSettlementPrimary, nil
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return "", poolSettlementMissing, fmt.Errorf("transport: pooling: look up trip escrow of %s: %w", m.TripID, err)
		}
	}
	return "", poolSettlementMissing, nil
}

// PrimaryRiderID is A's rider id, or "" when the manifest has no primary row
// (which loadPoolManifest already refuses at plan time).
func (m *poolManifest) PrimaryRiderID() string {
	for _, mem := range m.Members {
		if mem.Role == pooling.RolePrimary {
			return mem.RiderID
		}
	}
	return ""
}

// ReconcileStrandedPoolSettlements is the Service seam the reconciler tick calls.
func (s *Service) ReconcileStrandedPoolSettlements(ctx context.Context, grace time.Duration) (int, error) {
	if s == nil || s.db == nil {
		return 0, nil
	}
	return s.reconcileStrandedPoolSettlements(ctx, s.db, grace)
}

// ─── pooling sweep cadence ──────────────────────────────────────────────────
//
// The two pooling sweeps ride the EXISTING transport reconciler goroutine (see
// StartStuckSettlementReconciler) on their own ticker: a seat held past its
// window is user-visible, so expiry wants ~60 s while the ride-reconcile tick is
// happy at 5 minutes, and a second goroutine over the same database is a second
// thing to crash, restart and audit.
//
// Calling SetPoolSweepCadence IS the opt-in, and the reconciler reads it before
// it starts (service.go:889), so wiring must speak up first.
//
// The opt-in is deliberately NOT the feature flag. A deployment that rolls
// pooling back sets FEATURE_RIDE_POOLING_ENABLED=false, and the pools that
// already exist stay OPEN with money behind them: admin_pooling.go's VoidPool doc block
// says the sweep is the exit that rollback relies on, and ride_pooling_routes.go's
// own header says the same. Nothing in this file consults poolFeatureEnabled —
// that is the point — so a rolled-back instance still expires stale pools and
// still re-drives stranded settlement.
//
// What the flag used to stand in for is whether the trip_pools migration was
// ever applied: ticking on a database that never got it would log 42P01 forever
// and bury the ride-reconciler output. That fact is now learned from the first
// query instead of guessed from a dial — poolSchemaMissing, and the reconciler
// closing its own pool branch on it — so a never-enabled deployment still gets
// one line and then quiet, and a rolled-back one keeps draining.

const (
	defaultPoolSweepInterval = 60 * time.Second
	defaultPoolSweepGrace    = 10 * time.Minute
)

var poolSweepConfig atomic.Pointer[poolSweepCadence]

type poolSweepCadence struct{ interval, grace time.Duration }

// SetPoolSweepCadence is called once at wiring time, from
// POOL_EXPIRY_SWEEP_INTERVAL_SECONDS and POOL_SETTLE_GRACE_MINUTES. Non-positive
// values fall back to the defaults rather than disabling a money sweep — a pool
// sweep that silently stopped running is the stranded-escrow bug with extra steps.
func SetPoolSweepCadence(interval, grace time.Duration) {
	if interval <= 0 {
		interval = defaultPoolSweepInterval
	}
	if grace <= 0 {
		grace = defaultPoolSweepGrace
	}
	poolSweepConfig.Store(&poolSweepCadence{interval: interval, grace: grace})
}

// poolSweepEnabled reports the pooling tick's cadence and grace, or ok=false when
// wiring never opted in.
func poolSweepEnabled() (interval, grace time.Duration, ok bool) {
	c := poolSweepConfig.Load()
	if c == nil {
		return 0, 0, false
	}
	return c.interval, c.grace, true
}

// PoolSweepWired is the exported read of that state. The composition root needs it
// because the question it answers — is anything still closing the pools this
// deployment left behind? — is decided by wiring, not by a value this package can
// see, and the rollback test in internal/app has to assert it from outside.
func PoolSweepWired() (interval, grace time.Duration, ok bool) { return poolSweepEnabled() }

// ClearPoolSweepCadence forgets the opt-in. No production caller: the dial is
// process-global, so the wiring test needs one way to start from "never wired" or it
// would pass on whatever an earlier test in the same binary published.
func ClearPoolSweepCadence() { poolSweepConfig.Store(nil) }

// poolSchemaMissing is the answer that means "this database never got the pooling
// migration" rather than "the query failed this time": 42P01 undefined_table, the
// error the old flag-gated opt-in existed to avoid. It is deliberately the ONLY
// error that stops the tick — a lock timeout, a dropped connection or a 42703 from
// a half-applied schema must keep logging every tick, because each of those is a
// real problem an operator can act on, and a silently stopped sweep is the
// stranded-escrow bug again. The reconciler responds by closing its own pool branch
// for the life of the process (service.go), which is the same lifetime as the
// deploy that lacked the schema: applying it later takes a restart, exactly as
// starting the reconciler always has.
func poolSchemaMissing(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "42P01"
}
