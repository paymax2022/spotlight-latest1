// Behaviour: which pools the discovery read may show a caller, and what the SQL text must keep.
// Run with `go test ./internal/transport/...` — every test here is offline by design.
//
// Two facts this file exists to hold.
//
// (1) A host must not be handed their own ride as someone else's offer. `ListNearbyPools` answers
// `me.joined` from `containsRider`, which is true of the PRIMARY seat as much as of a joiner's, so
// the feed used to list the rider's own booking under "These rides are already booked by someone
// else"; tapping it opened the commuter's seat screen, whose whole purpose is a handover code the
// organiser is never issued (the `ShareRide` INSERT writes her row without a `pin` — D-8: her trip
// PIN is the handover) and whose "Leave this ride" answers the refusal `WithdrawFromPool` reserves
// for the organiser. A joiner's recovery path is `MyPoolSeats`, which returns the same pool with
// role `primary`, so hiding it from discovery costs the host nothing.
//
// (2) The index claim on that query is older than this file and was never carried by a test. The
// plan is real — design §3.1 quotes `Bitmap Index Scan on trip_pools_open_geog_ix` with the
// `state='OPEN'` predicate and `Seq Scan` without, read by hand against 2,000 seeded pools — but no
// Go test runs `poolNearbySQL`. Deleting a predicate that only a comment protects is how a feed
// quietly becomes a table scan, so the test below pins the TEXT, which is the part an offline gate
// can see. It does not, and must not claim to, prove the plan.
package transport

import (
	"regexp"
	"strings"
	"testing"

	"spotlight/backend/internal/transport/pooling"
)

func poolRows(rows ...participantRow) []participantRow { return rows }

func TestCallerHostsPool(t *testing.T) {
	cases := []struct {
		name     string
		members  []participantRow
		callerID string
		want     bool
	}{
		{
			name:     "the organiser, approved",
			members:  poolRows(participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateApproved}),
			callerID: "a",
			want:     true,
		},
		{
			name: "a commuter, approved",
			members: poolRows(
				participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateApproved},
				participantRow{RiderID: "b", Role: pooling.RoleJoiner, State: pooling.StateApproved},
			),
			callerID: "b",
			want:     false,
		},
		{
			// A joiner whose request is still waiting is a passenger, not a host — and their seat
			// screen is the right screen for them.
			name:     "a commuter, pending",
			members:  poolRows(participantRow{RiderID: "b", Role: pooling.RoleJoiner, State: pooling.StatePending}),
			callerID: "b",
			want:     false,
		},
		{
			// The wrong answer this guard would produce if it asked the roster instead of the row:
			// someone else hosts this pool, so discovery must still show it to me.
			name: "a commuter on a ride another rider is hosting",
			members: poolRows(
				participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateApproved},
				participantRow{RiderID: "b", Role: pooling.RoleJoiner, State: pooling.StatePending},
			),
			callerID: "b",
			want:     false,
		},
		{
			name:     "a stranger",
			members:  poolRows(participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateApproved}),
			callerID: "z",
			want:     false,
		},
		{
			// `memberOf` counts PENDING and APPROVED only, so a row that has been withdrawn,
			// declined or voided stops being an active seat: this caller is told nothing about
			// hosting it, and the pool is not hidden from them either.
			name:     "an organiser whose seat is no longer active",
			members:  poolRows(participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateWithdrawn}),
			callerID: "a",
			want:     false,
		},
		{
			name:     "no seats at all",
			members:  poolRows(),
			callerID: "a",
			want:     false,
		},
		{
			name:     "an empty caller id",
			members:  poolRows(participantRow{RiderID: "a", Role: pooling.RolePrimary, State: pooling.StateApproved}),
			callerID: "",
			want:     false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := callerHostsPool(tc.members, tc.callerID); got != tc.want {
				t.Errorf("callerHostsPool(%q) = %v, want %v", tc.callerID, got, tc.want)
			}
		})
	}
}

