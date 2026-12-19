package risk

// The three ABSOLUTE money limits (MAX_DAILY_LOSS / MAX_WEEKLY_LOSS / MAX_MONTHLY_LOSS) are bound to
// the portfolio, not to a candidate: the same three windows veto every symbol equally. Splitting them
// out of CheckLimits gives the pipeline a scope-level answer to report — the same reason
// EvalCircuitBreakers is exported — and this file pins the two rules that keep the split honest:
// CheckLimits must still contain them (no veto lost in the refactor), and a limit set to zero stays
// disabled rather than treating 0 kobo as a threshold.

import "testing"

func portfolio(equity, day, week, month int64) PortfolioState {
	return PortfolioState{
		EquityKobo: equity, PeakEquityKobo: equity,
		RealizedTodayKobo: day, RealizedWeekKobo: week, RealizedMonthKobo: month,
	}
}

func moneyLimits() Limits {
	return Limits{MaxDailyLossKobo: 5_000_000, MaxWeeklyLossKobo: 12_000_000, MaxMonthlyLossKobo: 25_000_000}
}

func codesOf(bs []Breach) map[string]bool {
	out := map[string]bool{}
	for _, b := range bs {
		out[b.Code] = true
	}
	return out
}

// The non-zero anchor: a fund that has lost its daily allowance is blocked, and only on the window
// that actually breached.
func TestLossWindowBreachesNamesOnlyTheBreachedWindow(t *testing.T) {
	got := codesOf(LossWindowBreaches(portfolio(50_000_000, -5_000_000, 0, 0), moneyLimits()))
	if !got["MAX_DAILY_LOSS"] {
		t.Errorf("a ₦50k daily loss did not breach MAX_DAILY_LOSS: %v", got)
	}
	if got["MAX_WEEKLY_LOSS"] || got["MAX_MONTHLY_LOSS"] {
		t.Errorf("breach set %v includes windows that did not breach", got)
	}
	// Each limit binds at its own number, and the weekly figure does not also read as daily.
	if c := codesOf(LossWindowBreaches(portfolio(50_000_000, 0, -12_000_000, 0), moneyLimits())); !c["MAX_WEEKLY_LOSS"] || c["MAX_DAILY_LOSS"] {
		t.Errorf("weekly breach = %v, want MAX_WEEKLY_LOSS alone", c)
	}
	if c := codesOf(LossWindowBreaches(portfolio(50_000_000, 0, 0, -25_000_000), moneyLimits())); !c["MAX_MONTHLY_LOSS"] {
		t.Errorf("monthly breach = %v", c)
	}
	// All three at once is one run of bad luck, and the caller needs all three codes.
	if c := codesOf(LossWindowBreaches(portfolio(50_000_000, -5_000_000, -12_000_000, -25_000_000), moneyLimits())); len(c) != 3 {
		t.Errorf("all three breached, got %v", c)
	}
}

// Under the limit is not a breach, and a GAIN is never one: the windows arrive signed (negative =
// loss), so an implementation that compared the raw value would veto a profitable fund.
func TestLossWindowBreachesIgnoreSmallerLossesAndGains(t *testing.T) {
	if got := LossWindowBreaches(portfolio(50_000_000, -4_999_999, -11_999_999, -24_999_999), moneyLimits()); len(got) != 0 {
		t.Errorf("losses below every limit blocked new risk: %v", got)
	}
	if got := LossWindowBreaches(portfolio(50_000_000, 5_000_000, 12_000_000, 25_000_000), moneyLimits()); len(got) != 0 {
		t.Errorf("profit blocked new risk: %v", got)
	}
	if got := LossWindowBreaches(portfolio(50_000_000, 0, 0, 0), moneyLimits()); len(got) != 0 {
		t.Errorf("a flat fund blocked new risk: %v", got)
	}
}

