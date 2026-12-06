package crowdfunding

// Contribution FUNDING MODES (issue #5).
//
// A campaign can receive money two ways, and they differ in exactly one respect:
// where the kobo comes from. Everything after the money is committed — insert the
// contribution, split 90/10, release, record commission, mark the campaign funded —
// is one code path on purpose (recordAndSettleContribution), because two copies of
// that tail is how rails drift: a card rail that forgets checkAndMarkFunded shows a
// campaign "0% funded" while its creator's wallet has been credited.
//
//	wallet  (Contribute)              EscrowGated: debits the contributor's wallet.
//	                                   Subject to the KYC-tier / daily-debit gate.
//	external(ContributePaystackFunded) EscrowExternal: DR clearing → CR escrow.
//	                                   NO wallet leg, therefore NO tier gate.
//
// The external mode is the rule ADR-042/043 established for checkout: money
// collected by a gateway is held by the platform, it is not a wallet balance, and
// routing it through one would silently turn a donation into a top-up.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/google/uuid"

	"spotlight/backend/go-common/dbutil"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
)

// ContributionMinimumKobo is the ₦1 floor. It is a named constant rather than only
// the wallet route's `binding:"required,min=100"` because the card rail validates in
// Go (its amount is frozen into an intent before any Gin binding runs), and the two
// rails must refuse the same thing. TestContributionMinimumIsTheSameOnBothRails pins
// the value.
const ContributionMinimumKobo = 100

var (
	ErrContributionBelowMinimum = errors.New("crowdfunding: contribution below minimum")
	// ErrVerifiedAmountMismatch is the domain's own copy of the adapter's
	// cross-check. Two independent guards is not redundancy: the adapter compares
	// against the frozen intent, this compares against the request it is about to
	// book, so a caller that reaches the domain directly (a future rail, a
	// reconciliation job replaying a confirmation) still cannot book an amount it
	// never agreed to.
	ErrVerifiedAmountMismatch = errors.New("crowdfunding: verified amount does not match the request")
)

// campaignGate is the slice of a campaign that decides whether it may take money
// right now. One struct, one err() method, both rails.
type campaignGate struct {
	Status       string
	ReviewStatus string
	Deadline     time.Time
	PausedAt     *time.Time
	DeletedAt    *time.Time
}

// err returns the refusal reason, in the order the wallet rail has always used:
// deleted (invisible), paused (creator stopped it), not active, not reviewed, past
// deadline. now is a parameter so the deadline branch is testable without sleeping.
func (g campaignGate) err(now time.Time) error {
	if g.DeletedAt != nil {
		return ErrCampaignNotFound
	}
	if g.PausedAt != nil {
		return ErrCampaignPaused
	}
	if g.Status != "active" {
		return ErrCampaignNotAccepting
	}
	if g.ReviewStatus != "ACTIVE" {
		return ErrCampaignNotReviewed
	}
	if now.After(g.Deadline) {
		return ErrCampaignDeadline
	}
	return nil
}

// loadCampaignGate reads the gate columns and the creator id (the settlement split
// needs it). Missing row and soft-deleted row both report ErrCampaignNotFound — the
// gate itself decides, so the two rails cannot disagree about it.
func (s *Service) loadCampaignGate(ctx context.Context, campaignID string) (campaignGate, string, error) {
	var g campaignGate
	var creatorID string
	err := s.db.QueryRow(ctx,
		`SELECT status, review_status, creator_id, deadline, paused_at, deleted_at FROM campaigns WHERE id=$1`, campaignID).
		Scan(&g.Status, &g.ReviewStatus, &creatorID, &g.Deadline, &g.PausedAt, &g.DeletedAt)
	if err != nil {
		return g, "", ErrCampaignNotFound
	}
	return g, creatorID, nil
}

func checkContributionAmount(amountKobo int64) error {
	if amountKobo < ContributionMinimumKobo {
		return ErrContributionBelowMinimum
	}
	return nil
}

func checkVerifiedAmount(frozenRequestKobo, verifiedKobo int64) error {
	if frozenRequestKobo != verifiedKobo {
		return fmt.Errorf("%w: requested %d kobo, gateway captured %d kobo", ErrVerifiedAmountMismatch, frozenRequestKobo, verifiedKobo)
	}
	return nil
}

// QuoteContribution is the card rail's pre-charge validation: it applies the SAME
// campaign gates and the SAME floor as the wallet rail and returns the amount this
// rail will ask Paystack to collect.
//
// It returns req.AmountKobo unchanged, and that is deliberate: a donation has no
// server-side price to derive, so "quote" here means "accept". If a campaign rule
// ever does adjust the number (a match cap, a rounding step), it must be applied IN
// THIS FUNCTION, so the frozen intent, the gateway cross-check and the booking all
// move together — an adjustment made only at booking time would fight the
// cross-check and refund a correctly-paid donor.
func (s *Service) QuoteContribution(ctx context.Context, campaignID, contributorID string, req ContributeRequest) (int64, error) {
	if err := checkContributionAmount(req.AmountKobo); err != nil {
		return 0, err
	}
	gate, _, err := s.loadCampaignGate(ctx, campaignID)
	if err != nil {
		return 0, err
	}
	if err := gate.err(time.Now()); err != nil {
		return 0, err
	}
	return req.AmountKobo, nil
}