// TestDiscoverySkipsTheHostOwnRideInCode pins the call site, because the loop that uses the
// predicate needs a database the gate does not have. It is a source guard in the same shape the
// mobile suite uses for its wiring: cheap, and it fails the moment the guard is dropped.
func TestDiscoverySkipsTheHostOwnRideInCode(t *testing.T) {
	body := functionBody(t, readTransportSource(t, "pooling_service.go"),
		"func (s *Service) ListNearbyPools(")

	call := strings.Index(body, "callerHostsPool(members, callerID)")
	if call < 0 {
		t.Fatal("ListNearbyPools no longer consults callerHostsPool — a host is back in their own feed")
	}
	// Finding the call is not the same as finding the skip. `if false && callerHostsPool(...)` keeps
	// every word of the guard and drops every one of its effects, and an inverted `if
	// !callerHostsPool(...)` would hide the feed from everyone except the host — so the only shape
	// this accepts is the call standing alone as the condition.
	head := body[:call]
	at := strings.LastIndex(head, "if ")
	if at < 0 {
		t.Error("callerHostsPool is consulted somewhere other than an `if` — read the call site")
	} else if between := head[at+3:]; strings.TrimSpace(between) != "" {
		t.Errorf("the host guard is no longer a bare condition: it reads `if %scallerHostsPool(members, callerID)`", between)
	}
	guard := body[call:]
	if !strings.Contains(guard, "continue") {
		t.Error("the host guard does not skip the row")
	}
	// The skip belongs before the pricing work: a pool this caller may not join should not cost a
	// manifest read.
	if quote := strings.Index(body, "s.poolQuote(p, members)"); quote >= 0 && quote < call {
		t.Error("the host guard runs after poolQuote — the row is priced before it is dropped")
	}
	// Both halves of the reason. If `me.joined` stops being the roster match, the comment above the
	// guard is describing a bug that no longer exists; if it changes to exclude the primary row on
	// its own, the skip becomes redundant and this test should be deleted rather than kept honest.
	if !strings.Contains(body, "containsRider(members, callerID)") {
		t.Error("`me.joined` is no longer containsRider — re-derive whether this guard is still needed")
	}
}

// TestPoolNearbySQLKeepsThePartialIndexPredicate protects the one thing the index needs. The
// predicate has to live inside the query text, not in a Go filter afterwards: the index is partial,
// so a plan without it seq-scans and the LIMIT stops meaning anything.
func TestPoolNearbySQLKeepsThePartialIndexPredicate(t *testing.T) {
	src := readTransportSource(t, "pooling_service.go")
	at := strings.Index(src, "const poolNearbySQL =")
	if at < 0 {
		t.Fatal("poolNearbySQL is no longer a package-level constant — the guard has nothing to read")
	}
	// The literal is built by concatenation (` + poolRowCols + `), so the statement cannot be cut at
	// the next backtick. A blank line ends it: the declaration is one block in this file.
	decl := src[at:]
	if nl := strings.Index(decl, "\n\n"); nl >= 0 {
		decl = decl[:nl]
	}
	sql := decl

	for _, want := range []string{
		"q.state = 'OPEN'",
		"q.geog IS NOT NULL",
		"ST_DWithin(",
		"q.geog <-> ST_SetSRID(",
		"q.seats_taken < q.seats_total",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("poolNearbySQL lost %q", want)
		}
	}
	// Ordering is part of the contract with the planner: the distance ORDER BY is what makes the
	// GiST operator class do the work.
	if open, dist := strings.Index(sql, "q.state = 'OPEN'"), strings.Index(sql, "ORDER BY q.geog"); open > dist {
		t.Error("the OPEN predicate now follows the ORDER BY — read the plan before changing this again")
	}
	// And the parameter list the file documents as $1 lng, $2 lat, $3 limit, $4 radius.
	params := map[string]bool{}
	for _, m := range regexp.MustCompile(`\$(\d+)`).FindAllStringSubmatch(sql, -1) {
		params[m[1]] = true
	}
	if len(params) != 4 {
		t.Errorf("poolNearbySQL binds %v, want exactly $1-$4", sortedKeys(params))
	}
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	for i := range out {
		for j := i + 1; j < len(out); j++ {
			if out[j] < out[i] {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}