// A zero limit means "not declared", the convention the rest of the gate uses. Firing on a zero
// threshold would refuse every trade as soon as the fund lost a single kobo.
func TestLossWindowBreachesRespectADisabledLimit(t *testing.T) {
	if got := LossWindowBreaches(portfolio(50_000_000, -5_000_000, -12_000_000, -25_000_000), Limits{}); len(got) != 0 {
		t.Errorf("undeclared money limits blocked the fund: %v", got)
	}
}

// The refactor contract: CheckLimits must still veto on the same windows, from the same code. Two
// answers to "is the fund over its loss limit" is how a guard ends up decorative in one path and
// live in the other.
func TestCheckLimitsStillCarriesTheMoneyBreaches(t *testing.T) {
	st := portfolio(50_000_000, -6_000_000, -13_000_000, 0)
	lim := moneyLimits()
	fromGate := codesOf(CheckLimits(st, lim, TradeContext{Trade: ProposedTrade{Asset: "BTC", Side: Long, NotionalKobo: 1_000_000}, WithinTradingWindow: true}))
	fromScope := codesOf(LossWindowBreaches(st, lim))
	for code := range fromScope {
		if !fromGate[code] {
			t.Errorf("%s is reported at scope level but not by CheckLimits: gate=%v scope=%v", code, fromGate, fromScope)
		}
	}
	if !fromGate["MAX_DAILY_LOSS"] || !fromGate["MAX_WEEKLY_LOSS"] {
		t.Fatalf("CheckLimits lost a money veto: %v", fromGate)
	}
	// And the calm portfolio must stay clear through the same path.
	if got := CheckLimits(portfolio(50_000_000, 0, 0, 0), lim, TradeContext{Trade: ProposedTrade{Asset: "BTC", Side: Long, NotionalKobo: 1_000_000}, WithinTradingWindow: true}); len(got) != 0 {
		t.Errorf("a flat fund was vetoed by the gate: %v", got)
	}
}

// One projection, two renderings: the handler that decides and the handler that reports must map the
// fund's measured windows onto PortfolioState through the SAME call. A console that assembled the
// struct its own way could show a figure the gate never saw, which is the drift this arc keeps
// chasing — so the mapping is a method on the type, and this pins that it carries all three windows,
// leaves the rest of the state alone, and does not mutate the caller's copy.
func TestWithRealizedLossesProjectsAllThreeWindows(t *testing.T) {
	base := portfolio(50_000_000, 0, 0, 0)
	base.OpenPositionCount = 3
	st := base.WithRealizedLosses(-1_000, -2_000, -3_000)
	if st.RealizedTodayKobo != -1_000 || st.RealizedWeekKobo != -2_000 || st.RealizedMonthKobo != -3_000 {
		t.Errorf("windows = %d/%d/%d, want -1000/-2000/-3000", st.RealizedTodayKobo, st.RealizedWeekKobo, st.RealizedMonthKobo)
	}
	if st.EquityKobo != 50_000_000 || st.PeakEquityKobo != 50_000_000 || st.OpenPositionCount != 3 {
		t.Errorf("the projection dropped the rest of the state: %+v", st)
	}
	if base.RealizedTodayKobo != 0 || base.RealizedWeekKobo != 0 || base.RealizedMonthKobo != 0 {
		t.Errorf("the caller's state was mutated: %+v", base)
	}
	// And the projected figure is what the gate acts on, not just what it stores.
	if c := codesOf(CheckLimits(st, moneyLimits(), TradeContext{Trade: ProposedTrade{Asset: "BTC", Side: Long, NotionalKobo: 1_000}, WithinTradingWindow: true})); len(c) != 0 {
		t.Errorf("losses below every cap vetoed: %v", c)
	}
	hurt := base.WithRealizedLosses(-5_000_000, 0, 0)
	if c := codesOf(LossWindowBreaches(hurt, moneyLimits())); !c["MAX_DAILY_LOSS"] || len(c) != 1 {
		t.Errorf("projected daily breach = %v", c)
	}
}
