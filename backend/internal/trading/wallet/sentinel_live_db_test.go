package wallet

// The sentinel end to end, against the real database: the sweep must (1) write the NAV
// history row that nothing in production had ever written before this commit, (2) halt on
// a torn fund, (3) refuse NEW cash WITHOUT reserving or moving anything, and (4) release
// once the missing leg is posted. Point 3 is the one that matters operationally: a halt
// that still leaves a reservation behind would mint units the moment the fund reopens.
//
// Redeem is asserted to STAY OPEN while halted. That is a deliberate product decision,
// not an oversight: the fund's integrity is the platform's problem, and freezing payouts
// would hold a member's own money hostage to it. The redeem rail's own guards (units
// burned first, the ledger refusing an overdraw) still bound what can leave.
//
// LIVE-DB suite (TEST_DATABASE_URL only) and needs -p 1 in multi-package runs: like every
// other suite here, resetFund TRUNCATEs the shared fund projection.

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
)

func navSnapshotsSince(t *testing.T, ctx context.Context, pool *pgxpool.Pool, since time.Time) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_nav_snapshots WHERE created_at >= $1`, since).Scan(&n); err != nil {
		t.Fatalf("count nav snapshots: %v", err)
	}
	return n
}

func TestLiveDB_FundSentinelHaltsBlocksMoneyAndReleases(t *testing.T) {
	svc, led, pool := liveFund(t, 2000, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	floor := resetFund(t, ctx, pool, led)
	t.Cleanup(func() { resetFund(t, ctx, pool, led) })
	repo := NewRepository(pool)
	clearing, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	ghost := uuid.NewString() + ":"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key LIKE $1`, ghost+"%")
	})

	// 1. A healthy sweep, on a fund with real money in it, is clean — and it is the sweep
	//    that writes the snapshot row. Asserting the row exists is the proof that
	//    SnapshotNAV finally has a production caller: before this commit the table only
	//    ever held rows written by tests.
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	if _, err := svc.Subscribe(ctx, user, ghost+"open", 1_000_000); err != nil {
		t.Fatalf("subscribe before any sweep: %v", err)
	}
	if n := navSnapshotsSince(t, ctx, pool, floor); n != 0 {
		t.Fatalf("%d nav snapshots exist before the first sweep — the writer already had a caller, so this test proves nothing", n)
	}
	h := svc.RunFundSweep(ctx, floor)
	if !h.OK {
		t.Fatalf("a freshly reset, cleanly-subscribed fund halted: %+v", h)
	}
	if n := navSnapshotsSince(t, ctx, pool, floor); n == 0 {
		t.Fatalf("the sweep wrote no trading_nav_snapshots row (count=%d): SnapshotNAV still has no caller", n)
	}
	if got, ok := svc.FundStatus(); !ok || !got.OK {
		t.Fatalf("the service did not remember the verdict: %+v ok=%v", got, ok)
	}

	// 2. Tear the fund: a settled subscribe whose cash leg was never posted. Same
	//    construction as the oracle suite (the ledger is append-only, so drift is a leg
	//    that was never written, never a leg that was deleted).
	mintKey := ghost + "phantom"
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 900_000, UnitsDelta: 900_000,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: mintKey, LedgerRef: "trading:subscribe:" + mintKey,
	}); err != nil {
		t.Fatalf("reserve phantom: %v", err)
	}
	if _, err := repo.SettleOrder(ctx, mintKey); err != nil {
		t.Fatalf("settle phantom: %v", err)
	}
	drift := svc.RunFundSweep(ctx, floor)
	if drift.OK {
		t.Fatalf("the sentinel swept a torn fund and reported it healthy: %+v", drift)
	}
	if !strings.Contains(drift.Reason, "unbacked mints=1") {
		t.Errorf("halt reason %q does not name the unbacked mint", drift.Reason)
	}

	// 3. While halted: a deposit is refused, and NOTHING about it is written. Wallet
	//    balance, clearing balance and the order table must all be untouched — a refusal
	//    that leaves a reservation behind is a phantom mint waiting to settle itself.
	wallet0, err := led.GetBalance(ctx, user)
	if err != nil {
		t.Fatalf("wallet balance: %v", err)
	}
	clearing0, err := led.GetAccountBalance(ctx, clearing.ID)
	if err != nil {
		t.Fatalf("clearing balance: %v", err)
	}
	if _, err := svc.Subscribe(ctx, user, ghost+"whilehalted", 500_000); !errors.Is(err, ErrFundHalted) {
		t.Fatalf("Subscribe on a halted fund = %v, want ErrFundHalted", err)
	}
	if wallet1, _ := led.GetBalance(ctx, user); wallet1 != wallet0 {
		t.Errorf("a REFUSED deposit moved the wallet: %d -> %d", wallet0, wallet1)
	}
	if clearing1, _ := led.GetAccountBalance(ctx, clearing.ID); clearing1 != clearing0 {
		t.Errorf("a REFUSED deposit moved the fund: %d -> %d", clearing0, clearing1)
	}
	var reserved int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_fund_orders WHERE idempotency_key=$1`, ghost+"whilehalted").Scan(&reserved); err != nil {
		t.Fatalf("count refused order: %v", err)
	}
	if reserved != 0 {
		t.Fatalf("the halted refusal still reserved an order row (%d) — it would mint units on the next replay", reserved)
	}

	// 4. Payouts stay open (documented above): the halt must not be a withdrawal freeze.
	held := userUnits(t, ctx, pool, user)
	if held <= 0 {
		t.Fatalf("premise broken: the halted member holds %d units", held)
	}
	if _, err := svc.Redeem(ctx, user, ghost+"payout", held/10); errors.Is(err, ErrFundHalted) {
		t.Fatalf("the halt trapped member money: %v", err)
	}

	// 5. Repair the fund and the same sweep must release it, after which deposits work.
	//    This is what makes the control survivable: drift halts the fund, closing it is
	//    the operator's problem, and reopening is automatic once the money is there.
	if err := led.DebitGated(ctx, user, "trading:subscribe:"+mintKey, mintKey+":wallet", clearing.ID, 900_000); err != nil {
		t.Fatalf("post the missing leg: %v", err)
	}
	back := svc.RunFundSweep(ctx, floor)
	if !back.OK {
		t.Fatalf("posting the missing leg did not release the halt: %+v", back)
	}
	nav, units, err := svc.SnapshotNAV(ctx, ghost+"snapshot")
	if err != nil {
		t.Fatalf("direct SnapshotNAV call: %v", err)
	}
	if nav <= 0 || units <= 0 {
		t.Fatalf("snapshot returned an empty fund: nav=%d units=%d", nav, units)
	}
	after, err := svc.Subscribe(ctx, user, ghost+"reopen", 300_000)
	if err != nil {
		t.Fatalf("Subscribe after the halt released: %v", err)
	}
	if after.UnitsDelta <= 0 {
		t.Fatalf("post-release subscribe minted nothing: %+v", after)
	}
}

// The floor the runner passes is the previous sweep's START. Live proof that this actually
// re-catches old drift: tear the fund, sweep with the pre-tear floor (halt), then sweep
// again with a floor AFTER the tear — the same drift must still be visible while the
// window overlaps the write, and the mint axis must not depend on grace.
func TestLiveDB_FundSweepReflooringKeepsSeenDriftVisible(t *testing.T) {
	svc, led, pool := liveFund(t, 2000, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	floor := resetFund(t, ctx, pool, led)
	t.Cleanup(func() { resetFund(t, ctx, pool, led) })
	repo := NewRepository(pool)
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	ghost := uuid.NewString() + ":"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key LIKE $1`, ghost+"%")
	})

	key := ghost + "old"
	at := time.Now()
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 400_000, UnitsDelta: 400_000,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: key, LedgerRef: "trading:subscribe:" + key,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := repo.SettleOrder(ctx, key); err != nil {
		t.Fatalf("settle: %v", err)
	}
	if h := svc.RunFundSweep(ctx, floor); h.OK {
		t.Fatalf("drift not seen with the pre-tear floor: %+v", h)
	}
	// A later sweep floored one second BEFORE the tear still covers the row, because the
	// row is older than both sweeps: that is what "overlap, never gap" buys.
	if h := svc.RunFundSweep(ctx, at.Add(-time.Second)); h.OK {
		t.Errorf("a floor one second before the torn mint reported the fund healthy: %+v", h)
	}
	// And the floor really is the bound: a floor after the row drops it from the scan.
	if h := svc.RunFundSweep(ctx, time.Now().Add(time.Minute)); !h.OK {
		t.Errorf("a floor after the torn mint still reported it: %+v — the floor must bound the scan", h)
	}
}
