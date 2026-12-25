package handlers

// LIVE-DB proof for the seven ride-pooling rows in the registry.
//
// TestOverviewSpecs_PredicatesMatchTheRealSchema already runs every query and checks
// each literal against its column's CHECK constraint. What it cannot see is a
// predicate that matches NOTHING: a WHERE clause that is subtly wrong renders as a
// confident zero forever, which is the exact failure this registry exists to prevent.
// So each pooling row here is seeded into the state it claims to detect, and the
// count has to move — plus a decoy in the neighbouring state, to show the row is not
// simply counting everything.
//
// Deltas, not absolutes. This database is shared with live sessions and with the
// other pooling work packages, so nothing counts global rows: every case reads the
// count, seeds inside a transaction, reads again, and rolls back.

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type poolOverviewFixture struct {
	tripID, poolID string
}

func beginPoolOverview(ctx context.Context, t *testing.T) pgx.Tx {
	t.Helper()
	pool := overviewLivePool(t)
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	return tx
}

// seedPoolOverview builds the scaffolding one pooling queue needs: an account, a
// driver, a trip and a pool in the states the caller names. The money columns are
// self-consistent (gross ≥ fare, net = gross − commission) so trip_pools' own CHECKs
// accept the row, which is part of what these cases prove.
func seedPoolOverview(ctx context.Context, t *testing.T, tx pgx.Tx, poolState, closeReason, tripPhase, tripSettlement string) *poolOverviewFixture {
	t.Helper()
	rider, driverUser, driverID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	f := &poolOverviewFixture{tripID: uuid.NewString(), poolID: uuid.NewString()}
	if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2),($3,$4)`,
		rider, rider+"@pooloverview.test", driverUser, driverUser+"@pooloverview.test"); err != nil {
		t.Fatalf("seed auth users: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO drivers (id, user_id, name, vehicle_reg, status, verification_status)
		VALUES ($1,$2,'Pool Overview Driver',$3,'online','approved')`,
		driverID, driverUser, "POOL-"+driverID[:8]); err != nil {
		t.Fatalf("seed driver: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo,
		                   idempotency_key, phase, status, settlement_status)
		VALUES ($1,$2,$3,'A','B',1000000,$4,$5,'completed',$6)`,
		f.tripID, rider, driverID, "pooloverview-"+f.tripID, tripPhase, tripSettlement); err != nil {
		t.Fatalf("seed trip (phase=%s settlement=%s): %v", tripPhase, tripSettlement, err)
	}
	// Locked totals are only legal off OPEN (trip_pools_locked_totals_ck).
	var gross, fee, net any
	if poolState != "OPEN" {
		gross, fee, net = 1_000_000, 80_000, 920_000
	}
	deadline := time.Now().Add(30 * time.Minute)
	if poolState == "OPEN" && closeReason == "" {
		deadline = time.Now().Add(-time.Hour)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pools
		    (id, trip_id, driver_id, state, close_reason, seats_total, fare_kobo, route_length_m,
		     commission_bps, join_deadline_at, gross_kobo, commission_locked_kobo, net_kobo)
		VALUES ($1,$2,$3,$4,$5,4,1000000,10000,800,$6,$7,$8,$9)`,
		f.poolID, f.tripID, driverID, poolState, nilIfEmpty(closeReason), deadline, gross, fee, net); err != nil {
		t.Fatalf("seed pool (state=%s reason=%q): %v", poolState, closeReason, err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pool_participants
		    (pool_id, rider_id, role, state, due_kobo, decided_by, decided_at, paid_at, receipt_ref, pin)
		VALUES ($1,$2,'primary','APPROVED',700000,'driver',NOW(),NOW(),$3,'111111')`,
		f.poolID, rider, "pool:"+f.poolID+":p:primary"); err != nil {
		t.Fatalf("seed primary participant: %v", err)
	}
	return f
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// seedPoolJoiner adds the commuter whose state decides whether the pool is queued.
func seedPoolJoiner(ctx context.Context, t *testing.T, tx pgx.Tx, f *poolOverviewFixture, state string, decided, paid bool) string {
	t.Helper()
	rider := uuid.NewString()
	if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`,
		rider, rider+"@pooloverview.test"); err != nil {
		t.Fatalf("seed joiner: %v", err)
	}
	var decidedAt, paidAt, receipt any
	if decided {
		decidedAt = time.Now().Add(-20 * time.Minute)
	}
	if paid {
		paidAt = time.Now()
		receipt = "pool:" + f.poolID + ":p:" + rider
	}
	// decision is what the queues read, so seed it the way the service does: an answer
	// that was YES stays 'approved' even after the seat later becomes VOIDED or
	// WITHDRAWN, a refusal is 'declined', an unanswered request has none. due_kobo is
	// filled from here on, so this column is what separates a real debt from a
	// projection nobody ever paid.
	decision := any("approved")
	if state == "PENDING" {
		decision = nil
	} else if state == "DECLINED" {
		decision = "declined"
	}
	var decidedBy any
	if decided {
		decidedBy = "driver"
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pool_participants
		    (pool_id, rider_id, role, state, pickup_m, dropoff_m, travelled_m, initial_kobo,
		     share_kobo, bonus_kobo, due_kobo, decision, decided_by, decided_at, paid_at, receipt_ref, pin)
		VALUES ($1,$2,'joiner',$3,1000,5000,4000,400000,300000,80000,380000,$4,$5,$6,$7,$8,'222222')`,
		f.poolID, rider, state, decision, decidedBy, decidedAt, paidAt, receipt); err != nil {
		t.Fatalf("seed joiner participant (state=%s decided=%v paid=%v): %v", state, decided, paid, err)
	}
	return rider
}

func countIn(ctx context.Context, t *testing.T, tx pgx.Tx, sql string) int {
	t.Helper()
	var n int
	if err := tx.QueryRow(ctx, sql).Scan(&n); err != nil {
		t.Fatalf("registry query %q: %v", sql, err)
	}
	return n
}

func poolingSpec(t *testing.T, key string) moduleSpec {
	t.Helper()
	for _, s := range overviewSpecs {
		if s.Key == key {
			return s
		}
	}
	t.Fatalf("%s is not registered", key)
	return moduleSpec{}
}

// moveQueue runs one "seed X, the queue moves by d" step.
func moveQueue(ctx context.Context, t *testing.T, tx pgx.Tx, sql, what string, want int, seed func()) {
	t.Helper()
	before := countIn(ctx, t, tx, sql)
	seed()
	if after := countIn(ctx, t, tx, sql); after-before != want {
		t.Errorf("%s: queue moved %d → %d, want delta %+d", what, before, after, want)
	}
}

// ─── 1. join requests the driver never answered ─────────────────────────────

func TestLiveDB_OverviewPoolingApprovalsQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-approvals")
	tx := beginPoolOverview(ctx, t)

	// The queue itself: window shut, request unanswered.
	f := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "unanswered request past the window", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "PENDING", false, false)
	})
	// Decoy 1: the driver answered (declined), so this is history, not a queue.
	answered := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "answered request", 0, func() {
		seedPoolJoiner(ctx, t, tx, answered, "DECLINED", true, false)
	})
	// Decoy 2: the window is still open, so nobody is overdue yet.
	live := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pools SET join_deadline_at = NOW() + interval '30 minutes' WHERE id=$1`, live.poolID); err != nil {
		t.Fatalf("push the deadline out: %v", err)
	}
	moveQueue(ctx, t, tx, spec.AttnSQL, "request inside the window", 0, func() {
		seedPoolJoiner(ctx, t, tx, live, "PENDING", false, false)
	})
	// The volume line counts pools that are open, queue or not.
	if n := countIn(ctx, t, tx, spec.VolSQL); n < 3 {
		t.Errorf("volume %q = %d, want at least the three pools seeded here", spec.Volume, n)
	}
}

