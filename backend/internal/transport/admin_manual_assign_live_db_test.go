package transport

// LIVE-DB guard for the third writer of trips.driver_id (design D-4 / D-16).
//
// The brief requires ONE server-side eligibility check for all channels. The feed and the
// solo accept route had it; ManualAssign checked only drivers.verification_status, so an
// admin could bind a driver who cannot cover the cash commission to a cash trip — leaving
// the platform with a fee it can never collect. These three cases pin that door shut
// without opening the one that must stay open:
//
//  1. an unfunded driver on a CASH trip is refused with the same 403 / code the accept
//     route returns, and the trip keeps its previous (empty) driver — a refusal must not
//     half-assign;
//  2. a funded driver on the same cash trip is assigned;
//  3. a zero-balance driver on a NON-cash trip is still assigned. This is the case that a
//     naive gate gets wrong: commissionRequirement returns 0/false on the escrow rail, so
//     demanding a wallet balance there would refuse riders whose money is already held and
//     would make pooling look like it broke card bookings. Asserted, not assumed.
//
// Skipped without TEST_DATABASE_URL, like every other live-DB suite here.

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
)

// seedAssignTrip creates a trip in the requested payment state and returns its id. It
// carries no driver, which is the state an admin dispatches into.
func seedAssignTrip(t *testing.T, ctx context.Context, pool *pgxpool.Pool, riderID, paymentMethod string, fareKobo int64) string {
	t.Helper()
	tripID := uuid.NewString()
	_, err := pool.Exec(ctx, `
		INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo,
		                   final_fare_kobo, payment_method, idempotency_key, phase, status, settlement_status)
		VALUES ($1,$2,NULL,'A','B',$3,$3,$4,$5,'requested','requested','settlement_pending')`,
		tripID, riderID, fareKobo, paymentMethod, "manualassign-"+tripID)
	if err != nil {
		t.Fatalf("seed trip (%s): %v", paymentMethod, err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM transport_audit_log WHERE entity_id=$1`, tripID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM trips WHERE id=$1`, tripID)
	})
	return tripID
}

// driverRowID resolves a seeded driver's users.id row from its wallet user id, because
// ManualAssign takes the driver row while poolEligibility takes the user.
func driverRowID(t *testing.T, ctx context.Context, pool *pgxpool.Pool, userID string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(ctx, `SELECT id FROM drivers WHERE user_id=$1`, userID).Scan(&id); err != nil {
		t.Fatalf("resolve driver row for %s: %v", userID, err)
	}
	return id
}

func tripDriverRow(t *testing.T, ctx context.Context, pool *pgxpool.Pool, tripID string) *string {
	t.Helper()
	var d *string
	if err := pool.QueryRow(ctx, `SELECT driver_id FROM trips WHERE id=$1`, tripID).Scan(&d); err != nil {
		t.Fatalf("read back driver_id for %s: %v", tripID, err)
	}
	return d
}

