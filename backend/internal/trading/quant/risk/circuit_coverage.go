package risk

// Circuit coverage — which breakers this build can actually watch.
//
// EvalCircuitBreakers answers "did any observed condition cross its cap?" It cannot answer
// "was this condition observed at all?", and that second question is the one a reader of a
// clean verdict needs. A field left at its zero value is indistinguishable from a measured
// zero: `ConsecutiveLosses: 0` reads as "no losing streak" when the truth is "nothing in this
// build knows about trades, because there is no venue adapter to fill one". The deployed
// policy declares six axes; two can fire on the server's own data (VOL_SPIKE, derived from the
// posted series; PRICE_ANOMALY, from marketdata.Check) and four are waiting on inputs that do
// not exist yet.
//
// Saying so is not decoration. An operator reading "circuit: false" on the fund health row or
// an approved decision is, right now, reading six guards they have two of.
//
// ONE TABLE, THREE READINGS. circuitAxes below is the only place that knows what a breaker is:
// EvalCircuitBreakers projects its trips, CircuitUnmeasured projects its declared-but-unobserved
// rows, and CircuitDeclared projects the whole list. They cannot disagree because they are the
// same walk — which is the same reason LossWindowBreaches was extracted from CheckLimits.

// CircuitField names one observed condition in CircuitInputs, so a caller can distinguish "I
// measured this and it was zero" from "I had no way to measure this".
type CircuitField uint8

const (
	// CircuitFeedAge covers the "stale" half of DataStale: it asserts a point-in-time feed was
	// compared against the server clock. Setting DataStale is its own proof of observation.
	CircuitFeedAge CircuitField = 1 << iota
	// CircuitPriceSanity asserts marketdata.Check ran over the series.
	CircuitPriceSanity
	// CircuitLossStreak covers ConsecutiveLosses — needs fill outcomes, i.e. a venue.
	CircuitLossStreak
	// CircuitLossRate covers RecentLossRateBps — same dependency.
	CircuitLossRate
	// CircuitSlippage covers ObservedSlippageBps — only a real fill knows its own slippage.
	CircuitSlippage
	// CircuitVolSpike covers VolSpikeRatioBps — derivable from a price series alone.
	CircuitVolSpike
)

// SeriesOnly is the coverage of an evaluation whose only input is a price series: it can watch
// the volatility of that series and whether the series is internally possible, and nothing else.
// This build has no venue fills and no point-in-time quote feed, so this is what a live
// /evaluate actually observes — which internal/trading pins against the pipeline's own report, so
// the claim is executable and starts failing the day a caller learns about a fill or a timestamp.
const SeriesOnly = CircuitVolSpike | CircuitPriceSanity

// circuitAxis is one breaker as the policy + the caller's data describe it right now.
type circuitAxis struct {
	code     string
	declared bool   // the policy asks for this breaker
	observed bool   // somebody measured the condition (or supplied a non-zero value)
	trip     Breach // non-empty Code ⇒ the observed condition crossed its cap
	why      string // why an unobserved axis is unobserved, in terms of the missing input
}

func (a circuitAxis) tripped() bool { return a.trip.Code != "" }

// measured is the safety rule of the whole mechanism: a non-zero value ALWAYS counts as observed,
// so adding the mask can only ever reveal a gap — no caller can lose a trip by forgetting a bit.
// Only a genuine zero with no claim behind it reads as unobserved, and that is the honest reading,
// because a caller that measured a real zero sets the bit.
func measured(mask CircuitField, f CircuitField, nonzero bool) bool {
	return mask&f != 0 || nonzero
}

