package wallet

// The fund's CASH axis was tautological: Service.Reconcile passed the clearing balance
// to the pure checker TWICE (aumKobo == clearingBalanceKobo, both read from
// led.GetAccountBalance inside the same call), so AUMOK was true by construction and
// could never report anything. jt.ExpectedClearingKobo was rejected as the oracle because
// a Σ of settled orders excludes trading P&L — correct for a TOTALS comparison,
// irrelevant to a PAIRING one. Pairing asks a P&L-independent question: for every money
// movement the fund's journals claim, is there a ledger leg — and for every leg on the
// fund's clearing account, is there a journal that explains it? That is the torn-write
// detector the package comment already promises ("a torn write shows up here"), and it is
// reachable today: Subscribe's reservation, its cash leg and its settle are three separate
// transactions.
//
// HOW DRIFT IS CONSTRUCTED, and why not by deleting a leg. ledger_entries is append-only
// IN THE DATABASE: triggers ledger_entries_no_update_delete / ledger_entries_no_truncate
// raise SQLSTATE 23001 on DELETE, UPDATE and TRUNCATE (measured on this very database). So
// the only way a fund journal and its cash can part company is a leg that was NEVER
// WRITTEN — a crash between two transactions, a partial restore, a hand-applied settle —
// which is exactly the fault this control exists to catch. Every drift below is therefore
// built by driving the repository's own journal writes WITHOUT the matching ledger rail
// (or the rail without the journal, in the orphan case), and every repair posts the leg the
// rail should have posted. That makes the suite a stronger simulation than the deletes it
// replaces: it reproduces states production can reach, not one the schema forbids.
//
// LIVE-DB suite (TEST_DATABASE_URL only, no DATABASE_URL fallback), and it needs -p 1 in
// multi-package runs because resetFund TRUNCATEs the shared fund projection, like every
// other suite in this package.
//
// The scan is FLOORED at a timestamp rather than a lookback duration, and this suite is
// where that choice earns its keep: ledger_entries is immutable and shared, while
// resetFund TRUNCATEs the journals — so every earlier suite's clearing legs are, strictly
// speaking, unrecorded money (measured on this database: 261 of them, newest >30 min old).
// Flooring at "when this suite started" makes the healthy-state assertions deterministic
// without touching another suite's rows, which deleting them would require — and deleting
// one leg of a balanced pair would corrupt a member's wallet balance even if the triggers
// allowed it.

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
)

// reconTolerance is deliberately nonzero: no assertion below may depend on it, because
// the money axes must hold with a real valuation dust allowance in place.
const reconTolerance int64 = 100

func reconcileAt(t *testing.T, svc *Service, ctx context.Context, grace time.Duration, since time.Time) ReconcileResult {
	t.Helper()
	res, err := svc.Reconcile(ctx, reconTolerance, grace, since)
	if err != nil {
		t.Fatalf("Reconcile(grace=%s, since=%s): %v", grace, since.Format(time.RFC3339), err)
	}
	return res
}

// legsSince counts the fund's trading legs at or after the floor. It is a PREMISE check:
// without it, every "no drift" assertion below could pass on a scan that found nothing.
func legsSince(t *testing.T, ctx context.Context, pool *pgxpool.Pool, clearingID string, since time.Time) int {
	t.Helper()
	var n int
	err := pool.QueryRow(ctx, `
		SELECT count(*) FROM public.ledger_entries
		 WHERE account_id=$1::uuid AND reference LIKE 'trading:%' AND created_at >= $2`,
		clearingID, since).Scan(&n)
	if err != nil {
		t.Fatalf("count legs since %s: %v", since.Format(time.RFC3339), err)
	}
	return n
}

// insertOrder writes a settled journal row directly, bypassing the rails — the shape a
// partial restore or a hand-edit leaves behind. Used only where no rail can get there: a
// back-dated created_at, and a units_delta of 0 that keeps the units axis out of the way.
func insertOrder(t *testing.T, ctx context.Context, pool *pgxpool.Pool, userID, idem, kind string, cash, units, nav int64, createdAt time.Time) {
	t.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO public.trading_fund_orders
			(user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,ledger_ref,idempotency_key,settled,created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
		userID, kind, cash, units, nav, "trading:"+kind+":"+idem, idem, createdAt)
	if err != nil {
		t.Fatalf("insert back-dated %s order %s: %v", kind, idem, err)
	}
}

