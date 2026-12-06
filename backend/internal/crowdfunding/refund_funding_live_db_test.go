package crowdfunding

// Issue #5 review (H1), live-DB proof for the REFUND half of the card rail.
//
// The settle-side tests in card_rail_live_db_test.go prove the capture is booked
// from the gateway clearing account and never touches the donor's wallet. This file
// proves the mirror image on the way back out, which is the half the rail inherited
// untouched from the wallet design: refund.go routes every 'settled' settlement to
// clawbackSettledLegs, and that function's whole purpose is to put money INTO the
// backer's wallet (DR creator + DR platform revenue → CR backer wallet).
//
// For wallet money that is correct — the money left the wallet, so it returns there.
// For card money it is not: the capture was never in the wallet, so the clawback
// converts a Paystack charge into a spendable balance and the card stays charged.
// That is the exact invariant FEATURE_CHECKOUT_TOPUP_TIER0 was killed for
// (ADR-042/043), re-introduced by the refund path instead of the pay path.
//
// The wallet control test below is what makes the first test's fix meaningful: it
// shows the new refusal is scoped to funding_source='external' and that the clawback
// the wallet rail depends on still runs.

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
)

// TestLiveDB_CardContribution_SettledRefundRefusesNeverWalletCredits is the H1 proof:
// refunding a card-funded contribution must NOT credit the donor's wallet, must NOT
// claw the creator, and must report an error rather than pretend the donor was made
// whole. RefundAll collects the failure into UnrefundedKobo (service.go:533-548), so a
// refusal is a visible, reconcilable outcome; a wallet credit is neither.
func TestLiveDB_CardContribution_SettledRefundRefusesNeverWalletCredits(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, creator := seedCardCampaign(t, ctx, pool, "active", false)
	contributor := seedCardContributor(t, ctx, pool, "refund")

	const amount = int64(250_000) // ₦2,500 → 90/10 = 225_000 to the creator, 25_000 fee
	key := "cf-card-refund-" + uuid.NewString()
	got, err := svc.ContributePaystackFunded(ctx, campaign, contributor,
		ContributeRequest{AmountKobo: amount, IdempotencyKey: key}, amount)
	if err != nil {
		t.Fatalf("ContributePaystackFunded: %v", err)
	}

	// Preconditions, measured rather than assumed: the card rail instant-settles, so
	// the state a real donation sits in IS the state under test. If this ever reads
	// 'escrowed', the rail changed and this test stopped covering the defect.
	var settStatus, fundingSource, contribStatus string
	if err := pool.QueryRow(ctx, `
		SELECT st.status, st.funding_source, co.status
		  FROM contributions co JOIN settlements st ON st.id = co.settlement_id
		 WHERE co.id = $1`, got.ID).
		Scan(&settStatus, &fundingSource, &contribStatus); err != nil {
		t.Fatalf("read rows under test: %v", err)
	}
	if settStatus != string(settlement.StatusSettled) || fundingSource != "external" || contribStatus != "released" {
		t.Fatalf("fixture state = settlement %q/%q contribution %q, want 'settled'/'external'/'released' — this test only proves something about the state card money actually lands in",
			settStatus, fundingSource, contribStatus)
	}

	donorBefore, err := svc.ledger.GetBalance(ctx, contributor)
	if err != nil {
		t.Fatalf("donor balance: %v", err)
	}
	creatorBefore, err := svc.ledger.GetBalance(ctx, creator)
	if err != nil {
		t.Fatalf("creator balance: %v", err)
	}
	if donorBefore != 0 {
		t.Fatalf("donor wallet starts at %d — the fixture must be a member who never topped up, otherwise a credit is invisible in the after-delta", donorBefore)
	}

	outcome, err := RefundContribution(ctx, pool, svc.ledger, svc.settlement, got.ID, "unit-test:card-refund")
	// Errorf, not Fatalf: on the unfixed code every measurement below is the defect,
	// and the full set (balance moved + creator clawed + legs posted + rows flipped)
	// is what makes "this rail only refuses" an insufficient answer visible in the log.
	if !errors.Is(err, ErrExternalRefundUnsupported) {
		t.Errorf("RefundContribution(card-funded, settled) err = %v, want ErrExternalRefundUnsupported — silently succeeding here is what turns a card capture into wallet balance", err)
	}
	if outcome != nil && (outcome.Via != "" || outcome.RefundedKobo != 0) {
		t.Errorf("a refused card refund still reported a result: %+v", outcome)
	}

	// The decisive measurements: nothing moved, in either direction.
	donorAfter, err := svc.ledger.GetBalance(ctx, contributor)
	if err != nil {
		t.Fatalf("donor balance after: %v", err)
	}
	if donorAfter != donorBefore {
		t.Errorf("card refund moved the donor's wallet %d -> %d — external money must return through the gateway, never as a balance", donorBefore, donorAfter)
	}
	creatorAfter, err := svc.ledger.GetBalance(ctx, creator)
	if err != nil {
		t.Fatalf("creator balance after: %v", err)
	}
	if creatorAfter != creatorBefore {
		t.Errorf("card refund clawed the creator wallet %d -> %d — a refusal must reverse no legs, so the ledger stays consistent with the untouched capture", creatorBefore, creatorAfter)
	}

	// A refusal must not even OPEN the clawback key space. Leg keys derive from the
	// contribution id (refund.go:164), so this counts exactly the legs this attempt
	// would have posted.
	var legs int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ledger_entries WHERE idempotency_key LIKE $1`, "cf:refund:"+got.ID+"%").Scan(&legs); err != nil {
		t.Fatalf("count refund legs: %v", err)
	}
	if legs != 0 {
		t.Errorf("refunded-card attempt posted %d clawback legs, want 0", legs)
	}

	// Rows stay where they were: an honest failure leaves the money truth alone, so a
	// later gateway-side reversal still finds a 'settled' settlement to reverse.
	if err := pool.QueryRow(ctx, `SELECT status FROM contributions WHERE id=$1`, got.ID).Scan(&contribStatus); err != nil {
		t.Fatalf("read contribution status: %v", err)
	}
	if contribStatus != "released" {
		t.Errorf("contribution flipped to %q after a refused refund, want 'released' — marking it refunded would hide money nobody returned", contribStatus)
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM settlements WHERE id=$1`, got.SettlementID).Scan(&settStatus); err != nil {
		t.Fatalf("read settlement status: %v", err)
	}
	if settStatus != string(settlement.StatusSettled) {
		t.Errorf("settlement flipped to %q after a refused refund, want 'settled'", settStatus)
	}
}

