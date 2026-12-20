package marketdata

// Guards for the trading-window rule. risk.CheckLimits can veto with
// OUTSIDE_TRADING_HOURS (quant/risk/gate.go) and veto_test.go proves it fires — but the
// deployed handler passed WithinWindow: true unconditionally, so on the live route the
// veto was structurally unreachable. Same defect class as the PriceAnomaly breaker:
// a guard that exists, is tested, and never receives an input.

import (
	"testing"
	"time"
)

// utc is a shorthand so the boundary table reads as dates, not layouts.
func utc(y int, mo time.Month, d, hh, mm int) time.Time {
	return time.Date(y, mo, d, hh, mm, 0, 0, time.UTC)
}

func TestCryptoTradesAroundTheClock(t *testing.T) {
	// Perpetual futures trade continuously, and the weekend is exactly when a dead FX
	// feed would otherwise be laundered as a fresh price.
	sat := utc(2026, time.December, 19, 3, 0)
	sun := utc(2026, time.December, 20, 23, 30)
	for _, a := range []string{"BTC", "ETH"} {
		for _, now := range []time.Time{sat, sun} {
			if !WithinTradingWindow(a, now) {
				t.Errorf("%s at %s: window closed, want open (crypto is 24/7)", a, now.Format(time.RFC3339))
			}
		}
	}
}

func TestForexIsClosedOverTheWeekend(t *testing.T) {
	for _, tc := range []struct {
		name string
		now  time.Time
		want bool
	}{
		{"weekday noon", utc(2026, time.December, 17, 12, 0), true},
		{"friday afternoon", utc(2026, time.December, 18, 18, 0), true},
		// The New York close is 17:00 local, which is 21:00Z under EDT and 22:00Z under
		// EST. Closing at the EARLIER of the two is the conservative choice: the server
		// never calls a shut market open. Symmetrically it reopens at the LATER.
		{"friday ny close (edt)", utc(2026, time.December, 18, 21, 0), false},
		{"saturday", utc(2026, time.December, 19, 12, 0), false},
		{"sunday before reopen", utc(2026, time.December, 20, 21, 59), false},
		{"sunday after the latest possible reopen", utc(2026, time.December, 20, 22, 0), true},
		{"monday morning", utc(2026, time.December, 21, 6, 0), true},
	} {
		for _, a := range []string{"EURUSD", "GBPUSD"} {
			if got := WithinTradingWindow(a, tc.now); got != tc.want {
				t.Errorf("%s/%s at %s: window = %t, want %t", a, tc.name, tc.now.Format(time.RFC3339), got, tc.want)
			}
		}
	}
}

// An asset with no declared schedule must fail closed rather than default to "always
// open" — otherwise the day someone adds a symbol to Limits.AllowedAssets is the day the
// window veto silently stops applying to it.
func TestUnknownAssetFailsClosed(t *testing.T) {
	for _, a := range []string{"", "btc", "XAUUSD", "BTCUSDT", "EUR USD"} {
		if WithinTradingWindow(a, utc(2026, time.December, 17, 12, 0)) {
			t.Errorf("asset %q has no declared schedule but the window reported open", a)
		}
	}
}
