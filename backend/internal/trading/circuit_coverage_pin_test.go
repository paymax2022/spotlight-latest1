package trading

// The circuit policy declares six breakers. Two of them have a source in this build.
//
// This file pins that claim in the only place it can be checked: against the deployed
// serverPolicy() table, against the real handler call site (evaluateWith mirrors
// promotion_handler.go line for line), and against the row the admin console renders. All three
// read one authority in risk — the axis table in quant/risk/circuit_coverage.go — so there is no
// hand-maintained list here to go stale the day a venue adapter arrives. That is the point: the
// sentence "three of your five money guards are asleep" has to be produced by the code, because a
// sentence in a document is already wrong by the time it is merged.
//
// Mutation notes are in the census log; the short version is that hollowing the admin row,
// dropping either Observed bit in pipeline.Evaluate, or zeroing a threshold in serverPolicy each
// redden a test in this file or its live-DB sibling.

import (
	"testing"

	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

func sameCodes(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// The deployed policy must keep declaring all six axes. If a threshold is zeroed, its breaker is
// silently switched off — which is a different bug than an unmeasured one, and must not be able to
// masquerade as coverage.
func TestDeployedPolicyDeclaresSixBreakers(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	if circuit.MaxConsecutiveLosses <= 0 || circuit.MaxLossRateBps <= 0 || circuit.MaxSlippageBps <= 0 || circuit.MaxVolSpikeBps <= 0 {
		t.Fatalf("a circuit threshold was zeroed, which disables that breaker rather than measuring it: %+v", circuit)
	}
	want := []string{"DATA_STALE", "PRICE_ANOMALY", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE", "VOL_SPIKE"}
	got := risk.CircuitDeclared(circuit)
	if !sameCodes(got, want) {
		t.Errorf("declared breakers = %v, want %v", got, want)
	}
}

// The admin row and a live evaluation must give the same answer, because an operator reconciling
// "why is this fund halted" reads one and the developer debugging the decision reads the other.
func TestAdminBreakerCoverageAgreesWithTheDeployedEvaluation(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	admin := risk.Codes(breakerUnmeasured(circuit, venue.NewNoopAdapter("noop")))
	live := risk.Codes(evaluateWith(calmSeries).Unmeasured)
	if !sameCodes(admin, live) {
		t.Errorf("admin coverage %v disagrees with the pipeline's own %v", admin, live)
	}
	// The two axes this build CAN observe must not appear in either list, and the four it cannot
	// must. The fill trio needs a venue adapter (no fills exist); DATA_STALE needs a point-in-time
	// feed (§6 of the go-live runbook) — a client-declared timestamp would let the caller switch
	// the breaker off, which is why the handler takes neither.
	want := []string{"DATA_STALE", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE"}
	if !sameCodes(admin, want) {
		t.Errorf("unmeasured = %v, want %v", admin, want)
	}
	for _, c := range append(append([]string{}, admin...), live...) {
		if c == "VOL_SPIKE" || c == "PRICE_ANOMALY" {
			t.Errorf("an axis the pipeline derives was reported unmeasured: %v / %v", admin, live)
		}
	}
}

// Coverage is a report, so it must never change a verdict. An evaluation with an empty trip list
// must still approve what it approved before the report existed.
func TestBreakerCoverageDoesNotVeto(t *testing.T) {
	res := evaluateWith(calmSeries)
	if len(res.CircuitTrips) != 0 {
		t.Fatalf("premise: the calm series must trip nothing, got %v", risk.Codes(res.CircuitTrips))
	}
	if len(res.Unmeasured) == 0 {
		t.Fatal("premise: this build must report unmeasured axes")
	}
	// A mutant that folded the coverage list into the trips trips here.
	for _, u := range res.Unmeasured {
		for _, tr := range res.CircuitTrips {
			if u.Code == tr.Code {
				t.Fatalf("%s appeared as both a gap and a refusal", u.Code)
			}
		}
	}
}
