package trading

// Boundary tests for POST /api/v1/trading/evaluate. The route is mounted in
// production today (both trading feature flags are on), and before this guard it
// checked only that strategy_id/asset were non-empty and that the caller sent at
// least 30 prices — so the body decided both how much work the server did and
// whether the "risk-screened" answer meant anything.
//
// These exercise the pure guard rather than the HTTP handler because Handler holds
// concrete *kyc.Service / *promotion.Service values that need a live pool; the guard
// is the part that carries the policy.

import (
	"math"
	"strings"
	"testing"

	"spotlight/backend/internal/trading/quant/regime"
)

func validPrices(n int) []float64 {
	s := make([]float64, n)
	for i := range s {
		s[i] = 100 + float64(i)
	}
	return s
}

func TestEvaluateGuardAcceptsASaneRequest(t *testing.T) {
	code, _ := evaluateGuard("strat_1", "BTC", validPrices(60), 8000)
	if code != "" {
		t.Fatalf("valid request refused: code=%q", code)
	}
}

func TestEvaluateGuardRejectsMissingIdentity(t *testing.T) {
	for _, tc := range []struct{ name, strat, asset string }{
		{"no strategy", "", "BTC"},
		{"blank strategy", "   ", "BTC"},
		{"no asset", "strat_1", ""},
	} {
		code, msg := evaluateGuard(tc.strat, tc.asset, validPrices(60), 8000)
		if code != "INVALID_BODY" {
			t.Errorf("%s: code=%q want INVALID_BODY", tc.name, code)
		}
		if msg == "" {
			t.Errorf("%s: empty error message", tc.name)
		}
	}
}

func TestEvaluateGuardBoundsTheSeriesLength(t *testing.T) {
	if code, _ := evaluateGuard("s", "BTC", validPrices(minEvaluateBars-1), 8000); code != "INSUFFICIENT_HISTORY" {
		t.Errorf("short series: code=%q want INSUFFICIENT_HISTORY", code)
	}
	if code, _ := evaluateGuard("s", "BTC", validPrices(minEvaluateBars), 8000); code != "" {
		t.Errorf("series at the floor: code=%q want accepted", code)
	}
	// One bar more than the cap must be refused: this is the DoS bound, since every
	// candidate scans the whole array.
	if code, _ := evaluateGuard("s", "BTC", validPrices(maxEvaluateBars+1), 8000); code != "SERIES_TOO_LONG" {
		t.Errorf("oversized series: code=%q want SERIES_TOO_LONG", code)
	}
	if code, _ := evaluateGuard("s", "BTC", validPrices(maxEvaluateBars), 8000); code != "" {
		t.Errorf("series at the cap: code=%q want accepted", code)
	}
}

func TestEvaluateGuardRefusesImpossiblePrices(t *testing.T) {
	for _, tc := range []struct {
		name   string
		poison func([]float64)
	}{
		{"zero", func(s []float64) { s[len(s)-1] = 0 }},
		{"negative", func(s []float64) { s[len(s)-1] = -1 }},
		{"NaN", func(s []float64) { s[len(s)-1] = math.NaN() }},
		{"+Inf", func(s []float64) { s[len(s)-1] = math.Inf(1) }},
		{"bad print", func(s []float64) { s[len(s)-1] = s[len(s)-2] * 50 }},
	} {
		s := validPrices(60)
		tc.poison(s)
		code, msg := evaluateGuard("s", "BTC", s, 8000)
		if code != "INVALID_MARKET_DATA" {
			t.Errorf("%s: code=%q want INVALID_MARKET_DATA", tc.name, code)
		}
		// The reason names the caller's own bar, which is what makes it safe to echo.
		if !strings.Contains(msg, "bar") {
			t.Errorf("%s: message %q does not name the offending bar", tc.name, msg)
		}
	}
}

func TestEvaluateGuardBoundsLiquidityScore(t *testing.T) {
	for _, bad := range []int64{-1, maxLiquidityBps + 1, math.MaxInt64} {
		if code, _ := evaluateGuard("s", "BTC", validPrices(60), bad); code != "LIQUIDITY_OUT_OF_RANGE" {
			t.Errorf("liquidity %d: code=%q want LIQUIDITY_OUT_OF_RANGE", bad, code)
		}
	}
	for _, ok := range []int64{0, 3000, maxLiquidityBps} {
		if code, _ := evaluateGuard("s", "BTC", validPrices(60), ok); code != "" {
			t.Errorf("liquidity %d: code=%q want accepted", ok, code)
		}
	}
}

// The reason a calm-looking answer came back for a crashing market: the handler
// derived BaselineVolBps from the same window it measured, so the vol ratio was
// identically 1.0 and Crisis/HighVol could never fire (regime/classify.go:30-36
// falls back to ratio 1.0 when the baseline is missing). volWindows must give
// Classify a genuine short-window-vs-long-history comparison, and must refuse to
// invent one when the series is too short to support it.
func TestVolWindowsComparesRecentAgainstHistory(t *testing.T) {
	// 90 calm bars, then a violent tail.
	prices := make([]float64, 120)
	for i := range prices {
		prices[i] = 100 + float64(i)*0.05
	}
	for i := 90; i < 120; i++ {
		if i%2 == 0 {
			prices[i] = prices[i-1] * 1.09
		} else {
			prices[i] = prices[i-1] * 0.91
		}
	}
	recent, baseline := volWindows(returnsFrom(prices))
	if len(recent) < regimeMinSamples {
		t.Fatalf("recent window has %d returns, regime.Classify needs >= %d and would answer Unknown", len(recent), regimeMinSamples)
	}
	if baseline <= 0 {
		t.Fatalf("baseline = %d, want a positive long-run vol to compare against", baseline)
	}
	recentVol := regime.RealizedVolBps(recent)
	if recentVol <= baseline {
		t.Fatalf("no volatility escalation measured: recent=%d baseline=%d", recentVol, baseline)
	}
}

func TestVolWindowsRefusesToInventABaseline(t *testing.T) {
	// Too short to split honestly: hand back the whole series and a zero baseline so
	// Classify reports Normal, rather than a fabricated ratio of 1.0 that would read
	// as a measured "calm" verdict.
	recent, baseline := volWindows(returnsFrom(validPrices(40)))
	if baseline != 0 {
		t.Errorf("baseline = %d for a short series, want 0 (no measurable ratio)", baseline)
	}
	if len(recent) != 39 {
		t.Errorf("recent window = %d returns, want the full 39", len(recent))
	}
}