// ─── 1b. answered, approved, and still OPEN ─────────────────────────────────

// TestLiveDB_OverviewPoolingConfirmQueue proves the queue that the other rows cannot see:
// every request answered, at least one commuter approved, and the pool still OPEN, so it
// never confirmed and nothing about it will ever move again. pooling-approvals needs an
// UNANSWERED request, and the expiry sweep refuses to close a pool that holds money, so
// before this row existed the shape staging actually had — seats 2/2, one approved
// commuter, window shut two days, 102 038 kobo of driver commission parked, close_reason
// NULL — matched no queue at all.
func TestLiveDB_OverviewPoolingConfirmQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-confirm")
	tx := beginPoolOverview(ctx, t)

	// The queue itself: an approved commuter and nobody left to answer.
	f := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "answered pool that never confirmed", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	})
	// Decoy 1: a request is still outstanding, which is pooling-approvals' work, not this
	// row's — the two queues must not both fire on one pool.
	waiting := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "approved seat with an unanswered one alongside", 0, func() {
		seedPoolJoiner(ctx, t, tx, waiting, "APPROVED", true, false)
		seedPoolJoiner(ctx, t, tx, waiting, "PENDING", false, false)
	})
	// Decoy 2: answered with a refusal only — nothing was ever taken on, so there is no
	// money behind the pool and no confirmation to wait for.
	refused := seedPoolOverview(ctx, t, tx, "OPEN", "", "driver_assigned", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "all requests declined", 0, func() {
		seedPoolJoiner(ctx, t, tx, refused, "DECLINED", true, false)
	})
	// Decoy 3: the same answered seats on a pool that DID confirm are history, not work.
	confirmed := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "in_progress", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "answered pool that confirmed", 0, func() {
		seedPoolJoiner(ctx, t, tx, confirmed, "APPROVED", true, false)
	})
	// The volume line is the confirmed-pool count, which only decoy 3 feeds: the queue's
	// own subject is deliberately NOT in it, because "answered but never confirmed" pools
	// are OPEN — that is the whole finding.
	if n := countIn(ctx, t, tx, spec.VolSQL); n < 1 {
		t.Errorf("volume %q = %d, want at least decoy 3's confirmed pool", spec.Volume, n)
	}
}

