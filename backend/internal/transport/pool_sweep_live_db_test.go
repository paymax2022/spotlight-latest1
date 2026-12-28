package transport

// LIVE-DB proofs for WP-D: the stranded-escrow guard, the expiry sweep and the
// receipt mirror, exercised against the real Supabase schema so the CHECKs, the
// FKs and the approval-order read are part of the evidence rather than assumptions.
//
// Every case seeds inside a transaction and rolls back. This database is shared
// with live sessions, and settlement.Settle — the only path that touches the
// ledger — commits on its own connection regardless of the transaction it is called
// from (internal/finance/settlement/service.go opens it), so the ledger journal of a
// pooled settle is NOT proven here; the money identity behind it is proven offline
// over the reference fixtures in pool_settlement_test.go and at the ledger layer in
// internal/finance/settlement/pooling_split_test.go. What is proven here is
// everything the guard, the sweeps and the receipts do to ROWS.
//
// Two rules follow from the sharing:
//   - nothing counts global rows. The sweeps' candidate lists are deliberately
//     unfiltered, so assertions name MY ids and are lower-bounded, not equalities.
//   - both passes of an idempotency proof run inside ONE transaction, so the second
//     pass sees the first pass's (still uncommitted) work rather than somebody
//     else's pools.
//
// Skipped unless TEST_DATABASE_URL is set.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/transport/pooling"
)

// poolSweepPool opens the shared test database and registers the close BEFORE any
// seeding, as this repo's cleanup ordering requires.
func poolSweepPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping pooling settlement live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	return pool
}

// poolSweepTx hands back a transaction that is always rolled back.
func poolSweepTx(ctx context.Context, t *testing.T, pool *pgxpool.Pool) pgx.Tx {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	return tx
}

type poolFixture struct {
	tripID, poolID, driverID, driverUser, riderA string
	approved                                     []string
	pending                                      []string
	q                                            *pooling.QuoteResult
}

