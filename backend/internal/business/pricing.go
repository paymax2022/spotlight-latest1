// Admin-editable registration pricing.
//
// The money path used to read two compiled constants (DefaultRegistrationFeeKobo +
// DefaultPlatformFeeKobo) for every entity type. This file resolves the price from
// public.business_registry_prices (migration 20272500000000) instead, so an operator
// can re-price a Business Name (₦20,000) or an LLC (₦100,000) without a deploy.
//
// THE ONE RULE THAT MATTERS HERE: RegistryPrice.PriceKobo is the WHOLE amount the
// merchant pays. PlatformFeeKobo is Paymax's share carved OUT of it, and the CAC
// pass-through is the remainder. The old constants were additive (fee + platform =
// total), so reading a price row through that mental model overcharges by the platform
// fee. The table's CHECK (platform_fee_kobo BETWEEN 0 AND price_kobo) makes that
// impossible to seed, and CACCreditKobo() is the only place the subtraction happens.
package business

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Service keys the pricing table is seeded with. Open vocabulary on the DB side (a new
// priced CAC service is an INSERT), but the entity-type mapping below is exhaustive, so
// these three are the only keys the registration money path can ask for today.
const (
	PriceKeyBN      = "bn_registration"
	PriceKeyLLC     = "llc_registration"
	PriceKeyDefault = "default"
)

// ErrPriceNotConfigured means the pricing table has no active row for the service being
// paid for — not even the `default` fallback. Surfaced as 503: this is a configuration
// fact, and there is deliberately NO silent fallback to a compiled amount on a live
// lookup. Charging a stale ₦17,000 because a row was deleted would take money for a
// service priced differently; refusing the payment is the honest answer. A nil
// Repository (a unit-test Service with no DB) is the only case that uses the constants.
var ErrPriceNotConfigured = errors.New("business: registration price is not configured")

// RegistryPrice is one priced service.
type RegistryPrice struct {
	ServiceKey string `json:"serviceKey"`
	Label      string `json:"label"`
	// PriceKobo is the merchant-payable total, integer kobo (2_000_000 = ₦20,000).
	PriceKobo int64 `json:"priceKobo"`
	// PlatformFeeKobo is Paymax's share OF PriceKobo, credited to paymax_revenue.
	PlatformFeeKobo int64     `json:"platformFeeKobo"`
	IsActive        bool      `json:"isActive"`
	Reason          string    `json:"reason,omitempty"`
	UpdatedBy       string    `json:"updatedBy,omitempty"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// CACCreditKobo is the pass-through leg credited to provider_clearing: what the
// merchant's payment owes onward to the registry.
func (p RegistryPrice) CACCreditKobo() int64 { return p.PriceKobo - p.PlatformFeeKobo }

// ServiceKeyFor maps a registration's entity type to its priced service key. Anything
// that is not a Business Name or an LLC (incorporated_trustee today) resolves to
// `default`, whose seeded row reproduces the pre-migration constants exactly.
func ServiceKeyFor(entityType EntityType) string {
	switch entityType {
	case EntityBusinessName:
		return PriceKeyBN
	case EntityCompany:
		return PriceKeyLLC
	default:
		return PriceKeyDefault
	}
}

const registryPriceCols = `service_key, label, price_kobo, platform_fee_kobo, is_active,
	COALESCE(reason, ''), COALESCE(updated_by::text, ''), updated_at`

func scanRegistryPrice(row pgx.Row) (*RegistryPrice, error) {
	var p RegistryPrice
	err := row.Scan(&p.ServiceKey, &p.Label, &p.PriceKobo, &p.PlatformFeeKobo, &p.IsActive,
		&p.Reason, &p.UpdatedBy, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrPriceNotConfigured
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// GetRegistryPrice loads one ACTIVE price, live and uncached: a re-priced service must
// reach the next merchant immediately. Inactive rows read as not-configured so the
// caller falls through to `default`. ErrPriceNotConfigured for a miss; any other error
// is a real DB failure and propagates.
func (r *Repository) GetRegistryPrice(ctx context.Context, serviceKey string) (*RegistryPrice, error) {
	return r.registryPrice(ctx, serviceKey, true)
}

// lookupRegistryPrice reads a row whatever its active state — the admin write path needs
// the current is_active so an edit that omits the flag cannot quietly retire a price.
func (r *Repository) lookupRegistryPrice(ctx context.Context, serviceKey string) (*RegistryPrice, error) {
	return r.registryPrice(ctx, serviceKey, false)
}

func (r *Repository) registryPrice(ctx context.Context, serviceKey string, activeOnly bool) (*RegistryPrice, error) {
	where := `service_key = $1`
	if activeOnly {
		where += ` AND is_active`
	}
	row := r.db.QueryRow(ctx, `SELECT `+registryPriceCols+`
		FROM public.business_registry_prices WHERE `+where, strings.TrimSpace(serviceKey))
	p, err := scanRegistryPrice(row)
	if errors.Is(err, ErrPriceNotConfigured) {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("business: get registry price %q: %w", serviceKey, err)
	}
	return p, nil
}

// ListRegistryPrices returns every row, active or not, highest price first — the admin
// console needs to see (and re-enable) a retired price.
func (r *Repository) ListRegistryPrices(ctx context.Context) ([]RegistryPrice, error) {
	rows, err := r.db.Query(ctx, `SELECT `+registryPriceCols+`
		FROM public.business_registry_prices ORDER BY price_kobo DESC, service_key ASC`)
	if err != nil {
		return nil, fmt.Errorf("business: list registry prices: %w", err)
	}
	defer rows.Close()
	var out []RegistryPrice
	for rows.Next() {
		p, serr := scanRegistryPrice(rows)
		if serr != nil {
			return nil, fmt.Errorf("business: scan registry price: %w", serr)
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

// UpsertRegistryPrice creates or edits one price (the admin pricing console). updatedBy
// is the acting admin's user id, best-effort: the column has no FK precisely so an
// operator without a user_profiles row can still re-price.
//
// An edit changes what the NEXT payment costs. It cannot move money already taken:
// business_profiles.fee_kobo and metadata.feeBreakdown froze the split at charge time,
// and the Paystack rail freezes it on the pending checkout (see feePaystack).
func (r *Repository) UpsertRegistryPrice(ctx context.Context, p RegistryPrice, updatedBy string) (*RegistryPrice, error) {
	row := r.db.QueryRow(ctx, `
		INSERT INTO public.business_registry_prices
			(service_key, label, price_kobo, platform_fee_kobo, is_active, reason, updated_by, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,'')::uuid,now())
		ON CONFLICT (service_key) DO UPDATE SET
			label             = EXCLUDED.label,
			price_kobo        = EXCLUDED.price_kobo,
			platform_fee_kobo = EXCLUDED.platform_fee_kobo,
			is_active         = EXCLUDED.is_active,
			reason            = EXCLUDED.reason,
			updated_by        = EXCLUDED.updated_by,
			updated_at        = now()
		RETURNING `+registryPriceCols,
		p.ServiceKey, p.Label, p.PriceKobo, p.PlatformFeeKobo, p.IsActive, p.Reason, updatedBy)
	out, err := scanRegistryPrice(row)
	if err != nil {
		if errors.Is(err, ErrPriceNotConfigured) {
			// A RETURNING that finds nothing cannot happen after an INSERT ... ON
			// CONFLICT DO UPDATE unless a policy filtered the row (RLS is enabled and
			// the pool is service-role). Treat it as a hard failure, not a silent miss.
			return nil, fmt.Errorf("business: upsert registry price %q wrote no visible row", p.ServiceKey)
		}
		return nil, fmt.Errorf("business: upsert registry price %q: %w", p.ServiceKey, err)
	}
	return out, nil
}

// priceKeyRE is the table's own service_key CHECK compiled into Go (migration
// 20272500000000), so a malformed key from the console is a 422 with a field message
// rather than a Postgres constraint violation surfacing as a 500.
var priceKeyRE = regexp.MustCompile(`^[a-z0-9_]{1,64}$`)

// validatePrice rejects a price the table would refuse, with a domain error (422)
// instead of a Postgres CHECK violation (500). Every message names the field so the
// console can put the reason next to the input.
func validatePrice(p RegistryPrice) error {
	switch {
	case !priceKeyRE.MatchString(p.ServiceKey):
		return fmt.Errorf("%w: serviceKey must match %s", ErrValidation, priceKeyRE.String())
	case strings.TrimSpace(p.Label) == "":
		return fmt.Errorf("%w: label is required", ErrValidation)
	case p.PriceKobo < 0:
		return fmt.Errorf("%w: priceKobo must be >= 0", ErrValidation)
	case p.PlatformFeeKobo < 0:
		return fmt.Errorf("%w: platformFeeKobo must be >= 0", ErrValidation)
	case p.PlatformFeeKobo > p.PriceKobo:
		return fmt.Errorf("%w: platformFeeKobo (%d) cannot exceed the merchant-payable priceKobo (%d)",
			ErrValidation, p.PlatformFeeKobo, p.PriceKobo)
	}
	return nil
}

// Pricing lists every configured price for the admin console.
func (s *Service) Pricing(ctx context.Context) ([]RegistryPrice, error) {
	if s.repo == nil {
		return nil, ErrPriceNotConfigured
	}
	return s.repo.ListRegistryPrices(ctx)
}

// AdminPriceInput is the pricing console's PUT body. The two money fields are pointers
// on purpose: a body that forgets platformFeeKobo must not silently re-price the service
// with a zero markup, and a body that omits isActive must not retire a live price.
type AdminPriceInput struct {
	ServiceKey      string `json:"serviceKey"`
	Label           string `json:"label"`
	PriceKobo       *int64 `json:"priceKobo"`
	PlatformFeeKobo *int64 `json:"platformFeeKobo"`
	IsActive        *bool  `json:"isActive"`
	Reason          string `json:"reason"`
}

// SetPrice writes one price (admin). The acting admin id is recorded on the row.
//
// An omitted isActive keeps whatever the row already had (a brand-new key starts
// active). Validation mirrors the table's CHECKs so a bad body is a 422 naming the field,
// not a 500 carrying a Postgres constraint name to the console.
func (s *Service) SetPrice(ctx context.Context, adminID string, in AdminPriceInput) (*RegistryPrice, error) {
	key := strings.TrimSpace(in.ServiceKey)
	if in.PriceKobo == nil {
		return nil, fmt.Errorf("%w: priceKobo is required (the merchant-payable total, in kobo)", ErrValidation)
	}
	if in.PlatformFeeKobo == nil {
		return nil, fmt.Errorf("%w: platformFeeKobo is required (send 0 for no markup)", ErrValidation)
	}
	next := RegistryPrice{
		ServiceKey: key, Label: strings.TrimSpace(in.Label),
		PriceKobo: *in.PriceKobo, PlatformFeeKobo: *in.PlatformFeeKobo,
		Reason: strings.TrimSpace(in.Reason), IsActive: true,
	}
	if in.IsActive != nil {
		next.IsActive = *in.IsActive
	}
	// Validate the body before anything touches the store: a malformed price is a 422 for
	// the caller, never a round trip that ends in a Postgres CHECK violation.
	if err := validatePrice(next); err != nil {
		return nil, err
	}
	if s.repo == nil {
		return nil, ErrPriceNotConfigured
	}
	if in.IsActive == nil {
		// Omitting the flag must not retire a live price (nor activate a retired one).
		existing, err := s.repo.lookupRegistryPrice(ctx, key)
		if err == nil {
			next.IsActive = existing.IsActive
		} else if !errors.Is(err, ErrPriceNotConfigured) {
			return nil, err
		}
	}
	return s.repo.UpsertRegistryPrice(ctx, next, adminID)
}

// priceFor resolves what one registration costs. Resolution order is the entity's own
// service key, then `default`. Only a Service with no Repository (unit tests, and any
// future non-DB wiring) falls back to the compiled/injected constants; a live lookup
// that finds nothing fails closed with ErrPriceNotConfigured rather than charging an
// amount no admin configured.
func (s *Service) priceFor(ctx context.Context, entityType EntityType) (RegistryPrice, error) {
	key := ServiceKeyFor(entityType)
	if s.repo == nil {
		return RegistryPrice{
			ServiceKey: key, Label: "configured default",
			PriceKobo: s.totalFeeKobo(), PlatformFeeKobo: s.platformFeeKobo,
			IsActive: true,
		}, nil
	}
	p, err := s.repo.GetRegistryPrice(ctx, key)
	if errors.Is(err, ErrPriceNotConfigured) && key != PriceKeyDefault {
		p, err = s.repo.GetRegistryPrice(ctx, PriceKeyDefault)
	}
	if err != nil {
		return RegistryPrice{}, err
	}
	return *p, nil
}

// FeeQuote is what one registration will cost this merchant right now, and whether they
// have already paid it. Clients must render price_kobo (the merchant-payable total) — the
// two legs are shown only as a breakdown, so nobody reads a pass-through as the bill.
type FeeQuote struct {
	ServiceKey      string `json:"serviceKey"`
	Label           string `json:"label"`
	EntityType      string `json:"entityType"`
	PriceKobo       int64  `json:"priceKobo"`
	PlatformFeeKobo int64  `json:"platformFeeKobo"`
	CACFeeKobo      int64  `json:"cacFeeKobo"`
	Paid            bool   `json:"paid"`
	FeeLedgerRef    string `json:"feeLedgerRef,omitempty"`
}

// QuoteFee resolves the live price for one owned profile.
func (s *Service) QuoteFee(ctx context.Context, userID, businessID string) (*FeeQuote, error) {
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	price, err := s.priceFor(ctx, prof.EntityType)
	if err != nil {
		return nil, err
	}
	return &FeeQuote{
		ServiceKey: price.ServiceKey, Label: price.Label, EntityType: string(prof.EntityType),
		PriceKobo: price.PriceKobo, PlatformFeeKobo: price.PlatformFeeKobo,
		CACFeeKobo: price.CACCreditKobo(), Paid: prof.FeeLedgerRef != "", FeeLedgerRef: prof.FeeLedgerRef,
	}, nil
}

// PricingView is the member-facing list: label + merchant-payable total per active
// service. Returned by GET /business/pricing so a form can price BN vs LLC without
// hardcoding a kobo constant in three clients.
type PricingView struct {
	Services []RegistryPrice `json:"services"`
}

// PublicPricing lists the ACTIVE prices for a merchant-facing screen. Admin edits land on
// the next request: nothing here is cached.
func (s *Service) PublicPricing(ctx context.Context) (*PricingView, error) {
	all, err := s.Pricing(ctx)
	if err != nil {
		return nil, err
	}
	out := &PricingView{Services: make([]RegistryPrice, 0, len(all))}
	for _, p := range all {
		if p.IsActive {
			out.Services = append(out.Services, p)
		}
	}
	return out, nil
}

// frozenPaystackPrice reads the split a pending Paystack checkout was opened at out of
// profile metadata. ok=false when the profile predates the freeze (or the metadata lost
// it), in which case the caller falls back to the live price.
//
// jsonb decodes numbers as float64, so a plain int64 type assertion would silently miss
// every real row — that is the whole reason metaInt64 exists.
func frozenPaystackPrice(meta map[string]any) (RegistryPrice, bool) {
	block, ok := meta["feePaystack"].(map[string]any)
	if !ok {
		return RegistryPrice{}, false
	}
	total, ok1 := metaInt64(block, "totalKobo")
	cac, ok2 := metaInt64(block, "registrationFeeKobo")
	platform, ok3 := metaInt64(block, "platformFeeKobo")
	if !ok1 || !ok2 || !ok3 || total <= 0 || cac < 0 || platform < 0 || cac+platform != total {
		// A split that does not add up is not a freeze we can trust; a re-read is the
		// honest answer and the caller logs nothing about it.
		return RegistryPrice{}, false
	}
	key, _ := block["serviceKey"].(string)
	return RegistryPrice{
		ServiceKey: key, Label: "frozen at checkout", PriceKobo: total,
		PlatformFeeKobo: platform, IsActive: true,
	}, true
}

func metaInt64(m map[string]any, key string) (int64, bool) {
	switch v := m[key].(type) {
	case float64:
		return int64(v), true
	case int64:
		return v, true
	case json.Number:
		n, err := v.Int64()
		return n, err == nil
	}
	return 0, false
}
