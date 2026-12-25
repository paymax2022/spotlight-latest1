package transport

// LIVE-DB regression for the two pooling write rails that staging proved dead end to end
// on 2026-12-23 (pool c3de6eea-341b-4062-81ad-baf9d8786769, staging backend image 291f9798f):
//
//	POST /api/finance/mobility/pools/:id/requests/:participantId/decide          -> 500
//	    [httperr] sanitized 500 (request_id=96f802ae-63e7-4ea5-bc3b-240bd2614581):
//	    ERROR: new row for relation "trip_pool_participants" violates check constraint
//	           "trip_pool_participants_decision_check" (SQLSTATE 23514)
//
//	POST /api/finance/driver/trips/:id/pooling/participants/:pid/verify-pin      -> 409
//	    {"code":"POOL_STATE_CONFLICT","error":"this pool has no primary rider recorded"}
//
// Nothing in the suite covered either one. pool_handler_test.go stubs the service, and the
// sweep live-DB suites seed participants directly and only read them back — so no test had
// ever driven DecidePoolRequest or VerifyParticipantPin against the real CHECK constraints.
// That is exactly how an uppercase state constant came to be written into a lowercase
// column, and how a handover quote came to be priced from a one-row manifest.
//
// Unlike pool_sweep_live_db_test.go, these fixtures COMMIT: both methods under test open
// their own transactions (s.poolTx / s.db), so a rolled-back seed is invisible to them.
// Removal is testsupport.CleanupUsers, and the money rail is deliberately the ESCROW one —
// a wallet trip, not cash — so reconcilePoolReservation moves a pledge and writes no ledger
// journal: the run leaves no money residue on the shared database.

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/testsupport"
	"spotlight/backend/internal/transport/pooling"
)

// poolDecideFixture is one pool frozen at the moment a join request is waiting: A aboard
// and APPROVED (the way PoolConsent writes it), plus `pending` PENDING seats priced by the
// same join preview the route writes (authorised_max = the due the commuter was shown, D-8).
type poolDecideSeat struct {
	riderID string
	rowID   string
	due     int64 // previewed, and the ceiling the commuter authorised at join
	pin     string
}

type poolDecideFixture struct {
	tripID     string
	poolID     string
	driverRow  string
	driverUser string
	riderA     string
	seats      []poolDecideSeat
}

