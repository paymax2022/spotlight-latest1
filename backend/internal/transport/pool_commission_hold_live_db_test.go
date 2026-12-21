package transport

// LIVE-DB money test for the pool commission hold rail (WP-B, design D-16 / §5.1).
//
// Skipped unless TEST_DATABASE_URL is set (the CI guard forbids a test that reads
// DATABASE_URL), and skipped again if this database's ledger_accounts_type_check does not
// admit 'commission_hold' — migration 20273000000002_ledger_commission_hold_type.sql adds
// it, so an environment that has not applied it yet is a visible skip rather than a red.
// The admissibility probe itself is a transaction that is ALWAYS rolled back (the
// pinFixture discipline), so a run against the shared supabase_db_spotlight container
// leaves nothing behind even on the path where the type is refused.
//
// What it proves, in order:
//  1. an escrow-rail reservation moves NOTHING (holdRequired false, pledge only);
//  2. a driver who cannot fund the hold is refused with POOL_COMMISSION_UNFUNDED / 402
//     and no journal row exists;
//  2b. a FUNDED but unverified (Tier 0) driver is refused by the debit guard with a
//     legible 403 DRIVER_NOT_APPROVED — not an opaque 500, and not a "top up" message —
//     again with no journal row;
//  3. a fundable reservation debits the wallet by exactly the delta and parks it in the
//     hold account — i.e. the money stops being spendable at ACCEPTANCE time, which is
//     the defect D-16 exists to close (settleCashTrip debits only after completion);
//  4. replaying the same (pool, seq) is a no-op — no second leg, no second debit;
//  5. reserving again with reserved_kobo already covering the commission demands 0 and
//     writes no journal (the anti-double-hold half of the delta rule), and a RE-PRICED
//     pool moves only commission − reserved (the half that only a ledger read can see);
//  6. release refunds once and only once (one key per reversal, verified on the ledger),
//     and a second release of the same delta cannot pay the driver back twice;
//  7. capture books exactly what is held to paymax_revenue, once per pool, and refuses a
//     manifest mismatch instead of guessing;
//  8. the held projection is scoped to ONE pool id, never to the global hold balance.
//
// Money residue: every assertion that leaves money parked ends with a release, so the
// driver's wallet is restored, and the one capture is a hold→revenue leg keyed to a
// throwaway pool uuid — the same bounded residue cash_ride_live_db_test.go already
// accepts for cash_fee legs (ledger_entries is append-only; testsupport.DeleteUser
// cannot and must not erase it).

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/finance/tiers"
)

// commissionHoldAdmissible asks the live schema, inside a transaction that is rolled
// back unconditionally, whether ledger_accounts accepts the commission_hold type. A
// CHECK violation (23514) means the widening migration has not landed.
func commissionHoldAdmissible(t *testing.T, ctx context.Context, pool *pgxpool.Pool) (bool, string) {
	t.Helper()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin admissibility probe: %v", err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM ledger_accounts WHERE type=$1)`,
		string(ledger.AccountCommissionHold)).Scan(&exists); err != nil {
		t.Fatalf("probe existing standing account: %v", err)
	}
	if exists {
		return true, "" // already created by a real run: the type is admitted
	}
	_, err = tx.Exec(ctx, `INSERT INTO ledger_accounts (type) VALUES ($1)`, string(ledger.AccountCommissionHold))
	switch {
	case err == nil:
		return true, ""
	case errors.Is(err, ledger.ErrDuplicate):
		return true, "" // unreachable inside one tx, kept honest for a future refactor
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		if pgErr.Code == "23514" { // check_violation → the widening has not been applied
			return false, pgErr.Message
		}
		if pgErr.Code == "23505" { // unique_violation → a concurrent creator won the race
			return true, ""
		}
	}
	t.Fatalf("probe ledger_accounts type constraint: %v", err)
	return false, ""
}

// poolWalletKobo reads a driver's spendable balance. §5.1's invariant is exactly that
// this number, and not any balance-minus-column arithmetic, is what the gate compares.
func poolWalletKobo(t *testing.T, ctx context.Context, led *ledger.Service, userID string) int64 {
	t.Helper()
	b, err := led.GetBalance(ctx, userID)
	if err != nil {
		t.Fatalf("balance for %s: %v", userID, err)
	}
	return b
}

