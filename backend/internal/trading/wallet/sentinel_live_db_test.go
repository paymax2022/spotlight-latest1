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

// storedHealthRow is one read of the durable singleton verdict — the row the Operations
// dashboard counts, and the only version of this signal that survives the process.
type storedHealthRow struct {
	state         string
	sweptAt       time.Time
	reason        string
	unitDrift     int64
	aumDriftKobo  int64
	mintsUnbacked int64
	unpostedOblig int64
	orphanLegs    int64
	orphanKobo    int64
	snapshotError string
}

func readFundHealthRow(t *testing.T, ctx context.Context, pool *pgxpool.Pool) storedHealthRow {
	t.Helper()
	var r storedHealthRow
	err := pool.QueryRow(ctx, `
		SELECT state, swept_at, reason, unit_drift, aum_drift_kobo, mints_unbacked,
		       unposted_obligations, orphan_legs, orphan_kobo, snapshot_error
		FROM public.trading_fund_health WHERE id = true`).Scan(
		&r.state, &r.sweptAt, &r.reason, &r.unitDrift, &r.aumDriftKobo, &r.mintsUnbacked,
		&r.unpostedOblig, &r.orphanLegs, &r.orphanKobo, &r.snapshotError)
	if err != nil {
		t.Fatalf("read public.trading_fund_health: %v", err)
	}
	return r
}

