package settlement_test

// WP-D's half of design D-15, written where the arithmetic lives.
//
// Pooling is not allowed a second money formula, so what makes a pooled settle
// correct must be provable from the ONE formula Settle moves money by:
// ComputeLegs with ProviderPct=1.0, PlatformPct=0, RiderPct=0 and the two fixed
// legs holding whole kobo (ServiceFeeKobo = that participant's allocated
// commission, TipKobo = A's released share of the fare). These tests pin that
// parameterisation against the real function — including the two ways it could
// quietly go wrong: Split.Validate refusing the shape, and the percentage terms
// being non-zero.

import (
	"testing"

	"spotlight/backend/internal/finance/settlement"
)

// poolSplit is the D-15 shape: the driver takes the remainder, the platform's cut
// is the fixed service fee, and A's released fare share is the fixed rider leg.
func poolSplit(riderID *string, commissionKobo, releaseKobo int64) settlement.Split {
	return settlement.Split{
		ProviderID:     "driver-1",
		ProviderPct:    1.0,
		PlatformPct:    0,
		RiderPct:       0,
		RiderID:        riderID,
		ServiceFeeKobo: commissionKobo,
		TipKobo:        releaseKobo,
	}
}

func TestPoolingSplitIsValidForTheEngine(t *testing.T) {
	rider := "rider-a"
	for name, sp := range map[string]settlement.Split{
		"joiner, no rider leg":  poolSplit(nil, 12_345, 0),
		"primary, with release": poolSplit(&rider, 12_345, 98_765),
		"zero commission":       poolSplit(nil, 0, 0),
		"all commission":        poolSplit(&rider, 100_000, 0),
	} {
		if err := sp.Validate(); err != nil {
			t.Errorf("%s: Validate: %v (ProviderPct 1.0 + PlatformPct 0 + RiderPct 0 must sum to 1.0)", name, err)
		}
	}
	// The rule Validate exists for: a fixed rider leg needs a rider to attribute it
	// to. That is exactly why A's released share rides the rider leg instead of a
	// fourth account (D-15), and why a joiner must NOT carry one.
	bad := poolSplit(nil, 0, 1)
	if err := bad.Validate(); err == nil {
		t.Error("a release with no rider was accepted — the money would have no account")
	}
}

// TestPoolingLegsAreExactlyTheFixedLegs is the identity D-15 rests on: with the
// percentage terms at 0, the platform leg IS the allocated commission, the rider
// leg IS the released share, and the provider leg is the remainder — so a pool's
// provider legs sum to gross − commission_locked with no residue for anyone to
// round away.
func TestPoolingLegsAreExactlyTheFixedLegs(t *testing.T) {
	rider := "rider-a"
	cases := []struct {
		name                   string
		total, commission, rel int64
		riderID                *string
		provider, platform     int64
	}{
		{"joiner owes 450000, fee 80000", 450_000, 80_000, 0, nil, 370_000, 80_000},
		{"joiner owes 1, fee 1", 1, 1, 0, nil, 0, 1},
		{"joiner owes 1, fee 0", 1, 0, 0, nil, 1, 0},
		// A funded the whole fare F; she is charged her share and gets the rest back.
		{"primary F=1000000 fee 80000 release 250000", 1_000_000, 80_000, 250_000, &rider, 670_000, 80_000},
		{"primary F=1000000 fee 0 release 0", 1_000_000, 0, 0, &rider, 1_000_000, 0},
	}
	for _, c := range cases {
		legs, err := settlement.ComputeLegs(c.total, poolSplit(c.riderID, c.commission, c.rel))
		if err != nil {
			t.Fatalf("%s: ComputeLegs: %v", c.name, err)
		}
		if legs.ProviderKobo != c.provider {
			t.Errorf("%s: provider = %d, want %d", c.name, legs.ProviderKobo, c.provider)
		}
		if legs.PlatformKobo != c.platform {
			t.Errorf("%s: platform = %d, want the allocated commission %d", c.name, legs.PlatformKobo, c.platform)
		}
		wantRider := int64(0)
		if c.riderID != nil {
			wantRider = c.rel
		}
		if legs.RiderKobo != wantRider {
			t.Errorf("%s: rider = %d, want %d", c.name, legs.RiderKobo, wantRider)
		}
		if got := legs.ProviderKobo + legs.PlatformKobo + legs.RiderKobo; got != c.total {
			t.Errorf("%s: legs sum to %d, want the escrowed total %d (residual %d)", c.name, got, c.total, got-c.total)
		}
	}
}

