package crowdfunding

// Issue #5, live-DB proof for the card/bank contribution rail. Gated on
// TEST_DATABASE_URL exactly like the sibling adoption-guard tests:
//
//	export TEST_DATABASE_URL="postgres://postgres:postgres@localhost:54322/postgres"
//	cd backend && go test ./internal/crowdfunding/ -run LiveDB_CardContribution -v
//
// What the pure gate tests cannot show, these can: which LEDGER LEGS the money
// actually produces. The single rule under test is the one that killed
// FEATURE_CHECKOUT_TOPUP_TIER0 (ADR-042/043) — card money escrows from the
// gateway's clearing account and must NEVER touch the contributor's wallet, not as
// a credit (that would be a top-up) and not as a debit (there is nothing there to
// debit). "The code calls EscrowExternal" is a reading; "the wallet account has
// zero DEBIT legs afterwards" is a measurement.

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	goredis "github.com/redis/go-redis/v9"

	financeledger "spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/testsupport"
)

func cardRailPool(t *testing.T) (*pgxpool.Pool, *Service) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL — skipping crowdfunding card-rail live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	t.Cleanup(pool.Close)
	ledgerSvc := financeledger.NewService(financeledger.NewRepository(pool), (*goredis.Client)(nil))
	return pool, NewService(pool, ledgerSvc, settlement.NewService(pool, ledgerSvc))
}

// seedCardCampaign creates an ACTIVE campaign owned by a fresh creator and returns
// (campaignID, creatorID). Cleanup removes contributions/settlements before the
// campaign itself so the FKs cannot strand a row.
func seedCardCampaign(t *testing.T, ctx context.Context, pool *pgxpool.Pool, status string, paused bool) (string, string) {
	t.Helper()
	campaign, creator := uuid.NewString(), uuid.NewString()
	for _, u := range []string{creator} {
		testsupport.CleanupUsers(t, pool, u)
		if _, err := pool.Exec(ctx, `
			INSERT INTO auth.users (id, email, aud, role)
			VALUES ($1, $2, 'authenticated', 'authenticated')
			ON CONFLICT (id) DO NOTHING`, u, "cf-card-creator-"+u[:8]+"@test.local"); err != nil {
			t.Fatalf("seed creator: %v", err)
		}
	}
	pausedAt := "NULL"
	if paused {
		pausedAt = "now()"
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO campaigns (id, creator_id, title, goal_kobo, status, review_status, paused_at, deadline)
		VALUES ($1,$2,'Card rail fixture',10000000,$3,'ACTIVE',`+pausedAt+`, NOW() + INTERVAL '30 days')`,
		campaign, creator, status); err != nil {
		t.Fatalf("seed campaign: %v", err)
	}
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM contributions WHERE campaign_id = $1`, campaign)
		_, _ = pool.Exec(c, `DELETE FROM campaigns WHERE id = $1`, campaign)
		_, _ = pool.Exec(c, `DELETE FROM auth.users WHERE id = $1`, creator)
	})
	return campaign, creator
}

