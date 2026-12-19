package trading

// One authority, three surfaces — the circuit version.
//
// quant/risk owns the axis table (which breakers exist, which conditions feed them, which of
// those a caller actually observed). This file is the thin projection the two deployed surfaces
// render from it: the member decision wire takes codes from the pipeline's own Result.Unmeasured,
// and the admin health row takes them from the policy as a live evaluation would see it. Neither
// hand-writes a list, so the day a venue adapter learns about a fill the console changes by
// itself — and circuit_coverage_pin_test.go fails if the two answers ever disagree.

import (
	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/trading/quant/risk"
)

// breakerUnmeasured reports the circuit axes the deployed policy declares but a live evaluation
// of a price series cannot observe. risk.SeriesOnly is the whole argument: with no venue fills
// there is no loss streak, no loss rate and no realised slippage, and with no point-in-time feed
// there is no age to check. The two axes that ARE watched — the volatility ratio, which
// regime.Classify already computes, and the sanity guard, which pipeline.Evaluate always runs —
// are absent from the result by construction.
func breakerUnmeasured(cfg risk.CircuitConfig) []risk.Breach {
	return risk.CircuitUnmeasured(risk.CircuitInputs{Observed: risk.SeriesOnly}, cfg)
}

// breakerCoverageRow renders the census for the admin surface. Three lists rather than one
// boolean because the action differs per case: "configured" is the policy an operator signed off,
// "measured" is what is protecting the fund today, and "unmeasured" carries the missing input in
// prose so the gap names its own dependency (a venue adapter / a timestamped quote) instead of
// reading as a tuning problem.
func breakerCoverageRow(cfg risk.CircuitConfig) gin.H {
	un := breakerUnmeasured(cfg)
	declared := risk.CircuitDeclared(cfg)
	gaps := make(map[string]bool, len(un))
	rows := make([]gin.H, 0, len(un))
	for _, b := range un {
		gaps[b.Code] = true
		rows = append(rows, gin.H{"code": b.Code, "why": b.Detail})
	}
	live := make([]string, 0, len(declared))
	for _, c := range declared {
		if !gaps[c] {
			live = append(live, c)
		}
	}
	return gin.H{
		"configured": declared,
		"measured":   live,
		"unmeasured": rows,
	}
}
