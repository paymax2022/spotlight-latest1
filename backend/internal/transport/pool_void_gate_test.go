// Behaviour: who may be voided, and in whose words. Run with `go test ./internal/transport/...`
//
// Rank 40 of docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md. The admin void used to refuse every
// IN_TRIP pool on one line. That was harmless while nothing could reach the state, and became a
// money trap the moment commit 1d50966b6 started writing it: a commuter boards, the organiser
// then cancels the ride (legal from driver_arriving and pin_verified — model.go:50-52), and the
// pool is left IN_TRIP on a dead trip. Settlement refuses it forever (poolTripIsDead →
// ErrPoolTripNotRidden), the expiry sweep skips it, and the void — the one human exit — refused
// too. Meanwhile this file's own critical exception, POOL_TRIP_NOT_RIDDEN, selects on
// `state IN ('CONFIRMED','IN_TRIP')` and prints "void the pool to return the holds". Two console
// surfaces in contradiction, with the operator holding the difference.
//
// So the void now admits IN_TRIP exactly when settlement has already proved the ride will never
// settle: same predicate, opposite conclusion, no new list of phases to drift.
package transport

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPoolVoidGate(t *testing.T) {
	cases := []struct {
		name      string
		state     string
		tripPhase string
		wantFrom  []string
		refusalAt string // a word the refusal must contain; "" means the void is allowed
	}{
		{"open pool", "OPEN", "driver_assigned", poolPreRideStates, ""},
		{"confirmed pool", "CONFIRMED", "in_progress", poolPreRideStates, ""},
		// The case this file exists for.
		{"riding pool of a cancelled ride", "IN_TRIP", "cancelled", poolDeadRideStates, ""},
		{"riding pool of a no-show", "IN_TRIP", "no_show", poolDeadRideStates, ""},
		// … and its opposite: people are in the car.
		{"riding pool, ride under way", "IN_TRIP", "in_progress", nil, "still on the road"},
		{"riding pool, ride not started yet", "IN_TRIP", "pin_verified", nil, "still on the road"},
		// A hold is neither: it is a ride being investigated, and it can still become a cancellation
		// (model.go:54), which is the route out. Refused now, voidable later — the live sentence is
		// the honest one, and poolTripIsDead deliberately does not name safety_hold.
		{"riding pool, ride on a safety hold", "IN_TRIP", "safety_hold", nil, "still on the road"},
		// A completed trip whose pool never settled is NOT a dead ride: the reconciler owns it,
		// and a void here would release money the completion path is about to capture.
		{"riding pool of a completed ride", "IN_TRIP", "completed", nil, "reconciliation sweep"},
		// The rail reads the phase for IN_TRIP; if it ever stops doing so, an empty phase is a
		// caller bug and must refuse rather than be answered with the "live ride" sentence.
		{"riding pool, phase never read", "IN_TRIP", "", nil, "could not be read"},
		{"settled pool", "SETTLED", "completed", nil, "refund rail"},
		{"already voided", "CANCELLED", "cancelled", nil, "already voided"},
		// A state this switch has never been told about must never default to "go ahead".
		{"unknown state", "REASSIGNED", "cancelled", nil, "REASSIGNED"},
		{"empty state", "", "cancelled", nil, "not one a void can act on"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			from, refusal := poolVoidGate(tc.state, tc.tripPhase)
			if len(tc.wantFrom) == 0 {
				if len(from) != 0 {
					t.Fatalf("gate offered %v for state %q phase %q; an unlisted state may never authorise a money move",
						from, tc.state, tc.tripPhase)
				}
				if refusal == "" {
					t.Fatalf("gate refused state %q with no sentence to tell the operator why", tc.state)
				}
				if !strings.Contains(refusal, tc.refusalAt) {
					t.Errorf("refusal %q does not say %q, so the operator cannot act on it", refusal, tc.refusalAt)
				}
				return
			}
			if refusal != "" {
				t.Fatalf("gate both allowed %v and refused with %q", from, refusal)
			}
			if fmt.Sprint(from) != fmt.Sprint(tc.wantFrom) {
				t.Fatalf("gate offered %v, want %v", from, tc.wantFrom)
			}
			if !contains(from, tc.state) {
				t.Errorf("the states offered (%v) must include the state being voided (%q)", from, tc.state)
			}
		})
	}
}