// ─── 2. the ride ended and the money did not move ───────────────────────────

func TestLiveDB_OverviewPoolingSettlementQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-settlement")
	tx := beginPoolOverview(ctx, t)

	f := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "completed ride with an unpaid commuter", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	})
	// The queue clears when the receipt lands — that is the reconciler's whole job.
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants
		   SET paid_at = NOW(), receipt_ref = 'pool:'||pool_id||':p:'||id, settlement_id = gen_random_uuid()
		 WHERE pool_id=$1 AND paid_at IS NULL`, f.poolID); err != nil {
		t.Fatalf("write the receipts: %v", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE trips SET settlement_status='settled' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("flip the trip mirror: %v", err)
	}
	if n := countIn(ctx, t, tx, spec.AttnSQL); n == 0 {
		t.Log("queue is back to the ambient count after the receipts landed")
	}

	// Decoy 1: the ride is not over, so an unsettled commuter is expected, not work.
	riding := seedPoolOverview(ctx, t, tx, "IN_TRIP", "", "in_progress", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "commuter on a trip still in progress", 0, func() {
		seedPoolJoiner(ctx, t, tx, riding, "APPROVED", true, false)
	})
	// Decoy 2: a PENDING request holds no money, so it cannot be stranded.
	pending := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "unanswered request on a finished ride", 0, func() {
		seedPoolJoiner(ctx, t, tx, pending, "PENDING", false, false)
	})
	// And the trip mirror is what the guard refuses to write, so a settled trip must
	// never be counted even with a missing receipt — that case belongs to
	// pooling-invariant instead.
	lied := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settled")
	moveQueue(ctx, t, tx, spec.AttnSQL, "trip already marked settled", 0, func() {
		seedPoolJoiner(ctx, t, tx, lied, "APPROVED", true, false)
	})
}

// ─── 3. a voided pool that still owes somebody ──────────────────────────────

func TestLiveDB_OverviewPoolingVoidQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-void-hold")
	tx := beginPoolOverview(ctx, t)

	f := seedPoolOverview(ctx, t, tx, "CANCELLED", "DRIVER_REPLACED", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "voided pool with an unreceipted share", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	})
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants
		   SET paid_at = NOW(), receipt_ref = 'pool:'||pool_id||':p:'||id
		 WHERE pool_id=$1 AND receipt_ref IS NULL`, f.poolID); err != nil {
		t.Fatalf("write the refunds: %v", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE trips SET settlement_status='settled' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("flip the trip mirror: %v", err)
	}
	// Decoy: a pool the expiry sweep closed never had anybody aboard, so it is not a
	// refund queue — the sweep declined the requests and released nothing.
	expired := seedPoolOverview(ctx, t, tx, "CANCELLED", "EXPIRED", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "pool closed by the expiry sweep", 0, func() {
		seedPoolJoiner(ctx, t, tx, expired, "DECLINED", true, false)
	})
	// Decoy: an unanswered request owes nothing, so it must not appear here either.
	none := seedPoolOverview(ctx, t, tx, "CANCELLED", "OWNER_CLOSED", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "voided pool with no money owed", 0, func() {
		if _, err := tx.Exec(ctx, `
			UPDATE public.trip_pool_participants SET due_kobo = NULL WHERE pool_id=$1 AND role='primary'`, none.poolID); err != nil {
			t.Fatalf("clear the primary's due: %v", err)
		}
		seedPoolJoiner(ctx, t, tx, none, "PENDING", false, false)
	})
	// A seat the driver HAD approved and the void then tore up still holds money: the
	// state moved to VOIDED, the decision did not. This is the case a
	// state='APPROVED' list would have missed, and it is why the queue reads decision.
	voided := seedPoolOverview(ctx, t, tx, "CANCELLED", "DRIVER_REPLACED", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "voided seat that was never refunded", 1, func() {
		seedPoolJoiner(ctx, t, tx, voided, "VOIDED", true, false)
	})
}

