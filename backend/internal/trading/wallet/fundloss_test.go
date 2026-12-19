package wallet

// The pure half of the fund's loss windows. See fundloss.go for why the measure is the fund's own
// AUM delta net of member flows, rather than a high-water mark or a raw balance change.

import (
	"testing"
	"time"
)

// The non-zero anchor. Everything below could be satisfied by a stub that returns 0, so this one
// runs first and the file's other cases are relationships around it.
func TestWindowLossReportsAnUnexplainedOutflow(t *testing.T) {
	// The fund held 3,000,000 at the window's first mark and no member money moved since.
	// Something took 1,000,000 out of it.
	if got := windowLossKobo(2_000_000, 3_000_000, 0); got != -1_000_000 {
		t.Errorf("windowLossKobo = %d, want -1000000", got)
	}
	// Losses accumulate over one window, so a limit can be reached in pieces.
	if got := windowLossKobo(1_000_000, 3_000_000, 0); got != -2_000_000 {
		t.Errorf("windowLossKobo = %d, want -2000000", got)
	}
}

// A member deposit is not a loss, and a payout is not a loss. This is the property that makes the
// figure safe to hang a hard veto on: the fund's balance moves by member flows every day, and an
// implementation that read the raw delta would halt a healthy fund on a busy payout day (and would
// fire MAX_DAILY_LOSS the moment redemptions passed ₦50k — a run on the fund would freeze the
// fund for the crime of being redeemed).
func TestWindowLossIsNetOfMemberFlows(t *testing.T) {
	sub := windowLossKobo(5_000_000, 3_000_000, 2_000_000)  // +2,000,000 deposited, balance up 2,000,000
	red := windowLossKobo(1_500_000, 3_000_000, -1_500_000) // 1,500,000 paid out, balance down 1,500,000
	if sub != 0 || red != 0 {
		t.Errorf("member flows read as losses: subscribe -> %d, redeem -> %d", sub, red)
	}
	// Deposit AND lose: 2,000,000 in, the fund should hold 5,000,000, it holds 4,000,000.
	if got := windowLossKobo(4_000_000, 3_000_000, 2_000_000); got != -1_000_000 {
		t.Errorf("windowLossKobo with an inflow and a real loss = %d, want -1000000", got)
	}
}

// A gain is not a negative loss. risk.CheckLimits negates this field before comparing it to the
// limit, so a positive value here would be read as a loss of that size.
func TestWindowLossNeverReportsAGain(t *testing.T) {
	if got := windowLossKobo(9_000_000, 3_000_000, 2_000_000); got != 0 {
		t.Errorf("windowLossKobo on a profitable window = %d, want 0", got)
	}
	if got := windowLossKobo(3_000_000, 3_000_000, 0); got != 0 {
		t.Errorf("windowLossKobo on an unchanged window = %d, want 0", got)
	}
}

// The whole fund going to zero is the maximum loss the window can report — and it must report it,
// not 0. units/equity special-casing is what made the first draft of this file wrong in the other
// direction, so the empty-fund case is pinned here too: no baseline, no marks, no figure.
func TestWindowLossHandlesAFundWithNoHistory(t *testing.T) {
	if got := windowLossKobo(0, 0, 0); got != 0 {
		t.Errorf("windowLossKobo on a fund with no marks = %d, want 0 (Covered=false is what says nobody looked)", got)
	}
	if got := windowLossKobo(0, 5_000_000, 0); got != -5_000_000 {
		t.Errorf("windowLossKobo when the fund's whole balance vanished = %d, want -5000000", got)
	}
}

// The windowing rule, tested without a database: a window is measured from the last observation at
// or before its opening instant, and a fund whose history begins inside the window says so instead of
// reporting a clean figure.
func TestLossWindowsAnchorOnTheBalanceAtTheWindowOpen(t *testing.T) {
	boot := time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)
	day := boot.Add(24 * time.Hour)
	now := day.Add(2 * time.Hour)
	marks := []fundMark{{AsOf: boot, AUMKobo: 9_000_000}, {AsOf: day, AUMKobo: 4_000_000}}

	// A 1h window opens at 01:00, after the `day` mark, so that mark IS the balance the window
	// started from: nothing moved inside the hour, and the boot mark's 9,000,000 is not this
	// window's business.
	w := lossWindows(now, time.Hour, 4_000_000, marks, nil)
	if !w.Covered {
		t.Errorf("1h window reported Covered=false with a mark before its opening instant: %+v", w)
	}
	if w.BaselineKobo != 4_000_000 || w.LossKobo != 0 {
		t.Errorf("window = %+v, want baseline 4000000 (the last mark before the open) and loss 0", w)
	}
	if w.BaselineAsOf != day {
		t.Errorf("window used a mark from %s, want the window-open anchor %s", w.BaselineAsOf.Format(time.RFC3339), day.Format(time.RFC3339))
	}

	// A fund whose whole history begins inside the window has no opening balance to read. It falls
	// back to the OLDEST mark it has — the newest would hide the loss entirely — and flags the
	// window as uncovered so nobody reads the figure as a full day of observation.
	young := []fundMark{{AsOf: now.Add(-10 * time.Minute), AUMKobo: 4_000_000}, {AsOf: now.Add(-40 * time.Minute), AUMKobo: 9_000_000}}
	y := lossWindows(now, time.Hour, 4_000_000, young, nil)
	if y.Covered {
		t.Errorf("fallback window reported Covered=true: %+v", y)
	}
	if y.BaselineKobo != 9_000_000 || y.LossKobo != -5_000_000 {
		t.Errorf("fallback window = %+v, want baseline 9000000 and loss -5000000", y)
	}
	if y.Marks != 2 {
		t.Errorf("fallback window counted %d marks inside the hour, want both of them", y.Marks)
	}

	// No marks at all: uncovered, and no figure invented.
	empty := lossWindows(now, time.Hour, 3_000_000, nil, nil)
	if empty.Covered || empty.LossKobo != 0 || empty.BaselineKobo != 0 {
		t.Errorf("empty history window = %+v, want uncovered with no figure", empty)
	}
}

