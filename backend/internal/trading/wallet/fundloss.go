package wallet

// fundloss.go derives the fund's own money windows — the three ABSOLUTE loss limits the deployed
// trading policy declares (MaxDailyLossKobo 5,000,000 = ₦50k, MaxWeeklyLossKobo 12,000,000,
// MaxMonthlyLossKobo 25,000,000). risk.CheckLimits reads them off
// risk.PortfolioState.Realized{Today,Week,Month}Kobo, and no production path ever wrote those
// fields, so the checks could not fire: promotion_handler.go built the state with two literals,
// neither of which mentioned them, and 0 means "no loss" rather than "unknown". Same class as the
// unpopulated risk.CircuitInputs this arc closed for the volatility breaker, and the same fix:
// derive the number where the data already lives instead of leaving each caller to copy it.
//
// The measure is the fund's own kobo: what its assets under management said at the start of the
// window, plus the member money that arrived after that mark, minus what it holds now. Two
// properties make that safe to hang a hard veto on.
//
//   - flows-neutral. A subscribe moves wallet→clearing and a redeem moves clearing→wallet; both
//     change AUM without changing a single kobo of trading value. Netting the order journal is what
//     stops a run on the fund from reading as a trading loss, and fundloss_test.go pins it in both
//     directions (a deposit clears a loss only if it postdates the baseline mark, because the
//     baseline already contains earlier money).
//   - anchored at the window's opening instant. The baseline is the last observation AT OR BEFORE
//     the window opens, which is the fund's balance when the window started. When the fund's history
//     begins inside the window there is no such observation: the figure starts from the oldest mark it
//     has and says so with Covered=false, because a window that cannot see its own opening is not a
//     clean window. Either way the span measured is carried on the struct (BaselineAsOf), so an
//     operator can see that a "daily" figure was really taken over 30 hours.
//
// This deliberately does NOT reuse the peak-NAV-per-unit convention behind MaxDrawdownBps. Valuing
// a window's high-water NAV at *today's* units invents losses when deposits follow a fall: new
// members' capital gets judged against a peak that predates them, so an inflow-after-a-dip halts the
// fund under MAX_DAILY_LOSS while its own kobo are intact. Drawdown is the relative limit and stays
// on the NAV series; these three are absolute kobo limits and stay in kobo.

import "time"

// Window lengths for the money limits. Rolling, not calendar: a calendar day resets at midnight, so
// a fund that lost ₦60k at 22:00 could lose another ₦50k at 00:05 — ₦110k inside 26 hours — and the
// daily limit would never see it as one breach. Rolling windows also keep the measure free of any
// timezone/date-boundary behaviour, which this repo has already been bitten by once.
const (
	LossWindowDay   = 24 * time.Hour
	LossWindowWeek  = 7 * 24 * time.Hour
	LossWindowMonth = 30 * 24 * time.Hour
)

// LossWindowSlack is how far past the widest window's opening instant the mark fetch reaches, so the
// month window can anchor on the balance recorded AT its opening rather than on the first mark after
// it. It costs two hours of rows (the sentinel sweeps hourly) and without it the widest limit would
// systematically under-measure its own window by one sweep interval.
const LossWindowSlack = 2 * time.Hour

// fundMark is one aggregate observation of the fund's own balance. The pair (instant, kobo) is the
// whole story of the measure, which is why it comes from the AUM column of the mark series rather
// than from the NAV-per-unit column the drawdown ladder uses.
type fundMark struct {
	AsOf    time.Time
	AUMKobo int64
}

// fundFlow is one member cash movement, signed from the fund's point of view: positive when money
// arrived (subscribe), negative when it left (redeem).
type fundFlow struct {
	AsOf     time.Time
	CashKobo int64
}

// LossWindow is one measured window. LossKobo follows the risk engine's sign convention
// (PortfolioState.Realized*Kobo: negative = loss, 0 = none), so a caller can negate and compare.
//
// Marks counts the observations strictly INSIDE the window — the sweep density behind the figure.
// Covered is about the baseline instead: true when the fund has an observation at or before the
// window's opening instant, so the number starts from a balance that was actually seen. An
// unobserved window must never be reported to a caller as a clean one. NetFlowKobo is the member
// money that was netted off, kept on the struct so an operator reading the health row can see
// whether a figure was cleared by deposits or genuinely flat.
type LossWindow struct {
	LossKobo     int64
	BaselineKobo int64
	BaselineAsOf time.Time
	NetFlowKobo  int64
	Marks        int
	Covered      bool
}

// LossWindows are the three money windows the platform's limits are defined over.
type LossWindows struct {
	Day   LossWindow
	Week  LossWindow
	Month LossWindow
}