// seedPool builds rider A, a driver, a trip, a pool frozen at the engine's own
// numbers, and its membership: A plus `approved` answered joiners plus `pending`
// unanswered requests.
//
// The money columns come from pooling.Quote rather than from hand-picked numbers,
// which is part of what these tests prove: the schema's CHECKs (gross ≥ fare,
// net = gross − commission, due > 0, a primary pays no bonus) accept exactly the
// manifest the engine produces, so nothing downstream has to bend a figure to fit.
//
// decided_at is staggered in reverse to the insert order so the read has to recover
// the driver-approval order — that order is the largest-remainder tie-break, so a
// loader that returned physical order would silently move the odd kobo.
func seedPool(ctx context.Context, t *testing.T, tx pgx.Tx, state string, deadline time.Time, approved, pending int) *poolFixture {
	t.Helper()
	f := &poolFixture{tripID: uuid.NewString(), poolID: uuid.NewString(), driverID: uuid.NewString()}
	f.riderA = uuid.NewString()
	f.driverUser = uuid.NewString()
	for _, id := range []string{f.riderA, f.driverUser} {
		if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, id, id+"@poolsweep.test"); err != nil {
			t.Fatalf("seed auth user: %v", err)
		}
	}
	// drivers.id has no DEFAULT, so the fixture names it; the pool snapshots it.
	if err := tx.QueryRow(ctx, `
		INSERT INTO drivers (id, user_id, name, vehicle_reg, status, verification_status)
		VALUES ($1,$2,'Pool Sweep Driver',$3,'online','approved') RETURNING id`,
		f.driverID, f.driverUser, "POOL-"+f.driverID[:8]).Scan(&f.driverID); err != nil {
		t.Fatalf("seed driver: %v", err)
	}

	in := pooling.QuoteInput{
		FareKobo: 1_000_000, RouteLengthM: 10_000, CommissionBps: 800,
		PrimaryRiderID: f.riderA,
	}
	// Two distinct journeys: one short hop, one almost the whole route, so the
	// weights are unequal and the largest-remainder path is exercised.
	stops := [][2]int64{{1000, 5000}, {6000, 9500}, {2000, 8000}, {3000, 3800}}
	n := 0
	for i := 0; i < approved && n < len(stops); i, n = n+1, n+1 {
		id := uuid.NewString()
		f.approved = append(f.approved, id)
		in.Joiners = append(in.Joiners, pooling.Leg{
			RiderID: id, State: pooling.StateApproved, PickupM: stops[n][0], DropoffM: stops[n][1],
		})
	}
	for i := 0; i < pending && n < len(stops); i, n = n+1, n+1 {
		id := uuid.NewString()
		f.pending = append(f.pending, id)
		in.Joiners = append(in.Joiners, pooling.Leg{
			RiderID: id, State: pooling.StatePending, PickupM: stops[n][0], DropoffM: stops[n][1],
		})
	}
	q, err := pooling.Quote(in)
	if err != nil {
		t.Fatalf("Quote: %v", err)
	}
	f.q = q

	if _, err := tx.Exec(ctx, `
		INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo,
		                   idempotency_key, settlement_status)
		VALUES ($1,$2,$3,'A','B',$4,$5,'settlement_pending')`,
		f.tripID, f.riderA, f.driverID, q.FareKobo, "poolsweep-"+f.tripID); err != nil {
		t.Fatalf("seed trips: %v", err)
	}

	// Locked totals are only legal on a non-OPEN pool (trip_pools_locked_totals_ck),
	// so an OPEN fixture carries NULLs and the sweep has to supply the figures.
	open := state == "OPEN"
	var gross, fee, net, confirmedAt any
	if !open {
		gross, fee, net, confirmedAt = q.GrossKobo, q.CommissionKobo, q.NetKobo, time.Now().Add(-55*time.Minute)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pools
		    (id, trip_id, driver_id, state, seats_total, seats_taken, fare_kobo, route_length_m,
		     commission_bps, join_deadline_at, confirmed_at, gross_kobo, commission_locked_kobo, net_kobo)
		VALUES ($1,$2,$3,$4,4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		f.poolID, f.tripID, f.driverID, state, 1+len(in.Joiners), q.FareKobo, q.RouteLengthM,
		q.CommissionBps, deadline, confirmedAt, gross, fee, net); err != nil {
		t.Fatalf("seed trip_pools (%s): %v", state, err)
	}

	base := time.Now().Add(-30 * time.Minute)
	// A answered last on purpose: her position in the money order comes from her
	// role, not from a timestamp.
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pool_participants
		    (pool_id, rider_id, role, state, travelled_m, initial_kobo, share_kobo, bonus_kobo,
		     due_kobo, authorised_max_kobo, decision, decided_by, decided_at, pin)
		VALUES ($1,$2,'primary','APPROVED',$3,$4,$4,0,$4,$4,'approved','driver',$5,'123456')`,
		f.poolID, f.riderA, q.RouteLengthM, q.PrimaryDueKobo, base.Add(time.Hour)); err != nil {
		t.Fatalf("seed primary participant: %v", err)
	}
	for i, leg := range in.Joiners {
		var sh *pooling.Share
		for j := range q.Participants {
			if q.Participants[j].RiderID == leg.RiderID {
				sh = &q.Participants[j]
				break
			}
		}
		if sh == nil {
			t.Fatalf("engine returned no share for joiner %s", leg.RiderID)
		}
		// Reverse the decided_at order relative to insertion so a loader that leans on
		// ctid instead of decided_at is caught below.
		decided := base.Add(time.Duration(len(in.Joiners)-i) * time.Minute)
		approved := leg.State == pooling.StateApproved
		decision, decidedBy := anySet(approved, "approved"), anySet(approved, "driver")
		// rider_id is a real FK (only invite_id is unenforced), so a commuter who
		// holds a seat must be a principal the database knows about.
		if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`,
			leg.RiderID, leg.RiderID+"@poolsweep.test"); err != nil {
			t.Fatalf("seed joiner auth user: %v", err)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.trip_pool_participants
			    (pool_id, rider_id, role, state, pickup_m, dropoff_m, travelled_m, initial_kobo,
			     share_kobo, bonus_kobo, due_kobo, authorised_max_kobo, decision, decided_by, decided_at, pin)
			VALUES ($1,$2,'joiner',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
			f.poolID, leg.RiderID, string(leg.State), leg.PickupM, leg.DropoffM, nilIfZero(sh.TravelledM),
			sh.InitialKobo, sh.ShareKobo, nilIfZero(sh.BonusKobo), nilIfZero(sh.DueKobo),
			nilIfZero(sh.ShareKobo+sh.BonusKobo), decision, decidedBy, decided,
			fmt.Sprintf("2%05d", i+1)); err != nil {
			t.Fatalf("seed joiner participant %d (%s): %v", i, leg.State, err)
		}
	}
	return f
}

