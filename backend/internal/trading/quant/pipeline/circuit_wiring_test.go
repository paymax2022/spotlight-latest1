package pipeline

// The volatility-spike breaker was the last circuit axis with a computable source that
// production never fed: risk.CircuitInputs.VolSpikeRatioBps stayed zero because its only
// caller (promotion_handler.go) passed the CONFIG and not the INPUTS, so a market running at
// 2x its own baseline was classified Trending, screened, and approved at full size.
//
// These tests pin the wiring at the boundary (Evaluate derives the ratio from the
// classification it already performs) rather than in one handler, so a future venue adapter
// inherits it — and pin the one rule that keeps the axis honest: a caller that measured its
// own spike is never overwritten.

import (
	"strings"
	"testing"

	"spotlight/backend/internal/trading/quant/regime"
	"spotlight/backend/internal/trading/quant/risk"
)

// spikePrices mirrors the handler's honest shape: a long calm history, then a violent recent
// window. Without a longer history than the window under test, VolRatioBps is pinned to 1.0
// and no spike is measurable at all — see volWindows in evaluate_guard.go.
func spikePrices(quiet, spike int, amp, drift float64) []float64 {
	p := []float64{100}
	for i := 1; i < quiet+spike; i++ {
		a := 0.0004
		if i >= quiet {
			a = amp
		}
		step := a
		if i%2 == 1 {
			step = -a
		}
		p = append(p, p[i-1]*(1+step+drift))
	}
	return p
}

// spikeInputs feeds Evaluate the SAME window split the deployed handler makes, so the
// derivation is measured on production-shaped inputs rather than on a self-comparison.
func spikeInputs(prices []float64, circuit risk.CircuitConfig) Inputs {
	all := returnsOf(prices)
	n := regime.DefaultConfig().MinSamples
	recent, baseline := all, regime.Bps(0)
	if len(all) >= 2*n {
		recent, baseline = all[len(all)-n:], regime.RealizedVolBps(all)
	}
	in := baseInputs(prices, 100_000_000)
	in.Returns = recent
	in.BaselineVolBps = baseline
	in.CircuitConfig = circuit
	return in
}

// spikeCircuit is the breaker set at 2.0x — inside the tradeable band, which is the whole
// point: at the regime's own crisis ratio (3.0x) the breaker can never be reached, because
// Crisis is refused by the tradeable gate before any candidate is screened.
var spikeCircuit = risk.CircuitConfig{MaxVolSpikeBps: 20_000}

func measuredRatio(t *testing.T, in Inputs) regime.Bps {
	t.Helper()
	if in.BaselineVolBps <= 0 {
		t.Fatalf("no baseline: the spike would be unmeasurable, not absent")
	}
	return regime.Bps(float64(regime.RealizedVolBps(in.Returns)) / float64(in.BaselineVolBps) * 10_000)
}

// Control: the wiring must not invent a spike. A calm series under the same 2.0x breaker must
// stay tradeable, or the breaker is just an off switch.
func TestEvaluateCalmSeriesDoesNotTripTheVolSpikeBreaker(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0004, 0), spikeCircuit)
	if r := measuredRatio(t, in); r > 12_000 {
		t.Fatalf("fixture is not calm: ratio = %d bps", r)
	}
	res := Evaluate(in)
	if hasTrip(res, "VOL_SPIKE") {
		t.Fatalf("calm series (ratio %d bps) tripped VOL_SPIKE: %+v", measuredRatio(t, in), res.Evals)
	}
}

// The money claim: a trending series running at >2x its baseline must NOT come back approved.
func TestEvaluateTripsTheVolSpikeBreakerFromItsOwnClassification(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0016, 0.004), spikeCircuit)
	ratio := measuredRatio(t, in)
	if ratio < 20_000 {
		t.Fatalf("fixture does not spike: ratio = %d bps, want >= 20000", ratio)
	}
	// Premise of the whole test: the caller supplied no circuit inputs at all, exactly as
	// promotion_handler.go does today.
	if in.Circuit != (risk.CircuitInputs{}) {
		t.Fatalf("fixture must leave Circuit zero to prove the derivation, got %+v", in.Circuit)
	}
	res := Evaluate(in)
	if res.Approved {
		t.Errorf("approved at %.2fx baseline vol: final=%+v — the VOL_SPIKE breaker is decoration", float64(ratio)/10_000, res.Final)
	}
	if !hasTrip(res, "VOL_SPIKE") {
		t.Errorf("no VOL_SPIKE trip for a %.2fx spike, got evals=%+v", float64(ratio)/10_000, res.Evals)
	}
}

