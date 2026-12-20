package trading

// Two server-side configs that must move together, and the differential that proves it.
//
// regime.DefaultConfig() decides which label a market gets; serverPolicy() decides where the
// VOL_SPIKE breaker trips. The classifier checks Crisis FIRST and Crisis is not tradeable, so a
// series at or above CrisisVolRatioBps is refused by the regime gate and never reaches a
// candidate. A breaker threshold at or above that ratio is therefore dead text — which is how it
// shipped: MaxVolSpikeBps = 30_000 against CrisisVolRatioBps = 30_000. Feeding the ratio into
// that threshold (the other half of this slice) would have bought a green unit test and exactly
// zero protection, so the threshold moves too, and this file is the reason it cannot move back.
//
// Measured on the deployed policy before the threshold moved, all with a candidate generated and
// screened:
//
//	ratio 10278 (calm)            trending   approved,  25,000,000 kobo
//	ratio 21789 (2.18x spike)     trending   APPROVED,  25,000,000 kobo   <-- the hole
//	ratio 22598 (2.26x, choppy)   high_vol   refused, "no candidates generated", no trip named
//
// The second row is why the axis matters: the trend label outranks the elevated-vol band, so the
// regime gate waved a 2.2x tape through at full size. The third row is why the answer has to be
// reported at scope level: the refusal was correct only by accident of which regimes the catalog
// happens to declare, and nothing on the wire said volatility had anything to do with it.
//
// Those rows are reproducible rather than remembered: put MaxVolSpikeBps back to 30_000 in
// serverPolicy and this file's two tests fail printing exactly these numbers — "approved an order
// into a 2.18x volatility spike: size=25000000 kobo, regime=trending", and reason = "no candidates
// generated in regime high_vol" with no breaker named.

import (
	"math"
	"strings"
	"testing"

	"spotlight/backend/internal/trading/quant/pipeline"
	"spotlight/backend/internal/trading/quant/regime"
	"spotlight/backend/internal/trading/quant/risk"
)

func TestVolSpikeBreakerSitsInsideTheTradeableBand(t *testing.T) {
	_, _, circuit, _, _ := serverPolicy()
	rc := regime.DefaultConfig()
	if circuit.MaxVolSpikeBps >= risk.Bps(rc.CrisisVolRatioBps) {
		t.Errorf("MaxVolSpikeBps = %d >= CrisisVolRatioBps = %d: regime.Classify labels that market Crisis, "+
			"Crisis is not tradeable, so the breaker is unreachable and the axis is decoration",
			circuit.MaxVolSpikeBps, rc.CrisisVolRatioBps)
	}
	if circuit.MaxVolSpikeBps <= risk.Bps(rc.HighVolRatioBps) {
		t.Errorf("MaxVolSpikeBps = %d <= HighVolRatioBps = %d: every spike that trips the breaker is already "+
			"labelled high_vol, so the breaker adds nothing the regime gate is not acting on",
			circuit.MaxVolSpikeBps, rc.HighVolRatioBps)
	}
}

// evalSeries reproduces the shape the /evaluate e2e fixture uses (0.5%/bar drift plus a sine
// jitter) and then expands the jitter — and optionally the drift — over the last `tail` bars.
// The history must be longer than the window under test or VolRatioBps is pinned to 1.0; see
// volWindows in evaluate_guard.go.
func evalSeries(n, tail int, jit0, jit1, drift0, drift1 float64) []float64 {
	p := []float64{100}
	for i := 1; i < n; i++ {
		d, j := drift0, jit0
		if i >= n-tail {
			d, j = drift1, jit1
		}
		p = append(p, p[i-1]*(1+d+j*math.Sin(float64(i)*1.7)))
	}
	return p
}

var (
	calmSeries  = evalSeries(200, 20, 0.015, 0.015, 0.005, 0.005)
	spikeSeries = evalSeries(200, 20, 0.015, 0.07, 0.005, 0.02)
	chopSeries  = evalSeries(200, 26, 0.015, 0.05, 0.005, 0.005)
)

// evaluateWith is the deployed call site, line for line, from promotion_handler.go: the same
// volWindows split, the same server policy, the same paper equity, the same window answer. A test
// that assembled its own Inputs would keep passing after the handler forgot to feed anything.
func evaluateWith(prices []float64) pipeline.Result {
	limits, ldr, circuit, comm, targetVol := serverPolicy()
	rets := returnsFrom(prices)
	recentRets, baselineVol := volWindows(rets)
	return pipeline.Evaluate(pipeline.Inputs{
		Asset: "BTC", Prices: prices, Returns: recentRets,
		BaselineVolBps: baselineVol, LiquidityScoreBps: regime.Bps(8000),
		RegimeConfig: regime.DefaultConfig(),
		State:        risk.PortfolioState{EquityKobo: paperEquityKobo, PeakEquityKobo: paperEquityKobo},
		Limits:       limits, Ladder: ldr, CircuitConfig: circuit,
		WithinWindow: true, TargetVolBps: targetVol, Committee: comm,
	})
}

