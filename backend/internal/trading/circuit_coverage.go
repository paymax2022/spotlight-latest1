package trading

// One authority, three surfaces — the circuit version.
//
// quant/risk owns the axis table (which breakers exist, which conditions feed them, which of
// those a caller actually observed). This file is the thin projection the two deployed surfaces
// render from it: the member decision wire takes codes from the pipeline's own Result.Unmeasured,
// and the admin health row takes them from the policy as a live evaluation would see it. Neither
// hand-writes a list.
//
// As of the exec/paper slice the admin projection no longer hand-writes its INPUTS either. It used
// to pass risk.SeriesOnly — a constant — which made the deployed answer right by luck rather than by
// construction: the four gaps really are open, but the code said so because a sentence had been
// copied into a mask, not because anything consulted the venue. It asks the wired adapter now, and
// the reject-all NoopAdapter answers nothing, so the published row is unchanged and the claim is no
// longer a coincidence.

import (
	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/venue"
)

// The two questions the census asks an adapter, declared here rather than in venue so the contract
// belongs to its consumer. Each is answered with a type assertion, so an adapter written before
// either existed still renders — as an admission rather than as a crash.
type inputReporter interface{ CircuitInputs() risk.CircuitInputs }
type settleReporter interface{ Settles() bool }

// wiredCensus is what the row says about its own source: which adapter was consulted, whether it can
// answer the inputs question at all, and whether its fills move real money. All three are published
// because the honest reading of a short `unmeasured` list depends on them — a census that closed six
// gaps by believing an unqualified adapter would be the most dangerous row on the page.
type wiredCensus struct {
	Name    string
	Settles bool
	Reports bool
}

// creditedInputs is the ONE place that decides what the census may believe about the wired adapter,
// and it returns both halves of the answer, so the gap list and the row explaining it can never
// disagree about why an axis stayed open.
//
// risk.SeriesOnly is the floor, never the ceiling: regime.Classify computes the volatility ratio and
// pipeline.Evaluate always runs the sanity guard, so no adapter can make those axes unwatched by
// omission. Above that floor, an adapter's own report is credited only when it also attests that its
// fills settle money. That gate is the point of the derivation — a §12 PAPER venue does genuinely
// measure simulated slippage, and crediting it would show an operator a live guard standing over
// fills that cannot lose a naira. Silence reads as "not settling" for the same reason a missing scope
// check reads as "withdrawals possible" in venue.Transmit: the default must be the reading that keeps
// a gap open, because a false alarm costs an operator a look while a false all-clear costs the fund
// its only halt.
func creditedInputs(a venue.Adapter) (risk.CircuitInputs, wiredCensus) {
	series := risk.CircuitInputs{Observed: risk.SeriesOnly}
	if a == nil {
		return series, wiredCensus{Name: "none"}
	}
	ir, reports := a.(inputReporter)
	sr, attests := a.(settleReporter)
	w := wiredCensus{Name: a.Name(), Reports: reports, Settles: attests && sr.Settles()}
	if !w.Reports || !w.Settles {
		return series, w
	}
	claimed := ir.CircuitInputs()
	claimed.Observed |= risk.SeriesOnly
	return claimed, w
}

// breakerUnmeasured reports the circuit axes the deployed policy declares but a live evaluation
// cannot observe, given the adapter actually wired. With the NoopAdapter that Register installs — the
// only adapter any deployed path holds — the answer is exactly the four that were already open: no
// fills, so no loss streak, no loss rate and no realised slippage; no point-in-time feed, so no age
// to check. The two axes this build does watch are absent from the result by construction.
func breakerUnmeasured(cfg risk.CircuitConfig, a venue.Adapter) []risk.Breach {
	in, _ := creditedInputs(a)
	return risk.CircuitUnmeasured(in, cfg)
}

// breakerCoverageRow renders the census for the admin surface. Three lists rather than one boolean
// because the action differs per case: "configured" is the policy an operator signed off, "measured"
// is what is protecting the fund today, and "unmeasured" carries the missing input in prose so the gap
// names its own dependency (a venue adapter / a timestamped quote) instead of reading as a tuning
// problem. "wired" names the object all of it was derived from.
func breakerCoverageRow(cfg risk.CircuitConfig, a venue.Adapter) gin.H {
	in, w := creditedInputs(a)
	un := risk.CircuitUnmeasured(in, cfg)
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
		// Without this, "two of six are live" is a claim with no referent: a reader cannot tell a build
		// with nothing wired from one whose venue declined to answer, or from one whose venue settles no
		// money, and those three need opposite fixes.
		"wired": gin.H{"venue": w.Name, "settles": w.Settles, "reports_inputs": w.Reports},
	}
}