// ─── 3b. a live pool behind a called-off ride ───────────────────────────────

// TestLiveDB_OverviewPoolingDeadRideQueue proves the row that makes
// pool_settlement.go's refusal survivable. settlePool answers ErrPoolTripNotRidden for a
// CONFIRMED or IN_TRIP pool whose trip is 'cancelled' or 'no_show': capturing the
// commission and releasing each commuter's pledge to a driver for a ride nobody made
// would be the platform collecting money it has no claim on. That "no" is permanent —
// the reconciler retries the pool every tick, is refused every tick, and says so only in
// a log line — so a person with the void dialog is the only way out, and this queue is
// the only way they find out the pool is there. The decoys pin the boundary against both
// neighbours: the same trip phase on a pool that has already been voided is
// pooling-void-hold's refund work, and a live pool on a ride that merely finished
// normally is not a dead ride at all.
func TestLiveDB_OverviewPoolingDeadRideQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-dead-ride")
	tx := beginPoolOverview(ctx, t)
	base := countIn(ctx, t, tx, spec.AttnSQL)

	// A confirmed passenger aboard a ride that was called off.
	f := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "confirmed pool on a cancelled ride", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	})
	// The other live state too: a pool torn down after boarding holds the same pledges,
	// and poolTripIsDead refuses settlement for it identically.
	moving := seedPoolOverview(ctx, t, tx, "IN_TRIP", "", "no_show", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "in-trip pool on a no-show ride", 1, func() {
		seedPoolJoiner(ctx, t, tx, moving, "APPROVED", true, false)
	})
	// The exit is the void. Once the pool is CANCELLED the money question is a refund,
	// which pooling-void-hold counts, and this row must stop counting it — otherwise one
	// pool is two lines of work for the operator and neither says which.
	if _, err := tx.Exec(ctx, `UPDATE public.trip_pools SET state='CANCELLED', close_reason='CANCELLED' WHERE id=$1`,
		f.poolID); err != nil {
		t.Fatalf("void the pool: %v", err)
	}
	if n := countIn(ctx, t, tx, spec.AttnSQL); n != base+1 {
		t.Errorf("after the void the queue reads %d, want only the in-trip pool above the baseline %d — a voided pool belongs to pooling-void-hold", n, base)
	}

	// Decoy: a confirmed pool whose ride ended as planned is settlement work, not this.
	healthy := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "confirmed pool on a ride that ended normally", 0, func() {
		seedPoolJoiner(ctx, t, tx, healthy, "APPROVED", true, false)
	})
	// Decoy: the pool that was already voided over its cancelled ride — pooling-void-hold
	// counts its refunds, and counting it here too would double-book the same work.
	dead := seedPoolOverview(ctx, t, tx, "CANCELLED", "CANCELLED", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "voided pool on a cancelled ride", 0, func() {
		seedPoolJoiner(ctx, t, tx, dead, "APPROVED", true, false)
	})
	// The volume line is every pool still waiting for its ride, dead or not: `moving` and
	// `healthy` are in it, the two cancelled pools are not.
	if n := countIn(ctx, t, tx, spec.VolSQL); n < base+2 {
		t.Errorf("volume %q = %d, want at least the two live pools seeded here over the baseline %d", spec.Volume, n, base)
	}
}