func TestLiveDB_ReconcileCatchesTornJournal(t *testing.T) {
	svc, led, pool := liveFund(t, 2000, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	// floor is when this suite's fund became clean: the scan sees its own money and
	// nothing else, which is what makes the healthy-state assertions deterministic.
	floor := resetFund(t, ctx, pool, led)
	t.Cleanup(func() { resetFund(t, ctx, pool, led) })
	repo := NewRepository(pool)

	clearing, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	provider, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		t.Fatalf("provider account: %v", err)
	}
	ghost := uuid.NewString() // prefix for every fabricated row; journals deleted at cleanup
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key LIKE $1`, ghost+"%")
		_, _ = pool.Exec(ctx, `DELETE FROM public.trading_fee_accruals WHERE idempotency_key LIKE $1`, ghost+"%")
	})

	// A. An empty, freshly-reset fund is clean on every axis — and "clean" must mean the
	//    scan RAN, not that it was skipped.
	base := reconcileAt(t, svc, ctx, 0, floor)
	if !base.OK || !base.UnitsOK || !base.AUMOK || !base.CashOK {
		t.Fatalf("empty fund reports drift: %+v", base)
	}
	if base.MintsUnbacked != 0 || base.UnpostedObligations != 0 || base.OrphanLegs != 0 {
		t.Fatalf("empty fund pairing counts = %+v, want all zero", base)
	}

	// B. A clean subscribe is PAIRED, and the floor must actually see its leg — otherwise
	//    the rest of this suite could pass on an empty scan.
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	run := uuid.NewString() + ":"
	sub, err := svc.Subscribe(ctx, user, run+"sub", 3_000_000)
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if sub.UnitsDelta <= 0 {
		t.Fatalf("subscribe minted no units: %+v", sub)
	}
	if n := legsSince(t, ctx, pool, clearing.ID, floor); n == 0 {
		t.Fatalf("premise broken: %d trading legs since the floor after a settled subscribe", n)
	}
	healthy := reconcileAt(t, svc, ctx, 0, floor)
	if !healthy.OK || !healthy.CashOK {
		t.Fatalf("clean subscribe read as drift: %+v", healthy)
	}

	// C. PHANTOM MINT. SettleOrder applies the unit delta from the journal alone, so this is
	//    a real holder with real units whose cash never entered the fund: the unit
	//    projection stays internally consistent (sumUnits == expectedUnits) and the AUM axis
	//    is a self-comparison, so ONLY the pairing axis can see it. This is what a partial
	//    restore or a hand-settled reservation produces, and it is why units mint only after
	//    led.Posted confirms the debit.
	mintKey := ghost + "mint"
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 900_000, UnitsDelta: 900_000,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: mintKey, LedgerRef: "trading:subscribe:" + mintKey,
	}); err != nil {
		t.Fatalf("reserve phantom: %v", err)
	}
	if _, err := repo.SettleOrder(ctx, mintKey); err != nil {
		t.Fatalf("settle phantom: %v", err)
	}
	torn := reconcileAt(t, svc, ctx, 0, floor)
	if torn.OK || torn.CashOK {
		t.Errorf("settled subscribe with NO cash leg reconciled clean: %+v", torn)
	}
	if torn.MintsUnbacked != 1 {
		t.Errorf("MintsUnbacked = %d, want 1 for one settled subscribe with no leg posted: %+v", torn.MintsUnbacked, torn)
	}
	if !torn.UnitsOK {
		t.Errorf("units axis broke on a cash-only tear: %+v — the point is that nothing else catches this", torn)
	}
	if !torn.AUMOK {
		t.Errorf("AUM axis broke on a cash-only tear: %+v (both sides read the same balance, so it must stay green)", torn)
	}
	// The repair is the leg the rail skipped. Reporting must stop the moment the money is
	// actually there — that is what proves the scan reads the database, not a cached verdict.
	if err := led.DebitGated(ctx, user, "trading:subscribe:"+mintKey, mintKey+":wallet", clearing.ID, 900_000); err != nil {
		t.Fatalf("post the missing debit leg: %v", err)
	}
	if back := reconcileAt(t, svc, ctx, 0, floor); !back.OK || back.MintsUnbacked != 0 {
		t.Errorf("posting the missing leg left drift reported: %+v", back)
	}

	// D. PENDING PAYOUT vs STUCK PAYOUT. Redeem writes the settled order (units burned) and
	//    posts the clearing debit in separate transactions, and the designed recovery is
	//    ErrCreditPending on replay. So a seconds-old gap must be TOLERATED, and a gap past
	//    the grace window must be REPORTED. RecordRedeem gives the ledger-less half of that
	//    split exactly as a crash between the two calls would.
	redeemKey := ghost + "payout"
	held, err := repo.UserUnits(ctx, user)
	if err != nil {
		t.Fatalf("holder units: %v", err)
	}
	if held < 4 {
		t.Fatalf("premise broken: holder has %d units to redeem against", held)
	}
	if _, err := repo.RecordRedeem(ctx, FundOrder{
		UserID: user, Kind: "redeem", CashKobo: 500_000, UnitsDelta: -(held / 4),
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: redeemKey, LedgerRef: "trading:redeem:" + redeemKey,
	}); err != nil {
		t.Fatalf("record unpaid redeem: %v", err)
	}
	fresh := reconcileAt(t, svc, ctx, time.Hour, floor)
	if !fresh.OK || fresh.UnpostedObligations != 0 {
		t.Errorf("a seconds-old unposted payout was NOT tolerated at grace=1h: %+v", fresh)
	}
	stuck := reconcileAt(t, svc, ctx, 0, floor)
	if stuck.OK || stuck.CashOK {
		t.Errorf("an unposted payout with no grace read as healthy: %+v", stuck)
	}
	if stuck.UnpostedObligations != 1 {
		t.Errorf("UnpostedObligations = %d, want 1: %+v", stuck.UnpostedObligations, stuck)
	}
	// The tolerance must be age-based, not permanent: age the order row past the grace
	// window and the same gap becomes drift. Countered, not OK-asserted, because widening
	// the floor lets in another suite's truncated legs.
	if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_orders SET created_at = now() - interval '2 hours' WHERE idempotency_key=$1`, redeemKey); err != nil {
		t.Fatalf("back-date redeem: %v", err)
	}
	aged := reconcileAt(t, svc, ctx, time.Hour, floor.Add(-3*time.Hour))
	if aged.UnpostedObligations != 1 {
		t.Errorf("a 2h-old unposted payout was still read as in-flight at grace=1h: %+v", aged)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_orders SET created_at = now() WHERE idempotency_key=$1`, redeemKey); err != nil {
		t.Fatalf("restore redeem age: %v", err)
	}
	if err := led.Credit(ctx, user, "trading:redeem:"+redeemKey, redeemKey+":redeem", clearing.ID, 500_000); err != nil {
		t.Fatalf("post the missing payout leg: %v", err)
	}
	if back := reconcileAt(t, svc, ctx, 0, floor); !back.OK {
		t.Errorf("posting the payout leg left drift reported: %+v", back)
	}

	// E. ZERO-CASH CONTROL — the rail itself skips the leg when the amount is zero
	//    (postFeeLeg returns early on fee<=0, creditRedeem on cash<=0, and a sub-unit
	//    redemption floors to 0 kobo at the 1-kobo NAV floor). A journal row with no leg
	//    must NOT be reported, or the sentinel cries on normal traffic.
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_fund_orders (user_id,kind,cash_kobo,units_delta,nav_per_unit_kobo,ledger_ref,idempotency_key,settled)
		VALUES ($1,'redeem',0,0,10000000,$2,$3,true)`, user, "trading:redeem:"+ghost+"zero", ghost+"zero"); err != nil {
		t.Fatalf("insert zero-cash redeem: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_fee_accruals (user_id,period,nav_now_kobo,hwm_before_kobo,hwm_after_kobo,profit_kobo,fee_kobo,units_burned,ledger_ref,idempotency_key)
		VALUES ($1,'2026-12',10000000,10000000,10000000,0,0,0,$2,$3)`, user, "trading:fee:"+ghost+"zero", ghost+"zero-fee"); err != nil {
		t.Fatalf("insert zero-cash fee: %v", err)
	}
	zero := reconcileAt(t, svc, ctx, 0, floor)
	if zero.UnpostedObligations != 0 || !zero.CashOK {
		t.Errorf("zero-cash journal rows reported as unposted obligations: %+v", zero)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key=$1`, ghost+"zero"); err != nil {
		t.Fatalf("delete zero-cash redeem: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM public.trading_fee_accruals WHERE idempotency_key=$1`, ghost+"zero-fee"); err != nil {
		t.Fatalf("delete zero-cash fee: %v", err)
	}

	// F. ORPHAN LEG — money on the fund's clearing account that no journal explains. Posted
	//    through the real double-entry rail (balanced, append-only-respecting) under a
	//    trading reference, because that is how unrecorded cash actually arrives: an
	//    operator fix, or a debit that posted while its order row was lost. An unrecorded
	//    credit inflates the fund for everyone else; an unrecorded debit silently pays
	//    someone out.
	postOrphan := func(n string) {
		t.Helper()
		if err := led.PostJournal(ctx, ledger.JournalEntry{
			Reference: "trading:subscribe:" + ghost + n, IdempotencyKey: ghost + n + ":wallet",
			AmountKobo: 750_000, DebitAccountID: provider.ID, CreditAccountID: clearing.ID,
		}); err != nil {
			t.Fatalf("post orphan leg %s: %v", n, err)
		}
	}
	postOrphan("orphan")
	one := reconcileAt(t, svc, ctx, 0, floor)
	if one.OK || one.CashOK {
		t.Errorf("an unexplained clearing leg read as healthy: %+v", one)
	}
	if one.OrphanLegs != 1 {
		t.Errorf("OrphanLegs = %d, want 1: %+v", one.OrphanLegs, one)
	}
	if one.OrphanKobo != 750_000 {
		t.Errorf("OrphanKobo = %d, want +750000 (an unrecorded CREDIT is cash IN): %+v", one.OrphanKobo, one)
	}
	// A second orphan must COUNT, not just flip a boolean — and since the ledger cannot be
	// deleted from, this 0 → 1 → 2 progression (steps B, F, F) is this axis's proof that the
	// scan re-reads the database on every call.
	postOrphan("orphan2")
	two := reconcileAt(t, svc, ctx, 0, floor)
	if two.OrphanLegs != 2 || two.OrphanKobo != 1_500_000 {
		t.Errorf("second orphan reported as %+v, want OrphanLegs=2 OrphanKobo=1500000", two)
	}

	// F2. AN UNSETTLED RESERVATION EXPLAINS ITS OWN LEG. Subscribe posts the cash debit
	//     BEFORE SettleOrder applies the units, so between those two transactions the fund
	//     really does hold cash that no SETTLED order claims. Counting it as an unbacked
	//     mint or an orphan would make the sentinel fire on ordinary in-flight traffic — and
	//     because the explanation is the journal row rather than the reference, cancelling
	//     that reservation (which CancelReservation does when a debit is refused) must turn
	//     the same leg into a real orphan. Two assertions, one per direction.
	resKey := ghost + "inflight"
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 700_000, UnitsDelta: 700_000,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: resKey, LedgerRef: "trading:subscribe:" + resKey,
	}); err != nil {
		t.Fatalf("reserve in-flight: %v", err)
	}
	if err := led.DebitGated(ctx, user, "trading:subscribe:"+resKey, resKey+":wallet", clearing.ID, 700_000); err != nil {
		t.Fatalf("post in-flight debit: %v", err)
	}
	inflight := reconcileAt(t, svc, ctx, 0, floor)
	if inflight.OrphanLegs != 2 || inflight.MintsUnbacked != 0 {
		t.Errorf("an in-flight reservation (leg posted, not yet settled) read as %+v, want the two F orphans only and no mint", inflight)
	}
	if err := repo.CancelReservation(ctx, resKey); err != nil {
		t.Fatalf("cancel in-flight reservation: %v", err)
	}
	cancelled := reconcileAt(t, svc, ctx, 0, floor)
	if cancelled.OrphanLegs != 3 {
		t.Errorf("OrphanLegs = %d after cancelling the reservation that explained the leg, want 3: %+v", cancelled.OrphanLegs, cancelled)
	}

	// F3. A RESERVATION WITHOUT ITS LEG IS NOT A MINT. Subscribe reserves, then debits, then
	//     settles — so a settled=false order with no leg is the ORDINARY in-flight state, not
	//     corruption, and the sentinel must stay quiet about it. This is the only case that
	//     pins the `settled` gate on the mint axis: without it, every scan that races a live
	//     deposit halts the fund on a reservation whose money simply hasn't moved yet.
	pendingKey := ghost + "pending"
	if _, err := repo.ReserveOrder(ctx, FundOrder{
		UserID: user, Kind: "subscribe", CashKobo: 600_000, UnitsDelta: 0,
		NAVPerUnitKobo: ParNAVKobo, IdempotencyKey: pendingKey, LedgerRef: "trading:subscribe:" + pendingKey,
	}); err != nil {
		t.Fatalf("reserve pending: %v", err)
	}
	pending := reconcileAt(t, svc, ctx, 0, floor)
	if pending.MintsUnbacked != 0 || pending.UnpostedObligations != 0 || pending.OrphanLegs != 3 {
		t.Errorf("an unsettled reservation with no leg read as %+v, want no mint and no obligation and the three F/F2 orphans", pending)
	}
	// Settling it WITHOUT the cash is exactly the phantom mint of step C: the gate is on
	// settled, not on the order's existence.
	if _, err := repo.SettleOrder(ctx, pendingKey); err != nil {
		t.Fatalf("settle pending: %v", err)
	}
	after := reconcileAt(t, svc, ctx, 0, floor)
	if after.MintsUnbacked != 1 {
		t.Errorf("MintsUnbacked = %d once the unsettled order was settled with no leg, want 1: %+v", after.MintsUnbacked, after)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key=$1`, pendingKey); err != nil {
		t.Fatalf("delete settled pending: %v", err)
	}

	// G. THE FLOOR BINDS, AND GRACE NEVER EXCUSES A MINT. A settled subscribe whose cash leg
	//    is gone is corruption at any age — grace applies only to obligations that are
	//    legitimately in flight. Asserted on the counter, because an unbounded scan also
	//    reports other suites' truncated-and-orphaned legs.
	insertOrder(t, ctx, pool, user, ghost+"old", "subscribe", 900_000, 0, ParNAVKobo, floor.Add(-2*time.Hour))
	unbounded := reconcileAt(t, svc, ctx, time.Hour, time.Time{})
	if unbounded.MintsUnbacked != 1 {
		t.Errorf("MintsUnbacked = %d with an unbounded scan, want 1: grace must not excuse an unbacked mint: %+v", unbounded.MintsUnbacked, unbounded)
	}
	bounded := reconcileAt(t, svc, ctx, time.Hour, floor)
	if bounded.MintsUnbacked != 0 {
		t.Errorf("MintsUnbacked = %d with a floor 2h after the row, want 0: the floor must bound the scan (and a caller must floor before its last sweep ended)", bounded.MintsUnbacked)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key=$1`, ghost+"old"); err != nil {
		t.Fatalf("delete back-dated subscribe: %v", err)
	}

	// H. An unreadable scan must be an ERROR, not a clean bill of health. A sentinel that
	//    swallows the failure reports the fund as reconciled.
	badCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := svc.Reconcile(badCtx, reconTolerance, 0, floor); err == nil {
		t.Fatalf("Reconcile on a cancelled context reported no error, so the caller cannot fail closed")
	}
}
