package paystackcheckout

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// IntentRepository is the pgx-backed IntentStore over
// public.crowdfunding_contribution_paystack_intents. It lives in this package
// because IntentStore's method set references the unexported intentRecord type
// (same arrangement as the restaurant/estate adapters).
type IntentRepository struct{ db *pgxpool.Pool }

// NewIntentStore builds the pgx IntentStore. Wire it at the composition root.
func NewIntentStore(pool *pgxpool.Pool) *IntentRepository { return &IntentRepository{db: pool} }

const intentCols = `reference, campaign_id, contributor_id, request_json, amount_kobo, idempotency_key, status, contribution_id, refund_reference`

func scanIntent(row pgx.Row) (*intentRecord, error) {
	var r intentRecord
	if err := row.Scan(
		&r.Reference, &r.CampaignID, &r.ContributorID, &r.RequestJSON,
		&r.AmountKobo, &r.IdempotencyKey, &r.Status, &r.ContributionID, &r.RefundReference,
	); err != nil {
		return nil, err
	}
	return &r, nil
}

// PutIntent records a pending intent idempotently on idempotency_key. Fresh insert
// → (nil, true, nil); replay of the same key by the same contributor → the existing
// row so the caller reuses the frozen reference/gateway session.
//
// The resolve is CALLER-SCOPED, and that is not cosmetic: idempotency keys are
// client-chosen, so an unscoped lookup would let any member read a stranger's
// checkout (their reference, their amount, their request body) simply by replaying a
// key they guessed or saw in a URL. A key that exists but belongs to someone else is
// a collision, not a replay, and returns ErrIdempotencyKeyConflict.
func (s *IntentRepository) PutIntent(ctx context.Context, in intentRecord) (*intentRecord, bool, error) {
	const ins = `INSERT INTO public.crowdfunding_contribution_paystack_intents
	  (reference, campaign_id, contributor_id, request_json, amount_kobo, idempotency_key, status)
	  VALUES ($1,$2,$3,$4,$5,$6,'pending')
	  ON CONFLICT (idempotency_key) DO NOTHING
	  RETURNING ` + intentCols
	if _, err := scanIntent(s.db.QueryRow(ctx, ins,
		in.Reference, in.CampaignID, in.ContributorID, in.RequestJSON,
		in.AmountKobo, in.IdempotencyKey,
	)); err == nil {
		return nil, true, nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, false, err
	}
	const sel = `SELECT ` + intentCols + `
		FROM public.crowdfunding_contribution_paystack_intents
		WHERE idempotency_key = $1 AND contributor_id = $2`
	existing, err := scanIntent(s.db.QueryRow(ctx, sel, in.IdempotencyKey, in.ContributorID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, ErrIdempotencyKeyConflict
	}
	if err != nil {
		return nil, false, err
	}
	return existing, false, nil
}

// GetByReference resolves an intent by gateway reference. Not-found returns
// ErrUnknownReference so a webhook for a reference this rail never created is a
// benign no-op rather than a retryable fault.
func (s *IntentRepository) GetByReference(ctx context.Context, reference string) (*intentRecord, error) {
	const q = `SELECT ` + intentCols + ` FROM public.crowdfunding_contribution_paystack_intents WHERE reference = $1`
	rec, err := scanIntent(s.db.QueryRow(ctx, q, reference))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrUnknownReference
	}
	return rec, err
}

// GetByContributionID resolves the intent that booked contributionID — the reverse
// lookup the reconciliation path needs when it starts from the donation row rather
// than the gateway reference.
func (s *IntentRepository) GetByContributionID(ctx context.Context, contributionID string) (*intentRecord, error) {
	const q = `SELECT ` + intentCols + ` FROM public.crowdfunding_contribution_paystack_intents WHERE contribution_id = $1`
	rec, err := scanIntent(s.db.QueryRow(ctx, q, contributionID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrUnknownReference
	}
	return rec, err
}

// ClaimForProcessing atomically transitions 'pending' → 'processing' with a single
// conditional UPDATE, so a redelivered webhook racing a status-poll self-heal (or two
// redeliveries) can never both reach the book/refund step. This is the ONLY thing
// standing between a duplicated webhook and a doubly-escrowed donation.
func (s *IntentRepository) ClaimForProcessing(ctx context.Context, reference string) (bool, error) {
	tag, err := s.db.Exec(ctx,
		`UPDATE public.crowdfunding_contribution_paystack_intents SET status = 'processing' WHERE reference = $1 AND status = 'pending'`,
		reference,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// MarkStatus writes the terminal status and, when provided, the contribution id /
// refund reference. COALESCE keeps an already-recorded id on a later status write, and
// confirmed_at is stamped only by the confirm transition.
func (s *IntentRepository) MarkStatus(ctx context.Context, reference, status string, contributionID, refundReference *string) error {
	_, err := s.db.Exec(ctx,
		`UPDATE public.crowdfunding_contribution_paystack_intents
		 SET status = $2,
		     contribution_id = COALESCE($3, contribution_id),
		     refund_reference = COALESCE($4, refund_reference),
		     confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() ELSE confirmed_at END
		 WHERE reference = $1`,
		reference, status, contributionID, refundReference,
	)
	return err
}
