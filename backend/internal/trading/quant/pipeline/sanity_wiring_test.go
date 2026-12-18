package pipeline

// Proves the circuit-breaker wiring that risk/gate.go documents ("Data/price
// anomalies ALWAYS trip — never trade on suspect data") actually reaches the
// deployed path. Before this wiring, Evaluate's caller in promotion_handler.go
// passed CircuitConfig but never Circuit, so PriceAnomaly was structurally
// unreachable and an impossible price series still produced Approved=true.

import (
	"math"
	"testing"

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
		name  string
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
