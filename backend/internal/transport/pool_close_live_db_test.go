package transport

// LIVE-DB regression for POST /api/finance/mobility/pools/:id/close.
//
// Until this file was written, close ran cancelPoolTx on BOTH of its outcomes. So the
// organiser's "stop new joins" button — whose own confirm sheet tells her "Existing
// passengers keep their seats" — voided every approved commuter's seat and released their
// holds a moment earlier. Nothing caught it because every offline test in the package stubs
// the pool: the transition is a guarded UPDATE whose real failure modes are CHECK violations
// (trip_pools_locked_totals_ck on the first write of the three totals; trip_pools_seats_taken_ck
// on the seat decrement), and a mock never evaluates a constraint. This is the same class of
// gap pool_decide_live_db_test.go documents for decide and verify-pin.
//
// The server was the odd one out, and the three other sources agree on what it should do:
//
//	contracts/transport.openapi.yaml (close): "A stops new joins early — existing seats and
//	  holds are honoured … Flips OPEN → CONFIRMED with close_reason='OWNER_CLOSED' when seats
//	  remain, releasing the unused reservation", with 409 "POOL_STALE_VERSION / pool already
//	  CONFIRMED or later";
//	mobile-app/src/features/mobility/data/pooling.mock.ts: mockClose lands the pool on CONFIRMED;
//	app/mobility/trip/[id]/share.tsx: the sheet copy, and "Seats filled" rendered from seats_taken.
//
// Fixtures COMMIT (ClosePool opens its own s.poolTx, so a rolled-back seed would be invisible
// to it) and ride the ESCROW/wallet rail, so the close reconciles a pledge and writes no ledger
// journal: no money residue on the shared database. Cleanup is testsupport.CleanupUsers from
// the shared decide fixture. Without TEST_DATABASE_URL every test here SKIPS — that is reported
// as unexecuted, never as passing.

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/transport/pooling"
)

// poolClosedRow is the pool as the close leaves it — readClosedPoolRow's job, and the reason
// it does not reuse decide's readPoolRow: the close's whole contract lives in the two columns
// the decide never touches (close_reason and confirmed_at).
type poolClosedRow struct {
	state                string
	closeReason          *string
	seatsTaken           int
	fareKobo             int64
	reservedKobo         int64
	grossKobo            *int64
	commissionLockedKobo *int64
	netKobo              *int64
	stateVersion         int64
	confirmedAt          *time.Time
	joinDeadlineAt       time.Time
}

func readClosedPoolRow(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID string) poolClosedRow {
	t.Helper()
	var r poolClosedRow
	err := db.QueryRow(ctx, `
        SELECT state, close_reason, seats_taken, fare_kobo, reserved_kobo, gross_kobo,
               commission_locked_kobo, net_kobo, state_version, confirmed_at, join_deadline_at
          FROM public.trip_pools WHERE id=$1`, poolID).
		Scan(&r.state, &r.closeReason, &r.seatsTaken, &r.fareKobo, &r.reservedKobo, &r.grossKobo,
			&r.commissionLockedKobo, &r.netKobo, &r.stateVersion, &r.confirmedAt, &r.joinDeadlineAt)
	if err != nil {
		t.Fatalf("read pool %s: %v", poolID, err)
	}
	return r
}

// seedLiveInvite writes the one row type the close must mop up that the decide fixture has no
// use for. A live link into a pool that can no longer be joined is a dead end for the
// recipient, so confirmPoolTx expires it; the token hash is fixture-scoped and never a real
// invite URL.
func seedLiveInvite(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID, organiser string) string {
	t.Helper()
	id := uuid.NewString()
	if _, err := db.Exec(ctx, `
        INSERT INTO public.trip_pool_invites (id, pool_id, created_by, token_hash, expires_at)
        VALUES ($1,$2,$3,$4,NOW() + interval '5 minutes')`,
		id, poolID, organiser, "closetest-"+id); err != nil {
		t.Fatalf("seed invite: %v", err)
	}
	return id
}

func inviteStatus(t *testing.T, ctx context.Context, db *pgxpool.Pool, inviteID string) string {
	t.Helper()
	var status string
	if err := db.QueryRow(ctx, `SELECT status FROM public.trip_pool_invites WHERE id=$1`, inviteID).
		Scan(&status); err != nil {
		t.Fatalf("read invite %s: %v", inviteID, err)
	}
	return status
}

