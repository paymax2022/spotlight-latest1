package transport

// LIVE-DB regression for the pooling COMPLETION edge — the rail that turns a confirmed
// pool into closed money when the ride ends. WP-D's deliverable, and the piece staging
// proved missing on 2026-12-23 (pool c3de6eea-341b-4062-81ad-baf9d8786769, staging image
// 291f9798f, read with SELECTs only):
//
//	select e.idempotency_key, e.type, e.amount_kobo from public.ledger_entries e
//	 where e.idempotency_key like 'commission:pool:%'      -> 0 rows
//	select sum(...) for 'hold:pool:c3de6eea%':'delta:1' 102038, '…:delta:3' 20408,
//	                               'release:pool:c3de6eea…:seq:3' 20408  -> 102038 still held
//	select state, paid_at, receipt_ref, settlement_id from trip_pool_participants …  -> NULL ×5
//
// Three separate defects lived here, and each has its own assertion below:
//
//	B2  captureCommission had no production caller at all, so the commission hold taken
//	    out of the driver's wallet at confirm (D-16) never became platform revenue and was
//	    never released either — the kobo left the driver and stopped.
//	B3  settleTrip was pooling-blind: a pooled CASH trip also ran settleCashTrip, which
//	    debits the driver again under `cash_fee:<tripId>` — a key the hold cannot dedupe
//	    against — so the platform collected twice for one ride.
//	B3b a cash pool could never reach SETTLED, because settlePool demanded a settlement
//	    row per participant and a cash ride has none ("Cash trips have no escrow",
//	    service.go:528). The sweep therefore logged and re-selected the same pool forever.
//
// Money rail here is deliberately CASH, so the journals are this package's own
// (hold:/commission:) rather than the settlement engine's, and every row the test creates
// is scoped to its own trip/pool/participant ids. Cleanup is testsupport.CleanupUsers.

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/testsupport"
)

// captureJournalLegs reads the capture journal for one pool. PostJournal writes the two
// sides under `<key>:debit` / `<key>:credit`, so the row count is the idempotence proof:
// a retried completion must leave exactly one DEBIT and one CREDIT, not two of each.
func captureJournalLegs(t *testing.T, ctx context.Context, db *pgxpool.Pool, poolID string) (debit, credit int64, rows int) {
	t.Helper()
	err := db.QueryRow(ctx, `
		SELECT COALESCE(SUM(e.amount_kobo) FILTER (WHERE e.type='DEBIT'),0)::bigint,
		       COALESCE(SUM(e.amount_kobo) FILTER (WHERE e.type='CREDIT'),0)::bigint,
		       count(*)
		  FROM public.ledger_entries e
		 WHERE e.idempotency_key LIKE $1`,
		"commission:pool:"+poolID+"%").Scan(&debit, &credit, &rows)
	if err != nil {
		t.Fatalf("read capture legs for %s: %v", poolID, err)
	}
	return debit, credit, rows
}

// platformLegsForTrip counts EVERY platform-side money record a trip could produce, which
// is T09's question ("how many times did the platform take a cut on this ride?"). It joins
// accounts so the answer is about the money's destination, not about a key spelling.
func platformLegsForTrip(t *testing.T, ctx context.Context, db *pgxpool.Pool, tripID, poolID string) map[string]int {
	t.Helper()
	rows, err := db.Query(ctx, `
		SELECT e.idempotency_key, count(*)
		  FROM public.ledger_entries e
		  JOIN public.ledger_accounts a ON a.id = e.account_id
		 WHERE a.type = 'paymax_revenue'
		   AND (e.idempotency_key LIKE $1 OR e.idempotency_key LIKE $2 OR e.reference LIKE $3)
		 GROUP BY e.idempotency_key`,
		"cash_fee:"+tripID+"%", "commission:pool:"+poolID+"%", "trip:"+tripID+":pool:%")
	if err != nil {
		t.Fatalf("count platform legs of trip %s: %v", tripID, err)
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var k string
		var n int
		if err := rows.Scan(&k, &n); err != nil {
			t.Fatalf("scan platform legs: %v", err)
		}
		out[k] = n
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read platform legs: %v", err)
	}
	return out
}