// TestVoidRefusalsSayWords is rank 13's rule applied to the server's own voice. The rider and
// driver apps map POOL_STATE_CONFLICT to their own sentence, but the console prints what the
// service said (VoidPoolDialog.tsx carries e.message as `detail`, page.tsx renders "The service
// said: {load.message}"), and until 1d50966b6 nothing could ever produce "IN_TRIP" here.
func TestVoidRefusalsSayWords(t *testing.T) {
	phases := []string{"", "requested", "driver_assigned", "pin_verified", "in_progress", "completed", "cancelled", "no_show"}
	for _, state := range []string{"OPEN", "CONFIRMED", "IN_TRIP", "SETTLED", "CANCELLED"} {
		for _, phase := range phases {
			_, refusal := poolVoidGate(state, phase)
			if refusal == "" {
				continue
			}
			for _, token := range wireStateTokens {
				if strings.Contains(refusal, token) {
					t.Errorf("void refusal for %s/%s prints the wire token %s: %q", state, phase, token, refusal)
				}
			}
		}
	}
}

var wireStateTokens = []string{"OPEN", "CONFIRMED", "IN_TRIP", "SETTLED", "CANCELLED"}

// TestPreRideRailsCannotCancelARidingPool pins the half of the design that keeps the new void
// mandate from leaking: cancelPoolTx's guard is the caller's list, and only the admin rail is
// handed the riding state.
func TestPreRideRailsCannotCancelARidingPool(t *testing.T) {
	if contains(poolPreRideStates, "IN_TRIP") {
		t.Fatal("poolPreRideStates carries IN_TRIP, so a withdrawal, a decline or a close could void a ride in progress")
	}
	if !contains(poolDeadRideStates, "IN_TRIP") {
		t.Fatal("poolDeadRideStates lacks IN_TRIP, so the admin void cannot release the holds POOL_TRIP_NOT_RIDDEN tells an operator to return")
	}

	for _, tc := range []struct{ file, call string }{
		{"pooling_service.go", "cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, \"LAST_SEAT\""},
		{"pooling_service.go", "cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, reason"},
		{"pool_driver_service.go", "cancelPoolTx(ctx, tx, cur, q, cur.ReservedKobo, \"ALL_DECLINED\""},
	} {
		site := callSite(t, readSource(t, tc.file), tc.call)
		if !strings.Contains(site, "poolPreRideStates") {
			t.Errorf("%s: %s does not pass poolPreRideStates — it reads: %s", tc.file, tc.call, oneLine(site))
		}
		if strings.Contains(site, "poolDeadRideStates") {
			t.Errorf("%s: %s passes the void's wider mandate", tc.file, tc.call)
		}
	}

	voids := readSource(t, "admin_pooling.go")
	if !strings.Contains(voids, "cancelPoolTx(ctx, tx, p, q, p.ReservedKobo, \"CANCELLED\", adminID, reason, from)") {
		t.Error("VoidPool no longer hands cancelPoolTx the gate's answer, so the CAS and the gate can drift apart")
	}
}