// TestLiveDB_PoolClose_HonoursTheSeatsAboard is the defect: an organiser shutting the joining
// window early with a commuter aboard must produce the CONFIRMED ride the pool was always
// going to be, not a cancelled one. Every assertion below is a thing the app already told the
// rider would happen.
func TestLiveDB_PoolClose_HonoursTheSeatsAboard(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	// Two requests, one approved: seats_taken is 3 of 4, so the pool is nowhere near the
	// last-seat confirm and the close is genuinely an EARLY one.
	f := newPoolDecideFixture(t, ctx, db, svc, 2)

	_, afterApprove, qv, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved", Reason: "early-close regression"})
	if err != nil {
		t.Fatalf("approve before the close: %v", err)
	}
	if afterApprove.State != "OPEN" {
		t.Fatalf("pool after 1 of 2 requests = %q, want OPEN: this test is about an early close, "+
			"and a pool the decide already confirmed would prove nothing about the close", afterApprove.State)
	}
	inviteID := seedLiveInvite(t, ctx, db, f.poolID, f.riderA)
	before := readClosedPoolRow(t, ctx, db, f.poolID)
	seatApproved := readSeatRow(t, ctx, db, f.seats[0].rowID)

	// The version CAS first, on a number that is not the pool's. A refused close must leave the
	// pool exactly as it was — including still closeable — because the contract's 409 is a
	// request to retry, not a verdict on the ride.
	wrong := before.stateVersion + 7
	if _, _, err := svc.ClosePool(ctx, f.poolID, f.riderA,
		PoolCloseRequest{CloseReason: "OWNER_CLOSED", ExpectedVersion: &wrong}); codedPoolError(err) != string(pooling.CodeStaleVersion) {
		t.Fatalf("close with expectedVersion %d (the pool is %d) = %v (code %q), want %q",
			wrong, before.stateVersion, err, codedPoolError(err), pooling.CodeStaleVersion)
	}
	if pr := readClosedPoolRow(t, ctx, db, f.poolID); pr.state != "OPEN" || pr.stateVersion != before.stateVersion {
		t.Fatalf("the refused close changed the pool: %+v", pr)
	}

	pool, view, err := svc.ClosePool(ctx, f.poolID, f.riderA, PoolCloseRequest{CloseReason: "OWNER_CLOSED"})
	if err != nil {
		t.Fatalf("ClosePool with a commuter aboard: %v — cancelPoolTx on this edge is the defect "+
			"this file exists for; it voids the seat the app promised to keep", err)
	}

	// The pool row: CONFIRMED, for the reason the contract names, with the deadline it was
	// given (an early close shuts the window; it does not rewrite it).
	pr := readClosedPoolRow(t, ctx, db, f.poolID)
	if pr.state != "CONFIRMED" {
		t.Errorf("pool state = %q, want CONFIRMED", pr.state)
	}
	if pool.State != "CONFIRMED" {
		t.Errorf("pool view state = %q, want CONFIRMED — the response the rider's screen renders", pool.State)
	}
	if strVal(pr.closeReason) != "OWNER_CLOSED" {
		t.Errorf("close_reason = %q, want OWNER_CLOSED: CONFIRMED with no reason reads as a deadline "+
			"expiry, and the screen cannot tell her she closed it", strVal(pr.closeReason))
	}
	if strVal(pool.CloseReason) != "OWNER_CLOSED" {
		t.Errorf("view closeReason = %q, want OWNER_CLOSED", strVal(pool.CloseReason))
	}
	if pr.confirmedAt == nil {
		t.Error("confirmed_at = NULL on a pool the close just confirmed")
	}
	if !pr.joinDeadlineAt.Equal(before.joinDeadlineAt) {
		t.Errorf("join_deadline_at moved %s -> %s; the close shuts the window, it does not backdate the ride",
			before.joinDeadlineAt.Format(time.RFC3339), pr.joinDeadlineAt.Format(time.RFC3339))
	}
	if pr.stateVersion != before.stateVersion+1 {
		t.Errorf("state_version = %d, want %d (one transition wins, and it bumps once)",
			pr.stateVersion, before.stateVersion+1)
	}

	// The locked totals are the manifest the last approval already priced — the number the
	// commuter was shown when she authorised, not a re-price at close.
	if pr.grossKobo == nil || pr.commissionLockedKobo == nil || pr.netKobo == nil {
		t.Fatalf("CONFIRMED pool %s has NULL locked totals: %+v (trip_pools_locked_totals_ck would have "+
			"refused the row at COMMIT)", f.poolID, pr)
	}
	if *pr.grossKobo != qv.GrossKobo || *pr.commissionLockedKobo != qv.CommissionKobo || *pr.netKobo != qv.NetKobo {
		t.Errorf("locked totals %+v/%+v/%+v != the manifest the decide priced %d/%d/%d",
			*pr.grossKobo, *pr.commissionLockedKobo, *pr.netKobo, qv.GrossKobo, qv.CommissionKobo, qv.NetKobo)
	}
	if *pr.grossKobo-*pr.commissionLockedKobo != *pr.netKobo {
		t.Errorf("gross %d - commission %d != net %d", *pr.grossKobo, *pr.commissionLockedKobo, *pr.netKobo)
	}
	if view.Checksum != qv.Checksum {
		t.Errorf("quote digest changed %s -> %s across the close; a PENDING request funds nothing, so the "+
			"manifest — and the number a rider consented to — must be identical", qv.Checksum, view.Checksum)
	}

	// Escrow rail: the pledge is already the commission this manifest locks, so an early close
	// has no unused reservation to release. reserved_kobo MUST NOT move — if it went to zero the
	// close cancelled the ride, whatever the state column says.
	if pr.reservedKobo != before.reservedKobo {
		t.Errorf("reserved_kobo moved %d -> %d on a close that honoured its seats", before.reservedKobo, pr.reservedKobo)
	}
	if pr.reservedKobo != *pr.commissionLockedKobo {
		t.Errorf("reserved_kobo = %d, want the locked commission %d (D-16: the pledge funds the manifest)",
			pr.reservedKobo, *pr.commissionLockedKobo)
	}

	// The commuter who was aboard keeps her seat, untouched. This is "existing seats are
	// honoured" as a row, not as a promise: cancelPoolTx used to rewrite it to VOIDED.
	after := readSeatRow(t, ctx, db, f.seats[0].rowID)
	if after.state != string(pooling.StateApproved) {
		t.Errorf("aboard seat state = %q, want %q", after.state, pooling.StateApproved)
	}
	if after.stateVersion != seatApproved.stateVersion {
		t.Errorf("aboard seat state_version moved %d -> %d; the close must not edit the row of a rider "+
			"it is honouring", seatApproved.stateVersion, after.stateVersion)
	}
	if after.dueKobo != f.seats[0].due {
		t.Errorf("aboard seat due_kobo = %d, want the authorised %d", after.dueKobo, f.seats[0].due)
	}

	// The request that never got an answer is moot now: DECLINED by 'system', the same shape the
	// expiry sweep and cancelPoolTx write, so an admin sees one form for an unanswered seat.
	moot := readSeatRow(t, ctx, db, f.seats[1].rowID)
	if moot.state != "DECLINED" {
		t.Errorf("unanswered seat state = %q, want DECLINED", moot.state)
	}
	if strVal(moot.decision) != "declined" {
		t.Errorf("unanswered seat decision = %q, want %q (lowercase verb — trip_pool_participants_decision_check)",
			strVal(moot.decision), "declined")
	}
	if strVal(moot.decidedBy) != "system" {
		t.Errorf("unanswered seat decided_by = %q, want system — A never answered it, and leaving it "+
			"'rider' would blame her for a decision she did not make", strVal(moot.decidedBy))
	}
	if moot.dueKobo != f.seats[1].due {
		t.Errorf("unanswered seat due_kobo = %d, want the previewed %d kept (due_kobo > 0 is a CHECK, and "+
			"history rows must not be zeroed)", moot.dueKobo, f.seats[1].due)
	}

	// The declined seat gives its reserved seat back. A's own seat is not counted out of it:
	// seats_taken 3 -> 2, not 1.
	if pr.seatsTaken != 2 {
		t.Errorf("seats_taken = %d, want 2 (A plus the honoured commuter; the declined request frees one)", pr.seatsTaken)
	}
	if pool.SeatsTaken != 2 {
		t.Errorf("view seatsTaken = %d, want 2 — share.tsx renders this as \"Seats filled\"", pool.SeatsTaken)
	}

	// A live invite into a pool nobody can join anymore is a trap, not an offer.
	if got := inviteStatus(t, ctx, db, inviteID); got != "EXPIRED" {
		t.Errorf("invite status = %q, want EXPIRED", got)
	}

	// One event, one audit row, both naming the honoured seats — the audit trail is what an
	// operator reconstructs the close from, and "a pool closed" without the count cannot.
	var events int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM trip_events
         WHERE trip_id=$1 AND event_type='pool.closed' AND metadata->>'state'='CONFIRMED'`, f.tripID).
		Scan(&events); err != nil {
		t.Fatalf("read pool.closed event: %v", err)
	}
	if events != 1 {
		t.Errorf("pool.closed events with state CONFIRMED = %d, want 1", events)
	}
	var honoured, declined int
	var auditState string
	if err := db.QueryRow(ctx, `
        SELECT new_value->>'state', (new_value->>'seats_honoured')::int, (new_value->>'requests_declined')::int
          FROM transport_audit_log
         WHERE entity_type='trip_pool' AND entity_id=$1 AND action='pool.close'`, f.poolID).
		Scan(&auditState, &honoured, &declined); err != nil {
		t.Fatalf("read pool.close audit: %v", err)
	}
	if auditState != "CONFIRMED" {
		t.Errorf("audit new_value.state = %q, want CONFIRMED", auditState)
	}
	if honoured != 1 {
		t.Errorf("audit seats_honoured = %d, want 1", honoured)
	}
	if declined != 1 {
		t.Errorf("audit requests_declined = %d, want 1", declined)
	}

	// The response body is a roster, not a credential bundle: the close returns the full quote
	// view, whose participants include the commuter who was just declined.
	if err := assertNoCredentialKeys(view, "close response quote"); err != nil {
		t.Error(err)
	}

	// A second close is the contract's other 409 — "pool already CONFIRMED or later" — and it
	// must not bump the version it refuses on, or decline anything twice.
	if _, _, err := svc.ClosePool(ctx, f.poolID, f.riderA, PoolCloseRequest{CloseReason: "OWNER_CLOSED"}); codedPoolError(err) != string(pooling.CodeStateConflict) {
		t.Errorf("second close = %v (code %q), want %q", err, codedPoolError(err), pooling.CodeStateConflict)
	}
	if again := readClosedPoolRow(t, ctx, db, f.poolID); again.stateVersion != pr.stateVersion || again.seatsTaken != pr.seatsTaken {
		t.Errorf("the refused second close changed the pool: %+v vs %+v", again, pr)
	}
}

// TestLiveDB_PoolClose_NobodyAboardCancels is the other outcome, and the one cancelPoolTx was
// always right for: with every request unanswered (or declined) there is no pooled ride to
// honour, so the offer dies and the whole hold comes back. It is here because the fix could
// have over-corrected into always confirming, which would lock commission on a ride with no
// passengers and leave the commuters' pledges behind.
func TestLiveDB_PoolClose_NobodyAboardCancels(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)
	inviteID := seedLiveInvite(t, ctx, db, f.poolID, f.riderA)
	before := readClosedPoolRow(t, ctx, db, f.poolID)

	if _, _, err := svc.ClosePool(ctx, f.poolID, f.riderA, PoolCloseRequest{CloseReason: "OWNER_CLOSED"}); err != nil {
		t.Fatalf("ClosePool with nobody aboard: %v", err)
	}
	pr := readClosedPoolRow(t, ctx, db, f.poolID)
	if pr.state != "CANCELLED" {
		t.Errorf("pool state = %q, want CANCELLED", pr.state)
	}
	if strVal(pr.closeReason) != "OWNER_CLOSED" {
		t.Errorf("close_reason = %q, want OWNER_CLOSED", strVal(pr.closeReason))
	}
	if pr.confirmedAt != nil {
		t.Errorf("confirmed_at = %s on a cancelled pool; only confirmPoolTx stamps it", pr.confirmedAt.Format(time.RFC3339))
	}
	// A pool that produced no pooled ride owes the platform nothing on this rail: the cut stays
	// with the solo fare, and trip_pools_gross_ck/net_ck are satisfied by gross = net = F.
	if pr.grossKobo == nil || pr.netKobo == nil || pr.commissionLockedKobo == nil {
		t.Fatalf("CANCELLED pool has NULL locked totals: %+v (trip_pools_locked_totals_ck is not "+
			"conditional on CONFIRMED — a dead row without totals fails at COMMIT)", pr)
	}
	if *pr.grossKobo != pr.fareKobo || *pr.netKobo != pr.fareKobo || *pr.commissionLockedKobo != 0 {
		t.Errorf("locked totals = gross %d / commission %d / net %d, want the fare %d / 0 / %d — a pool "+
			"that produced no pooled ride takes no cut on this rail",
			*pr.grossKobo, *pr.commissionLockedKobo, *pr.netKobo, pr.fareKobo, pr.fareKobo)
	}
	if pr.reservedKobo != 0 {
		t.Errorf("reserved_kobo = %d, want 0 — a cancelled pool must leave nothing funded or pledged", pr.reservedKobo)
	}
	if pr.stateVersion != before.stateVersion+1 {
		t.Errorf("state_version = %d, want %d", pr.stateVersion, before.stateVersion+1)
	}
	for i, s := range f.seats {
		r := readSeatRow(t, ctx, db, s.rowID)
		if r.state != "DECLINED" || strVal(r.decidedBy) != "system" {
			t.Errorf("seat %d = %s/%q, want DECLINED decided_by system", i, r.state, strVal(r.decidedBy))
		}
	}
	// A's own row survives a close with nobody aboard: she still has her ride, and it is now the
	// solo one. cancelPoolTx voids role='joiner' only.
	var primState string
	if err := db.QueryRow(ctx, `
        SELECT state FROM public.trip_pool_participants WHERE pool_id=$1 AND role='primary'`, f.poolID).
		Scan(&primState); err != nil {
		t.Fatalf("read the organiser's own seat: %v", err)
	}
	if primState != string(pooling.StateApproved) {
		t.Errorf("organiser's seat = %q after a close with nobody aboard, want %q — she called off the "+
			"shared ride, not her own", primState, pooling.StateApproved)
	}

	if got := inviteStatus(t, ctx, db, inviteID); got != "EXPIRED" {
		t.Errorf("invite status = %q, want EXPIRED", got)
	}
	// seats_taken on a DEAD pool is the count it died with, not the capacity of a ride that will
	// not happen; confirmPoolTx corrects the count because that pool lives on. The asymmetry is
	// a display question on cancelPoolTx's side, not a money one, so it is logged rather than
	// pinned as desired behaviour.
	t.Logf("cancelled pool seats_taken = %d of %d (cancelPoolTx does not decrement; see the note)",
		pr.seatsTaken, 4)
}

// TestLiveDB_PoolClose_LastSeatReasonIsTheServersWordNotTheCallers closes the other direction:
// a client may not claim LAST_SEAT ("nobody is coming") while somebody is aboard, because that
// claim is what licenses voiding the holds. The claim is refused, and the refusal must not have
// touched anything — including the pledge.
func TestLiveDB_PoolClose_LastSeatReasonIsTheServersWordNotTheCallers(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)
	if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved", Reason: "last-seat claim regression"}); err != nil {
		t.Fatalf("approve before the close: %v", err)
	}
	before := readClosedPoolRow(t, ctx, db, f.poolID)

	_, _, err := svc.ClosePool(ctx, f.poolID, f.riderA, PoolCloseRequest{CloseReason: "LAST_SEAT"})
	if code := codedPoolError(err); code != string(pooling.CodeStateConflict) {
		t.Fatalf("LAST_SEAT close with a rider aboard = %v (code %q), want %q", err, code, pooling.CodeStateConflict)
	}
	after := readClosedPoolRow(t, ctx, db, f.poolID)
	if after.state != "OPEN" || after.stateVersion != before.stateVersion || after.reservedKobo != before.reservedKobo {
		t.Fatalf("the refused close changed the pool: %+v vs %+v", after, before)
	}
	if r := readSeatRow(t, ctx, db, f.seats[0].rowID); r.state != string(pooling.StateApproved) {
		t.Fatalf("the refused close edited the aboard seat to %q", r.state)
	}
}

// TestLiveDB_PoolClose_OnlyTheOrganiser is the contract's 403. The driver's equivalent move is
// decline-sharing, which cancels with ALL_DECLINED — a different edge with a different reason
// code, and if the driver could call close, every pool would carry two meanings for one verb.
func TestLiveDB_PoolClose_OnlyTheOrganiser(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 1)
	before := readClosedPoolRow(t, ctx, db, f.poolID)

	for _, who := range []struct {
		label  string
		userID string
	}{
		{"the driver of record", f.driverUser},
		{"a commuter with no seat here", uuid.NewString()},
		{"a stranger", uuid.NewString()},
	} {
		_, _, err := svc.ClosePool(ctx, f.poolID, who.userID, PoolCloseRequest{CloseReason: "OWNER_CLOSED"})
		if code := codedPoolError(err); code != string(pooling.CodeNotAuthorized) {
			t.Errorf("close by %s = %v (code %q), want %q", who.label, err, code, pooling.CodeNotAuthorized)
		}
	}
	if pr := readClosedPoolRow(t, ctx, db, f.poolID); pr.state != "OPEN" || pr.stateVersion != before.stateVersion {
		t.Errorf("a caller who is not A changed the pool: %+v", pr)
	}
}
