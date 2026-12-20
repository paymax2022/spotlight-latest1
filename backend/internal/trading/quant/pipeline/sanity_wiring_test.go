package pipeline

// Proves the circuit-breaker wiring that risk/gate.go documents ("Data/price
// anomalies ALWAYS trip — never trade on suspect data") actually reaches the
// deployed path. Before this wiring, Evaluate's caller in promotion_handler.go
// passed CircuitConfig but never Circuit, so PriceAnomaly was structurally
// unreachable and an impossible price series still produced Approved=true.

import (
	"math"
	"testing"

	"spotlight/backend/internal/trading/marketdata"
	"spotlight/backend/internal/trading/quant/regime"
	"spotlight/backend/internal/trading/quant/risk"
)

func series60() []float64 {
	s := make([]float64, 60)
	for i := range s {
		s[i] = 100 + float64(i)
	}
	return s
}

// Control: the guard must not veto legitimate data. If this test ever fails, the
// sanity layer is too tight and is suppressing real signals.
func TestEvaluateStillTradesOnValidData(t *testing.T) {
	res := Evaluate(baseInputs(series60(), 100_000_000))
	if !res.Approved {
		t.Fatalf("valid trending series must remain tradeable, got reason=%q regime=%v", res.Reason, res.Regime.Regime)
	}
	for _, e := range res.Evals {
		if len(e.Risk.CircuitTrips) != 0 {
			t.Fatalf("no breaker may trip on valid data, got %+v", e.Risk.CircuitTrips)
		}
	}
}

func TestEvaluateTripsPriceAnomalyBreakerOnImpossibleSeries(t *testing.T) {
	for _, tc := range []struct {
		name   string
		poison func(s []float64)
	}{
		{"zero price", func(s []float64) { s[len(s)-1] = 0 }},
		{"negative price", func(s []float64) { s[len(s)-1] = -50 }},
		{"NaN price", func(s []float64) { s[len(s)-1] = math.NaN() }},
		{"infinite price", func(s []float64) { s[len(s)-1] = math.Inf(1) }},
		{"bad print", func(s []float64) { s[len(s)-1] = s[len(s)-2] * 100 }},
	} {
		s := series60()
		tc.poison(s)
		res := Evaluate(baseInputs(s, 100_000_000))
		if res.Approved {
			t.Errorf("%s: pipeline approved an impossible series (final=%+v)", tc.name, res.Final)
		}
		var sawBreaker bool
		for _, e := range res.Evals {
			for _, b := range append(append([]risk.Breach{}, e.Risk.CircuitTrips...), e.Risk.Vetoes...) {
				if b.Code == "PRICE_ANOMALY" || b.Code == "DATA_STALE" {
					sawBreaker = true
				}
			}
		}
		if !sawBreaker && len(res.Evals) > 0 {
			t.Errorf("%s: blocked for the wrong reason — no PRICE_ANOMALY/DATA_STALE breach in %+v", tc.name, res.Evals[0].Risk)
		}
	}
}

// A stuck feed is the most common market-data fault, and it is physically valid: every
// bar is positive and no bar jumps, so marketdata.Check passes it. The refusal has to
// come from the next layer — regime.Classify returns Unknown for a zero-variance series
// ("degenerate (flat) series → Unknown", regime/classify.go) and signals.GenerateCandidates
// emits nothing for a non-Tradeable regime. This pins that second line of defence so a
// future "optimisation" of the vol shortcut cannot quietly make a dead feed tradeable.
//
// It also records the honest scope limit of this branch — a limit the code now reports for itself
// instead of leaving to prose: risk.CircuitInputs.DataStale is still set by no production caller
// (only by these tests), so DATA_STALE is listed in Result.Unmeasured and in the admin
// breaker_coverage.unmeasured row of every evaluation, on this path included
// (TestCoverageSurvivesEveryEarlyReturn). The request carries no timestamp at all, so a series that
// is stale but not flat is undetectable here; it needs the point-in-time feed the runbook gates
// go-live on (§6). Letting the client declare the age would let it switch the breaker off — the
// same reason risk limits are server-fixed.
//
// Mutation notes (measured, not assumed): deleting the rvol==0 branch makes the regime
// read "ranging" — a tradeable label for a dead feed — which this test catches. Deleting
// the Tradeable() gate does NOT redden it, because no strategy declares Unknown valid, so
// the Approved assertion alone is doubly protected and only the regime assertion pins the
// classifier.
func TestEvaluateRefusesAStuckFlatLine(t *testing.T) {
	flat := make([]float64, 60)
	for i := range flat {
		flat[i] = 100
	}
	// Premise: the sanity layer alone would not catch this, so the assertion below is
	// really testing the regime gate and not the guard.
	if r := marketdata.Check(flat); r.PriceAnomaly {
		t.Fatalf("a flat line is physically valid but the guard vetoed it: %s", r.Reason)
	}
	res := Evaluate(baseInputs(flat, 100_000_000))
	if res.Regime.Regime != regime.Unknown {
		t.Errorf("flat series regime = %v, want Unknown (an unmeasurable feed must not be labelled a market)", res.Regime.Regime)
	}
	if res.Approved {
		t.Errorf("pipeline approved an order off a stuck feed (final=%+v reason=%q)", res.Final, res.Reason)
	}
}

// The trading window must be a real veto, not an informational flag. This is the
// assertion that makes the handler's WithinWindow wiring worth having: if Evaluate
// approved identical market data with the window closed, the calendar would be decoration.
func TestEvaluateRefusesOutsideTheTradingWindow(t *testing.T) {
	s := series60()
	open := baseInputs(s, 100_000_000)
	open.WithinWindow = true
	closed := baseInputs(s, 100_000_000)
	closed.WithinWindow = false

	if res := Evaluate(open); !res.Approved {
		t.Fatalf("control broken: the same data must be tradeable while the market is open (reason=%q)", res.Reason)
	}
	res := Evaluate(closed)
	if res.Approved {
		t.Errorf("approved while outside the trading window (final=%+v)", res.Final)
	}
	var sawWindow bool
	for _, e := range res.Evals {
		for _, b := range e.Risk.Vetoes {
			if b.Code == "OUTSIDE_TRADING_HOURS" {
				sawWindow = true
			}
		}
	}
	if !sawWindow {
		t.Errorf("refused for the wrong reason — no OUTSIDE_TRADING_HOURS veto in %+v", res.Evals[0].Risk.Vetoes)
	}
}