// TestLiveDB_WalletContribution_SettledRefundStillClawsBackToTheDonor is the control:
// wallet-funded money DID leave the wallet, so the clawback is the right mechanism and
// the H1 guard must not catch it. Without this pair, "the refund now refuses" is
// indistinguishable from "the refund is broken for everyone".
func TestLiveDB_WalletContribution_SettledRefundStillClawsBackToTheDonor(t *testing.T) {
	ctx := context.Background()
	pool, svc := cardRailPool(t)
	campaign, creator := seedCardCampaign(t, ctx, pool, "active", false)
	contributor := seedCardContributor(t, ctx, pool, "walletrefund")

	// Fund the donor and clear the KYC gate, both of which the wallet rail needs and
	// the card rail must not (mirrors ADR-033's tier-gated escrow).
	rev, err := svc.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		t.Fatalf("revenue account: %v", err)
	}
	const funding = int64(1_000_000)
	if err := svc.ledger.Credit(ctx, contributor, "seed-fund", "cf-refund-fund-"+contributor, rev.ID, funding); err != nil {
		t.Fatalf("fund donor wallet: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO user_profiles (id, email, kyc_tier) VALUES ($1,$2,3)
		 ON CONFLICT (id) DO UPDATE SET kyc_tier = EXCLUDED.kyc_tier`,
		contributor, contributor+"@seed.test"); err != nil {
		t.Fatalf("seed kyc tier: %v", err)
	}

	const amount = int64(250_000)
	key := "cf-wallet-refund-" + uuid.NewString()
	got, err := svc.Contribute(ctx, campaign, contributor, ContributeRequest{AmountKobo: amount, IdempotencyKey: key})
	if err != nil {
		t.Fatalf("wallet Contribute: %v", err)
	}

	var fundingSource, settStatus string
	if err := pool.QueryRow(ctx, `
		SELECT st.funding_source, st.status FROM settlements st WHERE st.id=$1`, got.SettlementID).
		Scan(&fundingSource, &settStatus); err != nil {
		t.Fatalf("read settlement: %v", err)
	}
	if fundingSource != "wallet" || settStatus != string(settlement.StatusSettled) {
		t.Fatalf("wallet fixture = %q/%q, want 'wallet'/'settled'", fundingSource, settStatus)
	}

	donorBefore, err := svc.ledger.GetBalance(ctx, contributor)
	if err != nil {
		t.Fatalf("donor balance: %v", err)
	}
	creatorBefore, err := svc.ledger.GetBalance(ctx, creator)
	if err != nil {
		t.Fatalf("creator balance: %v", err)
	}

	outcome, err := RefundContribution(ctx, pool, svc.ledger, svc.settlement, got.ID, "unit-test:wallet-refund")
	if err != nil {
		t.Fatalf("wallet refund refused: %v — the H1 guard is scoped to funding_source='external' and must not catch wallet money", err)
	}
	if outcome.Via != "clawback" || outcome.RefundedKobo != amount {
		t.Errorf("wallet refund outcome = %+v, want via=clawback refunded=%d", outcome, amount)
	}

	donorAfter, err := svc.ledger.GetBalance(ctx, contributor)
	if err != nil {
		t.Fatalf("donor balance after: %v", err)
	}
	if donorAfter != donorBefore+amount {
		t.Errorf("donor wallet %d -> %d, want +%d gross", donorBefore, donorAfter, amount)
	}
	creatorAfter, err := svc.ledger.GetBalance(ctx, creator)
	if err != nil {
		t.Fatalf("creator balance after: %v", err)
	}
	if want := creatorBefore - (amount - amount/10); creatorAfter != want {
		t.Errorf("creator wallet %d -> %d, want %d (provider share clawed back)", creatorBefore, creatorAfter, want)
	}

	if err := pool.QueryRow(ctx, `SELECT status FROM settlements WHERE id=$1`, got.SettlementID).Scan(&settStatus); err != nil {
		t.Fatalf("read settlement status: %v", err)
	}
	if settStatus != string(settlement.StatusRefunded) {
		t.Errorf("settlement after wallet refund = %q, want 'refunded'", settStatus)
	}
}
