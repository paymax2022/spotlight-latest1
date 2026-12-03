// The module's single money primitive.
//
// Paying for anything in this package posts the SAME shape: one wallet debit split across
// two balanced ledger legs — the CAC pass-through into provider_clearing and Paymax's
// share into paymax_revenue — where the two legs are carved out of ONE merchant-payable
// total (see 20272500000000_business_registry_prices.sql for the polarity).
//
// It lives here, rather than inline in PayRegistrationFee, because the extended CAC
// surface needs it too: an LLC submission (₦100,000), an annual-returns filing, a VRC
// certificate. Two hand-written copies of a double-entry charge is how a partial-charge
// bug reaches production in only one of them — the unwind discipline below is the part no
// one re-derives correctly twice.
package business

import (
	"context"
	"errors"
	"fmt"

	"spotlight/backend/internal/finance/ledger"
)

// twoLegCharge describes one balanced charge. All amounts come from a resolved
// RegistryPrice: callers never pass a kobo figure they computed themselves, which is what
// keeps the additive misreading (fee + platform on top of a total) out of the money path.
type twoLegCharge struct {
	UserID string
	// CACRef / PlatformRef are the ledger references of the two legs. They are distinct
	// on purpose: the reference is what an admin reconciles against CAC's own receipt, and
	// one reference carrying both legs would blur the pass-through into the revenue.
	CACRef      string
	PlatformRef string
	// IdemKey is the caller's Idempotency-Key header value. Leg 1 posts under IdemKey,
	// leg 2 under IdemKey+":platform", so a replay of a half-committed charge converges
	// instead of double-debiting.
	IdemKey string
	Price   RegistryPrice
	// AdvisoryCap runs the pooled daily-cap read before leg 1 (F3) so a caller who cannot
	// fit BOTH legs never starts a half-charge. Each leg's own in-transaction guard inside
	// wallet.Debit → DebitGated stays the authority; nil tiers service skips only this
	// advisory read.
	AdvisoryCap bool
}

// post charges both legs, unwinding leg 1 if leg 2 verifiably never committed.
//
// Repeated Idempotency-Keys converge: ledger.ErrDuplicate on either leg means that leg is
// already posted and the charge counts as paid, so a retried request after a network
// timeout lands on the same money. A charge that was previously REVERSED is the one case
// that must not converge onto the dead key — it runs under the deterministic ":cac:r1"
// successor, and a second unwind refuses rather than spawning keys forever.
func (s *Service) post(ctx context.Context, c twoLegCharge) error {
	// A charge needs two services, and it must refuse before it moves anything if either is
	// absent. Reaching this means a deployment wired a pricing store but not the ledger, and a
	// nil-pointer panic there would abort the request after the CAC call — a 500 where the
	// truth is "this deployment cannot take your money".
	if s.wallet == nil || s.ledger == nil {
		return fmt.Errorf("%w: the wallet and ledger services are not wired on this deployment", ErrProviderUnavailable)
	}
	cacKobo, platformKobo, total := c.Price.CACCreditKobo(), c.Price.PlatformFeeKobo, c.Price.PriceKobo

	// Affordability first: the balance must cover the WHOLE bill before either leg posts,
	// so a short wallet never leaves the merchant charged for one leg only — and never
	// touches a standing account for a charge that cannot happen.
	bal, err := s.wallet.GetBalance(ctx, c.UserID)
	if err != nil {
		return err
	}
	if bal.BalanceKobo < total {
		return ErrInsufficientFunds
	}

	clearingAcc, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		return err
	}
	revAcc, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		return err
	}

	cacKey, cacRevKey := c.IdemKey, c.IdemKey+":cac:rev"
	if reversed, err := s.reversalPosted(ctx, cacRevKey); err != nil {
		return err
	} else if reversed {
		cacKey, cacRevKey = c.IdemKey+":cac:r1", c.IdemKey+":cac:r1:rev"
		if reversed2, err := s.reversalPosted(ctx, cacRevKey); err != nil {
			return err
		} else if reversed2 {
			return fmt.Errorf("%w: charge unwound twice under key %s", ErrConflict, c.IdemKey)
		}
	}

	// Advisory total gate, and only when leg 1 has not already committed — a replay
	// converges through the in-tx verification, not a pooled read that can refuse at cap.
	if c.AdvisoryCap && s.tiers != nil {
		if posted, err := s.ledger.Posted(ctx, cacKey); err != nil {
			return err
		} else if !posted {
			if err := s.tiers.EnforceWalletDebitLimit(ctx, c.UserID, total); err != nil {
				return err
			}
		}
	}

	// Leg 1 — the CAC pass-through.
	if err := s.wallet.Debit(ctx, c.UserID, c.CACRef, cacKey, clearingAcc.ID, cacKobo); err != nil &&
		!errors.Is(err, ledger.ErrDuplicate) {
		if errors.Is(err, ledger.ErrInsufficientFunds) {
			return ErrInsufficientFunds
		}
		return err
	}

	// Leg 2 — Paymax's share of the same bill.
	if platformKobo <= 0 {
		return nil
	}
	platKey := c.IdemKey + ":platform"
	leg2 := s.wallet.Debit(ctx, c.UserID, c.PlatformRef, platKey, revAcc.ID, platformKobo)
	if leg2 == nil || errors.Is(leg2, ledger.ErrDuplicate) {
		return nil
	}
	// Ambiguous outcome: unwind leg 1 only when leg 2 verifiably never committed. A posted
	// pair converges as paid, so an uncertain response never refunds money that landed.
	platPosted, perr := s.ledger.Posted(ctx, platKey)
	if perr != nil {
		return fmt.Errorf("business: platform leg outcome unknown: %w", perr)
	}
	if !platPosted {
		if revErr := s.unwindCacLeg(ctx, c.UserID, c.CACRef, cacKey, cacRevKey, clearingAcc.ID, cacKobo); revErr != nil {
			return fmt.Errorf("business: unwind after platform leg failed: %w", revErr)
		}
	}
	if errors.Is(leg2, ledger.ErrInsufficientFunds) {
		return ErrInsufficientFunds
	}
	return leg2
}