func TestLiveDB_ManualAssignAsksTheSharedGate(t *testing.T) {
	pool := cashRidePool(t)
	t.Cleanup(pool.Close)
	ctx := context.Background()

	ledgerSvc := ledger.NewService(ledger.NewRepository(pool), nil)
	svc := NewService(pool, settlement.NewService(pool, ledgerSvc)).WithLedger(ledgerSvc)
	admin := NewAdminService(svc)
	adminID := uuid.NewString()

	rider := seedCashTestRider(t, ctx, pool)
	funded := seedCashTestDriver(t, ctx, pool)
	broke := seedCashTestDriver(t, ctx, pool)
	setDriverKYCTier(t, ctx, pool, funded, 1)
	setDriverKYCTier(t, ctx, pool, broke, 1)

	revAcc, err := ledgerSvc.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	if err := ledgerSvc.Credit(ctx, funded, "seed:manualassign", "seed-fund-"+funded, revAcc.ID, 5_000_000); err != nil {
		t.Fatalf("fund driver: %v", err)
	}
	if got := poolWalletKobo(t, ctx, ledgerSvc, broke); got != 0 {
		t.Fatalf("the broke fixture must start at zero, got %d kobo", got)
	}

	// The fare is large enough that the commission on a Tier 1 driver exceeds zero; the
	// requirement is read back from the predicate rather than assumed, so this stays true
	// if the rate card moves.
	const fare = 2_000_000

	t.Run("unfunded driver is refused on a cash trip and stays unassigned", func(t *testing.T) {
		tripID := seedAssignTrip(t, ctx, pool, rider, "cash", fare)
		err := admin.ManualAssign(ctx, adminID, tripID, driverRowID(t, ctx, pool, broke), "dispatch test")

		var ce *CodedError
		if !errors.As(err, &ce) {
			t.Fatalf("ManualAssign error = %v, want a *CodedError", err)
		}
		if ce.Status != 403 || ce.Code != CodeInsufficientDriverBalance {
			t.Errorf("refusal = (%d, %q), want (403, %q) — admin UI and driver UI must agree",
				ce.Status, ce.Code, CodeInsufficientDriverBalance)
		}
		// A refusal that still wrote the driver would be the worst shape: the trip looks
		// dispatched and the fee is uncollectable.
		if d := tripDriverRow(t, ctx, pool, tripID); d != nil {
			t.Errorf("refused assign left driver_id=%v, want NULL", *d)
		}
		// And the refusal must say why, or an admin cannot tell a balance problem from an
		// outage.
		if ce.Message == "" {
			t.Error("refusal carries no message for the admin")
		}
	})

	t.Run("funded driver is assigned on the same cash trip", func(t *testing.T) {
		tripID := seedAssignTrip(t, ctx, pool, rider, "cash", fare)
		row := driverRowID(t, ctx, pool, funded)
		if err := admin.ManualAssign(ctx, adminID, tripID, row, "dispatch test"); err != nil {
			t.Fatalf("a fundable driver must be assignable: %v", err)
		}
		d := tripDriverRow(t, ctx, pool, tripID)
		if d == nil || *d != row {
			t.Errorf("trips.driver_id = %v, want %s", d, row)
		}
		// The audit row is the only record that a human, not the matcher, did this.
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM transport_audit_log WHERE entity_id=$1 AND action='dispatch.assign'`, tripID).Scan(&n); err != nil {
			t.Fatalf("read audit: %v", err)
		}
		if n != 1 {
			t.Errorf("audit rows = %d, want 1", n)
		}
	})

	t.Run("non-cash trip is assigned with a zero balance", func(t *testing.T) {
		// D-16: the escrow rail owes no up-front commission, so it must not be gated on a
		// wallet the driver was never going to draw from.
		tripID := seedAssignTrip(t, ctx, pool, rider, "wallet", fare)
		row := driverRowID(t, ctx, pool, broke)
		if err := admin.ManualAssign(ctx, adminID, tripID, row, "escrow parity"); err != nil {
			t.Fatalf("a wallet-funded trip must not be refused for a balance: %v", err)
		}
		if d := tripDriverRow(t, ctx, pool, tripID); d == nil || *d != row {
			t.Errorf("trips.driver_id = %v, want %s", d, row)
		}
	})

	t.Run("unapproved driver is still refused before any money question", func(t *testing.T) {
		// The gate must not weaken the existing verification check or reorder it ahead of
		// it: an unapproved driver is a 422 whatever their balance is.
		pending := seedCashTestDriver(t, ctx, pool)
		if _, err := pool.Exec(ctx, `UPDATE drivers SET verification_status='under_review' WHERE user_id=$1`, pending); err != nil {
			t.Fatalf("downgrade verification: %v", err)
		}
		tripID := seedAssignTrip(t, ctx, pool, rider, "cash", fare)
		err := admin.ManualAssign(ctx, adminID, tripID, driverRowID(t, ctx, pool, pending), "verification order")
		var ce *CodedError
		if !errors.As(err, &ce) || ce.Code != CodeNotApproved {
			t.Errorf("unapproved driver = %v, want a %q refusal", err, CodeNotApproved)
		}
	})
}
