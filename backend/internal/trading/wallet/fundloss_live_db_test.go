package wallet

// LIVE-DB proofs for the three money windows. The pure builder (fundloss_test.go) pins the
// arithmetic; what only a database can prove is that the two series the windows are measured over
// are the ones the fund actually writes — trading_nav_snapshots.aum_kobo for the balance and
// trading_fund_orders for the member money — and that the fetch bound, the window bounds and the
// flow sign are load-bearing rather than decorative.
//
// Order rows are re-timestamped to fixed instants so the arithmetic is deterministic: a live suite
// cannot control when Subscribe/Redeem write their journals, and an order that lands between the
// window's anchor mark and its opening instant changes the figure.

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
)

// seedFundMark writes a balance observation at a chosen instant. InsertNAVSnapshot has no as_of
// parameter (the sentinel marks "now"), so a back-dated history needs the row directly.
func seedFundMark(t *testing.T, ctx context.Context, pool *pgxpool.Pool, at time.Time, aumKobo int64) {
	t.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO public.trading_nav_snapshots (nav_per_unit_kobo, total_units, aum_kobo, clearing_kobo, as_of)
		VALUES ($1, $2, $3, $3, $4)`, ParNAVKobo, 0, aumKobo, at)
	if err != nil {
		t.Fatalf("seed fund mark: %v", err)
	}
}

func moveFundOrders(t *testing.T, ctx context.Context, pool *pgxpool.Pool, keyPrefix string, at time.Time) {
	t.Helper()
	ct, err := pool.Exec(ctx, `UPDATE public.trading_fund_orders SET created_at=$1 WHERE idempotency_key LIKE $2`,
		at, keyPrefix+"%")
	if err != nil {
		t.Fatalf("re-stamp fund orders: %v", err)
	}
	if ct.RowsAffected() == 0 {
		t.Fatalf("no order rows matched %q — the fixture is not what the test thinks it is", keyPrefix)
	}
}

// drainFund takes kobo out of the fund with NO order journal behind it: money that left and that the
// member flows cannot explain. That is precisely what the money windows must report.
func drainFund(t *testing.T, ctx context.Context, led *ledger.Service, clearing, sink string, kobo int64) {
	t.Helper()
	if err := led.PostJournal(ctx, ledger.JournalEntry{
		Reference: "test:drain", IdempotencyKey: "test:drain:" + uuid.NewString(),
		AmountKobo: kobo, DebitAccountID: clearing, CreditAccountID: sink,
	}); err != nil {
		t.Fatalf("drain fund: %v", err)
	}
}

func TestLiveDB_FundLossWindowsFollowTheFundOwnBooks(t *testing.T) {
	svc, led, pool := liveFund(t, 0, 0, true)
	t.Cleanup(pool.Close)
	ctx := context.Background()
	resetFund(t, ctx, pool, led)
	t.Cleanup(func() { resetFund(t, ctx, pool, led) })

	clearing, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountTradingFundClearing)
	if err != nil {
		t.Fatalf("clearing account: %v", err)
	}
	sink, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		t.Fatalf("sink account: %v", err)
	}
	const drainKobo = 1_000_000
	const deepKobo = 5_000_000

	// 1. A fund nobody has marked yet has NO money figure. LossKobo stays 0 and every window is
	//    uncovered, which is the difference between "the fund has not lost money" and "nothing has
	//    looked" — the distinction the whole arc is about, because a bare 0 is what let the limits
	//    never fire.
	blind, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState on an unmarked fund: %v", err)
	}
	if !blind.Losses.WindowsUnobserved() {
		t.Fatalf("an unmarked fund reported covered money windows: %+v", blind.Losses)
	}
	if blind.Losses.Day.LossKobo != 0 || blind.Losses.Month.BaselineKobo != 0 {
		t.Fatalf("an unmarked fund invented a figure: %+v", blind.Losses)
	}

	// 2. Member money is not a loss. A settle-at-par subscribe moves the fund's balance and must
	//    leave the measured figure alone.
	//
	//    The order is stamped BEFORE the mark, not after it, because that is the only history a
	//    sentinel can write: a mark's AUM already contains every flow settled up to its instant. A
	//    mark older than the deposit it is supposed to include describes a fund that never existed,
	//    and netting the deposit on top of it invents a loss — which is exactly what this first run
	//    of the test caught, so the ordering is part of the proof rather than scenery.
	user := seedUser(t, ctx, pool)
	fundWallet(t, ctx, led, user, 5_000_000)
	run := uuid.NewString() + ":loss:"
	if _, err := svc.Subscribe(ctx, user, run+"sub", 3_000_000); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	now := time.Now()
	anchor := now.Add(-2 * time.Hour)
	st, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after subscribe: %v", err)
	}
	seedFundMark(t, ctx, pool, anchor, st.EquityKobo)
	moveFundOrders(t, ctx, pool, run, anchor.Add(-30*time.Minute))

	bal, err := led.GetAccountBalance(ctx, clearing.ID)
	if err != nil {
		t.Fatalf("clearing balance: %v", err)
	}
	if bal != st.EquityKobo {
		t.Fatalf("premise is wrong: equity %d does not equal the clearing balance %d", st.EquityKobo, bal)
	}
	saw, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState with a fresh mark: %v", err)
	}
	if saw.Losses.Day.Covered {
		t.Fatalf("day window reported Covered=true with no mark at or before its opening instant: %+v", saw.Losses.Day)
	}
	if saw.Losses.Day.Marks != 1 || saw.Losses.Day.BaselineKobo != st.EquityKobo {
		t.Fatalf("day window = %+v, want one mark inside and anchored at %d", saw.Losses.Day, st.EquityKobo)
	}
	if saw.Losses.Day.LossKobo != 0 {
		t.Fatalf("a subscribe measured as a loss: %+v", saw.Losses.Day)
	}

	// 3. Real money out with no journal behind it is the loss, exactly. This is the figure
	//    MAX_DAILY_LOSS acts on, so it must be the delta and not an approximation of it.
	drainFund(t, ctx, led, clearing.ID, sink.ID, drainKobo)
	hurt, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after a drain: %v", err)
	}
	if hurt.Losses.Day.LossKobo != -drainKobo {
		t.Fatalf("day loss after an unexplained %dkobo drain = %d, want %d", drainKobo, hurt.Losses.Day.LossKobo, -drainKobo)
	}

	// 4. A payout on top of that drain does not deepen it. The balance falls again, and the window
	//    must still report one million — a raw balance delta would report two, and the fund would be
	//    halted for paying a member what they own.
	if _, err := svc.Redeem(ctx, user, run+"red", saw.TotalUnits/2); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	paid, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState after a redeem: %v", err)
	}
	if paid.EquityKobo >= hurt.EquityKobo {
		t.Fatalf("the redeem did not move the balance, so this step proves nothing: %+v", paid)
	}
	if paid.Losses.Day.LossKobo != -drainKobo {
		t.Fatalf("a payout deepened the measured loss to %d, want %d", paid.Losses.Day.LossKobo, -drainKobo)
	}
	if paid.Losses.Day.NetFlowKobo >= 0 {
		t.Fatalf("the payout was not netted (net flow %d), so the figure is a raw balance delta", paid.Losses.Day.NetFlowKobo)
	}

	// 5. The windows are separate measurements, not one number copied three times: the same fund can
	//    be flat today and down over the week. Anchors are placed BEFORE each window's opening
	//    instant and every order row is moved ahead of them, so nothing but the window bound can
	//    explain the difference.
	weekAum := paid.EquityKobo + deepKobo
	seedFundMark(t, ctx, pool, now.Add(-25*time.Hour), paid.EquityKobo)
	seedFundMark(t, ctx, pool, now.Add(-8*24*time.Hour), weekAum)
	moveFundOrders(t, ctx, pool, run, now.Add(-10*24*time.Hour))
	split, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState with a week-long history: %v", err)
	}
	if !split.Losses.Day.Covered || split.Losses.Day.LossKobo != 0 {
		t.Fatalf("day window = %+v, want a covered window with no loss since yesterday's mark", split.Losses.Day)
	}
	if !split.Losses.Week.Covered || split.Losses.Week.LossKobo != -deepKobo {
		t.Fatalf("week window = %+v, want %d measured from the mark before the week opened", split.Losses.Week, -deepKobo)
	}
	if split.Losses.Week.BaselineKobo != weekAum {
		t.Fatalf("week window anchored at %d, want the -8d mark at %d", split.Losses.Week.BaselineKobo, weekAum)
	}
	// The month window has no mark before its opening instant, so it falls back to the oldest one it
	// fetched — the week's number — and flags itself uncovered rather than reporting a clean month.
	if split.Losses.Month.Covered || split.Losses.Month.LossKobo != -deepKobo {
		t.Fatalf("month window = %+v, want uncovered with the fallback figure %d", split.Losses.Month, -deepKobo)
	}

	// 6. The fetch is bounded, and the bound is load-bearing. A mark from 400 days ago is the fund's
	//    real history, but a 30-day limit must not be enforced against it: doing so would halt a
	//    healthy fund for money that left before any window the policy declares.
	seedFundMark(t, ctx, pool, now.Add(-400*24*time.Hour), paid.EquityKobo+50_000_000)
	bounded, err := svc.FundRiskState(ctx)
	if err != nil {
		t.Fatalf("FundRiskState with an ancient mark: %v", err)
	}
	if bounded.Losses.Month.LossKobo != -deepKobo || bounded.Losses.Week.LossKobo != -deepKobo || bounded.Losses.Day.LossKobo != 0 {
		t.Fatalf("a 400-day-old mark leaked into the money windows: %+v", bounded.Losses)
	}
	if bounded.Losses.Month.BaselineKobo >= paid.EquityKobo+50_000_000 {
		t.Fatalf("month baseline %d came from outside the fetch bound", bounded.Losses.Month.BaselineKobo)
	}

	// 7. An unreadable history is an error, not a zero. The handler turns this into a 503; a service
	//    that swallowed it would hand the risk engine three clean windows it never measured.
	badCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := svc.FundRiskState(badCtx); err == nil {
		t.Fatalf("FundRiskState on a cancelled context reported no error")
	}
}
