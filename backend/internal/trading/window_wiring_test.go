package trading

// Keeps two lists that must move together: the assets the risk engine is willing to trade,
// and the assets the market-data layer has a calendar for.

import (
	"testing"

	"spotlight/backend/internal/trading/marketdata"
)

// An allowed asset with no declared schedule fails closed — marketdata.WithinTradingWindow
// answers false, so it can never trade. That is the safe direction, but it is also silently
// wrong: someone adding a symbol to Limits.AllowedAssets would see a permanently refused
// strategy and no error explaining why. Better a loud test than a quiet dead instrument.
func TestEveryAllowedAssetHasADeclaredCalendar(t *testing.T) {
	limits, _, _, _, _ := serverPolicy()
	if len(limits.AllowedAssets) == 0 {
		t.Fatal("Limits.AllowedAssets is empty, so this guard would prove nothing")
	}
	for _, a := range limits.AllowedAssets {
		if !marketdata.KnownSchedule(a) {
			t.Errorf("%q is tradeable per risk.Limits but has no marketdata schedule, so the window veto denies it forever", a)
		}
	}
}

// serverPolicy is the single source for risk/committee config and must stay caller-independent:
// a request body that could relax a limit would undo every guard above it. Pinned because the
// whole design rests on this function ignoring its (nonexistent) inputs.
func TestServerPolicyIsCallerIndependent(t *testing.T) {
	limits, ldr, circuit, comm, targetVol := serverPolicy()
	if limits.MaxPositionKobo <= 0 || limits.MaxDailyLossKobo <= 0 {
		t.Errorf("position/loss caps must be positive, got %+v", limits)
	}
	if limits.MinConfidenceBps <= 0 || limits.MinConfidenceBps > 10_000 {
		t.Errorf("MinConfidenceBps = %d, want a real bps floor", limits.MinConfidenceBps)
	}
	if !(ldr.ReduceAtBps < ldr.HedgeAtBps && ldr.HedgeAtBps < ldr.FlatAtBps && ldr.FlatAtBps < ldr.HaltAtBps) {
		t.Errorf("drawdown ladder must tighten monotonically, got %+v", ldr)
	}
	if circuit.MaxConsecutiveLosses <= 0 || comm.QuorumBps <= 0 || !comm.RequireSupervisor {
		t.Errorf("breakers/quorum must be armed and supervised, got %+v %+v", circuit, comm)
	}
	if targetVol <= 0 {
		t.Errorf("TargetVolBps = %d, want a positive server-side vol target", targetVol)
	}
}