// setDriverKYCTier writes the profile row the tiers gate reads
// (`SELECT COALESCE(kyc_tier,0) FROM user_profiles WHERE id=$1`), the same upsert
// restaurant/tierlimit_live_db_test.go:78 uses.
func setDriverKYCTier(t *testing.T, ctx context.Context, pool *pgxpool.Pool, userID string, tier int) {
	t.Helper()
	if _, err := pool.Exec(ctx, `
		INSERT INTO user_profiles (id, email, kyc_tier) VALUES ($1,$2,$3)
		ON CONFLICT (id) DO UPDATE SET kyc_tier = EXCLUDED.kyc_tier`,
		userID, userID+"@poolhold.test", tier); err != nil {
		t.Fatalf("set kyc tier %d for %s: %v", tier, userID, err)
	}
}

func TestLiveDB_PoolCommissionHoldRail(t *testing.T) {
	pool := cashRidePool(t) // skips without TEST_DATABASE_URL
	t.Cleanup(pool.Close)
	ctx := context.Background()

	admissible, why := commissionHoldAdmissible(t, ctx, pool)
	if !admissible {
		t.Skipf("ledger_accounts_type_check does not admit %q yet (%s) — the cash-rail journal cannot "+
			"post; see /tmp/ride/requests/WP-B-hold-account-check.md", ledger.AccountCommissionHold, why)
	}

	ledgerSvc := ledger.NewService(ledger.NewRepository(pool), nil)
	svc := NewService(pool, settlement.NewService(pool, ledgerSvc)).WithLedger(ledgerSvc)

	rich := seedCashTestDriver(t, ctx, pool)
	poor := seedCashTestDriver(t, ctx, pool)
	unverified := seedCashTestDriver(t, ctx, pool)

	// The hold is a wallet COMMITMENT, so it runs under the fail-closed tier gate
	// (the brief's money-mutation rule). A fresh account is Tier 0, whose wallet
	// debits are disabled outright — so the funded driver is raised to Tier 1
	// (₦50k/day), which is also the honest shape of a real driver account.
	setDriverKYCTier(t, ctx, pool, rich, 1)
	setDriverKYCTier(t, ctx, pool, poor, 1)
	setDriverKYCTier(t, ctx, pool, unverified, 0)

	revAcc, err := ledgerSvc.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	const funding = 5_000_000 // comfortably inside the tier debit gate
	if err := ledgerSvc.Credit(ctx, rich, "seed:poolhold-fixtures", "seed-fund-"+rich, revAcc.ID, funding); err != nil {
		t.Fatalf("fund driver: %v", err)
	}

	// A commission small enough for the checkout debit gate on a seeded (Tier 0/1)
	// account; the exact number is read back from the eligibility, never assumed.
	const grossKobo = 100_000
	poolID := uuid.NewString()
	tripID := uuid.NewString()

	// ── 1. escrow rail: pledge only, no movement ────────────────────────────────────
	t.Run("escrow rail moves nothing", func(t *testing.T) {
		before := poolWalletKobo(t, ctx, ledgerSvc, rich)
		el, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: poolID, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CashFunded: false, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("escrow reserve: %v", err)
		}
		if el.HoldRequired {
			t.Errorf("escrow rail asked for a balance hold — that double-collects against D-15's ServiceFeeKobo")
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before {
			t.Errorf("escrow rail moved the wallet: %d -> %d", before, got)
		}
		if held := mustHeld(t, ctx, svc, poolID); held != 0 {
			t.Errorf("escrow rail left %d kobo in the commission hold, want 0", held)
		}
	})

	// ── 2. unfunded cash reservation: 402, no journal ───────────────────────────────
	t.Run("unfunded cash driver is refused", func(t *testing.T) {
		other := uuid.NewString()
		before := poolWalletKobo(t, ctx, ledgerSvc, poor)
		_, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: other, TripID: tripID, DriverUserID: poor,
			GrossKobo: grossKobo, CashFunded: true, PoolingEnabled: true,
		})
		if err == nil {
			t.Fatal("a zero-balance driver was allowed to commit to a cash pool")
		}
		var ce *CodedError
		if !errors.As(err, &ce) {
			t.Fatalf("refusal is %T (%v), want a *CodedError", err, err)
		}
		if ce.Status != 402 || ce.Code != codePoolCommissionUnfunded {
			t.Errorf("refusal = %d %q, want 402 %q", ce.Status, ce.Code, codePoolCommissionUnfunded)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, poor); got != before {
			t.Errorf("refused reservation moved the wallet: %d -> %d", before, got)
		}
		if held := mustHeld(t, ctx, svc, other); held != 0 {
			t.Errorf("refused reservation parked %d kobo, want 0", held)
		}
	})

	// ── 2b. a funded but unverified driver: a tier refusal, not a top-up message ────
	t.Run("tier gate refusal is legible and moves nothing", func(t *testing.T) {
		if err := ledgerSvc.Credit(ctx, unverified, "seed:poolhold-unverified", "seed-fund-"+unverified, revAcc.ID, funding); err != nil {
			t.Fatalf("fund unverified driver: %v", err)
		}
		other := uuid.NewString()
		before := poolWalletKobo(t, ctx, ledgerSvc, unverified)
		el, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: other, TripID: tripID, DriverUserID: unverified,
			GrossKobo: grossKobo, CashFunded: true, Seq: 1, PoolingEnabled: true,
		})
		if err == nil {
			t.Fatal("a Tier-0 account was allowed to commit a commission hold")
		}
		var ce *CodedError
		if !errors.As(err, &ce) {
			t.Fatalf("tier refusal is %T (%v), want a *CodedError, not an opaque 500", err, err)
		}
		if ce.Status != 403 || ce.Code != CodeNotApproved {
			t.Errorf("tier refusal = %d %q, want 403 %q", ce.Status, ce.Code, CodeNotApproved)
		}
		if ce.Message != tierGateCopy(tiers.ErrWalletDisabled) {
			t.Errorf("tier refusal copy = %q, want the KYC sentence", ce.Message)
		}
		if el.Reason != ReasonTierGate {
			t.Errorf("eligibility reason = %q, want %q", el.Reason, ReasonTierGate)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, unverified); got != before {
			t.Errorf("refused reservation moved the wallet: %d -> %d", before, got)
		}
		if held := mustHeld(t, ctx, svc, other); held != 0 {
			t.Errorf("refused reservation parked %d kobo, want 0", held)
		}
	})

	// ── 3-7. the cash rail lifecycle ───────────────────────────────────────────────
	t.Run("cash rail holds, replays, releases and captures", func(t *testing.T) {
		livePool := uuid.NewString()
		before := poolWalletKobo(t, ctx, ledgerSvc, rich)

		el, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CashFunded: true, Seq: 1, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("reserve: %v", err)
		}
		if !el.Eligible || !el.HoldRequired || el.RequiredKobo <= 0 {
			t.Fatalf("eligibility = %+v, want eligible with a positive hold", el)
		}
		held := el.RequiredKobo

		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before-held {
			t.Errorf("wallet after hold = %d, want %d (balance before %d − held %d)", got, before-held, before, held)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != held {
			t.Errorf("pool hold projection = %d, want %d", p, held)
		}

		// 4. replay of the same delta key is a no-op.
		if _, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CashFunded: true, Seq: 1, PoolingEnabled: true,
		}); err != nil {
			t.Fatalf("replay: %v", err)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before-held {
			t.Errorf("replay double-debited: wallet %d, want %d", got, before-held)
		}

		// 5. the delta rule against a fresh reservation record: already reserved ⇒ 0.
		el2, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CommissionKobo: el.CommissionKobo, ReservedKobo: held,
			CashFunded: true, Seq: 2, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("already-reserved: %v", err)
		}
		if el2.HoldRequired || el2.RequiredKobo != 0 {
			t.Errorf("already-reserved delta = %+v, want required 0 / holdRequired false", el2)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != held {
			t.Errorf("already-reserved changed the hold to %d, want %d", p, held)
		}

		// 6. release refunds exactly once, and a retried release (the sweep tick, the
		// second webhook) cannot pay the driver back twice: same key, same effect.
		if err := svc.releaseCommission(ctx, tripID, livePool, rich, held, 1); err != nil {
			t.Fatalf("release: %v", err)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before {
			t.Errorf("wallet after release = %d, want %d", got, before)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != 0 {
			t.Errorf("hold projection after release = %d, want 0", p)
		}
		if err := svc.releaseCommission(ctx, tripID, livePool, rich, held, 1); err != nil {
			t.Fatalf("release replay: %v", err)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before {
			t.Errorf("release replay paid the driver back twice: wallet %d, want %d", got, before)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != 0 {
			t.Errorf("hold projection after release replay = %d, want 0", p)
		}

		// 8. another pool's id sees none of this.
		if p := mustHeld(t, ctx, svc, uuid.NewString()); p != 0 {
			t.Errorf("an unrelated pool projects %d kobo, want 0", p)
		}
	})

	// The delta rule with money actually moving: a reservation that is PART of the
	// commission must add only the difference. (A fully-covered reservation returns
	// before the journal, so it cannot catch a mutant that debits the whole
	// commission — this subtest is what pins it at the ledger.)
	t.Run("a re-priced pool holds only the delta", func(t *testing.T) {
		livePool := uuid.NewString()
		before := poolWalletKobo(t, ctx, ledgerSvc, rich)

		first, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CashFunded: true, Seq: 1, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("first reserve: %v", err)
		}
		mid := before - first.RequiredKobo
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != mid {
			t.Fatalf("wallet after first hold = %d, want %d", got, mid)
		}

		// The pool takes another rider: the manifest gross — and with it the tier's
		// commission — rises, while reserved_kobo still says what is parked.
		second, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo * 3, ReservedKobo: first.RequiredKobo,
			CashFunded: true, Seq: 2, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("re-price reserve: %v", err)
		}
		if second.RequiredKobo <= 0 {
			t.Fatalf("re-price demanded %d kobo, want a positive delta", second.RequiredKobo)
		}
		if got := second.CommissionKobo - first.RequiredKobo; got != second.RequiredKobo {
			t.Errorf("delta = %d, want commission %d − reserved %d = %d",
				second.RequiredKobo, second.CommissionKobo, first.RequiredKobo, got)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != mid-second.RequiredKobo {
			t.Errorf("wallet after re-price = %d, want %d (only the delta %d may move)",
				got, mid-second.RequiredKobo, second.RequiredKobo)
		}
		wantHeld := first.RequiredKobo + second.RequiredKobo
		if p := mustHeld(t, ctx, svc, livePool); p != wantHeld {
			t.Errorf("pool hold projection = %d, want %d", p, wantHeld)
		}

		// A shrinking pool demands nothing back and moves nothing: release is an
		// explicit act, never a side effect of re-pricing.
		third, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, ReservedKobo: wantHeld,
			CashFunded: true, Seq: 3, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("shrink reserve: %v", err)
		}
		if third.RequiredKobo != 0 || third.HoldRequired {
			t.Errorf("shrink reserve = %+v, want required 0 / holdRequired false", third)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != mid-second.RequiredKobo {
			t.Errorf("shrink moved the wallet to %d, want %d", got, mid-second.RequiredKobo)
		}

		// Two deltas, two release keys: undoing both restores the wallet exactly.
		if err := svc.releaseCommission(ctx, tripID, livePool, rich, first.RequiredKobo, 1); err != nil {
			t.Fatalf("release first delta: %v", err)
		}
		if err := svc.releaseCommission(ctx, tripID, livePool, rich, second.RequiredKobo, 2); err != nil {
			t.Fatalf("release second delta: %v", err)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before {
			t.Errorf("wallet after releasing both deltas = %d, want %d", got, before)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != 0 {
			t.Errorf("hold after both releases = %d, want 0", p)
		}
	})

	t.Run("capture books the hold to revenue once", func(t *testing.T) {
		livePool := uuid.NewString()
		before := poolWalletKobo(t, ctx, ledgerSvc, rich)

		el, err := svc.reserveCommission(ctx, CommissionHoldInput{
			PoolID: livePool, TripID: tripID, DriverUserID: rich,
			GrossKobo: grossKobo, CashFunded: true, Seq: 1, PoolingEnabled: true,
		})
		if err != nil {
			t.Fatalf("reserve: %v", err)
		}
		held := el.RequiredKobo

		// A manifest that disagrees with the ledger is an exception, not a guess.
		if _, err := svc.captureCommission(ctx, tripID, livePool, rich, held+1); err == nil {
			t.Error("capture accepted a manifest amount the pool does not hold")
		}
		if p := mustHeld(t, ctx, svc, livePool); p != held {
			t.Errorf("refused capture changed the hold to %d, want %d", p, held)
		}

		got, err := svc.captureCommission(ctx, tripID, livePool, rich, held)
		if err != nil {
			t.Fatalf("capture: %v", err)
		}
		if got != held {
			t.Errorf("capture returned %d, want %d", got, held)
		}
		if p := mustHeld(t, ctx, svc, livePool); p != 0 {
			t.Errorf("hold after capture = %d, want 0", p)
		}
		// A retried completion finds nothing held: capture is once per pool, so the
		// platform never books the same commission twice.
		again, err := svc.captureCommission(ctx, tripID, livePool, rich, 0)
		if err != nil || again != 0 {
			t.Errorf("second capture = (%d, %v), want (0, nil)", again, err)
		}
		if got := poolWalletKobo(t, ctx, ledgerSvc, rich); got != before-held {
			t.Errorf("wallet after capture = %d, want %d", got, before-held)
		}
	})
}

// mustHeld reads the pool-scoped hold projection, failing the test on a read error.
func mustHeld(t *testing.T, ctx context.Context, s *Service, poolID string) int64 {
	t.Helper()
	held, err := s.poolCommissionHeldKobo(ctx, poolID)
	if err != nil {
		t.Fatalf("hold projection for %s: %v", poolID, err)
	}
	return held
}
