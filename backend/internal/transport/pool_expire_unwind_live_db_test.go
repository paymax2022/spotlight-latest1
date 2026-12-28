package transport

// LIVE-DB regression for the pooling EXPIRY edge's money (the third rail WP-D left open).
//
// The symptom, read off staging on 2026-12-25 with SELECTs only:
//
//	select id, close_reason, reserved_kobo, commission_locked_kobo, state_version
//	  from trip_pools where close_reason='EXPIRED'
//	  → 2fe18340 102038/102038 · add874be 102038/102038 · a428bfbe 102038/102038
//	select count(*) from ledger_entries where idempotency_key like 'commission:pool:%'
//	  → 0 rows on all three: nothing was ever captured
//
// Three pools, three tickets of the driver's own money still parked in
// AccountCommissionHold, and no code path left that could return it: the pool is CANCELLED,
// so settlePool will never run, and PoolVoid refuses a pool that is not OPEN/CONFIRMED.
// The expiry sweep moved the state and the locked totals and stopped there.
//
// What this test therefore proves, in the order the defect happened:
//
//	1. accept-sharing really takes the money out of the driver's wallet (the hold exists,
//	   on the ledger, not just in a column);
//	2. an expired pool's money columns say "no ride, no revenue" — commission_locked 0,
//	   net = gross — so the admin rail stops reporting a phantom receivable;
//	3. the reservation comes BACK: one reversal pair under the pool's own release key, the
//	   wallet restored to the pre-accept figure, reserved_kobo zeroed;
//	4. a re-driven tick changes nothing, so a sweep that runs twice (two pods, or a retried
//	   reconciler) cannot pay the driver back twice.
//
// Money rail is CASH for the same reason the completion rail's test is: the journals are
// this package's own (hold:/release:) rather than the settlement engine's. Every row is
// scoped to this fixture's ids; cleanup is testsupport.CleanupUsers via the shared fixture.

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
)

// poolMoneyRow reads the four columns the expiry edge owns.
func poolMoneyRow(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID string) (state, reason string, gross, locked, net, reserved int64) {
	t.Helper()
	err := db.QueryRow(ctx, `
		SELECT state, COALESCE(close_reason,''), COALESCE(gross_kobo,0),
		       COALESCE(commission_locked_kobo,0), COALESCE(net_kobo,0), reserved_kobo
		  FROM public.trip_pools WHERE id=$1`, poolID).
		Scan(&state, &reason, &gross, &locked, &net, &reserved)
	if err != nil {
		t.Fatalf("read pool %s: %v", poolID, err)
	}
	return state, reason, gross, locked, net, reserved
}

// releaseLegs counts the reversal pair releaseCommission posts for one pool: one key per
// (pool, state_version), written as `<key>:rev_debit` / `<key>:rev_credit`.
func releaseLegs(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID string) (rows int, kobo int64) {
	t.Helper()
	err := db.QueryRow(ctx, `
		SELECT count(*), COALESCE(SUM(e.amount_kobo) FILTER (WHERE e.type='REVERSAL_DEBIT'),0)::bigint
		  FROM public.ledger_entries e
		 WHERE e.idempotency_key LIKE $1`, "release:pool:"+poolID+"%").Scan(&rows, &kobo)
	if err != nil {
		t.Fatalf("read release legs of %s: %v", poolID, err)
	}
	return rows, kobo
}