// A caller that measured the spike itself (a venue adapter with true per-venue fills) is
// authoritative. Deriving unconditionally would overwrite a better number with the
// classifier's, which is the silent version of the same decoration problem.
func TestEvaluateHonoursACallerMeasuredSpikeRatio(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0016, 0.004), spikeCircuit)
	if measuredRatio(t, in) < 20_000 {
		t.Fatal("fixture must actually spike for this test to mean anything")
	}
	// The venue says: quiet, by our own measurement.
	in.Circuit.VolSpikeRatioBps = 9_000
	res := Evaluate(in)
	if hasTrip(res, "VOL_SPIKE") {
		t.Errorf("the derivation overwrote the caller's 9000 bps with the classifier's: %+v", res.Evals)
	}
}

// With no longer history to compare against, there is no spike — and inventing one would
// refuse every short-series evaluation. classify.go reports ratio 1.0 for "no baseline"; the
// breaker must agree that an unmeasurable condition is not a trip.
func TestEvaluateWithoutABaselineDoesNotInflateTheSpike(t *testing.T) {
	in := baseInputs(series60(), 100_000_000)
	in.Returns = returnsOf(series60())
	in.BaselineVolBps = 0
	in.CircuitConfig = spikeCircuit
	res := Evaluate(in)
	if hasTrip(res, "VOL_SPIKE") {
		t.Errorf("a series with no baseline reported a spike: %+v", res.Evals)
	}
}

// A circuit breaker is a SCOPE condition, not a per-candidate one, and the two differ exactly
// where it matters: a violent choppy market is labelled high_vol, no strategy in the catalog
// declares high_vol, so zero candidates are screened and the per-candidate trips are empty.
// Before this field, that market reported "no candidates generated" with nothing saying WHY,
// and the caller could not tell a breaker apart from a quiet tape. The scope answer must exist
// whether or not anything was screened.
func TestEvaluateReportsScopeTripsWithNothingScreened(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0016, 0), spikeCircuit)
	res := Evaluate(in)
	if len(res.Evals) != 0 {
		t.Fatalf("fixture must generate no candidates for this test to mean anything, got %d evals (regime %v)", len(res.Evals), res.Regime.Regime)
	}
	if !hasTrip(res, "VOL_SPIKE") {
		t.Errorf("unscreened regime hid the breaker: scope trips=%+v reason=%q", res.CircuitTrips, res.Reason)
	}
}

// The same for a bad print: the refusal must be attributable even when the poisoned series
// never reaches a candidate.
func TestEvaluateReportsThePriceAnomalyAtScopeLevel(t *testing.T) {
	s := series60()
	s[len(s)-1] = 0
	res := Evaluate(baseInputs(s, 100_000_000))
	if !hasTrip(res, "PRICE_ANOMALY") {
		t.Errorf("no scope-level PRICE_ANOMALY, got trips=%+v reason=%q", res.CircuitTrips, res.Reason)
	}
}

// When a breaker is why there is no trade, the reason must say so. "all candidates vetoed or
// sub-threshold" tells an operator to look at the signal; the answer is look at the tape.
func TestEvaluateReasonNamesTheBreaker(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0016, 0.004), spikeCircuit)
	res := Evaluate(in)
	if res.Approved {
		t.Fatal("fixture must refuse the order")
	}
	if !strings.Contains(res.Reason, "VOL_SPIKE") {
		t.Errorf("reason = %q: the refusal must name the tripped breaker", res.Reason)
	}
}

func hasTrip(res Result, code string) bool {
	for _, b := range res.CircuitTrips {
		if b.Code == code {
			return true
		}
	}
	for _, e := range res.Evals {
		for _, b := range e.Risk.CircuitTrips {
			if b.Code == code {
				return true
			}
		}
	}
	return false
}