// TestCancelPoolGuardIsStillTheArbiter: the whole point of passing fromStates is that the WHERE
// clause still decides. A rewrite back to a literal list, or to no list at all, silently makes
// every caller able to cancel any state.
func TestCancelPoolGuardIsStillTheArbiter(t *testing.T) {
	body := readSource(t, "pooling_service.go")
	fn := functionBody(t, body, "func (s *Service) cancelPoolTx(")
	if !strings.Contains(fn, "state = ANY($4::text[])") {
		t.Error("cancelPoolTx no longer guards on the caller's fromStates — the CAS must stay the arbiter")
	}
	if strings.Contains(fn, "state IN ('OPEN','CONFIRMED')") {
		t.Error("cancelPoolTx hard-codes the pre-ride states again, so the admin void's dead-ride exit cannot work")
	}
	if !strings.Contains(fn, "RowsAffected() == 0") {
		t.Error("cancelPoolTx lost its 0-row refusal")
	}
	// The replay message used to name two causes and miss the third (a pool that had simply moved
	// past this caller's mandate). It must not promise the operator an explanation it cannot give.
	if strings.Contains(fn, "this pool was already closed or settled by someone else") {
		t.Error("cancelPoolTx still asserts WHY the row was lost, which the 0-row answer cannot know")
	}
}

// TestVoidGateIsWiredIntoTheVoidRail is the wiring check: the rail the console calls must decide
// through this gate, so a second void path cannot appear that skips it — and the phase must be
// read only for the state that needs it, because every other refusal is a state answer.
func TestVoidGateIsWiredIntoTheVoidRail(t *testing.T) {
	body := functionBody(t, readSource(t, "admin_pooling.go"), "func (a *AdminService) VoidPool(")
	if !strings.Contains(body, "poolVoidGate(p.State, phase)") {
		t.Error("VoidPool no longer decides through poolVoidGate")
	}
	if !strings.Contains(body, `if p.State == "IN_TRIP"`) {
		t.Error("VoidPool reads the trip phase unconditionally, or never — both are wrong")
	}
	if !strings.Contains(body, "loadTripPhase(ctx, tx, p.TripID)") {
		t.Error("VoidPool reads the phase outside the pool's advisory lock, where the ride could move")
	}
}

// TestUnreadableRideIsAVoidRefusalIsTheOneAnswer pins the third IN_TRIP answer end to end: the
// read that fails, the error that carries it, and the sentence the operator reads. Before this,
// loadTripPhase returned a plain wrapped error, respondPoolErr answered it as a generic 500, and
// the console's classifier then fell back to the last state it had READ — IN_TRIP — and told the
// operator to "wait for the ride". Waiting is exactly the wrong instruction for a trip row that
// cannot be read, and the one sentence written to say so (poolVoidGate's empty-phase case) had no
// reachable caller at all.
func TestUnreadableRideIsAVoidRefusalIsTheOneAnswer(t *testing.T) {
	// 1. The gate and the handler speak with one voice: both use the constant, so a rewording
	//    cannot make the console's copy point at a sentence the service stopped writing.
	_, refusal := poolVoidGate("IN_TRIP", "")
	if refusal != poolUnreadableRideRefusal {
		t.Errorf("the gate's unreadable answer is %q, not the shared constant", refusal)
	}

	body := readSource(t, "admin_pooling.go")
	fn := functionBody(t, body, "func (a *AdminService) VoidPool(")
	if !strings.Contains(fn, "errors.Is(err, errPoolTripUnreadable)") {
		t.Error("VoidPool does not ask whether the trip read failed, so the failure answers as a generic 500")
	}
	if !strings.Contains(fn, `pooling.NewError(pooling.CodeStateConflict, "%s", poolUnreadableRideRefusal)`) {
		t.Error("the read failure is not mapped to the gate's refusal sentence")
	}
	// Ordering, not just presence: a `return err` ahead of the mapping makes the mapping dead code,
	// which the two Contains checks above would still read as green.
	if isMapped, bare := strings.Index(fn, "errors.Is(err, errPoolTripUnreadable)"), strings.Index(fn, "return err\n\t\t\t}"); bare >= 0 && bare < isMapped {
		t.Error("VoidPool returns the read error before it maps it, so the mapping below is dead code")
	}
	// The cause must survive: the sentence the operator sees carries no id, so the log line is the
	// only place the trip and the pgx error can be found.
	if !strings.Contains(fn, `POOL_VOID_RIDE_UNREADABLE`) {
		t.Error("the read failure is not logged, and the refusal deliberately names no trip id")
	}

	phase := functionBody(t, body, "func (s *Service) loadTripPhase(")
	if !strings.Contains(phase, "errPoolTripUnreadable") {
		t.Error("loadTripPhase no longer joins the sentinel, so the handler cannot recognise the failure")
	}
	if strings.Contains(phase, `fmt.Errorf("transport: pooling: phase of trip`) {
		t.Error("loadTripPhase returns a bare error again, which respondPoolErr renders as a generic 500")
	}

	// 2. The two-%w shape is what both halves depend on: the sentence has to answer errors.Is while
	//    the pgx error stays unwrappable underneath it. Asserted as behaviour, not as a comment,
	//    because Go only added multi-%w in 1.20 and a toolchain that dropped it would strand the
	//    mapping back to a 500.
	cause := fmt.Errorf("statement timeout")
	joined := fmt.Errorf("%w: trip %s: %w", errPoolTripUnreadable, "abc", cause)
	if !errors.Is(joined, errPoolTripUnreadable) {
		t.Error("errors.Is does not see the sentinel through the join, so the mapping never fires")
	}
	if !errors.Is(joined, cause) {
		t.Error("the pgx cause is not reachable under the sentinel, so the log loses why the read failed")
	}
	if !strings.Contains(joined.Error(), "could not be read") {
		t.Errorf("the joined error no longer reads as the refusal it is rendered as: %q", joined.Error())
	}
}