func seedCardContributor(t *testing.T, ctx context.Context, pool *pgxpool.Pool, tag string) string {
	t.Helper()
	id := uuid.NewString()
	testsupport.CleanupUsers(t, pool, id)
	if _, err := pool.Exec(ctx, `
		INSERT INTO auth.users (id, email, aud, role)
		VALUES ($1, $2, 'authenticated', 'authenticated')
		ON CONFLICT (id) DO NOTHING`, id, "cf-card-"+tag+"-"+id[:8]+"@test.local"); err != nil {
		t.Fatalf("seed contributor: %v", err)
	}
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM contributions WHERE contributor_id = $1`, id)
		_, _ = pool.Exec(c, `DELETE FROM auth.users WHERE id = $1`, id)
	})
	return id
}

// TestLiveDB_CardContribution_EscrowsFromClearingNeverWallet is the money-shape
// proof: funding_source must be 'external', and the contributor's wallet account
// must carry ZERO debit legs for this key. A T0 member with an empty wallet must be
// able to give by card, which is only true if the wallet rail's tier gate is
// structurally absent from this path.
func TestLiveDB_CardContribution_EscrowsFromClearingNeverWallet(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, _ := seedCardCampaign(t, ctx, pool, "active", false)
	contributor := seedCardContributor(t, ctx, pool, "happy")

	wallet, err := svc.ledger.GetOrCreateUserWallet(ctx, contributor)
	if err != nil {
		t.Fatalf("wallet: %v", err)
	}

	const amount = int64(250_000)
	key := "cf-card-happy-" + uuid.NewString()
	got, err := svc.ContributePaystackFunded(ctx, campaign, contributor,
		ContributeRequest{AmountKobo: amount, IdempotencyKey: key}, amount)
	if err != nil {
		t.Fatalf("ContributePaystackFunded: %v", err)
	}
	if got.ID == "" || got.AmountKobo != amount {
		t.Fatalf("contribution = %+v, want id set and amount %d", got, amount)
	}

	var fundingSource, payerID string
	var totalKobo int64
	if err := pool.QueryRow(ctx, `
		SELECT funding_source, payer_id, total_kobo FROM settlements WHERE idempotency_key = $1`, key).
		Scan(&fundingSource, &payerID, &totalKobo); err != nil {
		t.Fatalf("settlement lookup: %v", err)
	}
	if fundingSource != "external" {
		t.Errorf("settlement funding_source = %q, want 'external' — card money must not be booked as a wallet escrow", fundingSource)
	}
	if payerID != contributor || totalKobo != amount {
		t.Errorf("settlement = %s/%d, want %s/%d", payerID, totalKobo, contributor, amount)
	}

	// The decisive measurement: no leg anywhere on this contributor's wallet for
	// this key. EscrowGated would have written a DEBIT; EscrowExternal writes none.
	var walletDebits int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ledger_entries WHERE account_id = $1 AND type = 'DEBIT' AND idempotency_key LIKE $2`,
		wallet.ID, key+"%").Scan(&walletDebits); err != nil {
		t.Fatalf("count wallet debits: %v", err)
	}
	if walletDebits != 0 {
		t.Errorf("card contribution debited the contributor's wallet %d times — card money must never route through a wallet balance", walletDebits)
	}

	// And the journal this rail DID write must balance. Measured shape (2026-12-06,
	// read off live rows rather than assumed): PostJournal stores each leg under the
	// JOURNAL key plus a leg suffix, so an escrow opened with idempotency key K writes
	// "K:escrow:debit" and "K:escrow:credit" — an equality probe on bare "K:escrow"
	// matches nothing and reads as "no legs posted" (this assertion was exactly that
	// broken probe on its first run).
	var debit, credit int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ledger_entries WHERE idempotency_key = $1 AND type = 'DEBIT'`, key+":escrow:debit").Scan(&debit); err != nil {
		t.Fatalf("count escrow debits: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ledger_entries WHERE idempotency_key = $1 AND type = 'CREDIT'`, key+":escrow:credit").Scan(&credit); err != nil {
		t.Fatalf("count escrow credits: %v", err)
	}
	if debit != 1 || credit != 1 {
		t.Errorf("escrow journal legs = %d debit / %d credit, want 1/1 (double-entry must balance for the capture)", debit, credit)
	}
	// The debit leg must sit on the CLEARING account, never on a wallet — the mirror
	// image of the wallet-debits-zero check above, and the reason funding_source
	// alone is not enough (a row can claim 'external' with a wallet leg behind it).
	// Account types were read off the dev DB: user_wallet | group_wallet | escrow |
	// refund | trading_fund_clearing | …, so "not user_wallet" is the clearing side.
	var clearingDebits int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ledger_entries le
		  JOIN ledger_accounts a ON a.id = le.account_id
		 WHERE le.idempotency_key = $1 AND le.type = 'DEBIT' AND a.type <> 'user_wallet'`, key+":escrow:debit").Scan(&clearingDebits); err != nil {
		t.Fatalf("count clearing debits: %v", err)
	}
	if clearingDebits != 1 {
		t.Errorf("external escrow debit legs on non-wallet accounts = %d, want 1 (DR AccountProviderClearing)", clearingDebits)
	}
}

// TestLiveDB_CardContribution_RejectsVerifiedAmountDrift: the domain is the second
// line of defence after the adapter's cross-check. A booking whose verified amount
// is not the frozen request amount must produce NO rows at all.
func TestLiveDB_CardContribution_RejectsVerifiedAmountDrift(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, _ := seedCardCampaign(t, ctx, pool, "active", false)
	contributor := seedCardContributor(t, ctx, pool, "drift")

	key := "cf-card-drift-" + uuid.NewString()
	_, err := svc.ContributePaystackFunded(ctx, campaign, contributor,
		ContributeRequest{AmountKobo: 100_000, IdempotencyKey: key}, 150_000)
	if !errors.Is(err, ErrVerifiedAmountMismatch) {
		t.Fatalf("err = %v, want ErrVerifiedAmountMismatch", err)
	}
	assertNoContributionRows(t, ctx, pool, key, contributor)
}

// TestLiveDB_CardContribution_PausedCampaignRefusesMoney is the gate-parity proof in
// the live plane: the card rail must refuse a paused campaign with the SAME sentinel
// the wallet rail uses, and refuse it before any ledger write. This is the defect a
// per-rail copy of the gate list produces, so it is tested rather than asserted in a
// comment.
func TestLiveDB_CardContribution_PausedCampaignRefusesMoney(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, _ := seedCardCampaign(t, ctx, pool, "active", true)
	contributor := seedCardContributor(t, ctx, pool, "paused")

	key := "cf-card-paused-" + uuid.NewString()
	_, err := svc.ContributePaystackFunded(ctx, campaign, contributor,
		ContributeRequest{AmountKobo: 100_000, IdempotencyKey: key}, 100_000)
	if !errors.Is(err, ErrCampaignPaused) {
		t.Fatalf("err = %v, want ErrCampaignPaused (the wallet rail's sentinel)", err)
	}
	assertNoContributionRows(t, ctx, pool, key, contributor)
}

// TestLiveDB_CardContribution_ReplayIsIdempotentAndCallerScoped: a retry after a
// dropped response must return the SAME contribution (one row, one escrow journal),
// and a DIFFERENT contributor using the same key must not receive the first
// person's receipt.
func TestLiveDB_CardContribution_ReplayIsIdempotentAndCallerScoped(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, _ := seedCardCampaign(t, ctx, pool, "active", false)
	first := seedCardContributor(t, ctx, pool, "replay-a")
	second := seedCardContributor(t, ctx, pool, "replay-b")

	key := "cf-card-replay-" + uuid.NewString()
	req := ContributeRequest{AmountKobo: 80_000, IdempotencyKey: key}
	a, err := svc.ContributePaystackFunded(ctx, campaign, first, req, 80_000)
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	again, err := svc.ContributePaystackFunded(ctx, campaign, first, req, 80_000)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if again.ID != a.ID {
		t.Errorf("replay returned contribution %s, want the original %s", again.ID, a.ID)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM contributions WHERE idempotency_key = $1`, key).Scan(&rows); err != nil {
		t.Fatalf("count rows: %v", err)
	}
	if rows != 1 {
		t.Errorf("contributions rows for one key = %d, want 1", rows)
	}
	if _, err := svc.ContributePaystackFunded(ctx, campaign, second, req, 80_000); !errors.Is(err, ErrIdempotencyKeyConflict) {
		t.Errorf("a foreign contributor replaying someone else's key got %v, want ErrIdempotencyKeyConflict", err)
	}
}

func assertNoContributionRows(t *testing.T, ctx context.Context, pool *pgxpool.Pool, key, contributor string) {
	t.Helper()
	var contribs, settl int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM contributions WHERE idempotency_key = $1 OR contributor_id = $2`, key, contributor).Scan(&contribs); err != nil {
		t.Fatalf("count contributions: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM settlements WHERE idempotency_key = $1`, key).Scan(&settl); err != nil {
		t.Fatalf("count settlements: %v", err)
	}
	if contribs != 0 || settl != 0 {
		t.Errorf("refused booking left %d contribution / %d settlement rows, want 0/0 — a refusal must not consume the caller's key", contribs, settl)
	}
}
