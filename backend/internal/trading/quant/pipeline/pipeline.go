// Package pipeline is the deterministic glue that runs a market snapshot through
// all four pillars of the AI-trading core, in order:
//
//	regime.Classify → signals.GenerateCandidates (regime-gated) → risk.Screen
//	(size + hard-veto) → committee.Decide (weighted quorum + absolute vetoes)
//
// Everything here is pure and deterministic; no LLM and no I/O. It never places an
// order or touches the fund — it returns an APPROVED, sized candidate (or a
// recorded rejection with the full reasoning trail) for the promotion ladder /
// paper execution to consume. Risk and Safety hold absolute vetoes at both the
// risk-screen and the committee stages; the default outcome is NO TRADE.
package pipeline

import (
	"strings"

	"spotlight/backend/internal/trading/marketdata"
	"spotlight/backend/internal/trading/quant/committee"
	"spotlight/backend/internal/trading/quant/regime"
	"spotlight/backend/internal/trading/quant/risk"
	"spotlight/backend/internal/trading/quant/signals"
)

// Inputs is one evaluation's full context.
type Inputs struct {
	Asset   string
	Prices  []float64
	Returns []float64

	// Regime classification inputs.
	BaselineVolBps    regime.Bps
	LiquidityScoreBps regime.Bps
	RegimeConfig      regime.RegimeConfig

	// Risk state + config.
	State         risk.PortfolioState
	Limits        risk.Limits
	Ladder        risk.DrawdownLadderConfig
	Circuit       risk.CircuitInputs
	CircuitConfig risk.CircuitConfig
	Clusters      [][]string
	WithinWindow  bool
	TargetVolBps  risk.Bps // vol-target used to produce the raw pre-cap size

	Committee committee.Config

	// Strategy catalog (defaults to signals.DefaultCatalog when nil).
	Catalog []signals.Strategy
}

// Order is an APPROVED, sized candidate ready for the promotion ladder.
type Order struct {
	Strategy        string
	Asset           string
	Side            string
	NotionalKobo    int64
	StopDistanceBps int64
	ConfidenceBps   int64
}

// CandidateEval records one candidate's full journey through risk + committee.
type CandidateEval struct {
	Candidate signals.Candidate
	Risk      risk.Decision
	Committee committee.Decision
	Viable    bool
	SizedKobo int64
}

// Result is the pipeline outcome plus the complete reasoning trace (§15).
type Result struct {
	Regime   regime.RegimeState
	Evals    []CandidateEval
	Final    *Order // the chosen approved candidate, or nil for NO TRADE
	Approved bool
	Reason   string

	// CircuitTrips is the SCOPE-level breaker answer, evaluated once from the inputs this
	// function derived. It is deliberately not just the union of Evals[].Risk.CircuitTrips: a
	// breaker describes the market, not a candidate, so it must be reported even when the
	// regime generated nothing to screen — which is exactly what a violent choppy tape does
	// (high_vol is tradeable, but no strategy declares it). Without this field that case
	// reaches an operator as "no candidates generated", with the real cause nowhere on the
	// wire. Detail embeds the server's own thresholds, so a caller that answers a member must
	// project codes only.
	CircuitTrips []risk.Breach

	// Blocked is the SCOPE-level answer for the fund's own money: the absolute loss windows the
	// deployed policy declares (daily / weekly / monthly kobo caps). Like CircuitTrips it is not
	// merely the union of Evals[].Risk.Vetoes, because the refusal it describes belongs to the
	// portfolio rather than to a candidate — a tape that screens nothing must still arrive saying
	// the fund is over its allowance. Without this field, the only place a money breach could
	// surface at all was inside "all candidates vetoed", which is the sentence that hides WHY.
	//
	// Reporting is scope-level; the veto itself stays in risk.CheckLimits, which the per-candidate
	// screen calls. That is deliberate: a second enforcement point here would be a second answer
	// to "is the fund over its limit" — the drift this whole arc keeps chasing. money_wiring_test.go
	// pins that the two paths agree, so a gate that dropped its money checks cannot pass.
	Blocked []risk.Breach

	// Unmeasured lists the breakers the policy declares but this evaluation had no input for —
	// the difference between "the loss-streak breaker watched and saw nothing" and "there is no
	// loss-streak breaker, because this build has no fills to report". It is computed from the
	// same in.Circuit that produced CircuitTrips, one line below it, so the two can never
	// disagree about what was observed; their code sets are provably disjoint.
	//
	// This is a report, not a veto: no code in here blocks anything, and it appears on approved
	// decisions too, which is the whole point — a green verdict with asleep guards is the
	// dangerous reading, not a red one.
	Unmeasured []risk.Breach
}

