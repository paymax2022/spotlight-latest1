package risk

// Circuit coverage: the difference between "this breaker watched and saw nothing" and
// "nothing was watching".
//
// Every axis in CircuitInputs is a *claim that somebody measured something*. A zero in a
// field nobody wrote reads as "no loss streak, no slippage, feed fresh" — the same
// zero-versus-unknown confusion the fund's money windows had, and it is worse here because
// the policy declares four numeric thresholds while this build can only observe one of
// them: there are no venue fills, so a losing trade is not a thing the server knows about,
// and there is no point-in-time quote feed, so the age of a price series is not a thing it
// can check either.
//
// These tests pin two rules:
//   - an unmeasured axis is REPORTED and never trips (no invented veto);
//   - a measured axis is never reported, and a non-zero value always counts as measured, so
//     adding the mask can only ever *reveal* a gap — it can never hide a trip.

import "testing"

// deployedCircuit mirrors serverPolicy()'s circuit thresholds in internal/trading: four
// declared breakers. It is duplicated here rather than imported because the risk package
// cannot depend on the handler; circuit_coverage_pin_test.go in internal/trading asserts
// the two stay identical.
func deployedCircuit() CircuitConfig {
	return CircuitConfig{MaxConsecutiveLosses: 5, MaxLossRateBps: 6000, MaxSlippageBps: 50, MaxVolSpikeBps: 20_000}
}

func TestCircuitUnmeasuredNamesTheAxesThePolicyDeclares(t *testing.T) {
	got := Codes(CircuitUnmeasured(CircuitInputs{Observed: SeriesOnly}, deployedCircuit()))
	want := []string{"DATA_STALE", "CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE"}
	if len(got) != len(want) {
		t.Fatalf("unmeasured = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("unmeasured = %v, want %v", got, want)
		}
	}
	// The volatility axis IS observable from a posted series, so it must not appear.
	for _, c := range got {
		if c == "VOL_SPIKE" {
			t.Errorf("VOL_SPIKE reported unmeasured, but the pipeline derives it from the series")
		}
	}
}

// A threshold of zero disables a breaker (see EvalCircuitBreakers). A disabled breaker is a
// decision, not a gap, so reporting it would bury the real holes under noise.
func TestCircuitUnmeasuredIsSilentForDisabledThresholds(t *testing.T) {
	// A threshold of zero disables its breaker, so its absent input is a choice and not a gap.
	numerics := map[string]bool{"CONSECUTIVE_LOSSES": true, "LOSS_RATE": true, "ABNORMAL_SLIPPAGE": true, "VOL_SPIKE": true}
	for _, c := range Codes(CircuitUnmeasured(CircuitInputs{Observed: SeriesOnly}, CircuitConfig{MaxVolSpikeBps: 20_000})) {
		if numerics[c] {
			t.Errorf("a numeric axis with a zero threshold was reported as a gap: %v", c)
		}
	}
	// And with every threshold disabled but nothing observed, only the two always-declared
	// boolean axes remain — they have no threshold to turn them off.
	all := CircuitFeedAge | CircuitPriceSanity | CircuitLossStreak | CircuitLossRate | CircuitSlippage | CircuitVolSpike
	if got := Codes(CircuitUnmeasured(CircuitInputs{Observed: all}, CircuitConfig{})); len(got) != 0 {
		t.Errorf("an observed build with no thresholds reported: %v", got)
	}
}

// The fail-open guard: a caller that writes a number but forgets the mask must still trip,
// and must not be listed as unobserved. Adding the mask can only reveal gaps.
func TestNonZeroInputCountsAsMeasuredEvenWithoutTheMask(t *testing.T) {
	in := CircuitInputs{ConsecutiveLosses: 7, RecentLossRateBps: 8000, ObservedSlippageBps: 120, VolSpikeRatioBps: 30_000}
	trips := Codes(EvalCircuitBreakers(in, deployedCircuit()))
	for _, want := range []string{"CONSECUTIVE_LOSSES", "LOSS_RATE", "ABNORMAL_SLIPPAGE", "VOL_SPIKE"} {
		if !slicesContains(trips, want) {
			t.Errorf("unmasked but non-zero input did not trip %s: %v", want, trips)
		}
	}
	// Nothing numeric may appear. Both booleans do, because this input claims neither check —
	// which is the true reading of an unmasked caller, not a bug in the rule.
	if got := Codes(CircuitUnmeasured(in, deployedCircuit())); len(got) != 2 || got[0] != "DATA_STALE" || got[1] != "PRICE_ANOMALY" {
		t.Errorf("measured-by-value axes still reported unmeasured: %v", got)
	}
	// The half that the tripping case above cannot prove. Every one of these values is non-zero but
	// UNDER its cap, so nothing trips and the only thing marking the axis as watched is the value
	// itself. A rule that read only the mask would tell this caller their loss streak was never
	// measured — a false gap, which is the same illusion in the opposite direction and the reason
	// the census mutant that deletes "|| nonzero" had to be caught here rather than above.
	sub := CircuitInputs{ConsecutiveLosses: 1, RecentLossRateBps: 200, ObservedSlippageBps: 5, VolSpikeRatioBps: 300}
	if trips := Codes(EvalCircuitBreakers(sub, deployedCircuit())); len(trips) != 0 {
		t.Fatalf("premise: sub-threshold values must trip nothing, got %v", trips)
	}
	if got := Codes(CircuitUnmeasured(sub, deployedCircuit())); len(got) != 2 || got[0] != "DATA_STALE" || got[1] != "PRICE_ANOMALY" {
		t.Errorf("sub-threshold measurements reported as gaps: %v", got)
	}
}

