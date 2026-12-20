// Package marketdata is the trust boundary for price series entering the decision
// pipeline.
//
// The quant core was written assuming it receives "validated point-in-time inputs"
// (see regime.Classify's doc), but nothing in the repo produced that validation:
// the only production caller, POST /api/v1/trading/evaluate, took its price array
// straight from the request body and passed it on unexamined. A series containing
// a zero or negative price — a print that cannot exist in any market — was
// classified as a calm trend and returned approved:true. That is a fail-open on the
// exact input a venue adapter would later trade against, so the check lives here,
// in front of the pipeline, rather than inside the handler.
//
// The rule is deliberately narrow: reject only data that is physically impossible,
// never data that is merely violent. Volatility is the pipeline's job; a 2x bar is a
// market, a 100x bar is a bad feed, and a negative price is a lie.
package marketdata

import (
	"fmt"
	"math"
)

// MaxBarJump is the largest ratio between two consecutive closes that is still
// treated as market data. Beyond it the series is a bad print, not a crash: a
// genuine -90% candle still leaves the second price positive and within 10x.
const MaxBarJump = 10.0

// MaxLiquidityBps is the ceiling for a liquidity score, which is bps-scaled
// (0..10000) everywhere it is consumed. regime.Classify compares it against
// RegimeConfig.IlliquidBelowBps, so an out-of-range value silently disables the
// illiquidity veto.
const MaxLiquidityBps = 10_000

// Report is the outcome of checking one price series.
type Report struct {
	// Bars is the number of prices examined.
	Bars int
	// PriceAnomaly is true when the series cannot be market data.
	PriceAnomaly bool
	// Reason names the first offending bar, for the API error body. It is safe to
	// show: it describes the caller's input, not the system.
	Reason string
}

// Check classifies a price series (oldest to newest) as usable or anomalous.
// It never mutates its argument.
func Check(prices []float64) Report {
	r := Report{Bars: len(prices)}
	var prev float64
	for i, p := range prices {
		if math.IsNaN(p) || math.IsInf(p, 0) {
			return r.fail(fmt.Sprintf("bar %d is not a finite number", i))
		}
		if p <= 0 {
			return r.fail(fmt.Sprintf("bar %d has price %g; a price must be positive", i, p))
		}
		// Compare each bar against the previous one in both directions so a
		// collapse reads as anomalous exactly like a spike.
		if i > 0 && (p > prev*MaxBarJump || p < prev/MaxBarJump) {
			return r.fail(fmt.Sprintf("bar %d jumps from %g to %g (%.1fx in one bar)", i, prev, p, p/prev))
		}
		prev = p
	}
	return r
}

func (r Report) fail(reason string) Report {
	r.PriceAnomaly = true
	r.Reason = reason
	return r
}

// LiquidityOK reports whether v is a usable bps-scaled liquidity score.
func LiquidityOK(v int64) bool {
	return v >= 0 && v <= MaxLiquidityBps
}