// newPoolDecideFixture writes the rows through the same columns the app's own rails use, and
// takes the commission snapshot from the LIVE rate card via poolCommissionSnapshot — the
// way OpenPool does. Hand-picking bps instead would make poolEligibility refuse the decide
// with "pool commission does not match tier", i.e. red for a reason unrelated to the defect.
func newPoolDecideFixture(t *testing.T, ctx context.Context, db *pgxpool.Pool, svc *Service, pending int) *poolDecideFixture {
	t.Helper()
	const (
		fareKobo  = 1_000_000 // well above poolFareFloorKobo (150000) and the sweep fixtures' own figure
		routeLenM = 10_000
	)
	// Two different journeys so the split exercises the largest-remainder path, not a tie.
	stops := [][2]int64{{1000, 9500}, {2000, 8000}}

	f := &poolDecideFixture{
		tripID:     uuid.NewString(),
		poolID:     uuid.NewString(),
		driverRow:  uuid.NewString(),
		driverUser: uuid.NewString(),
		riderA:     uuid.NewString(),
	}
	users := []string{f.driverUser, f.riderA}
	for i := 0; i < pending; i++ {
		f.seats = append(f.seats, poolDecideSeat{
			riderID: uuid.NewString(),
			rowID:   uuid.NewString(),
			pin:     fmt.Sprintf("2%05d", i+1),
		})
		users = append(users, f.seats[i].riderID)
	}
	for _, u := range users {
		if _, err := db.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
			u, u+"@pooldecide.test"); err != nil {
			t.Fatalf("seed auth user: %v", err)
		}
	}
	testsupport.CleanupUsers(t, db, users...)

	// drivers.id has no DEFAULT (the sweep fixture names it too); commission_tier falls back
	// to the schema default, which is what poolCommissionSnapshot then reads back.
	if _, err := db.Exec(ctx, `
        INSERT INTO drivers (id, user_id, name, vehicle_reg, status, verification_status)
        VALUES ($1,$2,'Pool Decide Driver',$3,'online','approved')`,
		f.driverRow, f.driverUser, "PDEC-"+f.driverRow[:8]); err != nil {
		t.Fatalf("seed drivers: %v", err)
	}
	tier, bps, err := svc.poolCommissionSnapshot(ctx, f.driverUser)
	if err != nil {
		t.Fatalf("poolCommissionSnapshot: %v", err)
	}

	if _, err := db.Exec(ctx, `
        INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo,
                           idempotency_key, settlement_status, distance_m)
        VALUES ($1,$2,$3,'Ikeja','Victoria Island',$4,$5,'settlement_pending',$6)`,
		f.tripID, f.riderA, f.driverRow, fareKobo, "pooldecide-"+f.tripID, routeLenM); err != nil {
		t.Fatalf("seed trips: %v", err)
	}

	// Build the manifest the way the rails do: A alone, then each commuter as a PREVIEW
	// candidate against the manifest so far (PreviewQuote prices the candidate as approved,
	// which is the number the joiner saw and authorised).
	in := pooling.QuoteInput{
		FareKobo: fareKobo, RouteLengthM: routeLenM,
		CommissionBps: bps, PrimaryRiderID: f.riderA,
	}
	type preview struct {
		leg       pooling.Leg
		travelled int64
		initial   int64
		share     int64
		bonus     int64
	}
	previews := make([]preview, 0, len(f.seats))
	for i, s := range f.seats {
		cand := pooling.Leg{RiderID: s.riderID, State: pooling.StatePending,
			PickupM: stops[i%len(stops)][0], DropoffM: stops[i%len(stops)][1]}
		_, sh, err := pooling.PreviewQuote(in, cand)
		if err != nil {
			t.Fatalf("PreviewQuote for seat %d: %v", i, err)
		}
		s.due = sh.DueKobo
		f.seats[i] = s
		previews = append(previews, preview{leg: cand, travelled: sh.TravelledM,
			initial: sh.InitialKobo, share: sh.ShareKobo, bonus: sh.BonusKobo})
		in.Joiners = append(in.Joiners, cand) // PENDING: aboard, but contributing nothing yet
	}

	// Locked totals are only legal on a non-OPEN pool (trip_pools_locked_totals_ck), so an
	// OPEN fixture carries NULLs and the decide has to supply the figures.
	if _, err := db.Exec(ctx, `
        INSERT INTO public.trip_pools
            (id, trip_id, driver_id, state, seats_total, seats_taken, fare_kobo, route_length_m,
             bonus_bps, commission_bps, commission_tier, join_deadline_at, state_version, consented_at)
        VALUES ($1,$2,$3,'OPEN',4,$4,$5,$6,$7,$8,$9,$10,0,NOW())`,
		f.poolID, f.tripID, f.driverRow, 1+len(f.seats), fareKobo, routeLenM,
		pooling.BonusBps, bps, derefStr(tier), time.Now().Add(10*time.Minute)); err != nil {
		t.Fatalf("seed trip_pools: %v", err)
	}

	// A's own row, column-for-column as PoolConsent writes it (due F until a joiner lands;
	// no PIN — A's handover is the trip PIN).
	if _, err := db.Exec(ctx, `
        INSERT INTO public.trip_pool_participants (
            id, pool_id, rider_id, role, state, initial_kobo, share_kobo, bonus_kobo, due_kobo,
            authorised_max_kobo, decision, decided_by, decided_at, joined_at, state_version)
        VALUES ($1,$2,$3,'primary','APPROVED',NULL,$4,0,$4,$4,'approved','rider',NOW(),NOW(),0)`,
		uuid.NewString(), f.poolID, f.riderA, fareKobo); err != nil {
		t.Fatalf("seed primary participant: %v", err)
	}
	for i, s := range f.seats {
		p := previews[i]
		if _, err := db.Exec(ctx, `
            INSERT INTO public.trip_pool_participants (
                id, pool_id, rider_id, role, state,
                pickup_m, dropoff_m, travelled_m,
                initial_kobo, share_kobo, bonus_kobo, due_kobo, authorised_max_kobo,
                invite_id, pin, joined_at, state_version)
            VALUES ($1,$2,$3,'joiner','PENDING',$4,$5,$6,$7,$8,$9,$10,$10,NULL,$11,NOW(),0)`,
			s.rowID, f.poolID, s.riderID, p.leg.PickupM, p.leg.DropoffM, p.travelled,
			p.initial, p.share, p.bonus, s.due, s.pin); err != nil {
			t.Fatalf("seed pending participant %d: %v", i, err)
		}
	}
	return f
}