func trippedCodes(res pipeline.Result, want string) bool {
	for _, c := range risk.Codes(res.CircuitTrips) {
		if c == want {
			return true
		}
	}
	return false
}

func orderKobo(o *pipeline.Order) int64 {
	if o == nil {
		return 0
	}
	return o.NotionalKobo
}

// The differential, under the SHIPPED policy. The calm tape must be approved first: without that
// control, a fixture that never trades would "pass" with the entire breaker deleted.
func TestDeployedPolicyRefusesASpikeTheCalmTapePasses(t *testing.T) {
	calm := evaluateWith(calmSeries)
	if !calm.Approved {
		t.Fatalf("control broken: the calm series must be tradeable under the deployed policy, got regime=%v reason=%q",
			calm.Regime.Regime, calm.Reason)
	}
	if len(calm.CircuitTrips) != 0 {
		t.Fatalf("control broken: a calm tape tripped %+v", calm.CircuitTrips)
	}

	spike := evaluateWith(spikeSeries)
	if spike.Approved {
		t.Errorf("approved an order into a %.2fx volatility spike: size=%d kobo, regime=%v — the VOL_SPIKE axis is decoration",
			ratio(spike), orderKobo(spike.Final), spike.Regime.Regime)
	}
	if !trippedCodes(spike, "VOL_SPIKE") {
		t.Errorf("no VOL_SPIKE trip on a %.2fx spike, got trips=%+v reason=%q", ratio(spike), spike.CircuitTrips, spike.Reason)
	}
	// The breaker must be the story the response tells, not an internal detail.
	if !strings.Contains(spike.Reason, "VOL_SPIKE") {
		t.Errorf("reason = %q: a refusal caused by a breaker has to name it", spike.Reason)
	}
	// And the calm tape's own ratio must be comfortably under the threshold, or the fixture is
	// only "calm" by name and the differential above proves nothing.
	if risk.Bps(calm.Regime.VolRatioBps) >= deployedVolSpikeThreshold()/2 {
		t.Errorf("calm fixture ratio = %d bps is within 2x of the breaker at %d bps", calm.Regime.VolRatioBps, deployedVolSpikeThreshold())
	}
	if risk.Bps(spike.Regime.VolRatioBps) < deployedVolSpikeThreshold() {
		t.Errorf("spike fixture ratio = %d bps does not reach the breaker at %d bps", spike.Regime.VolRatioBps, deployedVolSpikeThreshold())
	}
	if risk.Bps(spike.Regime.VolRatioBps) >= risk.Bps(regime.DefaultConfig().CrisisVolRatioBps) {
		t.Errorf("spike fixture ratio = %d bps is already Crisis, so the regime gate would refuse it and the "+
			"breaker would never be exercised", spike.Regime.VolRatioBps)
	}
}

// The scope-level claim, measured on the case the catalog happens not to cover: the tape is
// labelled high_vol, no strategy declares high_vol, so nothing is screened and the per-candidate
// trips are empty. Before Result.CircuitTrips an operator saw only "no candidates generated".
func TestDeployedPolicyNamesTheBreakerWithNothingScreened(t *testing.T) {
	res := evaluateWith(chopSeries)
	if res.Approved {
		t.Fatalf("fixture premise broken: this tape was expected to refuse, got %+v", res.Final)
	}
	if len(res.Evals) != 0 {
		t.Fatalf("fixture premise broken: expected no screened candidates, got %d (regime %v)", len(res.Evals), res.Regime.Regime)
	}
	if !trippedCodes(res, "VOL_SPIKE") {
		t.Errorf("scope trips = %+v: a breaker that fired while nothing was screened must still be reported", res.CircuitTrips)
	}
	if !strings.Contains(res.Reason, "VOL_SPIKE") {
		t.Errorf("reason = %q: the refusal must name the cause the catalog did not", res.Reason)
	}
}

func ratio(res pipeline.Result) float64 { return float64(res.Regime.VolRatioBps) / 10_000 }

func deployedVolSpikeThreshold() risk.Bps {
	_, _, c, _, _ := serverPolicy()
	return c.MaxVolSpikeBps
}