// circuitAxes walks every breaker the config and inputs could speak to, in trip order.
func circuitAxes(in CircuitInputs, cfg CircuitConfig) []circuitAxis {
	return []circuitAxis{
		{
			code: "DATA_STALE", declared: true,
			observed: measured(in.Observed, CircuitFeedAge, in.DataStale),
			trip:     boolBreach(in.DataStale, "DATA_STALE", "market data stale or failed validation"),
			why:      "no point-in-time feed: the series is checked for internal consistency, never for age",
		},
		{
			code: "PRICE_ANOMALY", declared: true,
			observed: measured(in.Observed, CircuitPriceSanity, in.PriceAnomaly),
			trip:     boolBreach(in.PriceAnomaly, "PRICE_ANOMALY", "price sanity check failed (bad print / outlier)"),
			why:      "nobody ran marketdata.Check over the series, so an impossible price would pass unseen",
		},
		{
			code: "CONSECUTIVE_LOSSES", declared: cfg.MaxConsecutiveLosses > 0,
			observed: measured(in.Observed, CircuitLossStreak, in.ConsecutiveLosses != 0),
			trip: thresholdBreach("CONSECUTIVE_LOSSES", int64(in.ConsecutiveLosses), int64(cfg.MaxConsecutiveLosses),
				cfg.MaxConsecutiveLosses > 0, in.ConsecutiveLosses >= cfg.MaxConsecutiveLosses),
			why: "no fill outcomes exist: the strategy has never been reported a losing trade",
		},
		{
			code: "LOSS_RATE", declared: cfg.MaxLossRateBps > 0,
			observed: measured(in.Observed, CircuitLossRate, in.RecentLossRateBps != 0),
			trip: thresholdBreach("LOSS_RATE", int64(in.RecentLossRateBps), int64(cfg.MaxLossRateBps),
				cfg.MaxLossRateBps > 0, in.RecentLossRateBps >= cfg.MaxLossRateBps),
			why: "no fill outcomes exist: the recent loss fraction is not measured, it is absent",
		},
		{
			code: "ABNORMAL_SLIPPAGE", declared: cfg.MaxSlippageBps > 0,
			observed: measured(in.Observed, CircuitSlippage, in.ObservedSlippageBps != 0),
			trip: thresholdBreach("ABNORMAL_SLIPPAGE", int64(in.ObservedSlippageBps), int64(cfg.MaxSlippageBps),
				cfg.MaxSlippageBps > 0, in.ObservedSlippageBps >= cfg.MaxSlippageBps),
			why: "no venue fills to compare against a quote, so realised slippage is unmeasurable",
		},
		{
			code: "VOL_SPIKE", declared: cfg.MaxVolSpikeBps > 0,
			observed: measured(in.Observed, CircuitVolSpike, in.VolSpikeRatioBps != 0),
			trip: thresholdBreach("VOL_SPIKE", int64(in.VolSpikeRatioBps), int64(cfg.MaxVolSpikeBps),
				cfg.MaxVolSpikeBps > 0, in.VolSpikeRatioBps >= cfg.MaxVolSpikeBps),
			why: "the caller supplied no series and the pipeline derived no volatility ratio",
		},
	}
}

func boolBreach(on bool, code, detail string) Breach {
	if !on {
		return Breach{}
	}
	return Breach{Code: code, Detail: detail}
}

func thresholdBreach(code string, got, lim int64, declared, crossed bool) Breach {
	if !declared || !crossed {
		return Breach{}
	}
	return breach(code, got, lim)
}

// EvalCircuitBreakers returns every tripped breaker for the given inputs. A
// non-empty result means new trading in this scope must stop and defensive mode
// engages. Data/price anomalies ALWAYS trip (fail-closed: never trade on suspect
// data, §9).
func EvalCircuitBreakers(in CircuitInputs, cfg CircuitConfig) []Breach {
	var b []Breach
	for _, a := range circuitAxes(in, cfg) {
		if a.tripped() {
			b = append(b, a.trip)
		}
	}
	return b
}

// CircuitUnmeasured returns one row per breaker the policy declares, did not trip, and could not
// observe. It is a report, not a veto: nothing in here blocks anything, and by construction its
// codes never overlap EvalCircuitBreakers — an axis is either tripped, unmeasured, or clean.
//
// Detail explains the missing input rather than a number, because there is no number to show.
func CircuitUnmeasured(in CircuitInputs, cfg CircuitConfig) []Breach {
	var b []Breach
	for _, a := range circuitAxes(in, cfg) {
		if a.declared && !a.tripped() && !a.observed {
			b = append(b, Breach{Code: a.code, Detail: a.why})
		}
	}
	return b
}

// CircuitDeclared lists every breaker the config asks for, whether or not anything can feed it.
// Rendered next to CircuitUnmeasured, it is what turns "4 circuit breakers configured" into a
// statement an operator can act on.
func CircuitDeclared(cfg CircuitConfig) []string {
	var out []string
	for _, a := range circuitAxes(CircuitInputs{}, cfg) {
		if a.declared {
			out = append(out, a.code)
		}
	}
	return out
}
