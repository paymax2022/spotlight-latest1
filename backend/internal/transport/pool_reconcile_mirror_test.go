package transport

// Rank 15 (audit 2026-12-25): `trips.settlement_status` had two writers and only one of them
// looked at the pool. `markPoolTripSettled` refuses to call a trip settled while any APPROVED
// participant of its pool has no money record; the ride reconciler's crash-safety mirror wrote
// the same column with `_, _ =` and discarded both the answer and the error. Because
// `stuckTripSelect` needs a still-'escrowed' settlement row, a trip the reconciler has just
// released never comes back for a second pass — so an unguarded flip is a wrong label that
// cannot heal.
//
// This is a source guard rather than a behavioural one for the same reason
// TestPoolSettlementAddsNoNewRoundingRule is: the branch it protects runs against a database
// this suite has no credential for, and the failure it prevents is invisible in the money
// tables (the escrow IS released) — it is only visible in the flag. Pinning the shape is the
// cheap, honest half. The guard itself is behaviourally covered against a real database by
// pool_sweep_live_db_test.go, which is what runs when TEST_DATABASE_URL exists.

import (
	"os"
	"strings"
	"testing"
)

func TestRideReconcilerRoutesTheSettledMirrorThroughThePoolGuard(t *testing.T) {
	b, err := os.ReadFile("service.go")
	if err != nil {
		t.Fatalf("read service.go: %v", err)
	}
	src := string(b)

	start := strings.Index(src, "func (s *Service) ReconcileStuckSettlements")
	if start < 0 {
		t.Fatal("ReconcileStuckSettlements is gone from service.go; this guard and the worker need to move together")
	}
	end := strings.Index(src[start:], "\nfunc ")
	if end < 0 {
		t.Fatalf("could not find the end of ReconcileStuckSettlements (marker at %d)", start)
	}
	body := src[start : start+end]

	// The mirror write must go through the guard that knows about pools.
	if !strings.Contains(body, "markPoolTripSettled(") {
		t.Error("ReconcileStuckSettlements no longer routes trips.settlement_status through markPoolTripSettled, so a pooled trip gets called settled while its commuters have no money record")
	}

	// The old shape must not come back, in either spelling: the guard's answer is read.
	for _, forbidden := range []string{
		`_, _ = s.db.Exec(ctx, "UPDATE trips SET settlement_status='settled'`,
		"_, _ = s.db.Exec(ctx, `UPDATE trips SET settlement_status='settled'",
		"_, err = s.db.Exec(ctx, `UPDATE trips SET settlement_status='settled'",
	} {
		if strings.Contains(body, forbidden) {
			t.Errorf("ReconcileStuckSettlements writes the settled mirror directly (%s)", forbidden)
		}
	}
	if strings.Contains(body, "UPDATE trips SET settlement_status=") && !strings.Contains(body, "markPoolTripSettled(") {
		t.Error("the settled mirror is written in this function without the pool guard")
	}

	// A trip whose guard refused is not counted as reconciled, and the refusal is logged at
	// the level the operator's log scrubber already greps for. Counting a refused trip would
	// report a sweep that "fixed" a pool it deliberately left alone.
	call := strings.Index(body, "markPoolTripSettled(")
	count := strings.Index(body, "reconciled++")
	if call < 0 || count < 0 {
		t.Fatal("neither the guard call nor the counter is present to order")
	}
	if count < call {
		t.Error("reconciled++ runs before markPoolTripSettled, so a refusal is counted as a reconciliation")
	}
	if !strings.Contains(body, "ERROR transport") {
		t.Error("a refused settled mirror is not logged at ERROR — the escrow is gone, so nothing else will ever report it again")
	}
}
