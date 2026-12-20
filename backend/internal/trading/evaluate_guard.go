package trading

import (
	"fmt"
	"strings"

	"spotlight/backend/internal/trading/marketdata"
	"spotlight/backend/internal/trading/quant/regime"
)

// The evaluate endpoint is a member-facing surface on a live route, so these bounds
// are policy, not hints. They are named here so the handler and its tests cannot
// drift apart.
var (
	// regimeMinSamples mirrors regime.DefaultConfig().MinSamples: fewer return
	// samples than that and Classify answers Unknown. It is read from the config
	// rather than hardcoded so the two cannot disagree.
	regimeMinSamples = regime.DefaultConfig().MinSamples
	// minEvaluateBars is one more than the sample floor, because returnsFrom() yields
	// len(prices)-1 returns: accepting 30 prices used to guarantee a series the
	// classifier would silently reject.
	minEvaluateBars = regimeMinSamples + 1
)

const (
	// maxEvaluateBars bounds the work one request can cause. Every strategy in the
	// catalog scans the whole array, and the previous floor-only check let a caller
	// post an arbitrarily long series on an authenticated route.
	maxEvaluateBars = 5000
	// maxLiquidityBps is the bps ceiling; regime.Classify compares the score against
	// IlliquidBelowBps, so an out-of-range value disables the illiquidity veto.
	maxLiquidityBps = int64(marketdata.MaxLiquidityBps)
	// evaluateMaxBodyBytes caps the request itself. 5000 prices is roughly 60 KB of
	// JSON, so 1 MB leaves room without admitting unbounded allocations. This is the
	// same http.MaxBytesReader pattern internal/cryptosvc already uses.
	evaluateMaxBodyBytes = 1 << 20
)

// evaluateGuard is the pure input boundary for POST /api/v1/trading/evaluate. It
// returns an empty code when the request is acceptable, otherwise a machine-readable
// code and a message safe to show the caller (it describes their own input).
//
// Keeping it separate from the handler means the policy is unit-testable without a
// database, and there is one place that decides what market data the pipeline may be
// run on.
func evaluateGuard(strategyID, asset string, prices []float64, liquidityBps int64) (code, message string) {
	if strings.TrimSpace(strategyID) == "" || strings.TrimSpace(asset) == "" {
		return "INVALID_BODY", "strategy_id and asset are required"
	}
	if len(prices) < minEvaluateBars {
		return "INSUFFICIENT_HISTORY", fmt.Sprintf("at least %d prices are required, got %d", minEvaluateBars, len(prices))
	}
	if len(prices) > maxEvaluateBars {
		return "SERIES_TOO_LONG", fmt.Sprintf("at most %d prices are accepted, got %d", maxEvaluateBars, len(prices))
	}
	if r := marketdata.Check(prices); r.PriceAnomaly {
		return "INVALID_MARKET_DATA", r.Reason
	}
	if !marketdata.LiquidityOK(liquidityBps) {
		return "LIQUIDITY_OUT_OF_RANGE", fmt.Sprintf("liquidity_score_bps must be between 0 and %d", maxLiquidityBps)
	}
	return "", ""
}

// volWindows splits a return series into the short window regime.Classify measures
// and the long-run baseline it compares that window against.
//
// The handler used to pass RealizedVolBps(rets) as the baseline while also feeding it
// the same rets, which pinned VolRatioBps to exactly 1.0: Crisis (>=3.0x) and HighVol
// (>=1.5x) were unreachable and the "crash trips the breaker" behaviour the runbook
// relies on could never fire. A baseline must be measured over a longer history than
// the window under test, and when the series is too short to split honestly we return
// a zero baseline instead — Classify then reports Normal rather than dressing up
// "we have no comparison" as a measured verdict.
func volWindows(rets []float64) (recent []float64, baselineBps regime.Bps) {
	if len(rets) < 2*regimeMinSamples {
		return rets, 0
	}
	return rets[len(rets)-regimeMinSamples:], regime.RealizedVolBps(rets)
}