// TestPoolingLegsFailClosedOnOversizedCommission: a per-participant allocation
// bigger than that participant owes would pay the platform money the pool never
// locked. ComputeLegs refuses before Settle can post it.
func TestPoolingLegsFailClosedOnOversizedCommission(t *testing.T) {
	if _, err := settlement.ComputeLegs(100_000, poolSplit(nil, 100_001, 0)); err == nil {
		t.Error("a commission larger than the escrowed total was accepted")
	}
	rider := "rider-a"
	if _, err := settlement.ComputeLegs(100_000, poolSplit(&rider, 20_000, 90_000)); err == nil {
		t.Error("a release plus commission exceeding the escrowed fare was accepted")
	}
}

// TestPoolingLegsStayExactForEverySmallTotal is the exhaustive version of D-15's
// "integer-exact, zero residual" claim. ComputeLegs already makes the provider leg
// the remainder, so the legs always sum to the escrow; what pinning the percentages
// to 0 buys is that the PLATFORM leg equals the kobo the pooling engine allocated,
// by construction rather than by agreeing with a float truncation. Sweep every small
// fare against every legal commission and the release that follows from it.
func TestPoolingLegsStayExactForEverySmallTotal(t *testing.T) {
	rider := "rider-a"
	for total := int64(1); total <= 600; total++ {
		for fee := int64(0); fee <= total; fee++ {
			// A's released share is capped by what is left after her commission; a
			// joiner carries none, so both halves of the release axis are covered.
			for _, release := range []int64{0, fee, total - fee, total} {
				if release > total-fee {
					continue
				}
				for _, rid := range []*string{nil, &rider} {
					if rid == nil && release > 0 {
						continue // a joiner has no rider account to release to (D-15)
					}
					legs, err := settlement.ComputeLegs(total, poolSplit(rid, fee, release))
					if err != nil {
						t.Fatalf("total %d fee %d release %d: %v", total, fee, release, err)
					}
					if legs.ProviderKobo != total-fee-legs.RiderKobo {
						t.Fatalf("total %d fee %d release %d: provider %d != escrow minus the fixed legs",
							total, fee, release, legs.ProviderKobo)
					}
					if legs.ProviderKobo+legs.PlatformKobo+legs.RiderKobo != total {
						t.Fatalf("total %d fee %d release %d: legs %d+%d+%d != escrow %d",
							total, fee, release, legs.ProviderKobo, legs.PlatformKobo, legs.RiderKobo, total)
					}
					if legs.ProviderKobo < 0 {
						t.Fatalf("total %d fee %d release %d: negative driver leg %d", total, fee, release, legs.ProviderKobo)
					}
				}
			}
		}
	}
	// The divergence, for the record: 8% of 219 kobo is 17.52, so the percentage
	// route hands the platform int64-truncated 17 while pooling.Prorate rounds the
	// same cut to 18. Logged, not asserted — an exact percentage path would be an
	// improvement, and D-15 already sidesteps it.
	pct, err := settlement.ComputeLegs(219, settlement.Split{ProviderID: "d", ProviderPct: 0.92, PlatformPct: 0.08})
	if err != nil {
		t.Fatalf("percentage baseline: %v", err)
	}
	fixed, err := settlement.ComputeLegs(219, poolSplit(nil, 18, 0))
	if err != nil {
		t.Fatalf("pooling shape: %v", err)
	}
	t.Logf("219 kobo at 8%%: percentage route gives platform=%d, the fixed-leg route gives the engine's 18 as platform=%d",
		pct.PlatformKobo, fixed.PlatformKobo)
	if pct.PlatformKobo == fixed.PlatformKobo {
		t.Log("the two routes agree on this total; they do not on every total")
	}
}
