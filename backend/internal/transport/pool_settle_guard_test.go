// Behaviour: settlement may not undo a void. Run with `go test ./internal/transport/...`
//
// The admin void and the settlement sweep are the two rails that can finish a pool's money, and
// they agree by accident rather than by construction: the void refuses a SETTLED pool
// (poolVoidGate, admin_pooling.go:946) and the sweep refuses a DEAD RIDE (poolTripIsDead,
// :771). Neither one asks the other question. `settlePoolMirror` guarded its UPDATE with
// `state <> 'SETTLED'`, which admits CANCELLED — so a pool the sweep had listed while it was
// still live, then an operator voided before the work ran, was flipped back to SETTLED underneath
// the release journals cancelPoolTx had just written, with captureCommission booking the same
// commission a second time as revenue. `m.State` was read off the pool row (loadPoolManifest,
// :161) and never used: the pool's own answer to "who owns this money" was loaded and discarded.
//
// One list now answers that question, and both the early refusal and the write guard read it, so
// the read and the write cannot drift apart.
package transport

import (
	"fmt"
	"strings"
	"testing"
)

func TestPoolSettleOwns(t *testing.T) {
	cases := []struct {
		state string
		own   bool
		why   string
	}{
		{"OPEN", true, "nobody has decided anything yet"},
		{"CONFIRMED", true, "the holds are live and this rail is the exit"},
		{"IN_TRIP", true, "the ride is being driven"},
		// A crash between the mirror flip and markPoolTripSettled must converge on the row that is
		// already SETTLED, because the sweep re-drives the pool. Refusing here would strand the
		// trip's settlement_status forever.
		{"SETTLED", true, "already this rail's own finished work — converge, do not fail"},
		// The case this file exists for.
		{"CANCELLED", false, "a void reconciled it; a second leg would pay for the same ride twice"},
		{"", false, "no state read is not a licence to move money"},
		{"REASSIGNED", false, "a state this switch has never been told about"},
	}
	for _, tc := range cases {
		if got := poolSettleOwns(tc.state); got != tc.own {
			t.Errorf("poolSettleOwns(%q) = %v, want %v (%s)", tc.state, got, tc.own, tc.why)
		}
	}
	// The five wire states are the whole vocabulary; a sixth one has to be refused rather than
	// defaulted, so the table above is not allowed to be the only thing keeping CANCELLED out.
	for _, tok := range wireStateTokens {
		if tok == "CANCELLED" {
			continue
		}
		if !poolSettleOwns(tok) {
			t.Errorf("settlement refuses to settle a %s pool, which strands every rail behind it", tok)
		}
	}
}

// TestSettleMirrorStatesExcludeTheVoid is the invariant the money correctness rests on, stated
// against the lists themselves rather than only against the predicate that reads them.
func TestSettleMirrorStatesExcludeTheVoid(t *testing.T) {
	if contains(poolSettleMirrorStates, "CANCELLED") {
		t.Fatal("settlement is allowed to flip a voided pool, which reopens the double leg")
	}
	for _, s := range poolSettleMirrorStates {
		if !poolSettleOwns(s) {
			t.Errorf("poolSettleMirrorStates carries %q, which the predicate then refuses", s)
		}
	}
	if fmt.Sprint(poolSettleMirrorStates) != fmt.Sprint([]string{"OPEN", "CONFIRMED", "IN_TRIP"}) {
		t.Fatalf("poolSettleMirrorStates = %v; the states settlement may write SETTLED from are the three live ones, in the order the FSM declares them", poolSettleMirrorStates)
	}
}

// TestSettleRefusesAVoidedPoolBeforeMoney is the ordering check: the refusal has to land before
// the first statement that moves kobo, otherwise the guard only cleans up the mirror row and the
// capture journal is already posted.
func TestSettleRefusesAVoidedPoolBeforeMoney(t *testing.T) {
	fn := functionBody(t, readSource(t, "pool_settlement.go"), "func (s *Service) settlePool(")
	at := strings.Index(fn, "poolSettleOwns(m.State)")
	if at < 0 {
		t.Fatal("settlePool no longer asks whether this rail still owns the pool")
	}
	for _, money := range []string{"captureCommission(", "recordPoolCashReceipt(", "s.settlement.Settle(", "settlePoolMirror("} {
		if idx := strings.Index(fn, money); idx >= 0 && idx < at {
			t.Errorf("settlePool runs %s before it checks the pool's own state", money)
		}
	}
	if !strings.Contains(fn, "ErrPoolVoidedBeforeSettlement") {
		t.Error("the refusal is not the sentinel error, so nothing upstream can branch on it")
	}
	// The 0-row answer of the write guard must not be discarded: that is how a race between the
	// manifest read and the flip would turn into a silent no-op.
	if strings.Contains(fn, "if _, err := settlePoolMirror(") {
		t.Error("settlePool discards settlePoolMirror's RowsAffected answer again, so a pool that moved under the sweep flips nothing and reports success")
	}
}

// TestSettleMirrorGuardIsStillTheArbiter pins the SQL half: the write carries the same list the
// read asked about, and a rewrite back to the negation reopens the walk-backwards case.
func TestSettleMirrorGuardIsStillTheArbiter(t *testing.T) {
	fn := functionBody(t, readSource(t, "pool_settlement.go"), "func settlePoolMirror(")
	if strings.Contains(fn, "state <> 'SETTLED'") {
		t.Error("settlePoolMirror guards on the negation again, which admits CANCELLED")
	}
	if !strings.Contains(fn, "state = ANY($") {
		t.Error("settlePoolMirror no longer guards on poolSettleMirrorStates — the read and the write can drift apart")
	}
	body := functionBody(t, readSource(t, "pool_settlement.go"), "func (s *Service) settlePool(")
	if !strings.Contains(body, "settlePoolMirror(ctx, ex, poolID, q, poolSettleMirrorStates)") {
		t.Error("the mirror call does not pass the shared list, so the write guard and the read guard are two different answers")
	}
}

// TestSettleRefusalSaysWords keeps rank 13's rule over this new sentence. settleTrip's failure
// path writes the error into a log and a settlement_pending marker, and the completion edge can
// return it to a driver, so it names the situation in words and not as a wire token — while the
// log line, which is where an engineer reads the state, keeps it.
func TestSettleRefusalSaysWords(t *testing.T) {
	text := ErrPoolVoidedBeforeSettlement.Error()
	for _, tok := range wireStateTokens {
		if strings.Contains(text, tok) {
			t.Errorf("the settlement refusal prints the wire token %s: %q", tok, text)
		}
	}
	if !strings.Contains(strings.ToLower(text), "void") {
		t.Errorf("the refusal does not say what happened to the pool: %q", text)
	}
	fn := functionBody(t, readSource(t, "pool_settlement.go"), "func (s *Service) settlePool(")
	for _, line := range strings.Split(fn, "\n") {
		code := strings.TrimSpace(line)
		if !strings.HasPrefix(code, "return fmt.Errorf") && !strings.Contains(code, "err = fmt.Errorf") {
			continue
		}
		if strings.Contains(code, "m.State") || strings.Contains(code, "state)") {
			t.Errorf("settlePool interpolates the pool's state into a caller-visible error: %s", code)
		}
	}
	if !strings.Contains(fn, `state=%s`) {
		t.Error("the refusal has no log line, so the one state an operator cannot be told is the one an engineer needs to see")
	}
}