func poolingLiveSvc(t *testing.T) (*pgxpool.Pool, *Service, *ledger.Service) {
	t.Helper()
	db := cashRidePool(t) // skips without TEST_DATABASE_URL
	t.Cleanup(db.Close)
	withPoolingFlags(t, true, false, true)
	led := ledger.NewService(ledger.NewRepository(db), nil)
	return db, NewService(db, settlement.NewService(db, led)).WithLedger(led), led
}

// seatRow mirrors the columns the decide rail writes. `decision` and `decided_by` are
// nullable — a PENDING seat has neither — so they scan as pointers, which also lets the
// decline case assert the seed really is an unanswered request before it is answered.
type seatRow struct {
	state        string
	decision     *string
	decidedBy    *string
	dueKobo      int64
	stateVersion int64
}

func strVal(v *string) string {
	if v == nil {
		return "<null>"
	}
	return *v
}

func readSeatRow(t *testing.T, ctx context.Context, db *pgxpool.Pool, rowID string) seatRow {
	t.Helper()
	var r seatRow
	err := db.QueryRow(ctx, `
        SELECT state, decision, decided_by, due_kobo, state_version
          FROM public.trip_pool_participants WHERE id=$1`, rowID).
		Scan(&r.state, &r.decision, &r.decidedBy, &r.dueKobo, &r.stateVersion)
	if err != nil {
		t.Fatalf("read participant %s: %v", rowID, err)
	}
	return r
}

type poolRowState struct {
	state                string
	seatsTaken           int
	reservedKobo         int64
	grossKobo            *int64
	commissionLockedKobo *int64
	netKobo              *int64
	stateVersion         int64
}

// codedPoolError names the machine-readable code of either error family the pooling rails
// return: *CodedError for the PIN gate (transport's own), *pooling.Error for the twelve
// POOL_* contract codes. "" means unclassified — which is what a sanitized 500 looks like
// from Go, and is precisely the staging failure this file exists to catch.
func codedPoolError(err error) string {
	var ce *CodedError
	if errors.As(err, &ce) {
		return ce.Code
	}
	var pe *pooling.Error
	if errors.As(err, &pe) {
		return string(pe.Code)
	}
	return ""
}

func readPoolRow(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID string) poolRowState {
	t.Helper()
	var r poolRowState
	err := db.QueryRow(ctx, `
        SELECT state, seats_taken, reserved_kobo, gross_kobo, commission_locked_kobo, net_kobo, state_version
          FROM public.trip_pools WHERE id=$1`, poolID).
		Scan(&r.state, &r.seatsTaken, &r.reservedKobo, &r.grossKobo, &r.commissionLockedKobo,
			&r.netKobo, &r.stateVersion)
	if err != nil {
		t.Fatalf("read pool %s: %v", poolID, err)
	}
	return r
}

