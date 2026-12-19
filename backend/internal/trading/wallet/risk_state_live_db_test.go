package wallet

// FundRiskState is the fund's own answer to "how much is there, and how much was there
// at the best". The risk engine needs it because position caps and the drawdown ladder
// are defined against REAL equity: /evaluate sized every order against a constant
// ₦1,000,000 notional, so a fund holding ₦50,000 was reported as approving a ₦250,000
// position — a 5x breach of its own MaxPositionFracBps cap, presented to a member as a
// clean risk approval.
//
// LIVE-DB suite: skipped unless TEST_DATABASE_URL is set, with NO fallback to
// DATABASE_URL (the root .env points at the PRODUCTION Supabase pooler). Like every
// live suite here it needs `-p 1` in multi-package runs (resetFund TRUNCATEs the shared
// fund projection). Assertions are on relationships, not absolute AUM, because the
// trading clearing standing account is shared with other packages' suites.

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"spotlight/backend/internal/finance/ledger"
)

func TestLiveDB_FundRiskStateTracksRealEquity(t *testing.T) {
	svc, led, pool := liveFund(t, 0, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	resetFund(t, ctx, pool, led)
	// Leave the projection as we found it, too. Step 3 writes a 2x-par NAV snapshot, and
	// that row is the FUND's history, not this test's: /evaluate now sizes and de-risks
	// against the fund, so a later suite that reads the leftover peak sees a real ~50%
	// drawdown and refuses to trade. That is the guard working correctly on someone else's
	// data, which is exactly the kind of cross-suite poisoning worth cleaning up after.
	t.Cleanup(func() { resetFund(t, ctx, pool, led) })
	clearing, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}

	// 1. A fund with no holders has no capital. The caller must be able to tell that
	//    apart from "₦0 and trading", because sizing against zero would refuse every
	//    evaluation at the PAPER stage, which the runbook says is entered with no capital.
	st, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState on an empty fund: %v", err)
	}
	if st.TotalUnits != 0 || st.EquityKobo != 0 {
		t.Fatalf("empty fund state = %+v, want zero units and zero equity", st)
	}
	if st.HasCapital() {
		t.Fatalf("empty fund reports capital: %+v", st)
	}

	// 2. A deposit makes the state follow the ledger, and it must never invent a
	//    drawdown: subscribing mints at par, so equity == peak and the ladder is Normal.
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	run := uuid.NewString() + ":"
	if _, err := svc.Subscribe(ctx, user, run+"sub", 3_000_000); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	st, err = svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after subscribe: %v", err)
	}
	bal, err := led.GetAccountBalance(ctx, clearing.ID)
	if err != nil {
		t.Fatalf("clearing balance: %v", err)
	}
	if !st.HasCapital() || st.TotalUnits <= 0 {
		t.Fatalf("funded fund state = %+v, want capital", st)
	}
	// The mark must come from the ORDER JOURNAL. trading_nav_snapshots is NOT a dead table — the
	// fund sentinel writes it, once per sweep and again at boot, via SnapshotNAV (sentinel.go) — but
	// no suite in this file starts that loop, so a fund this test just reset still has zero rows.
	// That is why the guard below is a premise check rather than a description of reality: if some
	// other process has been sweeping, this test says so loudly instead of quietly crediting the
	// orders journal for observations it never read. PeakObservedNav reads BOTH series, and the
	// assertion after it is what proves the orders half is live.
	var snaps int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_nav_snapshots`).Scan(&snaps); err != nil {
		t.Fatalf("count snapshots: %v", err)
	}
	if snaps != 0 {
		t.Fatalf("premise is wrong: %d snapshot rows present, so a non-zero observation count would not prove the orders journal is read", snaps)
	}
	if st.Observations < 1 {
		t.Fatalf("FundRiskState saw %d marks after a settled subscribe: %+v", st.Observations, st)
	}
	// Equity is the fund's own cash, not a constant: the clearing account may hold
	// residue from other suites, so compare the funded amount as a floor.
	if st.EquityKobo < bal {
		t.Fatalf("equity %d is below the fund's clearing balance %d", st.EquityKobo, bal)
	}
	if st.PeakEquityKobo < st.EquityKobo {
		t.Fatalf("peak %d below equity %d — the ladder would read a negative drawdown", st.PeakEquityKobo, st.EquityKobo)
	}

	// 3. A recorded higher NAV becomes a real drawdown. This is the whole point: the
	//    ladder can only de-risk if the peak comes from stored history rather than from
	//    whatever the caller decided to pass.
	if _, err := NewRepository(pool).InsertNAVSnapshot(ctx, 2_000_000, st.TotalUnits, st.EquityKobo*2, st.EquityKobo*2, run+"snap"); err != nil {
		t.Fatalf("seed a peak snapshot: %v", err)
	}
	peak, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after snapshot: %v", err)
	}
	if peak.Observations <= st.Observations {
		t.Fatalf("snapshot not counted as an observation: before=%d after=%d", st.Observations, peak.Observations)
	}
	if peak.PeakEquityKobo <= peak.EquityKobo {
		t.Fatalf("a recorded NAV of 2x par must lift the peak above equity: %+v", peak)
	}
	// The drawdown must be the NAV-per-unit fall (50%), not an AUM artefact. A fund
	// that only gained subscribers has a rising AUM and a FLAT NAV; sizing the peak off
	// AUM would read inflows as profit and redemptions as losses.
	dd := float64(peak.PeakEquityKobo-peak.EquityKobo) / float64(peak.PeakEquityKobo) * 10_000
	if dd < 4_500 || dd > 5_500 {
		t.Fatalf("drawdown = %.0f bps, want ~5000 from a 2x-par peak", dd)
	}

	// 4. Redeeming must not fabricate a drawdown. Cash leaving the fund is not a loss,
	//    and an AUM-based peak would say otherwise.
	if _, err := svc.Redeem(ctx, user, run+"red", st.TotalUnits/2); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	after, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after redeem: %v", err)
	}
	if after.EquityKobo >= peak.EquityKobo {
		t.Fatalf("equity did not fall after a redemption: %+v", after)
	}
	// NAV per unit is unchanged by a redemption, so the drawdown percentage is unchanged.
	// This is the property that makes the peak safe to feed a hard risk veto.
	ddAfter := float64(after.PeakEquityKobo-after.EquityKobo) / float64(after.PeakEquityKobo) * 10_000
	if ddAfter < 4_500 || ddAfter > 5_500 {
		t.Fatalf("a redemption changed the measured drawdown to %.0f bps — the peak is AUM-based, not NAV-based", ddAfter)
	}

	// 5. An unreadable fund state must come back as an ERROR. /evaluate turns this error into
	//    a 503; if the service swallowed it and returned a zero-value, the handler would
	//    silently fall back to the paper constant — a guard that fails open is not a guard.
	badCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := svc.FundRiskState(badCtx); err == nil {
		t.Fatalf("FundRiskState on a cancelled context reported no error, so the caller cannot fail closed")
	}
}