// TestLiveDB_PoolCompletion_CashRailCapturesOnceAndSettles drives the whole confirmed-ride
// arc on the cash rail — approve the last seat (which funds the hold), complete the trip —
// and asserts the five things the completion edge owes: the hold becomes revenue exactly
// once, no second commission is taken, every commuter gets a money record, the pool and the
// trip both flip, and a re-drive changes nothing.
func TestLiveDB_PoolCompletion_CashRailCapturesOnceAndSettles(t *testing.T) {
	db, svc, led := poolingLiveSvc(t)
	ctx := context.Background()
	if ok, why := commissionHoldAdmissible(t, ctx, db); !ok {
		t.Skipf("ledger_accounts_type_check does not admit %q yet (%s) — the cash rail cannot post",
			ledger.AccountCommissionHold, why)
	}

	f := newPoolDecideFixture(t, ctx, db, svc, 1)
	// The hold is a wallet COMMITMENT under the fail-closed tier gate, so the driver needs
	// a KYC tier and a balance — the honest shape of a real cash driver (the same setup
	// TestLiveDB_PoolCommissionHoldRail uses).
	setDriverKYCTier(t, ctx, db, f.driverUser, 1)
	revAcc, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	const funding = 5_000_000
	if err := led.Credit(ctx, f.driverUser, "seed:poolcompletion-fixtures", "seed-fund-"+f.driverUser, revAcc.ID, funding); err != nil {
		t.Fatalf("fund driver: %v", err)
	}
	// Flip the rail BEFORE the decide: loadPoolByID reads trips.payment_method live, and
	// reserveCommission only moves money for a cash-funded pool (D-16).
	if _, err := db.Exec(ctx, `UPDATE trips SET payment_method='cash' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("make the ride cash: %v", err)
	}

	_, _, qv, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved", Reason: "completion regression"})
	if err != nil {
		t.Fatalf("DecidePoolRequest approved: %v", err)
	}
	if qv.CommissionKobo <= 0 {
		t.Fatalf("fixture commission is %d — nothing to capture", qv.CommissionKobo)
	}
	heldAtConfirm := mustHeld(t, ctx, svc, f.poolID)
	if heldAtConfirm != qv.CommissionKobo {
		t.Fatalf("hold after confirm = %d, want the manifest commission %d — without a funded hold "+
			"there is nothing for the completion edge to capture", heldAtConfirm, qv.CommissionKobo)
	}
	if got := cashFeeRevenueLegKobo(t, ctx, db, led, f.tripID); got != 0 {
		t.Fatalf("cash_fee leg before completion = %d, want 0", got)
	}
	walletAfterConfirm := poolWalletKobo(t, ctx, led, f.driverUser)
	if walletAfterConfirm != funding-heldAtConfirm {
		t.Fatalf("driver wallet = %d after a %d hold on %d funding, want %d",
			walletAfterConfirm, heldAtConfirm, funding, funding-heldAtConfirm)
	}

	// Complete the ride through the driver's own route-level call. Phase is written by hand
	// because the fixture seeds the trip row (there is no accept/arrive/start ladder to
	// walk); the code under test starts at settleTrip, which CompleteTrip calls after the
	// completion commit.
	if _, err := db.Exec(ctx, `UPDATE trips SET phase='in_progress' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("advance the trip to in_progress: %v", err)
	}
	if err := svc.CompleteTrip(ctx, f.tripID, f.driverUser); err != nil {
		t.Fatalf("CompleteTrip: %v", err)
	}

	// ── B2: the hold reached revenue, exactly once ────────────────────────────────────
	debit, credit, rows := captureJournalLegs(t, ctx, db, f.poolID)
	if rows != 2 {
		t.Errorf("capture journal has %d ledger rows, want 2 (one DEBIT on the hold, one CREDIT on revenue)", rows)
	}
	if debit != qv.CommissionKobo || credit != qv.CommissionKobo {
		t.Errorf("capture legs debit=%d credit=%d, want both %d", debit, credit, qv.CommissionKobo)
	}
	if rest := mustHeld(t, ctx, svc, f.poolID); rest != 0 {
		t.Errorf("pool %s still holds %d kobo after completion — the hold was never captured", f.poolID, rest)
	}
	if got := poolWalletKobo(t, ctx, led, f.driverUser); got != walletAfterConfirm {
		t.Errorf("driver wallet moved again on completion: %d -> %d. Completion must capture what was "+
			"already held, not charge the driver a second time", walletAfterConfirm, got)
	}

	// ── B3: the solo cash rail never ran for this trip ─────────────────────────────────
	if got := cashFeeRevenueLegKobo(t, ctx, db, led, f.tripID); got != 0 {
		t.Errorf("cash_fee:%s credited %d kobo — a POOLED trip ran settleCashTrip on top of the pool "+
			"hold, i.e. the platform collected the commission twice", f.tripID, got)
	}
	legs := platformLegsForTrip(t, ctx, db, f.tripID, f.poolID)
	var revenueRows int
	for key, n := range legs {
		if strings.HasPrefix(key, "cash_fee:") {
			t.Errorf("platform leg %s exists on a pooled ride (%d rows)", key, n)
		}
		revenueRows += n
	}
	// One, not two: `platformLegsForTrip` counts rows on a paymax_revenue account, and a
	// capture journal has exactly one — the DEBIT side sits on the commission-hold account.
	// Two revenue rows here would mean the platform booked the cut twice.
	if revenueRows != 1 {
		t.Errorf("%d revenue-account ledger rows for this trip, want 1 (the capture credit): %v",
			revenueRows, legs)
	}

	// ── B3b: the pool and the trip both closed ─────────────────────────────────────────
	pr := readPoolRow(t, ctx, db, f.poolID)
	if pr.state != "SETTLED" {
		t.Errorf("pool state = %q, want SETTLED", pr.state)
	}
	// The reservation record dies with the reservation. A SETTLED pool still carrying
	// reserved_kobo is admin Needs-attention kind HOLD_WITHOUT_CAPTURE, whose predicate is
	// `state IN ('SETTLED','CANCELLED') AND reserved_kobo > 0` (admin_pooling.go:172), so a
	// non-zero value here turns every healthy completed pool into a critical operator
	// alarm — the exact failure this assertion was written for, and the one the first run
	// caught.
	if pr.reservedKobo != 0 {
		t.Errorf("pool %s still records reserved_kobo=%d after the hold became revenue; settlePoolMirror "+
			"must retire the record the way cancelPoolTx does", f.poolID, pr.reservedKobo)
	}
	t.Logf("pool %s after completion: state=%s reserved=%d gross=%v locked=%v net=%v version=%d",
		f.poolID, pr.state, pr.reservedKobo, ptrI64(pr.grossKobo), ptrI64(pr.commissionLockedKobo),
		ptrI64(pr.netKobo), pr.stateVersion)
	if pr.grossKobo == nil || pr.commissionLockedKobo == nil || pr.netKobo == nil {
		t.Fatalf("SETTLED pool has NULL locked totals: %+v", pr)
	}
	if *pr.grossKobo != qv.GrossKobo || *pr.commissionLockedKobo != qv.CommissionKobo || *pr.netKobo != qv.NetKobo {
		t.Errorf("locked totals = (%d,%d,%d), want the manifest (%d,%d,%d)",
			*pr.grossKobo, *pr.commissionLockedKobo, *pr.netKobo, qv.GrossKobo, qv.CommissionKobo, qv.NetKobo)
	}

	type seatMoney struct {
		paidAt      *string
		receiptRef  *string
		settlement  *string
		state       string
		participant string
		rider       string
	}
	seats := map[string]seatMoney{}
	prows, err := db.Query(ctx, `
		SELECT id, rider_id, state, paid_at::text, receipt_ref, settlement_id::text
		  FROM public.trip_pool_participants WHERE pool_id=$1`, f.poolID)
	if err != nil {
		t.Fatalf("read participant money: %v", err)
	}
	defer prows.Close()
	for prows.Next() {
		var s seatMoney
		if err := prows.Scan(&s.participant, &s.rider, &s.state, &s.paidAt, &s.receiptRef, &s.settlement); err != nil {
			t.Fatalf("scan participant money: %v", err)
		}
		seats[s.rider] = s
	}
	if err := prows.Err(); err != nil {
		t.Fatalf("iterate participants: %v", err)
	}
	for _, want := range []struct{ label, riderID string }{
		{"primary rider A", f.riderA},
		{"approved joiner", f.seats[0].riderID},
	} {
		s, ok := seats[want.riderID]
		if !ok {
			t.Errorf("no participant row for %s", want.riderID)
			continue
		}
		if s.state != "APPROVED" {
			t.Errorf("%s seat state = %q, want APPROVED", want.label, s.state)
		}
		if s.paidAt == nil {
			t.Errorf("%s seat has paid_at NULL after a completed cash ride — settlePool refused it "+
				"because a cash rider has no settlement row, which is the reason this pool could never settle",
				want.label)
			continue
		}
		if s.receiptRef == nil || *s.receiptRef == "" {
			t.Errorf("%s seat has no receipt_ref", want.label)
		} else if want2 := poolSettlementReference(f.poolID, s.participant); *s.receiptRef != want2 {
			t.Errorf("%s receipt_ref = %q, want the D-13 leg reference %q", want.label, *s.receiptRef, want2)
		}
		// A cash ride has no settlement row to name. NULL is the honest answer; '' would not
		// even type-check (the column is a uuid), and a fabricated id would send support to a
		// row that does not exist.
		if s.settlement != nil {
			t.Errorf("%s seat carries settlement_id %q on a CASH ride — no escrow row exists for it",
				want.label, *s.settlement)
		}
	}
	// The escrow namespace must stay empty on this rail: no settlePool leg invented a row.
	var escrows int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM public.settlements WHERE reference LIKE $1`,
		"pool:"+f.poolID+"%").Scan(&escrows); err != nil {
		t.Fatalf("count pool settlements: %v", err)
	}
	if escrows != 0 {
		t.Errorf("%d pool:-namespaced settlement rows on a cash ride, want 0", escrows)
	}

	var tripSettled string
	var tripPhase string
	if err := db.QueryRow(ctx, `SELECT settlement_status, phase FROM public.trips WHERE id=$1`, f.tripID).
		Scan(&tripSettled, &tripPhase); err != nil {
		t.Fatalf("read trip mirrors: %v", err)
	}
	if tripPhase != "completed" {
		t.Errorf("trip phase = %q, want completed", tripPhase)
	}
	if tripSettled != "settled" {
		t.Errorf("trips.settlement_status = %q, want settled — markPoolTripSettled must run once every "+
			"participant has a money record", tripSettled)
	}

	// ── the admin read agrees with the ledger ──────────────────────────────────────────
	admin := NewAdminService(svc)
	detail, err := admin.PoolDetail(ctx, f.poolID)
	if err != nil {
		t.Fatalf("PoolDetail: %v", err)
	}
	sum := detail.SettlementSummary
	if sum.SettlementState == nil || *sum.SettlementState != poolAdminSettleSettled {
		t.Errorf("admin settlementState = %q, want %s (participants %v of %v settled, outstanding %v, "+
			"captured-read %v) — a critical exception kind forces DISPUTED whoever the money looks like, "+
			"so read the exception list before assuming the counts",
			ptrStr(sum.SettlementState), poolAdminSettleSettled, ptrI(sum.SettledCount),
			ptrI(sum.ParticipantCount), ptrI64(sum.OutstandingKobo), ptrI64(sum.SettledKobo))
	}
	if sum.OutstandingKobo == nil || *sum.OutstandingKobo != 0 {
		t.Errorf("admin outstandingKobo = %v, want 0 (locked − captured)", sum.OutstandingKobo)
	}
	// The capture read is pinned at EXACTLY the lock, not merely "at least" it. A capture
	// posts a DEBIT/CREDIT pair under one reference, so poolCapturedKobo filters
	// e.type='DEBIT'; drop that filter and this pool reads 2 × locked while every verdict
	// above still passes — outstanding clamps the negative to 0 and SETTLED only asks
	// captured ≥ locked, which is also how a pool that captured half would be reported as
	// finished. The pair is 2 ledger rows for qv.CommissionKobo kobo total (B2), so this
	// comparison is the only place that distinguishes the sum from the doubling.
	caps, capsOK := admin.poolCapturedKobo(ctx, svc.db, []poolCaptureRef{{poolID: f.poolID, tripID: f.tripID}})
	if !capsOK {
		t.Fatalf("poolCapturedKobo read failed — the admin money rail cannot be judged")
	}
	if got := caps[f.poolID]; got != qv.CommissionKobo {
		t.Errorf("captured read = %d kobo, want exactly the locked commission %d — a doubled or halved "+
			"figure here makes PARTIAL indistinguishable from SETTLED", got, qv.CommissionKobo)
	}
	if sum.SettledCount == nil || *sum.SettledCount != 2 {
		t.Errorf("admin settledCount = %v, want 2 receipts", sum.SettledCount)
	}

	// ── idempotence: the reconciler may re-drive a completed pooled trip ───────────────
	// settleTrip is what service.go's stuck-settlement sweep calls; a crash between the
	// completion commit and these writes must converge, not collect twice.
	var again tripRow
	if err := svc.loadTrip(ctx, f.tripID, &again); err != nil {
		t.Fatalf("reload trip: %v", err)
	}
	versionBefore := readPoolRow(t, ctx, db, f.poolID).stateVersion
	if err := svc.settleTrip(ctx, &again); err != nil {
		t.Fatalf("re-drive settleTrip: %v", err)
	}
	if debit2, credit2, rows2 := captureJournalLegs(t, ctx, db, f.poolID); rows2 != 2 || debit2 != debit || credit2 != credit {
		t.Errorf("re-driven completion changed the capture journal: rows=%d debit=%d credit=%d (was rows=2 debit=%d credit=%d)",
			rows2, debit2, credit2, debit, credit)
	}
	if got := cashFeeRevenueLegKobo(t, ctx, db, led, f.tripID); got != 0 {
		t.Errorf("re-driven completion posted a cash_fee leg of %d kobo", got)
	}
	if after := readPoolRow(t, ctx, db, f.poolID); after.stateVersion != versionBefore {
		t.Errorf("pool state_version moved %d -> %d on a replay; settlePoolMirror is guarded on "+
			"state <> 'SETTLED' so a re-drive must write nothing", versionBefore, after.stateVersion)
	}
	if got := poolWalletKobo(t, ctx, led, f.driverUser); got != walletAfterConfirm {
		t.Errorf("driver wallet moved on the replay: %d -> %d", walletAfterConfirm, got)
	}
}

// TestLiveDB_PoolCompletion_WalletPoolStillRefusesWithoutEscrow is the honest boundary of
// this fix, and the executable spec for the remaining blocker. The escrow rail settles a
// participant by finding the settlement row that holds their fare — `pool:<poolID>:p:<participantID>`,
// D-13 — and NOTHING in this tree ever creates that row: the only settlement writers are the
// solo booking escrow (mobility_service.go:164) and the other modules, and JoinPool's money
// step is the driver's commission hold, not a commuter escrow. So a WALLET pool with an
// approved joiner still cannot settle.
//
// That must stay a refusal. The failure this test protects against is the opposite one: a
// completion path that, having gained a cash branch, quietly marks a wallet pool SETTLED and
// its trip `settled` while a commuter's fare was never reserved — the exact stranded-escrow
// defect D-15 names, and the reason TestPoolSettlementRefusesWithoutEscrow exists.
func TestLiveDB_PoolCompletion_WalletPoolStillRefusesWithoutEscrow(t *testing.T) {
	db, svc, led := poolingLiveSvc(t)
	ctx := context.Background()
	f := newPoolDecideFixture(t, ctx, db, svc, 1) // wallet rail: the fixture's trip default

	_, _, qv, _, err := svc.DecidePoolRequest(ctx, f.poolID, f.seats[0].rowID, f.riderA,
		PoolDecideRequest{Decision: "approved", Reason: "wallet rail boundary"})
	if err != nil {
		t.Fatalf("DecidePoolRequest approved: %v", err)
	}
	if _, err := db.Exec(ctx, `UPDATE trips SET phase='in_progress' WHERE id=$1`, f.tripID); err != nil {
		t.Fatalf("advance the trip: %v", err)
	}
	if err := svc.CompleteTrip(ctx, f.tripID, f.driverUser); err == nil {
		t.Fatal("a wallet pool with an approved joiner settled with no commuter escrow — the completion " +
			"edge must not mark money closed that was never reserved")
	} else if !strings.Contains(err.Error(), "no escrow settlement") {
		t.Errorf("CompleteTrip error = %v, want the missing-escrow invariant (the WP-C joiner escrow is "+
			"what this rail still lacks)", err)
	}
	if pr := readPoolRow(t, ctx, db, f.poolID); pr.state != "CONFIRMED" {
		t.Errorf("pool state = %q after the refused settle, want CONFIRMED (unchanged, still a sweep candidate)", pr.state)
	}
	var tripSettled string
	if err := db.QueryRow(ctx, `SELECT settlement_status FROM public.trips WHERE id=$1`, f.tripID).Scan(&tripSettled); err != nil {
		t.Fatalf("read trip settlement_status: %v", err)
	}
	if tripSettled == "settled" {
		t.Error("trips.settlement_status flipped to settled on a pool whose commuters were never charged")
	}
	var paid int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM public.trip_pool_participants WHERE pool_id=$1 AND paid_at IS NOT NULL`,
		f.poolID).Scan(&paid); err != nil {
		t.Fatalf("count receipts: %v", err)
	}
	if paid != 0 {
		t.Errorf("%d participants hold a receipt with no money behind it", paid)
	}
	// The refusal must not have invented a capture either: on the escrow rail the platform's
	// cut is withheld from the escrowed gross at settlement (D-16), never taken from the driver.
	if _, _, rows := captureJournalLegs(t, ctx, db, f.poolID); rows != 0 {
		t.Errorf("%d capture journal rows on the escrow rail, want 0 — that would double-collect against "+
			"D-15's ServiceFeeKobo", rows)
	}
	if got := cashFeeRevenueLegKobo(t, ctx, db, led, f.tripID); got != 0 {
		t.Errorf("cash_fee leg of %d kobo on a WALLET ride", got)
	}
	t.Logf("wallet rail: pool %s locks %d kobo of commission, driver hold %d — the joiner escrow that "+
		"would let this settle is WP-C's remaining deliverable", f.poolID, qv.CommissionKobo,
		mustHeld(t, ctx, svc, f.poolID))
}

