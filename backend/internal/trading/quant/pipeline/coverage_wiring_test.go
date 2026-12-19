package pipeline

// The deployed policy declares six circuit breakers. This build can feed two of them: the pipeline
// derives VOL_SPIKE from the posted series and runs marketdata.Check for PRICE_ANOMALY. The other
// four have no source at all.
// Before this slice, nothing said so: a caller read an empty CircuitTrips list and a
// `circuit:false` verdict, and had no way to tell "the loss-streak breaker watched and saw
// nothing" from "there is no loss-streak breaker, because nothing in this build knows that a
// trade ever closed". That is the same zero-versus-unknown confusion the fund's money windows
// had, one layer up.
//
// These tests pin the report at the boundary rather than in a handler, so every caller —
// including a future venue adapter — inherits it, and pin the rule that keeps it from becoming
// a second authority: coverage is computed from the SAME CircuitInputs the trip evaluation
// read, so a caller that feeds real fill data changes the report and nothing else can.

import (
	"testing"

	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/quant/signals"
)

// deployedCircuit mirrors serverPolicy() in internal/trading. circuit_coverage_pin_test.go in
// that package asserts the two tables stay identical; the duplication exists because the
// quant packages must not import the handler.
func deployedCircuit() risk.CircuitConfig {
	return risk.CircuitConfig{MaxConsecutiveLosses: 5, MaxLossRateBps: 6000, MaxSlippageBps: 50, MaxVolSpikeBps: 20_000}
}

func circuitInputs(prices []float64, equity int64) Inputs {
	in := baseInputs(prices, equity)
	in.CircuitConfig = deployedCircuit()
	return in
}

func TestEvaluateReportsWhichBreakersItCannotMeasure(t *testing.T) {
	in := circuitInputs(rangingSeries(80), 100_000_000)
	in.Catalog = []signals.Strategy{alwaysRanging{}}
	res := Evaluate(in)
	got := risk.Codes(res.Unmeasured)
	want := []string{"DATA_STALE", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE"}
	if len(got) != len(want) {
		t.Fatalf("unmeasured = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("unmeasured = %v, want %v", got, want)
		}
	}
	// The gap is reported on a FULL approval, not just on refusals: "the order is safe" and
	// "three of your five breakers were asleep" have to arrive together.
	if !res.Approved || res.Final == nil {
		t.Fatalf("premise broken: this series should approve end to end, got %+v", res)
	}
	// Reporting is not vetoing: a gap must never show up as a refusal, or the honest report
	// becomes a new blocker nobody asked for.
	if len(res.CircuitTrips) != 0 {
		t.Errorf("clean series tripped breakers: %v", risk.Codes(res.CircuitTrips))
	}
	for _, u := range res.Unmeasured {
		for _, tr := range res.CircuitTrips {
			if u.Code == tr.Code {
				t.Errorf("%s reported both tripped and unmeasured", u.Code)
			}
		}
	}
}

// The refusal paths return early, and a coverage report that only survives the happy path is
// the same trap CircuitTrips and Blocked fell into: an operator reading "regime not tradeable"
// learns nothing about which guards were awake.
func TestCoverageSurvivesEveryEarlyReturn(t *testing.T) {
	flat := make([]float64, 60)
	for i := range flat {
		flat[i] = 100
	}
	res := Evaluate(circuitInputs(flat, 100_000_000))
	if res.Approved {
		t.Fatalf("flat series approved; the premise of this test is the early return")
	}
	if got := risk.Codes(res.Unmeasured); len(got) == 0 {
		t.Errorf("no-trade verdict carried no coverage report — an operator cannot tell what was watching")
	}
	// And the report is the SAME four codes here as on the approving path, which is the only thing
	// that proves the vol-spike claim rather than the vol-spike value. A flat series derives
	// VolSpikeRatioBps = 0, so on this path nothing but the mask says the axis was looked at — and
	// a build that stopped claiming it would list VOL_SPIKE as a gap while still refusing the trade
	// for the right reason. Asserting the exact set is what makes census mutant M2 die here.
	if got, want := risk.Codes(res.Unmeasured), []string{"DATA_STALE", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE"}; len(got) != len(want) {
		t.Errorf("early-return coverage = %v, want %v", got, want)
	} else {
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("early-return coverage = %v, want %v", got, want)
			}
		}
	}
	// And the reason stays free of the unmeasured list: these are not refusals.
	if n := countSubstring(res.Reason, "ABNORMAL_SLIPPAGE"); n != 0 {
		t.Errorf("no-trade reason leaked an unmeasured axis as if it were a blocker: %q", res.Reason)
	}
}

// A caller that has fills (a venue adapter, one day) must clear those axes from the report
// without touching the report's code, which is what makes the empty case above an executable
// claim about THIS build rather than a hardcoded list.
func TestFillDataDrivesItsOwnAxesOffTheReport(t *testing.T) {
	in := circuitInputs(rangingSeries(80), 100_000_000)
	in.Circuit = risk.CircuitInputs{
		ConsecutiveLosses: 1, RecentLossRateBps: 100, ObservedSlippageBps: 1,
		Observed: risk.CircuitLossStreak | risk.CircuitLossRate | risk.CircuitSlippage | risk.CircuitFeedAge,
	}
	got := risk.Codes(Evaluate(in).Unmeasured)
	if len(got) != 0 {
		t.Errorf("an observed caller still reported gaps: %v", got)
	}
}

// The one-authority pin: Evaluate's own coverage equals what the risk package says a
// series-only build can observe. If the pipeline ever derives a new axis without declaring it,
// or a caller starts feeding fills without going through risk, this fails.
func TestPipelineCoverageMatchesTheSeriesOnlyClaim(t *testing.T) {
	want := risk.Codes(risk.CircuitUnmeasured(risk.CircuitInputs{Observed: risk.SeriesOnly}, deployedCircuit()))
	got := risk.Codes(Evaluate(circuitInputs(rangingSeries(80), 100_000_000)).Unmeasured)
	if len(got) != len(want) {
		t.Fatalf("pipeline coverage %v diverged from risk.SeriesOnly %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("pipeline coverage %v diverged from risk.SeriesOnly %v", got, want)
		}
	}
}

func countSubstring(s, sub string) int {
	n := 0
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			n++
		}
	}
	return n
}
