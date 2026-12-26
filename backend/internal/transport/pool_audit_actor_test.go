package transport

// Rank 8 (audit 2026-12-25): `poolAudit` used to answer "not my problem" when the actor id
// failed to parse as a uuid. `transport_audit_log.admin_id` is `UUID NOT NULL`
// (20260623000000_transport_mobility.sql:237), so the row cannot be written — but returning
// nil made that look like success, and every pooling mutation runs inside `poolTx`, which
// commits whenever its callback returns nil. A money move with no audit row is not a missing
// log line: it is a kobo that left an account and cannot be traced to anyone, and the table
// Operations reads for exactly that question is the one the write was skipped from.
//
// The branch is unreachable through the mounted routes — `finance.Use(requireUserID())` puts
// a uuid in the context for every pooling route, and the one anonymous route
// (`mobPublic.GET("/pool-invites/:token")`) only reads — so this is a guard, not a live leak.
// Guards earn their place by holding on the day someone mounts a write without the chain, and
// nothing pinned either side of it before this file.
//
// Why an error rather than a sentinel-actor exception: this module's SQL does write the string
// 'system' into `trip_pool_participants.decided_by`, which is TEXT, but the same close paths
// first call `recordEventTx`, whose `trip_events.actor_id` is `UUID`
// (20260623000000_transport_mobility.sql:177) — so a machine actor cannot reach this function
// at all without failing one statement earlier. Admitting "system" here would be dead code
// that reads like a supported path. A sweep that wants an audit row in future needs a real
// actor uuid, which is what the schema already demands.

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// auditSpy is an auditExecer that records what poolAudit tried to run instead of running it.
type auditSpy struct {
	stmts int
	args  [][]any
}

func (s *auditSpy) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	s.stmts++
	s.args = append(s.args, args)
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func TestPoolAuditWritesTheRowForAUUIDActor(t *testing.T) {
	const actor = "6f9d1c2e-3b4a-4d5e-8f70-a1b2c3d4e5f6"
	spy := &auditSpy{}
	if err := poolAudit(context.Background(), spy, actor, "pool.close", "pool-1",
		nil, map[string]any{"state": "CANCELLED"}, "reason"); err != nil {
		t.Fatalf("a uuid actor must still be audited, got %v", err)
	}
	if spy.stmts != 1 {
		t.Fatalf("writeAudit ran %d statements, want 1", spy.stmts)
	}
	// args are (admin_id, action, entity_type, entity_id, old, new, reason)
	got := spy.args[0]
	if len(got) != 7 {
		t.Fatalf("unexpected argument shape: %d values", len(got))
	}
	if got[0] != actor {
		t.Errorf("admin_id = %v, want the actor %v", got[0], actor)
	}
	if got[1] != "pool.close" || got[2] != "trip_pool" {
		t.Errorf("action/entity_type = %v/%v, want pool.close/trip_pool", got[1], got[2])
	}
}

func TestPoolAuditFailsClosedOnAnActorThatCannotBeAttributed(t *testing.T) {
	for _, tc := range []struct {
		name  string
		actor string
	}{
		// No authenticated caller: the shape a route mounted without requireUserID produces.
		{"empty", ""},
		{"whitespace", "   "},
		// The string this module writes into a TEXT column elsewhere, and which the old
		// doc-comment claimed was a supported actor here. It is not reachable.
		{"system", "system"},
		{"nil-uuid-as-text", "00000000-0000-0000-0000-000000000000x"},
		{"truncated", "6f9d1c2e-3b4a"},
		{"not-an-id", "rider-a"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spy := &auditSpy{}
			err := poolAudit(context.Background(), spy, tc.actor, "pool.join", "pool-1",
				nil, nil, "why")
			if err == nil {
				t.Fatalf("poolAudit(%q) returned nil, so poolTx commits the money mutation with no audit row", tc.actor)
			}
			if spy.stmts != 0 {
				t.Errorf("an unattributable actor still wrote %d audit statements", spy.stmts)
			}
			// The error names what was lost, because it surfaces as a 500 to a rider and the
			// log is the only place the two halves of the fact are joined.
			msg := err.Error()
			if !strings.Contains(msg, "pool.join") {
				t.Errorf("error %q does not name the action", msg)
			}
			if !strings.Contains(msg, "uuid") {
				t.Errorf("error %q does not say the actor failed to parse as a uuid", msg)
			}
			if !strings.Contains(msg, "transport: pooling:") {
				t.Errorf("error %q is not prefixed like every other pooling error", msg)
			}
		})
	}
}

// TestPoolAuditErrorsAreNeverDiscarded pins the other half: a fail-closed audit is only
// fail-closed if the caller obeys the answer. poolTx commits on a nil callback error, so a
// call site that throws the error away reinstates the leak inside the guard.
func TestPoolAuditErrorsAreNeverDiscarded(t *testing.T) {
	for _, file := range []string{"pooling_service.go", "pool_driver_service.go", "admin_pooling.go"} {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read %s: %v", file, err)
		}
		for _, line := range strings.Split(string(b), "\n") {
			i := strings.Index(line, "poolAudit(")
			if i < 0 {
				continue
			}
			// Skip the definition and the doc prose.
			if strings.HasPrefix(strings.TrimSpace(line), "func poolAudit") {
				continue
			}
			call := strings.TrimSpace(line)
			before := strings.TrimSpace(line[:i])
			if strings.HasSuffix(before, "_ =") || strings.HasSuffix(before, "_=") {
				t.Errorf("%s discards the poolAudit error: %s", file, call)
			}
			if !strings.Contains(before, "return") && !strings.Contains(before, "err :=") &&
				!strings.Contains(before, "err =") {
				t.Errorf("%s calls poolAudit without keeping its error: %q", file, line)
			}
		}
	}
}