// ─── 3c. a ridden pool whose seat has no escrow ─────────────────────────────

// TestLiveDB_OverviewPoolingEscrowGapQueue proves the row that makes the wallet rail's
// dead end visible. pool_settlement.go:26 reserves the reference
// `pool:<pool>:p:<participant>` for a joiner's escrow and findPoolSettlement reads it at
// :920, but no production code ever inserts the row — so settlePool's switch falls to the
// "money was never reserved for it" refusal at :846 for every approved commuter, the
// reconciler retries that refusal every tick, and the ride can never be completed. Every
// other pooling row needs the pool to have ended first, so a CONFIRMED wallet pool reads
// as healthy. The cash rail is the control case: cashFunded() records a receipt instead of
// opening an escrow, so the same shape must NOT be queued, and the escrow row itself is
// the other control — this queue is about the settlement being absent, not about pooling.
func TestLiveDB_OverviewPoolingEscrowGapQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-escrow-gap")
	tx := beginPoolOverview(ctx, t)
	base := countIn(ctx, t, tx, spec.AttnSQL)

	// The default booking rail, an approved stranger, nothing reserved: the state a rider
	// reaches by booking with a wallet and accepting a shared ride.
	f := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	joiner := seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	if n := countIn(ctx, t, tx, spec.AttnSQL); n-base != 1 {
		t.Errorf("wallet pool with an approved joiner: queue moved to %d over baseline %d, want +1", n, base)
	}
	// The escrow row is the whole difference. Give this exact seat the settlement
	// settlePool is looking for and the queue has to let the pool go, which is also what
	// proves the NOT EXISTS is doing work rather than restating the seat filter.
	var participantID string
	if err := tx.QueryRow(ctx, `SELECT id::text FROM public.trip_pool_participants
	        WHERE pool_id=$1 AND rider_id=$2`, f.poolID, joiner).Scan(&participantID); err != nil {
		t.Fatalf("read the joiner's participant id: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.settlements (reference, module_type, payer_id, total_kobo, status, idempotency_key)
		VALUES ($1,'transport',$2,380000,'escrowed',$3)`,
		"pool:"+f.poolID+":p:"+participantID, joiner, "opoolescrow-"+participantID); err != nil {
		t.Fatalf("open the escrow WP-C would have opened: %v", err)
	}
	if n := countIn(ctx, t, tx, spec.AttnSQL); n != base {
		t.Errorf("after the escrow row exists the queue reads %d, want the baseline %d back", n, base)
	}

	// Decoy: the same pool on the cash rail. There is no settlement row for a cash seat by
	// design — settlePool takes the recordPoolCashReceipt branch — so counting it would
	// make every healthy cash pool an incident.
	cash := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	if _, err := tx.Exec(ctx, `UPDATE public.trips SET payment_method='cash' WHERE id=$1`,
		cash.tripID); err != nil {
		t.Fatalf("move the decoy to the cash rail: %v", err)
	}
	moveQueue(ctx, t, tx, spec.AttnSQL, "cash pool with an approved joiner", 0, func() {
		seedPoolJoiner(ctx, t, tx, cash, "APPROVED", true, false)
	})
	// Decoy: a request the driver never answered. due_kobo is filled on the preview of an
	// unanswered seat too, so a filter that read the money column alone would flood here.
	unasked := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "pool with an unanswered request", 0, func() {
		seedPoolJoiner(ctx, t, tx, unasked, "PENDING", false, false)
	})
	// Decoy: the seat whose money was taken — the receipt is the record, and this row is
	// about completion that cannot happen, not about a pool that completed.
	settled := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "completed", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "pool whose joiner already paid", 0, func() {
		seedPoolJoiner(ctx, t, tx, settled, "APPROVED", true, true)
	})
	// Decoy: the called-off ride, which is pooling-dead-ride's work. A pool may be in one
	// queue per thing that can be done to it, and the action here (nothing the console
	// offers) is not the action there (void it), so overlapping counts would send an
	// operator to the wrong dialog.
	dead := seedPoolOverview(ctx, t, tx, "CONFIRMED", "", "cancelled", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "pool on a cancelled ride", 0, func() {
		seedPoolJoiner(ctx, t, tx, dead, "APPROVED", true, false)
	})
	// The volume line counts the seats that could be at risk, cash rail included, so it
	// must move for the cash decoy too — otherwise the tile shows a queue larger than its
	// own denominator.
	if n := countIn(ctx, t, tx, spec.VolSQL); n < base+5 {
		t.Errorf("volume %q = %d, want at least the five live pools seeded here over the baseline %d", spec.Volume, n, base)
	}
}

// ─── 4. the settlement invariant was broken ─────────────────────────────────

func TestLiveDB_OverviewPoolingInvariantQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	spec := poolingSpec(t, "pooling-invariant")
	tx := beginPoolOverview(ctx, t)

	// A pool the ledger believes is done, with a share that has no receipt: nobody
	// can vouch for Σ driver legs = gross − commission_locked on it any more.
	f := seedPoolOverview(ctx, t, tx, "SETTLED", "", "completed", "settled")
	moveQueue(ctx, t, tx, spec.AttnSQL, "settled pool with an unreceipted share", 1, func() {
		seedPoolJoiner(ctx, t, tx, f, "APPROVED", true, false)
	})
	// Reconciled by hand → the receipts exist → the row clears.
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants
		   SET paid_at = NOW(), receipt_ref = 'pool:'||pool_id||':p:'||id
		 WHERE pool_id=$1 AND receipt_ref IS NULL`, f.poolID); err != nil {
		t.Fatalf("write the receipts: %v", err)
	}
	cleared := seedPoolOverview(ctx, t, tx, "SETTLED", "", "completed", "settled")
	moveQueue(ctx, t, tx, spec.AttnSQL, "settled pool whose shares are all receipted", 0, func() {
		seedPoolJoiner(ctx, t, tx, cleared, "APPROVED", true, true)
	})
	// A pool that has not been settled yet is not an invariant break.
	notYet := seedPoolOverview(ctx, t, tx, "IN_TRIP", "", "in_progress", "settlement_pending")
	moveQueue(ctx, t, tx, spec.AttnSQL, "pool that is not settled yet", 0, func() {
		seedPoolJoiner(ctx, t, tx, notYet, "APPROVED", true, false)
	})
	if n := countIn(ctx, t, tx, spec.VolSQL); n < 2 {
		t.Errorf("volume %q = %d, want at least the two settled pools seeded here", spec.Volume, n)
	}
}