// ContributePaystackFunded books a contribution whose money is ALREADY captured at
// the gateway (verified server-side by the paystackcheckout adapter). It is the
// external-funding twin of Contribute, mirroring restaurant's
// PlaceOrderPaystackFunded, and it is the only writer of card-funded rows.
//
// Order of operations, and why each step is where it is:
//  1. caller-scoped replay BEFORE anything else — a retry after a dropped response
//     must return the receipt they already paid for, not re-validate a campaign that
//     has since paused (the same reasoning as Contribute's comment);
//  2. verified == requested, else refuse with zero writes;
//  3. gates (shared with the wallet rail);
//  4. EscrowExternal + verify the re-read row;
//  5. the shared recordAndSettleContribution tail.
//
// There is deliberately no enforceDebitLimit call: no wallet is debited, so a T0
// member can give by card. That is the intended asymmetry of the tier system (the
// gate limits moving EXISTING balances), not a hole.
func (s *Service) ContributePaystackFunded(ctx context.Context, campaignID, contributorID string, req ContributeRequest, verifiedAmountKobo int64) (*Contribution, error) {
	if existing, ok, err := s.findContributionByIdempotencyKey(ctx, contributorID, req.IdempotencyKey); err != nil {
		return nil, err
	} else if ok {
		if existing.CampaignID != campaignID || existing.AmountKobo != req.AmountKobo {
			return nil, ErrIdempotencyKeyConflict
		}
		return existing, nil
	}

	if err := checkContributionAmount(req.AmountKobo); err != nil {
		return nil, err
	}
	if err := checkVerifiedAmount(req.AmountKobo, verifiedAmountKobo); err != nil {
		return nil, err
	}
	gate, creatorID, err := s.loadCampaignGate(ctx, campaignID)
	if err != nil {
		return nil, err
	}
	if err := gate.err(time.Now()); err != nil {
		return nil, err
	}

	ref := "campaign:" + campaignID + ":contributor:" + contributorID
	sett, err := s.settlement.EscrowExternal(ctx, contributorID, ref, req.IdempotencyKey, "crowdfunding", verifiedAmountKobo)
	if err != nil {
		if errors.Is(err, ledger.ErrDuplicate) {
			return nil, ErrIdempotencyKeyConflict
		}
		return nil, fmt.Errorf("crowdfunding: escrow external contribution: %w", err)
	}
	// EscrowExternal dedupes on the GLOBAL idempotency_key namespace and RE-READS the
	// existing row on a replay — so what came back may be another member's wallet
	// escrow (a key reused across rails) or a different amount. Adopting it would
	// release money this charge never brought, so the re-read row is checked on all
	// four axes before the contribution binds it.
	if sett.PayerID != contributorID || sett.TotalKobo != verifiedAmountKobo ||
		sett.ModuleType != "crowdfunding" || sett.FundingSource != "external" {
		return nil, fmt.Errorf("%w: settlement %s is payer=%s amount=%d module=%s funding=%s, not this card capture",
			ErrIdempotencyKeyConflict, sett.ID, sett.PayerID, sett.TotalKobo, sett.ModuleType, sett.FundingSource)
	}

	return s.recordAndSettleContribution(ctx, campaignID, creatorID, contributorID, req, sett.ID)
}

// recordAndSettleContribution is the post-money core BOTH rails share: insert the
// contribution, apply the 90/10 split immediately ("keep what you raise", not
// goal-gated), record commission, then re-evaluate the funding state.
//
// A settle failure leaves the row 'escrowed' rather than unwinding: the contributor's
// money is already accounted for, and the existing manual sweep picks it up. Changing
// that here changes both rails at once, which is the point of the shared function.
func (s *Service) recordAndSettleContribution(ctx context.Context, campaignID, creatorID, contributorID string, req ContributeRequest, settlementID string) (*Contribution, error) {
	contrib := &Contribution{
		ID:             uuid.New().String(),
		CampaignID:     campaignID,
		ContributorID:  contributorID,
		AmountKobo:     req.AmountKobo,
		Status:         "escrowed",
		IdempotencyKey: req.IdempotencyKey,
		SettlementID:   settlementID,
		CreatedAt:      time.Now(),
	}
	const insertC = `
		INSERT INTO contributions (id, campaign_id, contributor_id, amount_kobo, status, idempotency_key, settlement_id)
		VALUES ($1,$2,$3,$4,'escrowed',$5,$6)`
	if _, err := s.db.Exec(ctx, insertC, contrib.ID, contrib.CampaignID, contrib.ContributorID, contrib.AmountKobo, contrib.IdempotencyKey, contrib.SettlementID); err != nil {
		// 23505 here with the caller-scoped replay miss above is the durable signal of
		// a cross-user key clash — contributions.idempotency_key is UNIQUE. Report it
		// as a conflict rather than a server fault (the M16 convention).
		if dbutil.IsUniqueViolation(err) {
			return nil, ErrIdempotencyKeyConflict
		}
		return nil, fmt.Errorf("crowdfunding: insert contribution: %w", err)
	}

	split := settlement.Split{ProviderID: creatorID, ProviderPct: CreatorPayoutPct, PlatformPct: PlatformFeePct}
	if err := s.settlement.Settle(ctx, contrib.SettlementID, split); err != nil {
		log.Printf("[crowdfunding] instant settle failed for contribution %s (left escrowed, needs manual sweep): %v", contrib.ID, err)
	} else if _, err := s.db.Exec(ctx, `UPDATE contributions SET status='released' WHERE id=$1`, contrib.ID); err != nil {
		log.Printf("[crowdfunding] settled contribution %s but failed to flip status to released: %v", contrib.ID, err)
	} else {
		contrib.Status = "released"
		creatorRef := creatorID
		s.recordCommissionSafe(ctx, "Community", "Crowdfunding", "", contrib.AmountKobo, contrib.ID, &creatorRef)
	}

	s.checkAndMarkFunded(ctx, campaignID)
	return contrib, nil
}
