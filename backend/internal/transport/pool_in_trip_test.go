package transport

// Rank 13 (audit 2026-12-25): D-3's state machine has five states and the backend wrote four
// of them. `grep -rn IN_TRIP backend/` was reads only — the sweep's guard
// (`pool_sweep_live_db_test.go:613`), the admin void refusal (`admin_pooling.go:900-909`), the
// attention volumes (`admin_overview.go:361`), the settlement predicate
// (`pool_settlement.go:713`) — while the only writers named `CONFIRMED`, `CANCELLED` and
// `SETTLED`. So every one of those branches was unreachable, and the rider copy that waits on
// the state ("the ride is already under way", `ride-share/invite/[token].tsx:273`; "You are on
// board", `ride-share/seat/[tripId].tsx:46`) could never render.
//
// The edge is documented at `pooling_service.go:23` as "the first participant's handover PIN
// verified", which is exactly what `VerifyParticipantPin` does — the rail simply stopped after
// pricing the handover. These tests pin the statement that makes it real: a guarded CAS whose
// WHERE clause is the arbiter, idempotent for the second commuter whose PIN gets verified on
// the same pool, and honest about a database failure.
//
// The CAS runs against `auditExecer` rather than a concrete `*pgxpool.Pool` for the same reason
// `poolAudit` does (see pool_audit_actor_test.go): both `*pgxpool.Pool` and `pgx.Tx` satisfy it,
// so the statement can be tested without a server and executed inside the caller's transaction.

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// inTripSpy records the single statement casPoolInTrip tries to run, and answers with whatever
// tag or error the test needs — the two interesting answers being "the row moved" and "someone
// else's edge moved it first".
type inTripSpy struct {
	sql      string
	args     []any
	affected int64
	err      error
}

func (s *inTripSpy) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	s.sql = sql
	s.args = args
	if s.err != nil {
		return pgconn.CommandTag{}, s.err
	}
	return pgconn.NewCommandTag("UPDATE " + strconv.Itoa(int(s.affected))), nil
}

func TestCasPoolInTripWritesTheDocumentedEdge(t *testing.T) {
	spy := &inTripSpy{affected: 1}
	moved, err := casPoolInTrip(context.Background(), spy, "pool-1")
	if err != nil {
		t.Fatalf("a winning CAS must not error, got %v", err)
	}
	if !moved {
		t.Fatal("one affected row is this transaction's edge, so moved must be true")
	}
	condensed := strings.Join(strings.Fields(spy.sql), " ")
	for _, want := range []string{
		"UPDATE public.trip_pools",
		"SET state='IN_TRIP'",
		"state_version = state_version + 1",
		"updated_at = NOW()",
		"WHERE id=$1",
		"AND state='CONFIRMED'",
	} {
		if !strings.Contains(condensed, want) {
			t.Errorf("CAS is missing %q; statement was: %s", want, condensed)
		}
	}
	// CONFIRMED and not OPEN: an un-frozen pool has no locked totals, and the table's own
	// CHECK (trip_pools_locked_totals_ck) refuses state<>'OPEN' without them, so a CAS that
	// allowed the OPEN edge would be an error 23514 instead of a refusal.
	if strings.Contains(condensed, "state='OPEN'") {
		t.Error("the IN_TRIP edge must not be reachable from OPEN")
	}
	if len(spy.args) != 1 || spy.args[0] != "pool-1" {
		t.Errorf("CAS args = %v, want exactly the pool id", spy.args)
	}
}

func TestCasPoolInTripReportsZeroRowsAsSomeoneElsesEdge(t *testing.T) {
	// Two commuters boarded in the same second: the first CAS moved the pool, the second
	// matches no row. That is success seen twice, not a conflict — the handover it follows was
	// genuinely verified, and answering 409 would tell a driver to retry a PIN they got right.
	spy := &inTripSpy{affected: 0}
	moved, err := casPoolInTrip(context.Background(), spy, "pool-2")
	if err != nil {
		t.Fatalf("0 rows is an idempotent replay, not an error, got %v", err)
	}
	if moved {
		t.Fatal("no row moved, so this transaction must not claim the edge or write its audit")
	}
}

func TestCasPoolInTripPropagatesADatabaseFailure(t *testing.T) {
	// The silent-swallow half of this finding matters more here than on a notification: if the
	// edge is lost, the pool sits in CONFIRMED forever, which is the state the admin console is
	// allowed to void and the sweep is allowed to unwind. A driver must hear about it.
	spy := &inTripSpy{err: errors.New("connection reset by peer")}
	moved, err := casPoolInTrip(context.Background(), spy, "pool-3")
	if err == nil {
		t.Fatal("a failed CAS must surface, not report a handover with no state behind it")
	}
	if moved {
		t.Error("moved must be false when the statement failed")
	}
	if !strings.Contains(err.Error(), "transport: pooling") || !strings.Contains(err.Error(), "pool-3") {
		t.Errorf("error must carry the package prefix and the pool id, got %v", err)
	}
	if !errors.Is(err, spy.err) {
		t.Errorf("the database error must stay wrapped, got %v", err)
	}
}

// TestVerifyParticipantPinDrivesTheInTripEdge is a source guard, and it is a guard because of
// what this package cannot do without a server: `Service.db` is a concrete *pgxpool.Pool
// (service.go:54), so the rail's transaction cannot be faked the way the statement above can.
// The live-DB twin (pool_in_trip_live_db_test.go) executes it for real; what this pins is that
// the edge is reached from the handover rail at all, and only after the PIN is verified — an
// IN_TRIP pool the driver entered by guessing would void the admin guard it exists to serve.
func TestVerifyParticipantPinDrivesTheInTripEdge(t *testing.T) {
	src := readTransportSource(t, "pool_driver_service.go")
	start := strings.Index(src, "func (s *Service) VerifyParticipantPin(")
	if start < 0 {
		t.Fatal("VerifyParticipantPin not found in pool_driver_service.go")
	}
	body := src[start:]
	// The function's own closing brace is the only one at column 0; the guards inside it close
	// indented, so this cannot truncate the body early.
	if end := strings.Index(body, "\n}\n"); end > 0 {
		body = body[:end]
	}
	pin := strings.Index(body, "s.checkPin(ctx, \"trip_participant\"")
	cas := strings.Index(body, "s.markPoolInTrip(")
	if pin < 0 {
		t.Fatal("the rail no longer verifies the handover through s.checkPin; re-read this guard")
	}
	if cas < 0 {
		t.Fatal("VerifyParticipantPin never drives the IN_TRIP edge — rank 13 is open again")
	}
	if cas < pin {
		t.Error("the pool must move to IN_TRIP only after the handover PIN verifies")
	}
	if !strings.Contains(body, "return nil, err") || strings.Count(body, "s.markPoolInTrip(") != 1 {
		t.Errorf("exactly one edge call is expected, got %d", strings.Count(body, "s.markPoolInTrip("))
	}
}