// Evaluate runs the full pipeline and returns the decision + trace.
func Evaluate(in Inputs) Result {
	// Fail-closed at the data boundary. risk/gate.go documents price anomalies as an
	// absolute breaker, but its callers were responsible for *detecting* one and did
	// not: without this line a series containing a zero or negative price classifies
	// as a calm trend and yields an approved, maximum-size order. Checking here means
	// every caller — including a future venue adapter's pre-trade re-check — inherits
	// the guard, and the breaker trips through the same vetted path as every other.
	if r := marketdata.Check(in.Prices); r.PriceAnomaly {
		in.Circuit.PriceAnomaly = true
	}
	// The guard ran on every series that reaches this function, so the sanity half of the data
	// axes is observed here by construction — and declaring that is what lets the coverage report
	// below claim it. The age half is not: nothing compares the series to a timestamp, because this
	// build has no point-in-time feed, and DATA_STALE stays on the unmeasured list until it does.
	in.Circuit.Observed |= risk.CircuitPriceSanity

	rs := regime.Classify(regime.RegimeInputs{
		Prices: in.Prices, Returns: in.Returns,
		BaselineVolBps: in.BaselineVolBps, LiquidityScoreBps: in.LiquidityScoreBps,
	}, in.RegimeConfig)

	// The volatility axis is derived HERE rather than by the caller, for the same reason the
	// sanity check above is: Evaluate has already computed realized/baseline for the regime
	// label, and every caller that failed to copy that number into risk.CircuitInputs turned
	// the VOL_SPIKE breaker into decoration. Measured on the deployed policy before this line
	// existed: a BTC series running at 2.18x its own baseline classified trending and came back
	// Approved with a 25,000,000-kobo order and no trip anywhere — the table, and the threshold
	// mutant that reproduces it, live in internal/trading/circuit_policy_test.go.
	//
	// Zero means unset, so a caller that measured its own spike — a venue adapter with real
	// fills, the only party that ever sees true per-venue slippage — stays authoritative. An
	// unconditional assignment would be the silent twin of the same bug: the classifier's proxy
	// overwriting a better number, invisibly.
	if in.Circuit.VolSpikeRatioBps == 0 {
		in.Circuit.VolSpikeRatioBps = risk.Bps(rs.VolRatioBps)
	}
	// The axis is observed either way — derived here or supplied by a caller that measured it —
	// so the coverage report below may claim it. This is the only circuit input this build can
	// derive from a posted price series; the three fill axes and the feed's age have no source
	// until a venue adapter exists, and saying so is what Result.Unmeasured is for.
	in.Circuit.Observed |= risk.CircuitVolSpike

	res := Result{Regime: rs}

	// Breakers are a property of the MARKET, not of a candidate, so they are evaluated once
	// here rather than only as a side effect of screening: the two refusals below both happen
	// with nothing screened, and a violent tape must still arrive saying which breaker stopped
	// it. The per-candidate trips inside screenCandidate are kept as well — the same inputs
	// trip through the vetted screen, and a caller reading Evals gets the same answer.
	res.CircuitTrips = risk.EvalCircuitBreakers(in.Circuit, in.CircuitConfig)
	// Coverage is read from the same inputs, on the next line, for the same reason the trips
	// are: whoever assembles CircuitInputs is the only party that knows what went into them.
	res.Unmeasured = risk.CircuitUnmeasured(in.Circuit, in.CircuitConfig)
	tripped := ""
	if len(res.CircuitTrips) > 0 {
		tripped = "; circuit breaker tripped: " + strings.Join(risk.Codes(res.CircuitTrips), ", ")
	}

	// The fund's own money windows are a property of the PORTFOLIO, so they are read here once
	// from the state this function was handed, exactly like the breakers. Every no-trade reason
	// below carries the codes: before this, a fund over its ₦50k daily cap could only ever reach
	// an operator as "all candidates vetoed or sub-threshold", which names no limit and so teaches
	// nobody that the fund was halted. The veto itself stays in risk.CheckLimits (called by the
	// per-candidate screen) — this is the report, not a second authority.
	res.Blocked = risk.LossWindowBreaches(in.State, in.Limits)
	money := ""
	if len(res.Blocked) > 0 {
		money = "; fund money limit reached: " + strings.Join(risk.Codes(res.Blocked), ", ")
	}
	stopped := tripped + money

	// Gate 1: the regime must permit new risk at all (§6).
	if !rs.Tradeable() {
		res.Reason = "regime not tradeable: " + string(rs.Regime) + stopped
		return res
	}

	catalog := in.Catalog
	if catalog == nil {
		catalog = signals.DefaultCatalog()
	}
	candidates := signals.GenerateCandidates(signals.Context{Asset: in.Asset, Prices: in.Prices, Regime: rs}, catalog)
	if len(candidates) == 0 {
		res.Reason = "no candidates generated in regime " + string(rs.Regime) + stopped
		return res
	}

	var best *CandidateEval
	for _, c := range candidates {
		ev := screenCandidate(in, rs, c)
		res.Evals = append(res.Evals, ev)
		if ev.Viable && (best == nil || ev.Candidate.ConfidenceBps > best.Candidate.ConfidenceBps) {
			b := ev
			best = &b
		}
	}

	if best == nil {
		res.Reason = "all candidates vetoed or sub-threshold — no trade" + stopped
		return res
	}
	res.Approved = true
	res.Final = &Order{
		Strategy: best.Candidate.Strategy, Asset: best.Candidate.Asset, Side: string(best.Candidate.Side),
		NotionalKobo: best.SizedKobo, StopDistanceBps: best.Candidate.StopDistanceBps, ConfidenceBps: best.Candidate.ConfidenceBps,
	}
	res.Reason = "approved by risk + committee"
	return res
}

