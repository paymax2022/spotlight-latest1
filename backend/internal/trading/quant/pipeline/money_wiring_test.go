package pipeline

// The fund's own money limits were the last set of declared hard caps with no production writer:
// promotion_handler.go built risk.PortfolioState from two literals that never mentioned
// Realized{Today,Week,Month}Kobo, so MaxDailyLossKobo / MaxWeeklyLossKobo / MaxMonthlyLossKobo —
// ₦50k, ₦120k and ₦250k in the deployed policy — compared against a permanent zero and could never
// fire. Same class as risk.Inputs.Circuit, and the same two-part fix: derive the number where the
// data already lives (wallet.LossWindowsFor), and report it at SCOPE level so a refusal says which
// limit stopped it instead of "all candidates vetoed".

import (
	"strings"
	"testing"

	"spotlight/backend/internal/trading/quant/risk"
)

func moneyInputs(realizedDay, realizedWeek, realizedMonth int64) Inputs {
	in := baseInputs(series60(), 100_000_000)
	in.Limits.MaxDailyLossKobo = 5_000_000
	in.Limits.MaxWeeklyLossKobo = 12_000_000
	in.Limits.MaxMonthlyLossKobo = 25_000_000
	in.State.RealizedTodayKobo = realizedDay
	in.State.RealizedWeekKobo = realizedWeek
	in.State.RealizedMonthKobo = realizedMonth
	return in
}

func blockedCodes(res Result) map[string]bool {
	out := map[string]bool{}
	for _, b := range res.Blocked {
		out[b.Code] = true
	}
	return out
}

// Control: a fund inside its limits still trades. Without this, "the money limit blocks" is just an
// off switch and cannot be told apart from a fixture that never approves anything.
func TestEvaluateApprovesAFundInsideItsMoneyLimits(t *testing.T) {
	res := Evaluate(moneyInputs(0, 0, 0))
	if !res.Approved {
		t.Fatalf("a flat fund was refused: reason=%q evals=%+v", res.Reason, res.Evals)
	}
	if len(res.Blocked) != 0 {
		t.Fatalf("a calm fund reported money breaches: %+v", res.Blocked)
	}
}

// The breach: over the daily allowance means no new risk, on the window that says so.
func TestEvaluateBlocksOnTheDailyMoneyLimit(t *testing.T) {
	res := Evaluate(moneyInputs(-5_000_000, -5_000_000, -5_000_000))
	if res.Approved {
		t.Fatalf("approved a ₦50k daily loss against a ₦50k limit: final=%+v", res.Final)
	}
	if !blockedCodes(res)["MAX_DAILY_LOSS"] {
		t.Errorf("no MAX_DAILY_LOSS at scope level: blocked=%v evals=%+v", blockedCodes(res), res.Evals)
	}
	if !strings.Contains(res.Reason, "MAX_DAILY_LOSS") {
		t.Errorf("reason = %q: the refusal must name the money limit", res.Reason)
	}
	// Only the breached window is reported: the same 5,000,000 sits under the weekly and monthly
	// caps, and a report that lists all three teaches an operator to distrust the figure.
	if c := blockedCodes(res); c["MAX_WEEKLY_LOSS"] || c["MAX_MONTHLY_LOSS"] {
		t.Errorf("un-breached windows reported as blocked: %v", c)
	}
}

// Each limit binds on its own window, so a fund that bled slowly across a month is stopped by the
// monthly cap alone.
func TestEvaluateBlocksOnTheWindowThatActuallyBreached(t *testing.T) {
	week := Evaluate(moneyInputs(0, -12_000_000, -12_000_000))
	if c := blockedCodes(week); !c["MAX_WEEKLY_LOSS"] || c["MAX_DAILY_LOSS"] || c["MAX_MONTHLY_LOSS"] {
		t.Errorf("weekly-only breach = %v, want MAX_WEEKLY_LOSS alone", c)
	}
	if week.Approved {
		t.Errorf("a ₦120k weekly loss against a ₦120k limit was approved")
	}
	month := Evaluate(moneyInputs(0, 0, -25_000_000))
	if c := blockedCodes(month); !c["MAX_MONTHLY_LOSS"] || len(c) != 1 {
		t.Errorf("monthly-only breach = %v", c)
	}
}

// Scope-level, not per-candidate: the limits bind the portfolio, so a tape that screens nothing must
// still arrive saying the fund is over its allowance. This is the case a per-candidate veto cannot
// represent — no candidates, no vetoes — and it is the reason the check runs before the gates.
func TestEvaluateReportsMoneyLimitsWithNothingScreened(t *testing.T) {
	in := spikeInputs(spikePrices(180, 20, 0.0016, 0), spikeCircuit)
	in.Limits.MaxDailyLossKobo = 5_000_000
	in.State.RealizedTodayKobo = -6_000_000
	res := Evaluate(in)
	if len(res.Evals) != 0 {
		t.Fatalf("fixture must generate no candidates for this test to mean anything, got %d evals (regime %v)", len(res.Evals), res.Regime.Regime)
	}
	if !blockedCodes(res)["MAX_DAILY_LOSS"] {
		t.Errorf("unscreened regime hid the money limit: blocked=%+v reason=%q", res.Blocked, res.Reason)
	}
	if !strings.Contains(res.Reason, "MAX_DAILY_LOSS") {
		t.Errorf("reason = %q with nothing screened", res.Reason)
	}
}

// One standard, two paths: whatever the scope answer claims must also be what a screened candidate's
// own risk screen says. A scope field that disagrees with the gate is a second, prettier answer to
// the same question — the failure mode this whole arc has been chasing.
func TestEvaluateScopeMoneyLimitsAgreeWithTheScreen(t *testing.T) {
	res := Evaluate(moneyInputs(-6_000_000, -13_000_000, -26_000_000))
	if len(res.Evals) == 0 {
		t.Fatal("fixture screened nothing, so agreement is unobservable here")
	}
	for code := range blockedCodes(res) {
		var seen bool
		for _, e := range res.Evals {
			for _, b := range e.Risk.Vetoes {
				if b.Code == code {
					seen = true
				}
			}
		}
		if !seen {
			t.Errorf("%s reported at scope level but never by a candidate's risk screen", code)
		}
	}
}

// Breach.Detail carries the server's own thresholds and the fund's figures, so it is an admin-plane
// field. The pipeline hands it through untouched (that is what makes it useful in a log); the
// sanitization belongs to the caller that answers a member. Pinned here so the boundary is in one
// place and the handler's projection of codes-only has something to be a boundary ABOUT.
func TestMoneyBreachDetailsStayOffTheDecisionFlag(t *testing.T) {
	res := Evaluate(moneyInputs(-5_000_000, 0, 0))
	blocked := res.Blocked
	if len(blocked) != 1 {
		t.Fatalf("blocked = %+v, want one breach", blocked)
	}
	if !strings.Contains(blocked[0].Detail, "5000000") {
		t.Errorf("detail lost its numbers: %q", blocked[0].Detail)
	}
	if codes := risk.Codes(blocked); len(codes) != 1 || codes[0] != "MAX_DAILY_LOSS" {
		t.Errorf("codes projection = %v", codes)
	}
}
