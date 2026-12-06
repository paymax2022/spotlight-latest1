package paystackcheckout

// Live-DB tests for the intents store, gated on TEST_DATABASE_URL like the
// restaurant/estate equivalents:
//
//	export TEST_DATABASE_URL="postgres://postgres:postgres@localhost:54322/postgres"
//	cd backend && go test ./internal/crowdfunding/paystackcheckout/ -run LiveDB -v
//
// These exist to prove the MIGRATION, not just the SQL: the UNIQUE index the replay
// depends on, the conditional-UPDATE claim that the pure tests can only simulate with
// a mutex, and the two CHECKs that make a false money status impossible to write.
// 'confirmed' without a contribution_id and 'refunded' without a refund_reference are
// exactly what a buggy confirm path would produce, and a row asserting them is
// evidence ops can act on — so the constraint is tested by trying to violate it.

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/crowdfunding"
)

func intentsPool(t *testing.T) (*pgxpool.Pool, *IntentRepository) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping crowdfunding intent-store live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	t.Cleanup(pool.Close)
	repo := NewIntentStore(pool)
	return pool, repo
}

func freshIntent(pool *pgxpool.Pool, contributor string) intentRecord {
	key := "cf-intent-" + uuid.NewString()
	return intentRecord{
		Reference:      referenceFor(key),
		CampaignID:     uuid.NewString(),
		ContributorID:  contributor,
		RequestJSON:    []byte(`{"amount_kobo":250000,"idempotency_key":"` + key + `"}`),
		AmountKobo:     250_000,
		IdempotencyKey: key,
		Status:         "pending",
	}
}

func TestLiveDB_PutIntent_ReplayReturnsTheFrozenRow(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	contributor := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.WithoutCancel(ctx), `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = $1`, contributor)
	})

	in := freshIntent(pool, contributor)
	existing, inserted, err := repo.PutIntent(ctx, in)
	if err != nil {
		t.Fatalf("first PutIntent: %v", err)
	}
	if !inserted || existing != nil {
		t.Fatalf("first write = existing:%v inserted:%v, want a fresh insert", existing, inserted)
	}

	// Same key, same contributor, DIFFERENT amount — the store must hand back the
	// FROZEN row, which is what makes the replay reuse the original gateway session.
	changed := in
	changed.AmountKobo = 999_000
	changed.RequestJSON = []byte(`{"amount_kobo":999000,"idempotency_key":"` + in.IdempotencyKey + `"}`)
	existing, inserted, err = repo.PutIntent(ctx, changed)
	if err != nil {
		t.Fatalf("replay PutIntent: %v", err)
	}
	if inserted {
		t.Fatal("replay inserted a second row — the UNIQUE(idempotency_key) index is not doing its job")
	}
	if existing == nil || existing.AmountKobo != 250_000 || existing.Reference != in.Reference {
		t.Fatalf("replay = %+v, want the frozen 250000 / %s", existing, in.Reference)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM crowdfunding_contribution_paystack_intents WHERE idempotency_key = $1`, in.IdempotencyKey).Scan(&rows); err != nil {
		t.Fatalf("count: %v", err)
	}
	if rows != 1 {
		t.Errorf("rows for one key = %d, want 1", rows)
	}
}

func TestLiveDB_PutIntent_ForeignContributorSameKeyConflicts(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	a, b := uuid.NewString(), uuid.NewString()
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = ANY($1)`, []string{a, b})
	})

	in := freshIntent(pool, a)
	if _, _, err := repo.PutIntent(ctx, in); err != nil {
		t.Fatalf("seed: %v", err)
	}

	// Member B replays A's key. Returning A's row here would leak A's reference,
	// amount and request body to B, and let B poll A's checkout status.
	stolen := in
	stolen.ContributorID = b
	_, _, err := repo.PutIntent(ctx, stolen)
	if !errors.Is(err, ErrIdempotencyKeyConflict) {
		t.Fatalf("err = %v, want ErrIdempotencyKeyConflict (not a silent replay of a stranger's intent)", err)
	}
}

func TestLiveDB_ClaimForProcessing_WinnerTakesItOnce(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	contributor := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.WithoutCancel(ctx), `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = $1`, contributor)
	})

	in := freshIntent(pool, contributor)
	if _, _, err := repo.PutIntent(ctx, in); err != nil {
		t.Fatalf("seed: %v", err)
	}
	claimed, err := repo.ClaimForProcessing(ctx, in.Reference)
	if err != nil || !claimed {
		t.Fatalf("first claim = %v, %v, want true", claimed, err)
	}
	again, err := repo.ClaimForProcessing(ctx, in.Reference)
	if err != nil {
		t.Fatalf("second claim: %v", err)
	}
	if again {
		t.Fatal("a second claim succeeded — two deliveries would both book the donation")
	}
}