// The invariant the whole mechanism rests on, walked exhaustively rather than sampled: for any
// combination of values, thresholds and claims, an axis is EITHER tripped, unmeasured, or clean —
// never two of the three. Mutant M5 (deleting the `!a.tripped()` guard in CircuitUnmeasured)
// survives the census for a reason worth recording: this loop is the proof that it cannot be
// reached, because tripping requires a value above a positive cap, which is a non-zero value,
// which `measured` already counts as observed. The guard is redundancy, not behaviour — and it
// earns its place the moment the non-zero rule is removed as well (mutant M11), which is when the
// two clauses stop being equivalent and a tripped breaker would be reported as never watched.
func TestAnAxisIsAlwaysInExactlyOneState(t *testing.T) {
	values := []int{0, 1, 5, 6, 50, 6000, 30_000}
	declared := CircuitDeclared(deployedCircuit())
	for _, cl := range values {
		for _, lr := range values {
			for _, sl := range values {
				for _, vs := range values {
					for _, stale := range []bool{false, true} {
						for _, anomaly := range []bool{false, true} {
							for mask := CircuitField(0); mask < 64; mask++ {
								in := CircuitInputs{
									ConsecutiveLosses: cl, RecentLossRateBps: Bps(lr),
									ObservedSlippageBps: Bps(sl), VolSpikeRatioBps: Bps(vs),
									DataStale: stale, PriceAnomaly: anomaly, Observed: mask,
								}
								trips := Codes(EvalCircuitBreakers(in, deployedCircuit()))
								gaps := Codes(CircuitUnmeasured(in, deployedCircuit()))
								for _, c := range trips {
									if slicesContains(gaps, c) {
										t.Fatalf("%s is both a trip and a gap: in=%+v trips=%v gaps=%v", c, in, trips, gaps)
									}
								}
								// A gap must be a breaker the policy actually declared.
								for _, c := range gaps {
									if !slicesContains(declared, c) {
										t.Fatalf("gap %s is not a declared breaker: %+v", c, in)
									}
								}
							}
						}
					}
				}
			}
		}
	}
}

func TestUnmeasuredAxesNeverTripAndTripsNeverReadAsUnmeasured(t *testing.T) {
	// Loss streak measured (and over its cap), slippage never observed.
	in := CircuitInputs{ConsecutiveLosses: 9, Observed: CircuitLossStreak | CircuitVolSpike, VolSpikeRatioBps: 100}
	trips := Codes(EvalCircuitBreakers(in, deployedCircuit()))
	if !slicesContains(trips, "CONSECUTIVE_LOSSES") {
		t.Fatalf("observed loss streak did not trip: %v", trips)
	}
	if slicesContains(trips, "ABNORMAL_SLIPPAGE") {
		t.Errorf("an unobserved axis tripped a veto: %v — reporting must not invent a refusal", trips)
	}
	got := Codes(CircuitUnmeasured(in, deployedCircuit()))
	for _, c := range got {
		if slicesContains(trips, c) {
			t.Errorf("%s reported both tripped and unmeasured: trips=%v unmeasured=%v", c, trips, got)
		}
	}
	if !slicesContains(got, "ABNORMAL_SLIPPAGE") || !slicesContains(got, "LOSS_RATE") {
		t.Errorf("unobserved axes not reported: %v", got)
	}
}

// A boolean has no zero/unknown ambiguity: only somebody who looked can set it true.
func TestASetBoolIsAlwaysObserved(t *testing.T) {
	stale := CircuitInputs{DataStale: true, Observed: SeriesOnly}
	if got := Codes(CircuitUnmeasured(stale, deployedCircuit())); slicesContains(got, "DATA_STALE") {
		t.Errorf("a caller that declared the feed stale was told it never checked: %v", got)
	}
	if !slicesContains(Codes(EvalCircuitBreakers(stale, deployedCircuit())), "DATA_STALE") {
		t.Errorf("DataStale=true did not trip")
	}
	// Observed AND fresh: the bit says a feed-age check ran, so the axis drops off the report.
	fresh := CircuitInputs{Observed: SeriesOnly | CircuitFeedAge}
	if got := Codes(CircuitUnmeasured(fresh, deployedCircuit())); slicesContains(got, "DATA_STALE") {
		t.Errorf("a checked-and-fresh feed still reported unmeasured: %v", got)
	}
}

// The exit condition: this report is a statement about the build, not a permanent truth. A
// caller that observes everything leaves nothing to say.
func TestAFullyObservedBuildReportsNoGaps(t *testing.T) {
	in := CircuitInputs{
		Observed:         SeriesOnly | CircuitLossStreak | CircuitLossRate | CircuitSlippage | CircuitFeedAge,
		VolSpikeRatioBps: 100,
	}
	if got := Codes(CircuitUnmeasured(in, deployedCircuit())); len(got) != 0 {
		t.Errorf("an observed build still reported gaps: %v", got)
	}
}

func slicesContains(s []string, v string) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}