// TestLiveDB_PoolDecide_ApproveWritesBothVocabularies is the 23514 regression: the seat's
// state column takes the uppercase engine constant, its decision column the lowercase verb
// the API was given, and the last-seat approval must still confirm the pool.
func TestLiveDB_PoolDecide_ApproveWritesBothVocabularies(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 1)

	view, pool, qv, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved", Reason: "live regression"})
	if err != nil {
		t.Fatalf("DecidePoolRequest approved: %v — this is the staging 500 (SQLSTATE 23514 on "+
			"trip_pool_participants_decision_check) reproducing itself", err)
	}

	// The row, as the database holds it.
	got := readSeatRow(t, ctx, db, f.seats[0].rowID)
	if got.state != string(pooling.StateApproved) {
		t.Errorf("state = %q, want %q", got.state, pooling.StateApproved)
	}
	if strVal(got.decision) != "approved" {
		t.Errorf("decision = %q, want %q — decision_check holds lowercase verbs", strVal(got.decision), "approved")
	}
	if strVal(got.decidedBy) != "rider" {
		t.Errorf("decided_by = %q, want %q (the organiser decided)", strVal(got.decidedBy), "rider")
	}
	if got.stateVersion != 1 {
		t.Errorf("state_version = %d, want 1 (the decide bumps it once)", got.stateVersion)
	}
	if got.dueKobo != f.seats[0].due {
		t.Errorf("due_kobo = %d, want the authorised %d — a re-price past the ceiling must not "+
			"land silently on this row", got.dueKobo, f.seats[0].due)
	}

	// The response view agrees with the row.
	if view.State != pooling.StateApproved {
		t.Errorf("view.State = %q, want APPROVED", view.State)
	}
	// The response body, per contracts PoolParticipant: the decide route returns the
	// participant it just answered, so `decision`/`decidedBy`/`decidedAt` must carry THIS
	// transition rather than the NULLs the row held while it was still PENDING.
	if view.Decision == nil || *view.Decision != "approved" {
		t.Errorf("view.Decision = %v, want \"approved\"", view.Decision)
	}
	if view.DecidedBy == nil || *view.DecidedBy != "rider" {
		t.Errorf("view.DecidedBy = %v, want \"rider\"", view.DecidedBy)
	}
	if view.DecidedAt == nil {
		t.Errorf("view.DecidedAt = nil, want the timestamp the route wrote")
	}

	// Approving the last outstanding seat confirms the pool and writes the locked totals.
	pr := readPoolRow(t, ctx, db, f.poolID)
	if pr.state != "CONFIRMED" {
		t.Errorf("pool state = %q, want CONFIRMED", pr.state)
	}
	if pool.State != "CONFIRMED" {
		t.Errorf("pool view state = %q, want CONFIRMED", pool.State)
	}
	if pr.grossKobo == nil || pr.commissionLockedKobo == nil || pr.netKobo == nil {
		t.Fatalf("CONFIRMED pool %s has NULL locked totals: %+v", f.poolID, pr)
	}
	if *pr.grossKobo-*pr.commissionLockedKobo != *pr.netKobo {
		t.Errorf("gross %d - commission %d != net %d", *pr.grossKobo, *pr.commissionLockedKobo, *pr.netKobo)
	}
	if *pr.commissionLockedKobo != qv.CommissionKobo {
		t.Errorf("commission_locked_kobo = %d, want the manifest's %d", *pr.commissionLockedKobo, qv.CommissionKobo)
	}
	// Escrow rail: reserved_kobo is the PLEDGE, equal to the commission now owed.
	if pr.reservedKobo != qv.CommissionKobo {
		t.Errorf("reserved_kobo = %d, want the pledge %d", pr.reservedKobo, qv.CommissionKobo)
	}
	if pr.seatsTaken != 2 {
		t.Errorf("seats_taken = %d, want 2 (an approval does not free a seat)", pr.seatsTaken)
	}
}