// screenCandidate sizes one candidate through the risk gate, then runs the
// committee over deterministically-derived votes. A candidate is VIABLE only if
// BOTH the risk screen AND the committee approve (defense in depth).
func screenCandidate(in Inputs, rs regime.RegimeState, c signals.Candidate) CandidateEval {
	rawSize := risk.SizeVolTarget(in.State.EquityKobo, in.TargetVolBps, risk.Bps(rs.RealizedVolBps))
	rd := risk.Screen(risk.ScreenInputs{
		State: in.State, Limits: in.Limits, Ladder: in.Ladder,
		Circuit: in.Circuit, CircuitConfig: in.CircuitConfig,
		Trade:    risk.ProposedTrade{Asset: c.Asset, Side: risk.Side(c.Side), NotionalKobo: rawSize, ConfidenceBps: risk.Bps(c.ConfidenceBps)},
		Clusters: in.Clusters, WithinWindow: in.WithinWindow,
	})

	votes := deterministicVotes(rs, c, rd)
	cd := committee.Decide(votes, in.Committee)

	return CandidateEval{
		Candidate: c, Risk: rd, Committee: cd,
		Viable:    rd.Approved && cd.Approved,
		SizedKobo: rd.SizedKobo,
	}
}

// deterministicVotes maps the deterministic-core outputs into committee votes:
// Risk/Safety hard-vetoes come straight from the risk screen (a risk veto or a
// circuit trip is absolute); the Technical/Regime voting agents derive their
// ballot from the candidate's signal confidence and the regime's efficiency; the
// Supervisor re-checks the risk screen. LLM reasoners will ADD to / replace the
// voting agents later — but the veto and re-check stay deterministic.
func deterministicVotes(rs regime.RegimeState, c signals.Candidate, rd risk.Decision) []committee.Vote {
	riskVeto := !rd.Approved && len(rd.Vetoes) > 0
	safetyVeto := len(rd.CircuitTrips) > 0
	efficiencyBps := int64(rs.EfficiencyRatio * 10_000)

	return []committee.Vote{
		{Agent: "risk", Role: committee.RoleHardVeto, Veto: riskVeto, Valid: true, Rationale: "deterministic risk screen"},
		{Agent: "safety", Role: committee.RoleHardVeto, Veto: safetyVeto, Valid: true, Rationale: "circuit breakers"},
		{Agent: "technical", Role: committee.RoleVoting, Approve: c.ConfidenceBps > 0, ConfidenceBps: committee.Bps(c.ConfidenceBps), Valid: true, Rationale: "signal strength"},
		{Agent: "regime", Role: committee.RoleVoting, Approve: rs.Tradeable(), ConfidenceBps: committee.Bps(clampBps(efficiencyBps)), Valid: true, Rationale: "regime alignment"},
		{Agent: "supervisor", Role: committee.RoleSupervisor, Authorized: rd.Approved, Valid: true, Rationale: "deterministic re-check of the risk screen"},
	}
}

func clampBps(v int64) int64 {
	if v < 0 {
		return 0
	}
	if v > 10_000 {
		return 10_000
	}
	return v
}