// TestLiveDB_PoolCompletion_SoloTripUnaffected guards the other side of the router: a trip
// with no pool must still run the solo escrow loop and the solo cash fee, byte-for-byte as
// before. SettlePooledTrip returns handled=false for it, and the pooling tables are untouched.
func TestLiveDB_PoolCompletion_SoloTripUnaffected(t *testing.T) {
	db, svc, led := poolingLiveSvc(t)
	ctx := context.Background()

	rider := seedCashTestRider(t, ctx, db)
	driver := seedCashTestDriver(t, ctx, db)
	setDriverKYCTier(t, ctx, db, driver, 1)
	revAcc, err := led.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	if err := led.Credit(ctx, driver, "seed:poolcompletion-solo", "seed-solo-"+driver, revAcc.ID, 5_000_000); err != nil {
		t.Fatalf("fund driver: %v", err)
	}

	detail, err := svc.RequestRide(ctx, rider, RequestRideRequest{
		Pickup:        Place{Lat: 6.50, Lng: 3.40, Address: "Pickup"},
		Dest:          Place{Lat: 6.55, Lng: 3.45, Address: "Dest"},
		ServiceType:   "ride_hailing",
		PricingMode:   "instant",
		PaymentMethod: "cash",
	}, "solo-req-"+uuid.New().String())
	if err != nil {
		t.Fatalf("RequestRide: %v", err)
	}
	tripID, _ := detail.Trip["id"].(string)
	if tripID == "" {
		t.Fatal("RequestRide returned no trip id")
	}
	if _, err := db.Exec(ctx, `UPDATE trips SET driver_id=(SELECT id FROM drivers WHERE user_id=$1) WHERE id=$2`,
		driver, tripID); err != nil {
		t.Fatalf("assign the driver: %v", err)
	}
	if _, err := db.Exec(ctx, `UPDATE trips SET phase='in_progress' WHERE id=$1`, tripID); err != nil {
		t.Fatalf("advance the trip: %v", err)
	}
	before := poolWalletKobo(t, ctx, led, driver)
	if err := svc.CompleteTrip(ctx, tripID, driver); err != nil {
		t.Fatalf("CompleteTrip (solo): %v", err)
	}
	var fare int64
	if err := db.QueryRow(ctx, `SELECT fare_kobo FROM trips WHERE id=$1`, tripID).Scan(&fare); err != nil {
		t.Fatalf("read fare: %v", err)
	}
	if fare <= 0 {
		t.Fatalf("fixture fare is %d", fare)
	}
	// The solo cash rail still collects — exactly once, through its own key.
	if got := cashFeeRevenueLegKobo(t, ctx, db, led, tripID); got <= 0 {
		t.Errorf("solo cash trip credited %d kobo, want its platform fee — SettlePooledTrip swallowed the "+
			"solo rail for a ride that has no pool", got)
	}
	if after := poolWalletKobo(t, ctx, led, driver); after >= before {
		t.Errorf("driver wallet did not move on a solo cash ride: %d -> %d", before, after)
	}
	var tripSettled string
	if err := db.QueryRow(ctx, `SELECT settlement_status FROM trips WHERE id=$1`, tripID).Scan(&tripSettled); err != nil {
		t.Fatalf("read settlement_status: %v", err)
	}
	if tripSettled != "settled" {
		t.Errorf("solo trip settlement_status = %q, want settled", tripSettled)
	}
	// No pooling artefacts leaked onto the solo ride.
	var pools int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM public.trip_pools WHERE trip_id=$1`, tripID).Scan(&pools); err != nil {
		t.Fatalf("count pools of the solo trip: %v", err)
	}
	if pools != 0 {
		t.Errorf("%d pool rows for a solo trip", pools)
	}
	testsupport.CleanupUsers(t, db, rider)
}