func TestLiveDB_MarkStatus_ConfirmedStampsIdAndTime(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	contributor := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.WithoutCancel(ctx), `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = $1`, contributor)
	})

	in := freshIntent(pool, contributor)
	if _, _, err := repo.PutIntent(ctx, in); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := repo.ClaimForProcessing(ctx, in.Reference); err != nil {
		t.Fatalf("claim: %v", err)
	}
	cid := uuid.NewString()
	if err := repo.MarkStatus(ctx, in.Reference, "confirmed", &cid, nil); err != nil {
		t.Fatalf("MarkStatus: %v", err)
	}
	got, err := repo.GetByReference(ctx, in.Reference)
	if err != nil {
		t.Fatalf("re-read: %v", err)
	}
	if got.Status != "confirmed" || got.ContributionID == nil || *got.ContributionID != cid {
		t.Fatalf("row = %+v, want confirmed with contribution_id %s", got, cid)
	}
	var confirmedAt *string
	if err := pool.QueryRow(ctx, `SELECT confirmed_at::text FROM crowdfunding_contribution_paystack_intents WHERE reference = $1`, in.Reference).Scan(&confirmedAt); err != nil {
		t.Fatalf("read confirmed_at: %v", err)
	}
	if confirmedAt == nil || *confirmedAt == "" {
		t.Error("confirmed_at was not stamped on the confirm transition")
	}
	// The reverse lookup the reconciliation path uses.
	back, err := repo.GetByContributionID(ctx, cid)
	if err != nil {
		t.Fatalf("GetByContributionID: %v", err)
	}
	if back.Reference != in.Reference {
		t.Errorf("reverse lookup = %s, want %s", back.Reference, in.Reference)
	}
}

// TestLiveDB_StatusCheckConstraintsRejectFalseMoneyStatuses is the migration proof:
// the two CHECKs added on top of the restaurant table's set exist so an intent can
// never assert a money outcome no row supports. Both must be refused by the database.
func TestLiveDB_StatusCheckConstraintsRejectFalseMoneyStatuses(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	contributor := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.WithoutCancel(ctx), `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = $1`, contributor)
	})

	in := freshIntent(pool, contributor)
	if _, _, err := repo.PutIntent(ctx, in); err != nil {
		t.Fatalf("seed: %v", err)
	}

	// 'confirmed' with no contribution_id — a confirm that claims success with no
	// donation row behind it. Measured behaviour (2026-12-06, first run of this test
	// predicted wrongly that the UPDATE would land and leave an inconsistent row):
	// the database REFUSES the write with SQLSTATE 23514, so the honest assertions are
	// "MarkStatus errors" and "the row still says processing".
	before := repo.MarkStatus(ctx, in.Reference, "confirmed", nil, nil)
	if before == nil {
		t.Fatal("MarkStatus wrote status='confirmed' with a NULL contribution_id — the migration's CHECK is not enforced")
	}
	if !strings.Contains(before.Error(), "23514") && !strings.Contains(before.Error(), "confirmed_has_id") {
		t.Errorf("MarkStatus error = %v, want the confirmed_has_id check violation (23514)", before)
	}
	// The refused write must leave the row EXACTLY as it was, so a partial
	// application can never masquerade as a terminal money state.
	var status, statusAfter string
	if err := pool.QueryRow(ctx, `SELECT status FROM crowdfunding_contribution_paystack_intents WHERE reference = $1`, in.Reference).Scan(&status); err != nil {
		t.Fatalf("read back: %v", err)
	}
	if status != "pending" {
		t.Fatalf("pre-write status = %s, want the seeded 'pending' — this test never claims the intent", status)
	}

	// Same for 'refunded' without a refund_reference, written straight (bypassing the
	// service, which always passes one) so the constraint itself is what is tested.
	if _, err := pool.Exec(ctx, `UPDATE crowdfunding_contribution_paystack_intents SET status = 'refunded', contribution_id = NULL WHERE reference = $1`, in.Reference); err == nil {
		t.Error("wrote status='refunded' with a NULL refund_reference — the migration's CHECK is not enforced")
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM crowdfunding_contribution_paystack_intents WHERE reference = $1`, in.Reference).Scan(&statusAfter); err != nil {
		t.Fatalf("read back after refused writes: %v", err)
	}
	if statusAfter != status {
		t.Errorf("status went %s -> %s across two refused writes, want unchanged", status, statusAfter)
	}

	// And an out-of-vocabulary status must be refused, so a Go-side typo cannot
	// invent a seventh state the contract does not document.
	if _, err := pool.Exec(ctx, `UPDATE crowdfunding_contribution_paystack_intents SET status = 'half_refunded' WHERE reference = $1`, in.Reference); err == nil {
		t.Error("accepted a status outside the contract enum")
	}
}

// TestLiveDB_NegativeAmountIsRefused proves amount_kobo > 0, i.e. the frozen intent
// can never record a credit-shaped "donation" that the cross-check would then
// faithfully refund.
func TestLiveDB_NegativeAmountIsRefused(t *testing.T) {
	ctx := context.Background()
	pool, repo := intentsPool(t)
	contributor := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.WithoutCancel(ctx), `DELETE FROM crowdfunding_contribution_paystack_intents WHERE contributor_id = $1`, contributor)
	})

	in := freshIntent(pool, contributor)
	in.AmountKobo = -5_000
	_, _, err := repo.PutIntent(ctx, in)
	if err == nil {
		t.Fatal("a negative frozen amount was accepted")
	}
	if _, err := pool.Exec(ctx, `DELETE FROM crowdfunding_contribution_paystack_intents WHERE reference = $1`, in.Reference); err != nil {
		t.Fatalf("cleanup: %v", err)
	}
	_ = crowdfunding.ContributionMinimumKobo // the same floor the domain enforces
}