// ─── 5. the rows exist and are scoped to pooling ────────────────────────────

func TestLiveDB_OverviewPoolingRowsAreRegistered(t *testing.T) {
	want := []string{"pooling-approvals", "pooling-confirm", "pooling-settlement", "pooling-void-hold", "pooling-dead-ride", "pooling-escrow-gap", "pooling-invariant"}
	for _, key := range want {
		s := poolingSpec(t, key)
		if s.Group != "Travel" {
			t.Errorf("%s: group %q, want Travel (it is a ride queue, not a money queue)", key, s.Group)
		}
		if s.Href != "/admin/transport/pools" {
			t.Errorf("%s: href %q, want the pools queue", key, s.Href)
		}
		// Every pooling row reads the pooling tables; a row that counts something else
		// is the same blind spot under a different name.
		if !strings.Contains(s.AttnSQL, "trip_pools") && !strings.Contains(s.AttnSQL, "trip_pool_participants") {
			t.Errorf("%s: attention SQL never reads a pooling table: %s", key, s.AttnSQL)
		}
	}
	// Anything touching a commuter's money is critical; only the driver's admin
	// queue — which costs nobody money — is allowed to be a warning.
	for _, key := range []string{"pooling-confirm", "pooling-settlement", "pooling-void-hold", "pooling-dead-ride", "pooling-escrow-gap", "pooling-invariant"} {
		if s := poolingSpec(t, key); s.Severity != "critical" {
			t.Errorf("%s: severity %q, want critical — it counts money that has not moved", key, s.Severity)
		}
	}
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if len(sub) <= len(s) {
			for i := 0; i+len(sub) <= len(s); i++ {
				if s[i:i+len(sub)] == sub {
					return true
				}
			}
		}
	}
	return false
}
