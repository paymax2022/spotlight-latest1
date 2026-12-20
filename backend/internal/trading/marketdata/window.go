package marketdata

// The trading calendar, kept next to the data sanity layer because both answer the same
// question — is this input usable to make a decision right now — and both must fail closed.
//
// risk.CheckLimits already vetoes OUTSIDE_TRADING_HOURS, and the deployed handler was
// passing WithinWindow:true unconditionally, so the veto never applied on the live route.
// The window is computed from the SERVER clock for the same reason the risk limits are
// server-fixed: a caller that declares its own age or its own opening hours can switch the
// guard off.

import "time"

// Schedule is when an instrument is legitimately tradable.
type Schedule int

const (
	// ScheduleUnknown is the zero value, and it is deliberately the closed answer: an
	// asset nobody gave a calendar to must not be treated as always-open.
	ScheduleUnknown Schedule = iota
	// ScheduleCrypto24x7 — perpetual crypto trades continuously.
	ScheduleCrypto24x7
	// ScheduleForexFiveByFive — spot FX, New York 17:00 Friday to 17:00 Sunday.
	ScheduleForexFiveByFive
)

// assetSchedules is the declared calendar per symbol. Keys are matched exactly and must
// stay in step with risk.Limits.AllowedAssets (a test in internal/trading asserts that).
// Note the uppercase requirement: the pipeline's allowlist is case-sensitive, so a lowercase
// spelling here would be a second, quieter allowlist.
var assetSchedules = map[string]Schedule{
	"BTC":    ScheduleCrypto24x7,
	"ETH":    ScheduleCrypto24x7,
	"EURUSD": ScheduleForexFiveByFive,
	"GBPUSD": ScheduleForexFiveByFive,
}

// forexCloseHourUTC and forexOpenHourUTC bracket the weekend in UTC.
//
// The FX close is 17:00 New York time, which lands at 21:00Z under EDT and 22:00Z under
// EST. Rather than carry a DST table, the window is taken as the WIDER closure: shut from
// 21:00Z Friday, reopen at 22:00Z Sunday. Every choice inside that band is conservative —
// the server can refuse to trade minutes before a market genuinely opens, but it can never
// claim a shut market is open. A real venue adapter with precise hours should replace this,
// and it should keep the same "wider when unsure" rule.
const (
	forexFridayCloseUTC  = 21
	forexSundayReopenUTC = 22
)

// KnownSchedule reports whether an asset has a declared calendar. Used to keep the schedule
// table and the risk allowlist from drifting apart.
func KnownSchedule(asset string) bool {
	_, ok := assetSchedules[asset]
	return ok
}

// WithinTradingWindow reports whether `asset` may be traded at `now`. Unknown assets, and
// an empty asset, return false. The time is converted to UTC internally so a caller in
// WAT (+01:00) cannot widen the window by passing a local time.
func WithinTradingWindow(asset string, now time.Time) bool {
	switch assetSchedules[asset] {
	case ScheduleCrypto24x7:
		return true
	case ScheduleForexFiveByFive:
		t := now.UTC()
		switch t.Weekday() {
		case time.Saturday:
			return false
		case time.Sunday:
			return t.Hour() >= forexSundayReopenUTC
		case time.Friday:
			return t.Hour() < forexFridayCloseUTC
		default: // Mon–Thu; the reopen edge is already handled by the Sunday test above.
			return true
		}
	default:
		return false
	}
}