// TestLiveDB_PoolDecide_DeclineKeepsThePreviewAndFreesASeat covers the other value of the
// same vocabulary split, and the half the approve case cannot: a declined rider keeps the
// due they were shown (due_kobo > 0 is a CHECK, history must not be rewritten to zero), and
// a pool with a request still outstanding must stay OPEN.
func TestLiveDB_PoolDecide_DeclineKeepsThePreviewAndFreesASeat(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)
	before := readSeatRow(t, ctx, db, f.seats[1].rowID)
	if before.decision != nil {
		t.Fatalf("the seeded PENDING seat already carries decision %q; the fixture no longer "+
			"mirrors what JoinPool writes", strVal(before.decision))
	}

	view, pool, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[1].rowID, f.riderA,
		PoolDecideRequest{Decision: "declined", Reason: "live regression"})
	if err != nil {
		t.Fatalf("DecidePoolRequest declined: %v", err)
	}
	got := readSeatRow(t, ctx, db, f.seats[1].rowID)
	if got.state != "DECLINED" {
		t.Errorf("state = %q, want DECLINED", got.state)
	}
	if strVal(got.decision) != "declined" {
		t.Errorf("decision = %q, want %q — the same uppercase/lowercase split, other value",
			strVal(got.decision), "declined")
	}
	if strVal(got.decidedBy) != "rider" {
		t.Errorf("decided_by = %q, want rider", strVal(got.decidedBy))
	}
	if got.dueKobo != before.dueKobo {
		t.Errorf("due_kobo moved %d -> %d; a decline keeps the preview", before.dueKobo, got.dueKobo)
	}
	if view.State != pooling.StateDeclined {
		t.Errorf("view.State = %q, want DECLINED", view.State)
	}
	if view.Decision == nil || *view.Decision != "declined" {
		t.Errorf("view.Decision = %v, want \"declined\"", view.Decision)
	}
	if pool.State != "OPEN" {
		t.Errorf("pool state = %q, want OPEN (one request is still outstanding)", pool.State)
	}
	if pr := readPoolRow(t, ctx, db, f.poolID); pr.state != "OPEN" || pr.seatsTaken != 2 {
		t.Errorf("pool = %+v, want OPEN with the declined seat freed (seats_taken 3 -> 2)", pr)
	}
}