func anySet[T any](ok bool, v T) any {
	if !ok {
		return nil
	}
	return v
}

// nilIfZero: due_kobo has a > 0 CHECK and a non-contributing row has nothing to pay,
// so an unanswered request stores NULL rather than 0 kobo.
func nilIfZero(v int64) any {
	if v <= 0 {
		return nil
	}
	return v
}

// ─── 1. the expiry sweep ────────────────────────────────────────────────────

func TestPoolExpirySweep_LiveDB(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	grace := 10 * time.Minute

	// (a) OPEN, window shut a while ago, nothing but unanswered requests → expires.
	stale := seedPool(ctx, t, tx, "OPEN", time.Now().Add(-time.Hour), 0, 2)
	// (b) Same, but a joiner is APPROVED → money is behind that seat, and closing it
	// belongs to the void path, not to a sweeper.
	joined := seedPool(ctx, t, tx, "OPEN", time.Now().Add(-time.Hour), 1, 1)
	// (c) Window shut less than the grace ago → a join may be in flight at the
	// deadline; the sweep must leave it alone.
	fresh := seedPool(ctx, t, tx, "OPEN", time.Now().Add(-time.Minute), 0, 1)

	n, done, err := expireStalePools(ctx, tx, grace)
	if err != nil {
		t.Fatalf("expireStalePools: %v", err)
	}
	if !containsID(done, stale.poolID) {
		t.Errorf("expireStalePools returned %d pool(s) %v, want this fixture's %s in the list — "+
			"the Service seam unwinds exactly these, so a missing id is a stranded hold", n, done, stale.poolID)
	}
	if n < 1 {
		t.Fatalf("expired = %d, want at least the one stale pool this fixture created", n)
	}
	t.Logf("sweep expired %d pool(s) on this database (mine plus anything already past its window)", n)

	var state, reason string
	var gross, fee, net int64
	if err := tx.QueryRow(ctx, `
		SELECT state, close_reason, gross_kobo, commission_locked_kobo, net_kobo
		FROM public.trip_pools WHERE id=$1`, stale.poolID).Scan(&state, &reason, &gross, &fee, &net); err != nil {
		t.Fatalf("read expired pool: %v", err)
	}
	if state != "CANCELLED" || reason != "EXPIRED" {
		t.Errorf("expired pool is %s/%s, want CANCELLED/EXPIRED", state, reason)
	}
	// Nobody joined, so there was no ride and no revenue: gross is the solo fare, the
	// locked commission is 0, net = gross - 0. Locking the prorated cut here — the old
	// shape — told the admin rail this pool was owed money no capture would ever post,
	// which reads as PARTIAL with outstanding = the whole fee, forever. cancelPoolTx
	// writes the same trio for a voided pool; expiry is the same fact.
	if gross != stale.q.FareKobo || fee != 0 || net != gross {
		t.Errorf("expired totals gross/fee/net = %d/%d/%d, want %d/0/%d",
			gross, fee, net, stale.q.FareKobo, stale.q.FareKobo)
	}
	// The requests nobody answered are declined by the system — and only they are.
	// A's approved row must survive, or the receipt has nothing to point at.
	var approved, declined, bySystem int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE state='APPROVED'),
		       count(*) FILTER (WHERE state='DECLINED'),
		       count(*) FILTER (WHERE state='DECLINED' AND decided_by='system')
		FROM public.trip_pool_participants WHERE pool_id=$1`, stale.poolID).
		Scan(&approved, &declined, &bySystem); err != nil {
		t.Fatalf("read participants: %v", err)
	}
	if approved != 1 || declined != 2 || bySystem != 2 {
		t.Errorf("expired pool approved/declined/decided_by_system = %d/%d/%d, want 1/2/2",
			approved, declined, bySystem)
	}

	for _, tc := range []struct {
		label  string
		poolID string
	}{
		{"an approved joiner holds the pool open", joined.poolID},
		{"inside the grace window", fresh.poolID},
	} {
		var s string
		if err := tx.QueryRow(ctx, `SELECT state FROM public.trip_pools WHERE id=$1`, tc.poolID).Scan(&s); err != nil {
			t.Fatalf("read %s: %v", tc.label, err)
		}
		if s != "OPEN" {
			t.Errorf("%s: pool state = %s, want OPEN (untouched)", tc.label, s)
		}
	}

	// Idempotent, and second-pass-safe: inside the SAME transaction the guarded
	// UPDATE has nothing left to write, so the count is exactly 0 and no state
	// version moves twice.
	var v1 int64
	if err := tx.QueryRow(ctx, `SELECT state_version FROM public.trip_pools WHERE id=$1`, stale.poolID).Scan(&v1); err != nil {
		t.Fatalf("read state_version: %v", err)
	}
	again, againDone, err := expireStalePools(ctx, tx, grace)
	if err != nil {
		t.Fatalf("second expireStalePools: %v", err)
	}
	if len(againDone) != 0 {
		t.Errorf("second pass returned %v, want none — the unwind list is how money gets returned, so a "+
			"pool listed twice is a pool released twice", againDone)
	}
	if again != 0 {
		t.Errorf("second pass expired %d pools, want 0 — the guarded UPDATE is not the arbiter", again)
	}
	var v2 int64
	if err := tx.QueryRow(ctx, `SELECT state_version FROM public.trip_pools WHERE id=$1`, stale.poolID).Scan(&v2); err != nil {
		t.Fatalf("re-read state_version: %v", err)
	}
	if v2 != v1 {
		t.Errorf("state_version moved %d → %d on a no-op pass", v1, v2)
	}
}

// ─── 2. the stranded-escrow guard (the headline) ────────────────────────────

// TestStrandedEscrowGuard_LiveDB is D-15's refusal on real rows: a pooled trip may
// not be called settled while any commuter's money record is missing, and the
// refusal must reach the caller instead of vanishing into a `_, _ =`.
func TestStrandedEscrowGuard_LiveDB(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	f := seedPool(ctx, t, tx, "CONFIRMED", time.Now().Add(-time.Hour), 2, 1)

	n, err := poolUnsettledParticipants(ctx, tx, f.tripID)
	if err != nil {
		t.Fatalf("poolUnsettledParticipants: %v", err)
	}
	// A plus every APPROVED joiner; the unanswered request holds no money and so can
	// neither block the trip nor be stranded by it.
	if want := 1 + len(f.approved); n != want {
		t.Fatalf("unsettled = %d, want %d", n, want)
	}

	wrote, err := markPoolTripSettled(ctx, tx, f.tripID)
	if !errors.Is(err, ErrPoolParticipantsUnsettled) {
		t.Fatalf("guard error = %v, want ErrPoolParticipantsUnsettled", err)
	}
	if wrote {
		t.Error("the guard reported a write while refusing to settle")
	}
	var status string
	if err := tx.QueryRow(ctx, `SELECT settlement_status FROM trips WHERE id=$1`, f.tripID).Scan(&status); err != nil {
		t.Fatalf("read trips.settlement_status: %v", err)
	}
	if status != "settlement_pending" {
		t.Errorf("trip settlement_status = %s after a refusal, want settlement_pending", status)
	}
	// Half a pool is exactly the stranded state this exists to catch: A's money
	// landing must not let the trip be called settled over the joiners.
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants SET paid_at = NOW() WHERE pool_id=$1 AND role='primary'`, f.poolID); err != nil {
		t.Fatalf("pay A: %v", err)
	}
	if _, err := markPoolTripSettled(ctx, tx, f.tripID); !errors.Is(err, ErrPoolParticipantsUnsettled) {
		t.Fatalf("guard after paying only A = %v, want ErrPoolParticipantsUnsettled", err)
	}

	// Everyone paid → the guard lets the mirror through, and only once.
	if _, err := tx.Exec(ctx, `
		UPDATE public.trip_pool_participants SET paid_at = NOW() WHERE pool_id=$1 AND paid_at IS NULL`, f.poolID); err != nil {
		t.Fatalf("pay the rest: %v", err)
	}
	if n, err := poolUnsettledParticipants(ctx, tx, f.tripID); err != nil || n != 0 {
		t.Fatalf("unsettled = %d (%v) after every receipt, want 0", n, err)
	}
	if wrote, err := markPoolTripSettled(ctx, tx, f.tripID); err != nil || !wrote {
		t.Fatalf("markPoolTripSettled after full settlement = %v, %v; want true, nil", wrote, err)
	}
	if err := tx.QueryRow(ctx, `SELECT settlement_status FROM trips WHERE id=$1`, f.tripID).Scan(&status); err != nil {
		t.Fatalf("re-read settlement_status: %v", err)
	}
	if status != "settled" {
		t.Errorf("settlement_status = %s, want settled", status)
	}
	// Re-running the sweep must not re-flip or re-touch an already settled trip.
	if wrote, err := markPoolTripSettled(ctx, tx, f.tripID); err != nil || wrote {
		t.Errorf("second markPoolTripSettled = %v, %v; want false, nil (already settled)", wrote, err)
	}
	// A trip with no pool at all keeps behaving as it always did.
	soloTrip, soloRider := uuid.NewString(), uuid.NewString()
	if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, soloRider, soloRider+"@poolsweep.test"); err != nil {
		t.Fatalf("seed solo rider: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo,
		                   idempotency_key, settlement_status)
		VALUES ($1,$2,$3,'A','B',150000,$4,'settlement_pending')`,
		soloTrip, soloRider, f.driverID, "poolsweep-solo-"+soloTrip); err != nil {
		t.Fatalf("seed solo trip: %v", err)
	}
	if wrote, err := markPoolTripSettled(ctx, tx, soloTrip); err != nil || !wrote {
		t.Errorf("solo trip markPoolTripSettled = %v, %v; want true, nil", wrote, err)
	}
}

// ─── 3. the receipt mirror ──────────────────────────────────────────────────

func TestPoolReceiptWrittenOnce_LiveDB(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	f := seedPool(ctx, t, tx, "CONFIRMED", time.Now().Add(-time.Hour), 2, 0)

	var participantID, riderID string
	if err := tx.QueryRow(ctx, `
		SELECT id, rider_id FROM public.trip_pool_participants
		 WHERE pool_id=$1 AND role='joiner' ORDER BY joined_at LIMIT 1`, f.poolID).
		Scan(&participantID, &riderID); err != nil {
		t.Fatalf("read a joiner row: %v", err)
	}
	leg := poolLeg{
		PoolID: f.poolID, ParticipantID: participantID, RiderID: riderID,
		Reference: poolSettlementReference(f.poolID, participantID), SettlementID: uuid.NewString(),
	}
	wrote, err := recordPoolReceipt(ctx, tx, leg)
	if err != nil {
		t.Fatalf("recordPoolReceipt: %v", err)
	}
	if !wrote {
		t.Fatal("the first receipt wrote 0 rows")
	}
	// A retried sweep must not move a receipt onto somebody already paid, even with
	// different numbers: paid_at IS NULL is the whole guard.
	again := poolLeg{PoolID: f.poolID, ParticipantID: participantID, RiderID: riderID,
		Reference: poolSettlementReference(f.poolID, "someone-else"), SettlementID: uuid.NewString()}
	wrote2, err := recordPoolReceipt(ctx, tx, again)
	if err != nil {
		t.Fatalf("second recordPoolReceipt: %v", err)
	}
	if wrote2 {
		t.Error("a paid participant's receipt was overwritten — the sweep is not idempotent")
	}
	var ref, settleID string
	var paidAt time.Time
	if err := tx.QueryRow(ctx, `
		SELECT receipt_ref, settlement_id, paid_at FROM public.trip_pool_participants WHERE id=$1`, participantID).
		Scan(&ref, &settleID, &paidAt); err != nil {
		t.Fatalf("read receipt: %v", err)
	}
	if ref != leg.Reference || settleID != leg.SettlementID {
		t.Errorf("receipt = %s/%s, want %s/%s", ref, settleID, leg.Reference, leg.SettlementID)
	}
	// The receipt is what the guard counts, so writing one must retire that member.
	n, err := poolUnsettledParticipants(ctx, tx, f.tripID)
	if err != nil {
		t.Fatalf("poolUnsettledParticipants: %v", err)
	}
	if want := 1 + len(f.approved) - 1; n != want {
		t.Errorf("unsettled after one receipt = %d, want %d", n, want)
	}
}

// ─── 4. the live rows reproduce the ledger plan ─────────────────────────────

// TestPoolManifestRoundTripFromLiveRows is the money proof that can be made without
// committing anything: read the seeded rows back through the same loader the
// reconciler uses, re-price them, and show the ledger legs agree with the totals the
// schema already stores. Σ provider == trip_pools.net_kobo is the figure the driver
// is paid; if the row shape, the read order or the snapshot drifts, this fails.
func TestPoolManifestRoundTripFromLiveRows(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	f := seedPool(ctx, t, tx, "CONFIRMED", time.Now().Add(-time.Hour), 2, 1)

	m, err := loadPoolManifest(ctx, tx, f.poolID)
	if err != nil {
		t.Fatalf("loadPoolManifest: %v", err)
	}
	if m.TripID != f.tripID || m.FareKobo != f.q.FareKobo || m.RouteLengthM != f.q.RouteLengthM ||
		m.CommissionBps != f.q.CommissionBps {
		t.Fatalf("snapshot read back wrong: %+v", m)
	}
	if m.DriverID == nil || *m.DriverID != f.driverID {
		t.Fatalf("pool driver snapshot = %v, want %s", m.DriverID, f.driverID)
	}
	// Joiner order is the driver's approval order, not the insert order: f.approved
	// was inserted with the LATER decided_at first, so recovering it proves the read
	// sorts. A's own position is irrelevant — quoteInput takes her from the role.
	//
	// The manifest is the whole membership record INCLUDING the unanswered request: it
	// is the audit trail, and what keeps that seat unfunded is plan(). What the read
	// must not do is invent a decision — a loader defaulting an undecided row to
	// APPROVED would mint a seat and money out of a request nobody answered.
	var order, unanswered []string
	for _, mem := range m.Members {
		if mem.Role == pooling.RoleJoiner && mem.State == pooling.StateApproved {
			order = append(order, mem.RiderID)
		}
		if mem.Role == pooling.RoleJoiner && mem.State == pooling.StatePending {
			unanswered = append(unanswered, mem.RiderID)
		}
	}
	if strings.Join(unanswered, ",") != strings.Join(f.pending, ",") {
		t.Errorf("unanswered requests on the read = %v, want %v", unanswered, f.pending)
	}
	if strings.Join(order, ",") != strings.Join(reverse(f.approved), ",") {
		t.Errorf("approval order from the read = %v, want %v (insert order was reversed)",
			order, reverse(f.approved))
	}
	for _, mem := range m.Members {
		if mem.Role == pooling.RoleJoiner && mem.State == pooling.StateApproved && !mem.HasStops {
			t.Errorf("joiner %s has no projected stops", mem.ParticipantID)
		}
	}

	legs, q, err := m.plan(f.driverUser)
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	if q.GrossKobo != f.q.GrossKobo || q.CommissionKobo != f.q.CommissionKobo || q.NetKobo != f.q.NetKobo {
		t.Fatalf("re-pricing the live rows moved the totals: %d/%d/%d vs %d/%d/%d",
			q.GrossKobo, q.CommissionKobo, q.NetKobo, f.q.GrossKobo, f.q.CommissionKobo, f.q.NetKobo)
	}
	if len(legs) != 1+len(f.approved) {
		t.Fatalf("%d legs, want %d (A plus the approved joiners)", len(legs), 1+len(f.approved))
	}
	// The row survives the read; the money does not. A rider who never had a request
	// answered must not end up with a leg, whatever the manifest says about them.
	for _, l := range legs {
		for _, ghost := range f.pending {
			if l.ParticipantID == ghost || l.RiderID == ghost {
				t.Errorf("unanswered request %s got a leg of %d kobo", ghost, l.TotalKobo)
			}
		}
	}
	var provider, platform, rider int64
	for _, l := range legs {
		if l.ProviderKobo+l.PlatformKobo+l.RiderKobo != l.TotalKobo {
			t.Fatalf("leg %s: %d+%d+%d != escrowed %d", l.ParticipantID, l.ProviderKobo, l.PlatformKobo, l.RiderKobo, l.TotalKobo)
		}
		provider += l.ProviderKobo
		platform += l.PlatformKobo
		rider += l.RiderKobo
	}
	var storedGross, storedFee, storedNet int64
	if err := tx.QueryRow(ctx, `
		SELECT gross_kobo, commission_locked_kobo, net_kobo FROM public.trip_pools WHERE id=$1`, f.poolID).
		Scan(&storedGross, &storedFee, &storedNet); err != nil {
		t.Fatalf("read stored totals: %v", err)
	}
	if provider != storedNet {
		t.Errorf("Σ provider legs %d != stored net_kobo %d (residual %d)", provider, storedNet, provider-storedNet)
	}
	if platform != storedFee {
		t.Errorf("Σ platform legs %d != stored commission_locked_kobo %d", platform, storedFee)
	}
	if storedGross-storedFee != provider {
		t.Errorf("identity broken on the stored columns: %d − %d != %d", storedGross, storedFee, provider)
	}
	// A's rider leg is a released share of the fare and the only rider leg in the pool.
	if want := f.q.FareKobo - f.q.PrimaryDueKobo; rider != want {
		t.Errorf("Σ rider legs %d != A's released share %d", rider, want)
	}
	t.Logf("live rows → legs: Σprovider=%d (net=%d), Σplatform=%d (fee=%d), release=%d",
		provider, storedNet, platform, storedFee, rider)

	// D-13 scoping: the escrow A funded stays addressed by the trip reference and the
	// pool legs stay out of that namespace, so the solo-path sweeps matching
	// 'trip:%' can never pick up a pooled leg (or vice versa).
	if strings.HasPrefix(poolTripReference(f.tripID), "pool:") {
		t.Errorf("trip reference crossed into the pool namespace")
	}
	for _, l := range legs {
		if strings.HasPrefix(l.Reference, "trip:") {
			t.Errorf("pool leg %q sits in the trip namespace", l.Reference)
		}
		if l.Reference != poolSettlementReference(l.PoolID, l.ParticipantID) {
			t.Errorf("leg reference %q is not pool:%s:p:%s", l.Reference, l.PoolID, l.ParticipantID)
		}
	}
}

func reverse(ids []string) []string {
	out := make([]string, 0, len(ids))
	for i := len(ids) - 1; i >= 0; i-- {
		out = append(out, ids[i])
	}
	return out
}

// ─── 5. no escrow → no silence ──────────────────────────────────────────────

// TestPoolSettlementRefusesWithoutEscrow: settlePool must stop before the ledger when
// a participant has no escrow record. The stranded-escrow bug this package exists to
// kill is a pool marked settled whose money was never reserved, so a sweep that
// reported success here would recreate it on demand.
func TestPoolSettlementRefusesWithoutEscrow(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	f := seedPool(ctx, t, tx, "IN_TRIP", time.Now().Add(-time.Hour), 2, 0)

	// The settlement seam is present but holds no connection of its own: nothing in
	// this path may reach the ledger, and if it tried the test would fail loudly.
	svc := NewService(nil, settlement.NewService(nil, nil))
	err := svc.settlePool(ctx, tx, f.poolID)
	if err == nil {
		t.Fatal("settlePool succeeded with no escrow settlement for any participant")
	}
	if !strings.Contains(err.Error(), "no escrow settlement") {
		t.Fatalf("settlePool error = %v, want the missing-escrow invariant break", err)
	}
	var state string
	var paid int
	if err := tx.QueryRow(ctx, `SELECT state FROM public.trip_pools WHERE id=$1`, f.poolID).Scan(&state); err != nil {
		t.Fatalf("read pool state: %v", err)
	}
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM public.trip_pool_participants WHERE pool_id=$1 AND paid_at IS NOT NULL`, f.poolID).
		Scan(&paid); err != nil {
		t.Fatalf("count paid participants: %v", err)
	}
	if state != "IN_TRIP" {
		t.Errorf("pool state moved to %s on a failed settle, want IN_TRIP", state)
	}
	if paid != 0 {
		t.Errorf("%d participants got a receipt with no money behind it", paid)
	}
}