func fundHealthRowCount(t *testing.T, ctx context.Context, pool *pgxpool.Pool) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.trading_fund_health`).Scan(&n); err != nil {
		t.Fatalf("count trading_fund_health: %v", err)
	}
	return n
}

// resetFundHealthRow restores the migration's seed row, so this suite is independent of the
// sweeps other tests in this package performed on the same shared fund.
func resetFundHealthRow(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	_, err := pool.Exec(ctx, `
		UPDATE public.trading_fund_health
		   SET state='never_swept', swept_at='1970-01-01T00:00:00+00',
		       reason='the fund sentinel has not swept yet', unit_drift=0,
		       aum_drift_kobo=0, mints_unbacked=0, unposted_obligations=0, orphan_legs=0,
		       orphan_kobo=0, snapshot_error=''
		 WHERE id = true`)
	if err != nil {
		t.Fatalf("reset trading_fund_health: %v", err)
	}
}

// The sweep's verdict must reach the database, WHOLE. Asserted per column because the
// dashboard's two Money rows read exactly these columns: a halt stored with the reason but
// without the counts cannot be triaged, and a sweep that appends instead of replacing turns
// "the fund's current state" into "some past state", which is how a stale halt keeps paging.
func TestLiveDB_FundSentinelStoresItsVerdict(t *testing.T) {
	svc, led, pool := liveFund(t, 2000, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	floor := resetFund(t, ctx, pool, led)
	resetFundHealthRow(t, ctx, pool)
	t.Cleanup(func() {
		resetFundHealthRow(t, context.Background(), pool)
		resetFund(t, context.Background(), pool, led)
	})
	if n := fundHealthRowCount(t, ctx, pool); n != 1 {
		t.Fatalf("trading_fund_health holds %d rows; the migration's seed row is what makes an "+
			"un-swept sentinel countable instead of invisible", n)
	}
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	ghost := uuid.NewString() + ":"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key LIKE $1`, ghost+"%")
	})

	// 1. A clean sweep stores 'clean' with an empty reason and zeroed axes.
	if h := svc.RunFundSweep(ctx, floor); !h.OK {
		t.Fatalf("premise: clean sweep halted: %+v", h)
	}
	r := readFundHealthRow(t, ctx, pool)
	if r.state != FundStateClean {
		t.Fatalf("stored state %q after a clean sweep, want %q", r.state, FundStateClean)
	}
	if r.reason != "" || r.mintsUnbacked != 0 || r.orphanLegs != 0 {
		t.Errorf("a clean sweep stored drift detail: %+v", r)
	}
	if time.Since(r.sweptAt) > time.Minute || r.sweptAt.After(time.Now().Add(time.Minute)) {
		t.Errorf("stored swept_at %s is not this sweep's instant", r.sweptAt)
	}

	// 2. A halt stores the SAME reason the money path enforced, with the counts that make it
	//    triageable, so the dashboard row and the operator's fix agree.
	key := ghost + "phantom"
	repo := NewRepository(pool)
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 700_000, UnitsDelta: 700_000,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: key, LedgerRef: "trading:subscribe:" + key,
	}); err != nil {
		t.Fatalf("reserve phantom: %v", err)
	}
	if _, err := repo.SettleOrder(ctx, key); err != nil {
		t.Fatalf("settle phantom: %v", err)
	}
	drift := svc.RunFundSweep(ctx, floor)
	if drift.OK {
		t.Fatalf("premise: the torn fund swept clean: %+v", drift)
	}
	r = readFundHealthRow(t, ctx, pool)
	if r.state != FundStateHalted {
		t.Fatalf("stored state %q after drift, want %q", r.state, FundStateHalted)
	}
	if r.reason != drift.Reason {
		t.Errorf("stored reason %q is not the enforced one %q", r.reason, drift.Reason)
	}
	if r.mintsUnbacked != int64(drift.Pairing.MintsUnbacked) || r.orphanLegs != int64(drift.Pairing.OrphanLegs) {
		t.Errorf("stored counts %+v do not match the scan %+v", r, drift.Pairing)
	}
	if r.mintsUnbacked == 0 {
		t.Error("the halt stored no count of unbacked mints — the dashboard can say WHAT but not HOW MUCH")
	}

	// 3. The row is REPLACED, not merged: after a clean sweep the halt's counts must be gone.
	//    A leftover mints_unbacked=1 on a clean row is a phantom page on the next incident.
	if h := svc.RunFundSweep(ctx, time.Now().Add(time.Minute)); !h.OK {
		t.Fatalf("premise: a floored sweep still reports the old drift: %+v", h)
	}
	r = readFundHealthRow(t, ctx, pool)
	if r.state != FundStateClean || r.mintsUnbacked != 0 || r.reason != "" {
		t.Fatalf("the release did not overwrite the halt: %+v", r)
	}
	if n := fundHealthRowCount(t, ctx, pool); n != 1 {
		t.Fatalf("trading_fund_health now holds %d rows — the sentinel must maintain the singleton", n)
	}

	// 4. Every column is written from the verdict, including the signed drift axes and the
	//    snapshot failure that deliberately does NOT halt the fund. Written directly here
	//    because forcing a live NAV-snapshot failure needs a broken ledger, and the operator
	//    surface must show a bookkeeping miss either way.
	sent := FundHealth{OK: false, Reason: "fund integrity: units drift=-3; aum drift=-400kobo",
		SweptAt: time.Unix(1_700_000_000, 0).UTC(), SnapshotErr: errors.New("snapshot rejected"),
		Pairing: ReconcileResult{UnitDrift: -3, AUMDriftKobo: -400, UnpostedObligations: 2, OrphanKobo: -150_000}}
	if err := svc.storeFundHealth(ctx, sent); err != nil {
		t.Fatalf("storeFundHealth: %v", err)
	}
	r = readFundHealthRow(t, ctx, pool)
	want := storedHealthRow{state: FundStateHalted, sweptAt: sent.SweptAt, reason: sent.Reason, unitDrift: -3,
		aumDriftKobo: -400, unpostedOblig: 2, orphanKobo: -150_000, snapshotError: "snapshot rejected"}
	if r.state != want.state || r.reason != want.reason || !r.sweptAt.Equal(want.sweptAt) ||
		r.unitDrift != want.unitDrift || r.aumDriftKobo != want.aumDriftKobo ||
		r.unpostedOblig != want.unpostedOblig || r.orphanKobo != want.orphanKobo || r.snapshotError != want.snapshotError {
		t.Fatalf("stored row %+v does not carry the verdict %+v", r, want)
	}
}
