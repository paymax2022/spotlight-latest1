// Annual-returns history reads — the free half of the filing story.
//
// The brief asks for "annual returns filing history", and the filing itself is the paid rail
// (PriceKeyAnnualReturnsFiling, bought through Purchase). What belongs here are the two reads
// that tell a merchant and an admin what filing would cost BEFORE money moves:
//
//	OutstandingYears  — which years CAC still expects, and its own canProceed gate.
//	FilingYears       — the same list plus CAC's cost_of_filling figure.
//
// Both are validation-plane reads and debit nothing, which is why they are not gated by the
// pricing table. AnnualReturnsQuote joins the two planes deliberately: it is the number the
// admin should price against, and it refuses to invent a total.
package business

import (
	"context"
	"fmt"
	"strings"

	"spotlight/backend/internal/provider/cac"
)

// OutstandingYears answers "is this entity compliant". CanProceed=false means CAC will treat the
// company as non-ACTIVE until the listed years are filed, so a registration or a document
// purchase that depends on an active entity is worth refusing on the spot rather than after it
// is paid for.
func (s *Service) OutstandingYears(ctx context.Context, rcNumber, entityType string) (*cac.OutstandingReturns, error) {
	rc := strings.ToUpper(strings.TrimSpace(rcNumber))
	if rc == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	out, err := v.OutstandingReturnYears(ctx, rc, VASEntityTypeFor(entityType))
	if err != nil {
		return nil, registryError(err)
	}
	return &out, nil
}

// FilingYears returns the years to file and CAC's own cost for them.
func (s *Service) FilingYears(ctx context.Context, rcNumber, entityType string) (*cac.FilingYears, error) {
	rc := strings.ToUpper(strings.TrimSpace(rcNumber))
	if rc == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	out, err := v.FilingYears(ctx, cac.LivePlane, rc, VASEntityTypeFor(entityType))
	if err != nil {
		return nil, registryError(err)
	}
	return &out, nil
}

// AnnualReturnsQuote is what a client shows before buying the filing rail.
//
// CostKobo is CAC's charge (its naira figure × 100, the same kobo convention the ledger uses)
// and PriceKobo is what Spotlight bills. They are allowed to differ — the margin is the point —
// but an unpriced rail reports ErrPriceNotConfigured rather than a quote of zero, because a
// "free" label on a rail that will 503 at purchase is worse than an error.
type AnnualReturnsQuote struct {
	RCNumber   string   `json:"rcNumber"`
	Years      []string `json:"years"`
	CostKobo   int64    `json:"costKobo"`
	ServiceKey string   `json:"serviceKey"`
	PriceKobo  int64    `json:"priceKobo"`
	// CanProceed is CAC's compliance gate carried through from the outstanding-years read, so
	// one call answers "what is owed" and "may this be filed at all".
	CanProceed bool `json:"canProceed"`
}

func (s *Service) AnnualReturnsQuote(ctx context.Context, rcNumber, entityType string) (*AnnualReturnsQuote, error) {
	rc := strings.ToUpper(strings.TrimSpace(rcNumber))
	if rc == "" {
		return nil, ErrValidation
	}
	years, err := s.FilingYears(ctx, rc, entityType)
	if err != nil {
		return nil, err
	}
	q := &AnnualReturnsQuote{RCNumber: rc, Years: years.Years, CostKobo: years.CostOfFilingNaira * 100,
		ServiceKey: PriceKeyAnnualReturnsFiling}
	price, perr := s.priceForKey(ctx, PriceKeyAnnualReturnsFiling)
	if perr != nil {
		// Unpriced is the honest 503; the years and CAC's cost stay in the error-free part of
		// the response body for the admin who has to set the number.
		return nil, fmt.Errorf("%w (years=%d, cacCostKobo=%d)", perr, len(years.Years), q.CostKobo)
	}
	q.PriceKobo = price.PriceKobo
	// The outstanding read is a second call, and its failure must not turn a working quote into
	// an error: an absent gate is reported as false, which is the closed answer.
	if out, oerr := s.OutstandingYears(ctx, rc, entityType); oerr == nil {
		q.CanProceed = out.CanProceed
	}
	return q, nil
}