// windowLossKobo is the pure core: the kobo a fund that held baselineKobo at the start of a span,
// and received netFlowKobo of member money since, should hold — minus what it actually holds.
// Returns <= 0.
//
// A negative equity is an impossible projection and fails CLOSED to zero, so the whole baseline
// reads as lost — the same way risk.CurrentDrawdownBps treats a non-positive peak as 100%. Treating
// it as "no loss" would be a guard that opens. Unlike the drawdown measure there is no "no units"
// escape here: an empty fund's kobo can be stolen too, and windowLossKobo(0, 5_000_000, 0) must
// report five million lost rather than shrug because nobody holds units yet.
func windowLossKobo(equityNow, baselineKobo, netFlowKobo int64) int64 {
	if equityNow < 0 {
		equityNow = 0
	}
	expected := baselineKobo + netFlowKobo
	if equityNow >= expected {
		return 0
	}
	return -(expected - equityNow)
}

// lossWindows measures one window over the mark series and the member flows the caller fetched for
// it. Pure, so the baseline rule, the flow boundary and the sign convention are all testable without
// a database.
//
// The baseline is the last mark AT OR BEFORE the window's opening instant: the balance the window
// started from. Taking the newest mark instead would hide every fall that happened earlier in the
// same window, and taking the oldest mark inside it would throw away an observation that pins the
// opening balance better than anything inside. If the fund's history begins inside the window, the
// oldest mark stands in and the window reports Covered=false.
func lossWindows(now time.Time, window time.Duration, equityNow int64, marks []fundMark, flows []fundFlow) LossWindow {
	start := now.Add(-window)
	baseline, ok := lastAtOrBefore(marks, start)
	out := LossWindow{Marks: countWithin(marks, start, now), Covered: ok}
	if !ok {
		baseline, ok = oldestBefore(marks)
		if !ok {
			return out // no marks at all: no figure, and Covered=false says nobody looked
		}
	}
	out.BaselineKobo = baseline.AUMKobo
	out.BaselineAsOf = baseline.AsOf
	out.NetFlowKobo = sumAfter(flows, baseline.AsOf, now)
	out.LossKobo = windowLossKobo(equityNow, baseline.AUMKobo, out.NetFlowKobo)
	return out
}

// LossWindowsFor builds the three money windows from one slice of the mark series and one slice of
// the order journal. The caller fetches at the longest window's width and this splits it, so the
// three limits are measured from the same read and cannot disagree about the fund's history.
func LossWindowsFor(now time.Time, equityNow int64, marks []fundMark, flows []fundFlow) LossWindows {
	return LossWindows{
		Day:   lossWindows(now, LossWindowDay, equityNow, marks, flows),
		Week:  lossWindows(now, LossWindowWeek, equityNow, marks, flows),
		Month: lossWindows(now, LossWindowMonth, equityNow, marks, flows),
	}
}

// WindowsUnobserved reports whether none of the three windows had a mark of its own, which is the
// fund's answer to "has anyone been watching". The sentinel's boot sweep makes this false within
// seconds of a process starting, so a true here means the fund has no recorded history at all.
func (w LossWindows) WindowsUnobserved() bool {
	return !w.Day.Covered && !w.Week.Covered && !w.Month.Covered
}

// lastAtOrBefore returns the most recent mark no later than the window's opening instant — the
// balance the window started from.
func lastAtOrBefore(marks []fundMark, start time.Time) (fundMark, bool) {
	var best fundMark
	var found bool
	for _, m := range marks {
		if m.AsOf.After(start) {
			continue
		}
		if !found || m.AsOf.After(best.AsOf) {
			best, found = m, true
		}
	}
	return best, found
}

// countWithin is the sweep density inside the window: how many observations fall strictly between
// its opening instant and now.
func countWithin(marks []fundMark, start, now time.Time) int {
	var count int
	for _, m := range marks {
		if !m.AsOf.After(start) || m.AsOf.After(now) {
			continue
		}
		count++
	}
	return count
}

// oldestBefore returns the earliest mark the fund has, for the fallback path.
func oldestBefore(marks []fundMark) (fundMark, bool) {
	var best fundMark
	var found bool
	for _, m := range marks {
		if !found || m.AsOf.Before(best.AsOf) {
			best, found = m, true
		}
	}
	return best, found
}

// sumAfter nets the member flows that landed after from (exclusive) through to now (inclusive).
// Exclusive at the low end because the baseline mark's AUM already contains everything settled up to
// and including its instant; netting those again would inflate the expected balance and read a
// deposit as a loss.
func sumAfter(flows []fundFlow, from, now time.Time) int64 {
	var sum int64
	for _, f := range flows {
		if f.AsOf.After(from) && !f.AsOf.After(now) {
			sum += f.CashKobo
		}
	}
	return sum
}