func TestLiveDB_PoolExpiryReturnsTheDriversHeldCommission(t *testing.T) {
	db, svc, led := poolingLiveSvc(t)
	ctx := context.Background()
	if ok, why := commissionHoldAdmissible(t, ctx, db); !ok {
		t.Skipf("ledger_accounts_type_check does not admit %q yet (%s) — the cash rail cannot post",
			ledger.AccountCommissionHold, why)
	}

	f := newPoolDecideFixture(t, ctx, db, svc, 1)
	setDriverKYCTier(t, ctx, db, f.driverUser, 1)
	revAcc, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	const funding = 5_000_000
	if err := led.Credit(ctx, f.driverUser, "seed:poolexpiry-fixture", "seed-fund-"+f.driverUser, revAcc.ID, funding); err != nil {
		t.Fatalf("fund driver: %v", err)
	}
	// The rail is a property of the ride's money, so it is set where production sets it.
	if _, err := db.Exec(ctx, `UPDATE trips SET payment_method='cash' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("flip the rail: %v", err)
	}

	var fare int64
	if err := db.QueryRow(ctx, `SELECT fare_kobo FROM public.trip_pools WHERE id=$1`, f.poolID).Scan(&fare); err != nil {
		t.Fatalf("read the pool's fare: %v", err)
	}

	walletBefore := poolWalletKobo(t, ctx, led, f.driverUser)
	if _, _, err := svc.DriverAcceptSharing(ctx, f.tripID, f.driverUser,
		DriverAcceptSharingRequest{SeatsOffered: 4}); err != nil {
		t.Fatalf("DriverAcceptSharing: %v", err)
	}
	_, _, _, _, _, reserved := poolMoneyRow(t, ctx, db, f.poolID)
	if reserved <= 0 {
		t.Skipf("accept-sharing took no commission hold on this database (reserved_kobo=%d) — the live rate "+
			"card gives this driver no cut, so there is nothing for the sweep to return", reserved)
	}
	heldAtAccept := reserved
	if held := mustHeld(t, ctx, svc, f.poolID); held != reserved {
		t.Fatalf("the ledger holds %d for this pool but trip_pools.reserved_kobo says %d — the fixture is "+
			"not on the rail the code believes", held, reserved)
	}
	if got := poolWalletKobo(t, ctx, led, f.driverUser); got != walletBefore-reserved {
		t.Fatalf("wallet after accept-sharing = %d, want %d (the %d kobo hold must leave it)",
			got, walletBefore-reserved, reserved)
	}

	// Make this pool the sweep's problem: its window shut a full grace ago. join_deadline_at
	// is the one column written directly here, because no dial shortens it below the ETA the
	// rails compute — and it is this test's own row, created above.
	const grace = 10 * time.Minute
	if _, err := db.Exec(ctx, `
		UPDATE public.trip_pools SET join_deadline_at = NOW() - $2::interval
		 WHERE id=$1`, f.poolID, formatInterval(2*grace)); err != nil {
		t.Fatalf("age the join window: %v", err)
	}

	// ExpireStalePools is global by design (LIMIT 200 per tick, no id filter). This is a
	// shared staging database, so refuse to close anybody else's pool to prove my own.
	var others int
	if err := db.QueryRow(ctx, `
		SELECT count(*) FROM public.trip_pools q
		 WHERE q.state='OPEN' AND q.join_deadline_at IS NOT NULL
		   AND q.join_deadline_at < NOW() - $1::interval AND q.id <> $2::uuid
		   AND NOT EXISTS (SELECT 1 FROM public.trip_pool_participants m
		                    WHERE m.pool_id = q.id AND m.state='APPROVED' AND m.role='joiner')`,
		formatInterval(grace), f.poolID).Scan(&others); err != nil {
		t.Fatalf("count other stale pools: %v", err)
	}
	if others > 0 {
		t.Skipf("%d pre-existing OPEN pool(s) are past their window on this database; the expiry sweep "+
			"takes every one of them, and closing rows this test did not create is not a fair price for a "+
			"green run", others)
	}

	n, err := svc.ExpireStalePools(ctx, grace)
	if err != nil {
		t.Fatalf("ExpireStalePools: %v", err)
	}
	if n < 1 {
		t.Fatalf("ExpireStalePools expired %d pools, want at least this fixture's", n)
	}

	state, reason, gross, locked, net, reserved := poolMoneyRow(t, ctx, db, f.poolID)
	if state != "CANCELLED" || reason != "EXPIRED" {
		t.Fatalf("expired pool is %s/%s, want CANCELLED/EXPIRED", state, reason)
	}
	if gross != fare || locked != 0 || net != gross {
		t.Errorf("money columns are gross/locked/net = %d/%d/%d, want %d/0/%d — a pool nobody rode books no "+
			"revenue, and a locked commission here is a receivable no capture will ever post",
			gross, locked, net, fare, fare)
	}
	if reserved != 0 {
		t.Errorf("reserved_kobo = %d after the sweep, want 0: the hold below was returned to the driver, and "+
			"a dead pool that still claims one reads as critical HOLD_WITHOUT_CAPTURE forever", reserved)
	}

	// The money itself. Two rows = the balanced REVERSAL_DEBIT/REVERSAL_CREDIT pair under one
	// key; the kobo figure is the whole reservation coming back, not part of it.
	rows, kobo := releaseLegs(t, ctx, db, f.poolID)
	if rows != 2 {
		t.Errorf("release legs for %s = %d rows, want 2 (one reversal pair) — 0 means the sweep closed the "+
			"pool and left the driver's money in the hold account, which is the staging bug", f.poolID, rows)
	}
	if kobo != heldAtAccept {
		t.Errorf("the reversal released %d kobo, want the whole reservation of %d", kobo, heldAtAccept)
	}
	if held := mustHeld(t, ctx, svc, f.poolID); held != 0 {
		t.Errorf("hold projection after expiry = %d kobo, want 0 — AccountCommissionHold still carries this "+
			"pool's commission", held)
	}
	if got := poolWalletKobo(t, ctx, led, f.driverUser); got != walletBefore {
		t.Errorf("driver wallet after the sweep = %d, want %d (the pre-accept balance): released kobo must land "+
			"back where it was taken from, and %d kobo went out", got, walletBefore, reserved)
	}

	// The unanswered request is moot and A's row survives, on the committed row too.
	var approved, declined int
	if err := db.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE state='APPROVED'), count(*) FILTER (WHERE state='DECLINED')
		  FROM public.trip_pool_participants WHERE pool_id=$1`, f.poolID).
		Scan(&approved, &declined); err != nil {
		t.Fatalf("read seats after expiry: %v", err)
	}
	if approved != 1 || declined != 1 {
		t.Errorf("seats after expiry approved/declined = %d/%d, want 1/1", approved, declined)
	}

	// A second tick must be inert: the guarded UPDATE has nothing to write, and the release key
	// means even a re-listed pool could not pay the driver twice.
	again, err := svc.ExpireStalePools(ctx, grace)
	if err != nil {
		t.Fatalf("second ExpireStalePools: %v", err)
	}
	if again != 0 {
		t.Errorf("second tick expired %d pools, want 0", again)
	}
	if rows2, _ := releaseLegs(t, ctx, db, f.poolID); rows2 != rows {
		t.Errorf("release legs went %d → %d on a re-driven tick: the driver was paid back twice", rows, rows2)
	}
	if got := poolWalletKobo(t, ctx, led, f.driverUser); got != walletBefore {
		t.Errorf("driver wallet after the second tick = %d, want %d", got, walletBefore)
	}
}