// TestLiveDB_PoolHandoverPinPricesTheFullManifest is the POOL_STATE_CONFLICT regression:
// the driver's verify-pin must price the handover on the pool's manifest. Priced from the
// joiner alone, quoteInput finds no primary rider and the handover can never complete — on
// any pool, for any PIN.
func TestLiveDB_PoolHandoverPinPricesTheFullManifest(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 1)
	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved"}); err != nil {
		t.Fatalf("approve before the handover: %v", err)
	}
	seat := f.seats[0]

	// Wrong PIN first: it must be refused as a PIN problem, and it is also what proves the
	// fix did not move the gate (a wrong PIN still never reaches the pricing step). The
	// attempt row is deleted by the successful verify below, so nothing is left behind.
	if _, err := svc.VerifyParticipantPin(ctx, f.tripID, seat.rowID, f.driverUser, "000000"); err == nil {
		t.Fatalf("VerifyParticipantPin accepted a wrong PIN")
	} else if code := codedPoolError(err); code != CodePinMismatch && code != CodePinLocked {
		t.Errorf("wrong PIN refused with %q (%v), want PIN_MISMATCH or PIN_LOCKED", code, err)
	}

	view, err := svc.VerifyParticipantPin(ctx, f.tripID, seat.rowID, f.driverUser, seat.pin)
	if err != nil {
		t.Fatalf("VerifyParticipantPin with the commuter's own PIN: %v — this is the staging "+
			"409 \"this pool has no primary rider recorded\" reproducing itself", err)
	}
	if view.State != pooling.StateApproved {
		t.Errorf("view.State = %q, want APPROVED", view.State)
	}
	if view.DueKobo == nil || *view.DueKobo != seat.due {
		t.Errorf("handover view due = %v, want the manifest's %d", view.DueKobo, seat.due)
	}
	// No residue: the successful verify cleared the attempt counter.
	var attempts int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM public.transport_pin_attempts
         WHERE entity_type='trip_participant' AND entity_id=$1`, seat.rowID).Scan(&attempts); err != nil {
		t.Fatalf("read pin attempts: %v", err)
	}
	if attempts != 0 {
		t.Errorf("%d transport_pin_attempts rows left for %s after a successful verify", attempts, seat.rowID)
	}
}

// TestLiveDB_PoolHandoverReadIsSelfScoped is the live half of the F-5 / rank-7 fix. The rider
// app can now show a commuter the code they must read out at the kerb, which is only safe while
// the value stays bound to the row they own. Offline tests prove no read STRUCT exposes a PIN
// field and that only PENDING/APPROVED rows count as a seat; this proves the wiring against real
// rows: the right code for the right person, no code at all for the organiser (whose handover is
// trips.trip_pin), none for the driver (who verifies rather than reads), and none once a seat is
// declined.
func TestLiveDB_PoolHandoverReadIsSelfScoped(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)

	// Each commuter gets their OWN code. The fixture seeds distinct pins, so a swap fails here.
	for i := range f.seats {
		s := f.seats[i]
		pool, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, s.riderID)
		if err != nil {
			t.Fatalf("GetPoolingForTrip as seat %d: %v", i, err)
		}
		if pool == nil {
			t.Fatalf("pooling = nil for trip %s, which the fixture left OPEN", f.tripID)
		}
		if pin != s.pin {
			t.Errorf("seat %d handover = %q, want the code that row holds (%q)", i, pin, s.pin)
		}
		// The pool object beside it stays a roster, not a credential bundle.
		if err := assertNoCredentialKeys(pool, fmt.Sprintf("pool view read by seat %d", i)); err != nil {
			t.Error(err)
		}
	}

	// The organiser reads the pool (she owns the trip) and gets no seat code: PoolConsent
	// writes her row without one.
	if _, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, f.riderA); err != nil {
		t.Fatalf("GetPoolingForTrip as the organiser: %v", err)
	} else if pin != "" {
		t.Errorf("organiser handover = %q, want the empty string", pin)
	}

	// The driver of record reads it too — and must not be handed a code, because the whole
	// handover rail is built on them ASKING for one (VerifyParticipantPin above).
	if _, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, f.driverUser); err != nil {
		t.Fatalf("GetPoolingForTrip as the driver: %v", err)
	} else if pin != "" {
		t.Errorf("driver handover = %q, want the empty string — a driver verifies PINs, never reads them", pin)
	}

	// Someone off the pool is refused, and the refusal is not a partial answer either.
	if _, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, uuid.NewString()); err == nil {
		t.Error("an outsider read a pool they hold no seat on")
	} else {
		if code := codedPoolError(err); code != string(pooling.CodeNotAuthorized) {
			t.Errorf("outsider refusal code = %q, want %q", code, pooling.CodeNotAuthorized)
		}
		if pin != "" {
			t.Errorf("outsider handover = %q, want the empty string", pin)
		}
	}

	// Declining closes the disclosure with the seat. Decline (not withdraw) because it is the
	// answer the organiser's own screen gives, and it leaves the row on the pool for the record.
	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[1].rowID, f.riderA,
		PoolDecideRequest{Decision: "declined", Reason: "handover disclosure regression"}); err != nil {
		t.Fatalf("DecidePoolRequest declined: %v", err)
	}
	if _, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, f.seats[1].riderID); err == nil {
		t.Error("a declined commuter still reads the pool they were turned away from")
	} else if pin != "" {
		t.Errorf("declined commuter handover = %q, want the empty string", pin)
	}

	// The seat that was left alone keeps working.
	if _, pin, err := svc.GetPoolingForTrip(ctx, f.tripID, f.seats[0].riderID); err != nil {
		t.Fatalf("GetPoolingForTrip as the surviving seat: %v", err)
	} else if pin != f.seats[0].pin {
		t.Errorf("surviving seat handover = %q, want %q — a decision about one commuter must not "+
			"unlock or revoke another's code", pin, f.seats[0].pin)
	}
}

// TestLiveDB_MyPoolSeatsFindsTheSeatDiscoveryLost is the only guard on the shape of
// GET /mobility/pools/mine. Every other PIN-disclosure assertion walks STRUCTS by reflection
// (pool_pin_disclosure_test.go), and this read returns []map[string]any built at
// pooling_service.go:1428-1436 — reflection cannot see a key that is assembled by hand, so a
// future `"pin": p.Pin` added to that map literal would pass every offline test in the
// repository. The second job here is the reason the endpoint exists at all: a pool the
// commuter was approved into goes CONFIRMED, and discovery's predicate is
// `state='OPEN' AND seats_taken < seats_total`, so the seat that matters most is the one
// discovery can no longer show.
//
// Two pending seats, and the decline comes FIRST, because the rail will not allow the other
// order: decide refuses on `p.State != "OPEN"` (pooling_service.go:3152), and approving the
// last outstanding request confirms the pool (confirm = left == 0 at :3256-3265). Declining
// one seat leaves the other PENDING, so the pool is still OPEN to be approved into CONFIRMED
// afterwards — which is also what makes the confirmation below meaningful: it happens because
// no request is left, not because the four seats are full.
func TestLiveDB_MyPoolSeatsFindsTheSeatDiscoveryLost(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)

	// Turning a commuter away removes the pointer along with the seat, so the two reads
	// cannot disagree about who is aboard. `m.state IN ('PENDING','APPROVED')` in mySeatsSQL
	// is the whole scoping; a DECLINED row that stayed listed would send a rider back to a
	// ride they were refused.
	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[1].rowID, f.riderA,
		PoolDecideRequest{Decision: "declined", Reason: "seat-list scoping regression"}); err != nil {
		t.Fatalf("decline the second seat: %v", err)
	}
	if rows, err := svc.MyPoolSeats(ctx, f.seats[1].riderID, 10); err != nil {
		t.Fatalf("MyPoolSeats after a decline: %v", err)
	} else if len(rows) != 0 {
		t.Fatalf("a declined commuter still lists %d seat(s): %v", len(rows), rows)
	}

	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved"}); err != nil {
		t.Fatalf("approve the last outstanding request: %v", err)
	}
	// The precondition the read is named for: the pool left discovery when it confirmed.
	if got := readPoolRow(t, ctx, db, f.poolID); got.state != "CONFIRMED" {
		t.Fatalf("pool state = %q after the last approval, want CONFIRMED — without this the test below "+
			"proves nothing about the discovery blind spot MyPoolSeats exists to cover", got.state)
	}

	seat := func(riderID string) map[string]any {
		t.Helper()
		rows, err := svc.MyPoolSeats(ctx, riderID, 10)
		if err != nil {
			t.Fatalf("MyPoolSeats for %s: %v", riderID, err)
		}
		// The whole point of the reflection-free read: nothing in it may be a credential.
		if err := assertNoCredentialKeys(rows, "MyPoolSeats answer for "+riderID); err != nil {
			t.Error(err)
		}
		if len(rows) != 1 {
			t.Fatalf("MyPoolSeats returned %d rows for %s, want exactly their one seat", len(rows), riderID)
		}
		return rows[0]
	}

	// The commuter: their own seat, named well enough to navigate from.
	row := seat(f.seats[0].riderID)
	m, ok := row["seat"].(map[string]any)
	if !ok {
		t.Fatalf(`row["seat"] = %T, want the seat map`, row["seat"])
	}
	if m["id"] != f.seats[0].rowID || m["role"] != "joiner" || m["state"] != string(pooling.StateApproved) {
		t.Errorf("seat projection = %v/%v/%v, want %s/joiner/APPROVED",
			m["id"], m["role"], m["state"], f.seats[0].rowID)
	}

	// The organiser holds a seat on their own pool too, and gets the same projection —
	// proof the read is not a joiner-only rail someone could route a commuter onto.
	if org, ok := seat(f.riderA)["seat"].(map[string]any); !ok {
		t.Fatal("the organiser's seat is missing from their own pool")
	} else if org["role"] != "primary" {
		t.Errorf("organiser seat role = %v, want primary", org["role"])
	}

	// An outsider gets an empty list, NOT an error and NOT someone else's seat: the read is
	// scoped by rider_id in SQL, so there is no branch that could leak a row to enumerate.
	if rows, err := svc.MyPoolSeats(ctx, uuid.NewString(), 10); err != nil {
		t.Fatalf("MyPoolSeats for a stranger: %v — an empty answer is the scoping, a 500 is a bug", err)
	} else if len(rows) != 0 {
		t.Errorf("a stranger was handed %d seats, want 0", len(rows))
	}
}

// TestLiveDB_VerifyParticipantPinRefusesTheOrganiserBeforeTheThrottle pins the second half of
// the kerb fix. The organiser's participant row is written with NO pin (PoolConsent, and this
// fixture's own seed at :161-167), and checkPin treats an empty expected value as
// never-matching WHILE COUNTING THE ATTEMPT (pin_attempts.go:32-34, :70). Before
// pool_driver_service.go:484-494 answered from the row's role, a driver verifying the
// organiser's seat burned their throttle on a code that can never be right: five guesses bought
// a cooldown, fifteen a support-only lock — and rank 6 says support cannot clear a pooling lock
// today. So the assertion that matters is not the sentence, it is the absence of rows.
func TestLiveDB_VerifyParticipantPinRefusesTheOrganiserBeforeTheThrottle(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 1)
	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved"}); err != nil {
		t.Fatalf("approve the only request: %v", err)
	}

	var primaryRow string
	if err := db.QueryRow(ctx, `
        SELECT id::text FROM public.trip_pool_participants WHERE pool_id=$1 AND role='primary'`,
		f.poolID).Scan(&primaryRow); err != nil {
		t.Fatalf("read the primary participant of %s: %v", f.poolID, err)
	}

	// Any PIN is the wrong PIN for that row, including the commuter's real one and the
	// organiser's trip PIN: the refusal is by role, not by value.
	for _, guess := range []string{"000000", f.seats[0].pin, "123456"} {
		_, err := svc.VerifyParticipantPin(ctx, f.tripID, primaryRow, f.driverUser, guess)
		if err == nil {
			t.Fatalf("VerifyParticipantPin accepted a handover for the organiser's row with %q", guess)
		}
		if code := codedPoolError(err); code != string(pooling.CodeStateConflict) {
			t.Errorf("organiser row refused with %q (%v), want POOL_STATE_CONFLICT", code, err)
		}
	}

	// The whole point: the gate runs BEFORE the throttle, so a driver who fumbles the organiser's
	// seat is not one tap from a lock they cannot be released from.
	var attempts int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM public.transport_pin_attempts
         WHERE entity_type='trip_participant' AND entity_id=$1`, primaryRow).Scan(&attempts); err != nil {
		t.Fatalf("read pin attempts for the organiser's row: %v", err)
	}
	if attempts != 0 {
		t.Errorf("%d transport_pin_attempts rows for the organiser's seat %s after three refusals — "+
			"the refusal is supposed to precede checkPin entirely", attempts, primaryRow)
	}

	// And the commuter's real seat still verifies, so the guard did not widen into the rail.
	view, err := svc.VerifyParticipantPin(ctx, f.tripID, f.seats[0].rowID, f.driverUser, f.seats[0].pin)
	if err != nil {
		t.Fatalf("VerifyParticipantPin on the joiner after the organiser refusal: %v", err)
	}
	if view.State != pooling.StateApproved {
		t.Errorf("joiner view.State = %q, want APPROVED", view.State)
	}
}