// ─── 6. the stranded sweep keeps going ──────────────────────────────────────

// TestStrandedSweepKeepsGoingAndScopesByAge: one broken pool must not abort the tick
// for the others, the candidate list must respect the grace window, and a sweep that
// cannot move money must leave every row where it found it.
func TestStrandedSweepKeepsGoingAndScopesByAge(t *testing.T) {
	ctx := context.Background()
	pool := poolSweepPool(t)
	tx := poolSweepTx(ctx, t, pool)
	grace := 10 * time.Minute

	stranded := seedPool(ctx, t, tx, "CONFIRMED", time.Now().Add(-time.Hour), 2, 0)
	if _, err := tx.Exec(ctx, `UPDATE trips SET updated_at = NOW() - interval '2 hours' WHERE id=$1`, stranded.tripID); err != nil {
		t.Fatalf("age the stranded trip: %v", err)
	}
	recent := seedPool(ctx, t, tx, "CONFIRMED", time.Now().Add(-time.Hour), 2, 0)
	if _, err := tx.Exec(ctx, `UPDATE trips SET updated_at = NOW() - interval '1 minute' WHERE id=$1`, recent.tripID); err != nil {
		t.Fatalf("age the recent trip: %v", err)
	}

	svc := NewService(nil, settlement.NewService(nil, nil))
	drove, err := svc.reconcileStrandedPoolSettlements(ctx, tx, grace)
	if err != nil {
		t.Fatalf("reconcileStrandedPoolSettlements: %v", err)
	}
	// Neither pool can settle — no escrow record exists for either — so the sweep
	// drives nothing. That it returns at all is the assertion: a failure on the first
	// candidate used to be the reason the second was never looked at.
	if drove != 0 {
		t.Errorf("drove = %d with no escrow rows present, want 0", drove)
	}
	for _, tc := range []struct {
		label, poolID, tripID, wanted string
		unpaid                        int
	}{
		{"stranded pool stays visible to Needs attention", stranded.poolID, stranded.tripID, "CONFIRMED", 1 + len(stranded.approved)},
		{"recent pool is not a candidate at all", recent.poolID, recent.tripID, "CONFIRMED", 1 + len(recent.approved)},
	} {
		var s string
		if err := tx.QueryRow(ctx, `SELECT state FROM public.trip_pools WHERE id=$1`, tc.poolID).Scan(&s); err != nil {
			t.Fatalf("read %s: %v", tc.label, err)
		}
		if s != tc.wanted {
			t.Errorf("%s: pool state %s, want %s", tc.label, s, tc.wanted)
		}
		var n int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM public.trip_pool_participants
			 WHERE pool_id=$1 AND paid_at IS NULL AND state='APPROVED'`, tc.poolID).Scan(&n); err != nil {
			t.Fatalf("count unpaid: %v", err)
		}
		if n != tc.unpaid {
			t.Errorf("%s: %d unpaid participants, want %d", tc.label, n, tc.unpaid)
		}
		var tripStatus string
		if err := tx.QueryRow(ctx, `SELECT settlement_status FROM trips WHERE id=$1`, tc.tripID).Scan(&tripStatus); err != nil {
			t.Fatalf("read trip status: %v", err)
		}
		if tripStatus != "settlement_pending" {
			t.Errorf("%s: trip settlement_status = %s after a failed sweep, want settlement_pending", tc.label, tripStatus)
		}
	}
}

// containsID reports whether one of the sweep's returned pool ids is the wanted one.
func containsID(ids []string, want string) bool {
	for _, id := range ids {
		if id == want {
			return true
		}
	}
	return false
}