// TestUnreadableRideSentenceIsSafeToPrint: this text goes into the response body verbatim
// (pooling.Error.Body() puts Reason in `error`), and the admin dialog prints the body. Nothing may
// be interpolated into it — not a state token (rank 13), not an id, not a format verb that a stray
// %w could turn into.
func TestUnreadableRideSentenceIsSafeToPrint(t *testing.T) {
	for _, token := range append(wireStateTokens, "phase") {
		if strings.Contains(poolUnreadableRideRefusal, token) {
			t.Errorf("the refusal names %q, which is a wire value and not a fact an operator can use", token)
		}
	}
	if strings.Contains(poolUnreadableRideRefusal, "%") {
		t.Error("the refusal contains a format verb, and NewError renders it as the response body")
	}
}

func contains(hay []string, needle string) bool {
	for _, s := range hay {
		if s == needle {
			return true
		}
	}
	return false
}

func repoFile(t *testing.T, rel string) string {
	t.Helper()
	// `go test` runs with the package directory as the working directory.
	for _, p := range []string{rel, filepath.Join("..", "internal", "transport", rel)} {
		if b, err := os.ReadFile(p); err == nil {
			return string(b)
		}
	}
	t.Fatalf("cannot read internal/transport/%s from the test's working directory", rel)
	return ""
}

// readSource strips comment lines, so a guard can only pass on code — an explanatory comment that
// names poolPreRideStates is not the same thing as a call that passes it.
func readSource(t *testing.T, rel string) string {
	t.Helper()
	var out []string
	for _, line := range strings.Split(repoFile(t, rel), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "//") {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

// callSite returns one call statement, from the needle through the parenthesis that closes it: a
// call whose arguments wrap over three lines is still one statement, and matching a single line
// would report the LAST_SEAT withdrawal as passing nothing.
func callSite(t *testing.T, body, needle string) string {
	t.Helper()
	at := strings.Index(body, needle)
	if at < 0 {
		t.Fatalf("no call contains %q", needle)
	}
	depth := 0
	for i := at; i < len(body); i++ {
		switch body[i] {
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return body[at : i+1]
			}
		}
	}
	t.Fatalf("unbalanced call at %q", needle)
	return ""
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func functionBody(t *testing.T, body, opener string) string {
	t.Helper()
	at := strings.Index(body, opener)
	if at < 0 {
		t.Fatalf("no function starts with %q", opener)
	}
	end := strings.Index(body[at:], "\n}")
	if end < 0 {
		t.Fatalf("unterminated function %q", opener)
	}
	return body[at : at+end]
}
