package transport

// LIVE-DB twin of pool_in_trip_test.go for rank 13 (audit 2026-12-25): the handover rail now
// writes D-3's IN_TRIP edge. The offline file pins the statement's shape; this file is the only
// proof that the statement is legal against the real table — the CHECK constraints
// (trip_pools_locked_totals_ck, trip_pools_seats_taken_ck), the state_version bump, the
// trip_events insert and the transport_audit_log row all live on the other side of a `s.db`
// that this package cannot fake (service.go:54 types it as a concrete *pgxpool.Pool).
//
// Skipped without TEST_DATABASE_URL, like every other live-DB suite here, and the fixtures
// COMMIT for the same reason as pool_decide_live_db_test.go: VerifyParticipantPin opens its own
// transactions. Cleanup is testsupport.CleanupUsers via the shared fixture, and the money rail
// is escrow, so the run leaves no ledger residue.

import (
	"context"
	"testing"
)

// TestLiveDB_HandoverMovesThePoolToInTrip walks the state machine the way a run does: two
// commuters approved (the last approval is what confirms the pool), a wrong PIN refused without
// touching the pool, the right PIN moving it exactly one version, and a second handover on the
// same pool leaving it alone.
func TestLiveDB_HandoverMovesThePoolToInTrip(t *testing.T) {
	db, svc, _ := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 2)

	for i, seat := range f.seats {
		if _, _, _, _, err := svc.DecidePoolRequest(ctx, f.poolID, seat.rowID, f.riderA,
			PoolDecideRequest{Decision: "approved"}); err != nil {
			t.Fatalf("approve seat %d: %v", i, err)
		}
	}
	before := readPoolRow(t, ctx, db, f.poolID)
	if before.state != "CONFIRMED" {
		t.Fatalf("fixture pool state = %q before the handover, want CONFIRMED (the last approval "+
			"is supposed to confirm)", before.state)
	}

	// A refused handover must not open the ride. This is the half that a `SET state` bolted onto
	// the top of the rail would get wrong, and it is why the call sits after s.checkPin.
	if _, err := svc.VerifyParticipantPin(ctx, f.tripID, f.seats[0].rowID, f.driverUser, "000000"); err == nil {
		t.Fatal("VerifyParticipantPin accepted a wrong PIN")
	}
	if still := readPoolRow(t, ctx, db, f.poolID); still.state != "CONFIRMED" || still.stateVersion != before.stateVersion {
		t.Errorf("a refused handover moved the pool to %q at version %d, want CONFIRMED at %d",
			still.state, still.stateVersion, before.stateVersion)
	}

	if _, err := svc.VerifyParticipantPin(ctx, f.tripID, f.seats[0].rowID, f.driverUser, f.seats[0].pin); err != nil {
		t.Fatalf("VerifyParticipantPin with the commuter's own PIN: %v", err)
	}
	after := readPoolRow(t, ctx, db, f.poolID)
	if after.state != "IN_TRIP" {
		t.Errorf("pool state after a verified handover = %q, want IN_TRIP — rank 13's gap is the "+
			"state nothing wrote, so this assertion is the fix", after.state)
	}
	if after.stateVersion != before.stateVersion+1 {
		t.Errorf("state_version = %d after the edge, want %d: the CAS must bump it like every other pooling write",
			after.stateVersion, before.stateVersion+1)
	}

	// The ride is now IN_TRIP and both the event and the audit row must exist: `poolTx` commits
	// whatever its callback returns nil for, so a silently skipped write would look like success.
	var events int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM public.trip_events
         WHERE trip_id=$1 AND event_type='pool.state_in_trip' AND actor_id=$2`, f.tripID, f.driverUser).
		Scan(&events); err != nil {
		t.Fatalf("read trip_events: %v", err)
	}
	if events != 1 {
		t.Errorf("%d pool.state_in_trip events for the handover, want exactly 1", events)
	}
	var audits int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM public.transport_audit_log
         WHERE action='pool.in_trip' AND entity_id=$1`, f.poolID).Scan(&audits); err != nil {
		t.Fatalf("read transport_audit_log: %v", err)
	}
	if audits != 1 {
		t.Errorf("%d pool.in_trip audit rows for %s, want exactly 1", audits, f.poolID)
	}

	// Second commuter aboard: same rail, already-past state. The early return in markPoolInTrip
	// means no CAS runs, so the version must not move again and the pool must not be dragged back.
	if _, err := svc.VerifyParticipantPin(ctx, f.tripID, f.seats[1].rowID, f.driverUser, f.seats[1].pin); err != nil {
		t.Fatalf("second handover on the same pool: %v", err)
	}
	second := readPoolRow(t, ctx, db, f.poolID)
	if second.state != "IN_TRIP" || second.stateVersion != after.stateVersion {
		t.Errorf("second handover moved the pool to %q at version %d, want IN_TRIP unchanged at %d",
			second.state, second.stateVersion, after.stateVersion)
	}
	var edgeEvents int
	if err := db.QueryRow(ctx, `
        SELECT count(*) FROM public.trip_events WHERE trip_id=$1 AND event_type='pool.state_in_trip'`,
		f.tripID).Scan(&edgeEvents); err != nil {
		t.Fatalf("count in-trip events: %v", err)
	}
	if edgeEvents != 1 {
		t.Errorf("%d pool.state_in_trip events after two handovers, want the edge recorded once", edgeEvents)
	}
}

// The admin void's IN_TRIP arm (admin_pooling.go:900-909) is exercised at the HTTP seam by
// pool_handler_test.go:570, which walks all five states, and by the console's own gate specs; it
// is deliberately not repeated here. What that coverage could not do was ever *reach* the arm
// with a pool the backend itself had moved — which is exactly what rank 13 was.