// A mark records the fund's balance including every member flow settled up to that instant, so a
// flow that predates the baseline is already inside it. Netting such a flow again would raise the
// expected balance above anything the fund ever held and halt the fund for a deposit — the exact
// false positive that makes a money veto unusable.
func TestLossWindowsDoNotNetMemberMoneyThatAlreadySitsInTheBaseline(t *testing.T) {
	now := time.Date(2026, time.December, 3, 12, 0, 0, 0, time.UTC)
	marks := []fundMark{{AsOf: now.Add(-2 * time.Hour), AUMKobo: 3_000_000}}
	// The 5,000,000 that landed an hour before the mark is already inside that mark's 3,000,000,
	// so it is not an inflow this window may credit itself.
	before := lossWindows(now, time.Hour, 6_000_000, marks, []fundFlow{{AsOf: now.Add(-3 * time.Hour), CashKobo: 5_000_000}})
	if !before.Covered || before.BaselineKobo != 3_000_000 {
		t.Fatalf("window = %+v, want a covered window anchored at 3000000", before)
	}
	if before.LossKobo != 0 || before.NetFlowKobo != 0 {
		t.Errorf("pre-baseline deposit netted as an inflow: loss %d, net flow %d, want 0 and 0", before.LossKobo, before.NetFlowKobo)
	}
	// The same fund at the same mark, but the money arrived after it: the balance is short by two
	// million, and now the figure says so.
	after := lossWindows(now, time.Hour, 6_000_000, marks, []fundFlow{{AsOf: now.Add(-time.Hour), CashKobo: 5_000_000}})
	if after.LossKobo != -2_000_000 || after.NetFlowKobo != 5_000_000 {
		t.Errorf("post-baseline deposit = %+v, want loss -2000000 and net flow 5000000", after)
	}
	// A redemption after the baseline is member money leaving, not a trading loss.
	payout := lossWindows(now, time.Hour, 1_000_000, marks, []fundFlow{{AsOf: now.Add(-time.Hour), CashKobo: -2_000_000}})
	if payout.LossKobo != 0 {
		t.Errorf("a payout read as a loss: %+v", payout)
	}
}

// The exported seam the wallet service calls: one read of the mark series and the order journal
// answers all three limits the deployed policy declares. Each window gets its own anchor, so a fund
// that fell last week and has been flat since reports the week's loss and not the day's.
func TestLossWindowsForAnswersAllThreeMoneyWindows(t *testing.T) {
	now := time.Date(2026, time.December, 15, 0, 0, 0, 0, time.UTC)
	marks := []fundMark{
		{AsOf: now.Add(-7 * 24 * time.Hour), AUMKobo: 8_000_000},
		{AsOf: now.Add(-24 * time.Hour), AUMKobo: 3_000_000},
	}
	w := LossWindowsFor(now, 3_000_000, marks, nil)
	if w.Day.LossKobo != 0 || !w.Day.Covered {
		t.Errorf("day = %+v, want covered with no loss (the fund has been flat since yesterday)", w.Day)
	}
	if w.Week.LossKobo != -5_000_000 || w.Month.LossKobo != -5_000_000 {
		t.Errorf("week/month = %+v %+v, want -5000000 measured from each window's own opening mark", w.Week, w.Month)
	}
	if !w.Week.Covered || w.Month.Covered {
		t.Errorf("coverage = week %v month %v, want the 30-day window uncovered (history starts inside it)", w.Week.Covered, w.Month.Covered)
	}
	if w.WindowsUnobserved() {
		t.Errorf("WindowsUnobserved=true with two marks in history: %+v", w)
	}
	// Nothing recorded at all: every window is uncovered and no figure is invented, which is what
	// lets the caller tell "the fund is safe" from "nobody has looked".
	blind := LossWindowsFor(now, 3_000_000, nil, nil)
	if !blind.WindowsUnobserved() || blind.Day.LossKobo != 0 || blind.Month.BaselineKobo != 0 {
		t.Errorf("no-history windows = %+v, want all uncovered with no figures", blind)
	}
}
