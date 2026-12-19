package marketdata

// Guards for the "never trade on suspect data" rule (risk/gate.go circuit breakers,
// runbook §6/§9). These tests exist because the deployed POST /api/v1/trading/evaluate
// took its price series from the request body and nothing ever classified it, so a
// physically impossible series (price 0 or negative) produced approved:true.

import (
	"math"
	"testing"
)

func uptrend(n int) []float64 {
	s := make([]float64, n)
	for i := range s {
		s[i] = 100 + float64(i)
	}
	return s
}

func TestCheckAcceptsPhysicallyValidSeries(t *testing.T) {
	for _, tc := range []struct {
		name   string
		prices []float64
	}{
		{"calm uptrend", uptrend(60)},
		{"calm downtrend", func() []float64 {
			s := uptrend(60)
			for i, v := range s {
				s[i] = 200 - v + 100
			}
			return s
		}()},
		{"volatile but real", func() []float64 {
			s := make([]float64, 60)
			for i := range s {
				s[i] = 100 * math.Exp(math.Sin(float64(i)/3)*0.2)
			}
			return s
		}()},
	} {
		if r := Check(tc.prices); r.PriceAnomaly {
			t.Errorf("%s: valid market data flagged as anomaly: %s", tc.name, r.Reason)
		}
	}
}

func TestCheckRefusesNonPositivePrices(t *testing.T) {
	for _, bad := range []float64{0, -0.0001, -50} {
		s := append(uptrend(60), bad)
		r := Check(s)
		if !r.PriceAnomaly {
			t.Errorf("price %v is not a possible market print but passed sanity (bars=%d)", bad, r.Bars)
		}
	}
	// A zero in the middle is caught the same way as one at the end.
	s := uptrend(60)
	s[30] = 0
	if r := Check(s); !r.PriceAnomaly {
		t.Error("zero price at index 30 passed sanity")
	}
	// Degenerate lengths must be refused by the positivity rule itself, not by the
	// bar-to-bar jump rule. Mutation-proving showed a single {0} series slips past a
	// weakened `p < 0` check, because with no previous bar there is no jump to flag.
	for _, one := range [][]float64{{0}, {-1}, {0, 0}, {100}} {
		r := Check(one)
		if one[0] <= 0 && !r.PriceAnomaly {
			t.Errorf("Check(%v) = clean, want a non-positive price refused", one)
		}
	}
}

func TestCheckRefusesNonFinitePrices(t *testing.T) {
	for _, bad := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		s := append(uptrend(60), bad)
		if r := Check(s); !r.PriceAnomaly {
			t.Errorf("non-finite price %v passed sanity", bad)
		}
	}
}

func TestCheckRefusesBadPrintOutlier(t *testing.T) {
	// A 100x one-bar jump is a bad print, not a market.
	s := uptrend(60)
	s[59] = s[58] * 100
	if r := Check(s); !r.PriceAnomaly {
		t.Error("100x one-bar jump passed sanity")
	}
	// A 2x move (a real, if violent, crypto bar) must NOT be vetoed: the guard
	// exists for impossible data, not for volatility.
	calm := uptrend(60)
	calm[59] = calm[58] * 2
	if r := Check(calm); r.PriceAnomaly {
		t.Errorf("2x one-bar move vetoed as anomaly (%s) — outlier threshold is too tight", r.Reason)
	}
}

func TestCheckReportsBarCount(t *testing.T) {
	if r := Check(uptrend(7)); r.Bars != 7 {
		t.Fatalf("Bars = %d, want 7", r.Bars)
	}
	if r := Check(nil); r.Bars != 0 {
		t.Fatalf("Bars on empty = %d, want 0", r.Bars)
	}
}

func TestLiquidityScoreMustBeBps(t *testing.T) {
	for _, ok := range []int64{0, 1, 8000, 10_000} {
		if !LiquidityOK(ok) {
			t.Errorf("LiquidityOK(%d) = false, want true", ok)
		}
	}
	for _, bad := range []int64{-1, 10_001, math.MaxInt64} {
		if LiquidityOK(bad) {
			t.Errorf("LiquidityOK(%d) = true, want false (bps is 0..10000)", bad)
		}
	}
}
