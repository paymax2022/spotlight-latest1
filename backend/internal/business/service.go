package business

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strings"
	"time"

	"spotlight/backend/go-common/cryptox"
	"spotlight/backend/go-common/jsonx"
	"spotlight/backend/go-common/timeutil"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/finance/wallet"
	"spotlight/backend/internal/provider"
	"spotlight/backend/internal/provider/cac"
)

// DefaultRegistrationFeeKobo is the CAC business-registration fee charged to the
// user's wallet on PayRegistrationFee. Integer kobo (₦15,000). Overridable per
// Service via Deps.FeeKobo (e.g. a settings row) without touching the money path.
//
// Since migration 20272500000000 this is only the FALLBACK: the live amount comes from
// public.business_registry_prices (see pricing.go), which lets an admin re-price a
// Business Name (₦20,000) separately from an LLC (₦100,000). It still applies when no
// Repository is wired (unit tests) and seeds nothing else — a live lookup that finds no
// row fails closed with ErrPriceNotConfigured rather than charging this number.
const DefaultRegistrationFeeKobo int64 = 1_500_000

// DefaultPlatformFeeKobo is the Paymax/Spotlight processing charge levied on top of
// the CAC registration fee. Integer kobo (₦2,000). The CAC fee is a pass-through to
// the registry (credited to provider_clearing); the platform fee is Paymax revenue
// (credited to paymax_revenue). Total charged = registration fee + platform fee —
// ADDITIVE, and that additive reading belongs to this fallback pair only.
//
// FALLBACK ONLY — same caveat as DefaultRegistrationFeeKobo. Note the polarity flip in
// the pricing table: there the platform fee is carved OUT of the merchant's price, so
// the seeded `default` row is 1_700_000 total with 200_000 platform = exactly these two
// constants added together.
const DefaultPlatformFeeKobo int64 = 200_000

// Sentinel errors map to HTTP statuses in the handler.
var (
	ErrConflict       = errors.New("business: illegal state transition")        // 409
	ErrDuplicate      = errors.New("business: business already exists")         // 409
	ErrForbidden      = errors.New("business: not the owner")                   // 403
	ErrValidation     = errors.New("business: validation failed")               // 422
	ErrMissingIdemKey = errors.New("business: Idempotency-Key header required") // 400
	ErrFeeNotPaid     = errors.New("business: registration fee not paid")       // 409
	ErrProvider       = errors.New("business: registry provider error")         // 502
	// ErrProviderUnavailable means the CAC provider is DISABLED (credentials absent
	// and sandbox disallowed — i.e. misconfigured production). 503: fail-closed,
	// distinct from a reachable-but-erroring upstream (ErrProvider → 502).
	ErrProviderUnavailable = errors.New("business: registry provider unavailable") // 503
	ErrInsufficientFunds   = errors.New("business: insufficient wallet balance")   // 402
	ErrCertNotReady        = errors.New("business: certificate not available yet") // 404
)

// Deps injects the collaborators. Ledger resolves the revenue standing account;
// Wallet performs the tier-checked, idempotent fee debit; Provider is the CAC port.
type Deps struct {
	Repo   *Repository
	Ledger *ledger.Service
	Wallet *wallet.Service
	// Tiers runs the advisory pooled daily-cap check on the SUM of the two fee
	// legs before leg 1 posts (F3): a caller who cannot fit both legs under
	// the cap must never start a half-charge. Nil skips ONLY this advisory
	// read — the in-tx guard inside each gated debit stays authoritative.
	Tiers    *tiers.Service
	Provider cac.BusinessRegistryProvider
	// Payment is the payment gateway (Paystack) used for the gateway-funded fee
	// alternative to the wallet debit. Optional — when nil, only wallet pay works.
	Payment provider.PaymentProvider
	FeeKobo int64
	// PlatformFeeKobo is the Paymax processing charge added on top of the CAC fee.
	// Zero falls back to DefaultPlatformFeeKobo.
	PlatformFeeKobo int64
	// AllowSandboxVerified lets HasVerifiedBusiness count rows whose
	// verification_source is the deterministic sandbox provider ('cac-sandbox').
	// MUST be false in production (zero value fails closed): a sandbox row is a
	// FABRICATED CAC identity, and counting it would let any user self-mint the
	// merchant-upgrade gate with a made-up RC/BN number. Dev/test pass true.
	AllowSandboxVerified bool
}

// Service holds the business-registry domain logic. It depends on the CAC provider
// ONLY through the cac.BusinessRegistryProvider port — no HTTP/DTO detail leaks in.
type Service struct {
	repo                 *Repository
	ledger               *ledger.Service
	wallet               *wallet.Service
	tiers                *tiers.Service
	provider             cac.BusinessRegistryProvider
	payment              provider.PaymentProvider
	feeKobo              int64
	platformFeeKobo      int64
	allowSandboxVerified bool
}

func NewService(d Deps) *Service {
	fee := d.FeeKobo
	if fee <= 0 {
		fee = DefaultRegistrationFeeKobo
	}
	// Zero/unset falls back to the default; a non-positive sentinel is not a
	// "free registration" escape hatch.
	platformFee := d.PlatformFeeKobo
	if platformFee <= 0 {
		platformFee = DefaultPlatformFeeKobo
	}
	return &Service{repo: d.Repo, ledger: d.Ledger, wallet: d.Wallet, tiers: d.Tiers, provider: d.Provider, payment: d.Payment, feeKobo: fee, platformFeeKobo: platformFee, allowSandboxVerified: d.AllowSandboxVerified}
}

// totalFeeKobo is the FALLBACK total charged when no pricing row is resolvable: CAC
// registration fee (a pass-through to the registry) plus the Paymax platform processing
// fee. Live amounts come from Service.priceFor, not from here.
func (s *Service) totalFeeKobo() int64 { return s.feeKobo + s.platformFeeKobo }

// StartRegisterNew opens a new register_new draft with the supplied details +
// proprietors. Proprietor raw BVN/NIN are NEVER persisted — only a masked tail.
func (s *Service) StartRegisterNew(ctx context.Context, userID string, req RegisterNewRequest) (*BusinessProfile, error) {
	if strings.TrimSpace(req.ProposedName) == "" || req.EntityType == "" {
		return nil, ErrValidation
	}
	meta := map[string]any{}
	if req.Address != "" {
		meta["address"] = req.Address
	}
	if req.Objects != "" {
		meta["objects"] = req.Objects
	}
	if len(req.DocumentRefs) > 0 {
		meta["documentRefs"] = req.DocumentRefs
	}
	id, err := s.repo.InsertProfile(ctx, userID, req.EntityType, ModeRegisterNew, req.ProposedName, "", req.LineOfBusiness, StatusDraft, meta)
	if err != nil {
		return nil, err
	}
	props := make([]Proprietor, 0, len(req.Proprietors))
	for _, p := range req.Proprietors {
		props = append(props, Proprietor{
			FullName:  p.FullName,
			Role:      p.Role,
			BVNMasked: maskTail(p.BVN),
			NINMasked: maskTail(p.NIN),
			SharePct:  p.SharePct,
			Phone:     p.Phone,
			Email:     p.Email,
		})
	}
	if err := s.repo.InsertProprietors(ctx, id, props); err != nil {
		return nil, err
	}
	return s.repo.GetProfile(ctx, id)
}

// CheckName runs a CAC availability search. When a BusinessID owned by the caller is
// provided, the profile transitions draft/name_check → name_check and records the
// result. Otherwise it is a stateless availability preview.
func (s *Service) CheckName(ctx context.Context, userID string, req NameCheckRequest) (*NameCheckResult, error) {
	if strings.TrimSpace(req.ProposedName) == "" {
		return nil, ErrValidation
	}
	av, err := s.provider.CheckNameAvailability(ctx, req.ProposedName, req.LineOfBusiness)
	if err != nil {
		return nil, wrapProvider(err)
	}
	res := &NameCheckResult{
		Available:   av.Available,
		Status:      av.Status,
		Reason:      av.Reason,
		Suggestions: av.Suggestions,
	}
	if strings.TrimSpace(req.BusinessID) == "" {
		return res, nil
	}
	// Stateful path: attach to an owned register_new draft.
	prof, err := s.ownedProfile(ctx, userID, req.BusinessID)
	if err != nil {
		return nil, err
	}
	setters := map[string]any{
		"proposed_name": req.ProposedName,
		"metadata":      mergeMetaJSON(prof.Metadata, "nameCheck", map[string]any{"status": av.Status, "available": av.Available}),
	}
	// metadata is a jsonb column — pass encoded bytes, not a Go map.
	setters["metadata"] = mustJSON(setters["metadata"])
	if req.LineOfBusiness != "" {
		setters["line_of_business"] = req.LineOfBusiness
	}
	if err := s.repo.transition(ctx, prof.ID, StatusNameCheck, []Status{StatusDraft, StatusNameCheck}, userID, "name.checked", map[string]any{"status": av.Status}, setters); err != nil {
		return nil, err
	}
	res.Business, err = s.repo.GetProfile(ctx, prof.ID)
	return res, err
}

// ReserveName reserves the profile's proposed name with CAC (name_check → name_reserved).
func (s *Service) ReserveName(ctx context.Context, userID, email, phone, businessID string) (*BusinessProfile, error) {
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	if prof.ProposedName == "" {
		return nil, ErrValidation
	}
	// Idempotent / resume-safe: if this profile already holds a reservation ref it is
	// at (or beyond) name_reserved — the name is already reserved, so return it as-is
	// instead of attempting an illegal re-transition (409). Covers retries and resuming
	// a business left in name_reserved / registration_submitted / under_review from an
	// earlier attempt.
	if prof.CACReservationRef != "" {
		return prof, nil
	}
	// A terminal profile (rejected/failed) cannot be reserved — surface clearly.
	if IsTerminal(prof.Status) {
		return nil, ErrConflict
	}
	rsv, err := s.provider.ReserveName(ctx, prof.ProposedName, cac.Applicant{
		FullName: prof.LegalName, Email: email, Phone: phone,
	})
	if err != nil {
		return nil, wrapProvider(err)
	}
	setters := map[string]any{
		"cac_reservation_ref": rsv.Ref,
		"verification_source": s.provider.Name(),
	}
	// Reserve is valid from draft OR name_check: clients may call reserve directly after
	// creating the draft (they don't have to run the id-scoped name-check first), and a
	// reservation inherently confirms the name. Both source states move → name_reserved.
	if err := s.repo.transition(ctx, prof.ID, StatusNameReserved, []Status{StatusDraft, StatusNameCheck}, userID, "name.reserved",
		map[string]any{"ref": rsv.Ref, "expiresAt": rsv.ExpiresAt}, setters); err != nil {
		return nil, err
	}
	return s.repo.GetProfile(ctx, prof.ID)
}

// PayRegistrationFee performs the tier-checked, idempotent wallet debit for the CAC
// registration fee: DR user_wallet → CR paymax_revenue. Requires an Idempotency-Key.
// Fee-first: the profile must be name_reserved and the fee must be unpaid (a replay
// with the same key is a safe no-op). Status is unchanged (fee gates submit).
func (s *Service) PayRegistrationFee(ctx context.Context, userID, businessID, idemKey string) (*BusinessProfile, error) {
	if strings.TrimSpace(idemKey) == "" {
		return nil, ErrMissingIdemKey
	}
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	// Idempotent: already paid → return current state.
	if prof.FeeLedgerRef != "" {
		return prof, nil
	}
	if prof.Status != StatusNameReserved {
		return nil, ErrConflict
	}
	// Resolve what THIS entity type costs, live from the pricing table. Done after the
	// already-paid short-circuit above so a replay of a charge made under an older price
	// never re-reads (and can never be broken by) a later edit.
	price, err := s.priceFor(ctx, prof.EntityType)
	if err != nil {
		return nil, err
	}
	cacKobo, platformKobo := price.CACCreditKobo(), price.PlatformFeeKobo
	total := price.PriceKobo
	// Affordability pre-check: the charge is posted as two balanced legs (CAC
	// pass-through + platform fee); verify the wallet covers the TOTAL first so we
	// never leave the user charged for one leg but not the other.
	bal, err := s.wallet.GetBalance(ctx, userID)
	if err != nil {
		return nil, err
	}
	if bal.BalanceKobo < total {
		return nil, ErrInsufficientFunds
	}
	// CR sides: the CAC registration fee is a pass-through to the registry, so it
	// lands in provider_clearing; the platform fee is Paymax revenue.
	clearingAcc, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		return nil, err
	}
	revAcc, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		return nil, err
	}
	// Leg 1 keys. The charge posts as TWO independent debit transactions, so a
	// failure between them could strand a half-charge — the reversal key is the
	// state that distinguishes refunded from charged (ledger entries are
	// immutable; the original journal always reads "posted"). After a
	// committed reversal the recharge runs under the deterministic successor
	// key; a second unwind refuses rather than spawning keys forever.
	cacKey := idemKey
	cacRevKey := idemKey + ":cac:rev"
	if reversed, err := s.reversalPosted(ctx, cacRevKey); err != nil {
		return nil, err
	} else if reversed {
		cacKey, cacRevKey = idemKey+":cac:r1", idemKey+":cac:r1:rev"
		if reversed2, err := s.reversalPosted(ctx, cacRevKey); err != nil {
			return nil, err
		} else if reversed2 {
			return nil, fmt.Errorf("%w: cac fee unwound twice under key %s", ErrConflict, idemKey)
		}
	}

	// Advisory TOTAL gate before leg 1 (F3): a caller who cannot fit BOTH legs
	// under the daily cap must never start a half-charge. Skipped when leg 1
	// already committed — a replay converges through the in-tx verification,
	// not a pooled read that can refuse at-cap (F2). Each leg's own in-tx
	// guard inside wallet.Debit→DebitGated remains the authority.
	cacRef := "cac_registration_fee:" + prof.ID
	if posted, err := s.ledger.Posted(ctx, cacKey); err != nil {
		return nil, err
	} else if !posted && s.tiers != nil {
		if err := s.tiers.EnforceWalletDebitLimit(ctx, userID, total); err != nil {
			return nil, err
		}
	}
	// Leg 1 — CAC registration fee (pass-through). The wallet service applies the
	// tier-limit check (fail-closed) then posts the balanced double-entry.
	if err := s.wallet.Debit(ctx, userID, cacRef, cacKey, clearingAcc.ID, cacKobo); err != nil {
		switch {
		case errors.Is(err, ledger.ErrDuplicate):
			// Already posted under this key — fall through to the platform leg.
		case errors.Is(err, ledger.ErrInsufficientFunds):
			return nil, ErrInsufficientFunds
		default:
			return nil, err
		}
	}
	// Leg 2 — the platform's processing share of the merchant's price. Distinct
	// idempotency key so each leg dedupes independently on replay. If it refuses or
	// fails while leg 1 is committed, unwind leg 1 — the caller must never be charged a
	// partial fee (F3).
	if platformKobo > 0 {
		platRef := "cac_platform_fee:" + prof.ID
		platKey := idemKey + ":platform"
		leg2Err := s.wallet.Debit(ctx, userID, platRef, platKey, revAcc.ID, platformKobo)
		if leg2Err != nil && !errors.Is(leg2Err, ledger.ErrDuplicate) {
			// Ambiguous outcome: unwind leg 1 only when leg 2 verifiably never
			// committed — a posted pair converges as paid.
			platPosted, perr := s.ledger.Posted(ctx, platKey)
			if perr != nil {
				return nil, fmt.Errorf("business: platform fee outcome unknown: %w", perr)
			}
			if !platPosted {
				if revErr := s.unwindCacLeg(ctx, userID, cacRef, cacKey, cacRevKey, clearingAcc.ID, cacKobo); revErr != nil {
					return nil, fmt.Errorf("business: unwind cac fee after platform leg failed: %w", revErr)
				}
			}
			if errors.Is(leg2Err, ledger.ErrInsufficientFunds) {
				return nil, ErrInsufficientFunds
			}
			return nil, leg2Err
		}
	}
	setters := map[string]any{
		"fee_kobo":       cacKobo,
		"fee_ledger_ref": idemKey,
		// feeBreakdown is the frozen receipt: which price row charged this merchant and
		// how the total split. An admin editing the table afterwards must not be able to
		// make a completed charge look wrong.
		"metadata": mustJSON(mergeMetaJSON(prof.Metadata, "feeBreakdown", map[string]any{
			"registrationFeeKobo": cacKobo,
			"platformFeeKobo":     platformKobo,
			"totalKobo":           total,
			"source":              "wallet",
			"serviceKey":          price.ServiceKey,
			"priceLabel":          price.Label,
		})),
	}
	if err := s.repo.updateFields(ctx, prof.ID, userID, "fee.paid", map[string]any{"feeKobo": cacKobo, "platformFeeKobo": platformKobo, "totalKobo": total, "serviceKey": price.ServiceKey, "reference": cacRef}, setters); err != nil {
		return nil, err
	}
	return s.repo.GetProfile(ctx, prof.ID)
}

// reversalPosted reports whether a PostReversal pair under revKey committed —
// the ":rev_credit" leg is the durable proof (PostReversalPair keys its legs
// "<revKey>:rev_debit" / "<revKey>:rev_credit", NOT the ":debit"/":credit"
// suffixes Posted probes).
func (s *Service) reversalPosted(ctx context.Context, revKey string) (bool, error) {
	_, found, err := s.ledger.EntryByKey(ctx, revKey+":rev_credit")
	if err != nil {
		return false, fmt.Errorf("business: reversal replay probe: %w", err)
	}
	return found, nil
}

// unwindCacLeg reverses a committed leg-1 CAC debit after the platform-fee leg
// failed — a caller must never be charged one half of a fee pair (F3). The
// reversal runs only when the journal under cacKey verifies as OURS (payer
// wallet debit, clearing credit, exact reference + amount on both legs —
// mirroring escrow.verifyHoldDebitLeg): a foreign claim under the key is
// refused, never answered by minting a refund off someone else's legs.
// Idempotent on revKey — a retried unwind is a no-op.
func (s *Service) unwindCacLeg(ctx context.Context, userID, cacRef, cacKey, revKey, clearingAccID string, cacKobo int64) error {
	walletAcc, err := s.ledger.GetOrCreateUserWallet(ctx, userID)
	if err != nil {
		return fmt.Errorf("resolve payer wallet for reversal: %w", err)
	}
	dr, drFound, err := s.ledger.EntryByKey(ctx, cacKey+":debit")
	if err != nil {
		return fmt.Errorf("read cac debit leg: %w", err)
	}
	cr, crFound, err := s.ledger.EntryByKey(ctx, cacKey+":credit")
	if err != nil {
		return fmt.Errorf("read cac credit leg: %w", err)
	}
	ours := drFound && crFound &&
		dr.AccountID == walletAcc.ID && dr.Type == ledger.EntryDebit &&
		dr.Reference == cacRef && dr.AmountKobo == cacKobo &&
		cr.AccountID == clearingAccID && cr.Type == ledger.EntryCredit &&
		cr.Reference == cacRef && cr.AmountKobo == cacKobo
	if !ours {
		return fmt.Errorf("%w: key %s held by a different journal — refusing to reverse", ledger.ErrDuplicate, cacKey)
	}
	if err := s.ledger.PostReversal(ctx, walletAcc.ID, clearingAccID, cacKobo, cacRef+":reverse", revKey); err != nil && !errors.Is(err, ledger.ErrDuplicate) {
		return err
	}
	return nil
}

// InitiateRegistrationFeePaystack starts a Paystack checkout for the CAC registration
// fee — the payment-gateway alternative to the wallet debit. It does NOT mutate the
// wallet/ledger; the fee is only marked paid on a verified callback (fee-first, same
// as the wallet path). The generated reference is stashed in metadata so the verify
// step can resolve the profile. Idempotent-ish: if the fee is already paid it returns
// the existing reference and no new checkout is created.
func (s *Service) InitiateRegistrationFeePaystack(ctx context.Context, userID, businessID, email, callbackURL string) (*PaystackInit, error) {
	if s.payment == nil {
		return nil, ErrProvider
	}
	if strings.TrimSpace(email) == "" {
		return nil, ErrValidation
	}
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	// Already paid → nothing to charge.
	if prof.FeeLedgerRef != "" {
		return &PaystackInit{Reference: prof.FeeLedgerRef, AlreadyPaid: true}, nil
	}
	if prof.Status != StatusNameReserved {
		return nil, ErrConflict
	}
	price, err := s.priceFor(ctx, prof.EntityType)
	if err != nil {
		return nil, err
	}
	ref := "cacfee_" + prof.ID + "_" + cryptox.RandHex(6)
	resp, err := s.payment.InitializePayment(ctx, provider.InitializePaymentRequest{
		Email:          email,
		AmountKobo:     price.PriceKobo, // the merchant-payable total (pass-through + platform share)
		Reference:      ref,
		CallbackURL:    callbackURL,
		IdempotencyKey: ref,
	})
	if err != nil {
		return nil, errors.Join(ErrProvider, err)
	}
	// Stash the pending reference so VerifyRegistrationFeePaystack can find this profile,
	// AND the split that checkout was opened at. Verifying against the frozen amount (not
	// a re-read) is what keeps an admin's price edit from orphaning a payment a merchant
	// already made at the old figure.
	setters := map[string]any{
		"metadata": mustJSON(mergeMetaJSON(prof.Metadata, "feePaystack", map[string]any{
			"reference":           ref,
			"status":              "pending",
			"registrationFeeKobo": price.CACCreditKobo(),
			"platformFeeKobo":     price.PlatformFeeKobo,
			"totalKobo":           price.PriceKobo,
			"serviceKey":          price.ServiceKey,
		})),
	}
	if err := s.repo.updateFields(ctx, prof.ID, userID, "fee.paystack.initiated", map[string]any{"reference": ref, "amountKobo": price.PriceKobo, "serviceKey": price.ServiceKey}, setters); err != nil {
		return nil, err
	}
	return &PaystackInit{Reference: resp.Reference, AuthorizationURL: resp.AuthorizationURL, AccessCode: resp.AccessCode}, nil
}

// VerifyRegistrationFeePaystack confirms a Paystack payment for the CAC fee and marks
// the fee paid (fee_ledger_ref = "paystack:<ref>"). No wallet debit — the money came
// via the gateway. Idempotent: a replay after the fee is paid returns the current
// state. Fails closed if the gateway reports anything other than a success covering
// the full fee amount.
func (s *Service) VerifyRegistrationFeePaystack(ctx context.Context, userID, reference string) (*BusinessProfile, error) {
	if s.payment == nil {
		return nil, ErrProvider
	}
	if strings.TrimSpace(reference) == "" {
		return nil, ErrValidation
	}
	prof, err := s.repo.GetProfileByFeePaystackRef(ctx, userID, reference)
	if err != nil {
		return nil, err
	}
	// Idempotent: already paid.
	if prof.FeeLedgerRef != "" {
		return prof, nil
	}
	st, err := s.payment.VerifyPayment(ctx, reference)
	if err != nil {
		return nil, errors.Join(ErrProvider, err)
	}
	// Fail closed: only a successful charge covering the full total marks it paid. The
	// required figure is the one the checkout was OPENED at (frozen in metadata by
	// InitiateRegistrationFeePaystack), never a re-read of the pricing table — an admin who
	// raises the price while a merchant is on the Paystack page must not make that payment
	// short. A checkout stashed before the freeze existed falls back to the live price.
	total, price := s.feePaystackTarget(ctx, prof)
	if st == nil || st.Status != "success" || st.AmountKobo < total {
		return nil, ErrFeeNotPaid
	}
	// Bookkeeping: record the gateway receipt in the ledger. The full amount landed in
	// our Paystack balance (DR settlement) and splits into Paymax revenue (the platform
	// fee) and a CAC pass-through payable (provider_clearing). Best-effort — the money
	// has already moved externally, so a bookkeeping failure must NOT block the user's
	// paid status; reconciliation catches any gap. Idempotent per reference; posted
	// exactly once because a re-verify short-circuits on FeeLedgerRef above.
	s.recordPaystackFeeLedger(ctx, reference, price)

	cacKobo := price.CACCreditKobo()
	breakdown := map[string]any{
		"registrationFeeKobo": cacKobo,
		"platformFeeKobo":     price.PlatformFeeKobo,
		"totalKobo":           total,
		"source":              "paystack",
		"serviceKey":          price.ServiceKey,
		"priceLabel":          price.Label,
	}
	// metadata.feeBreakdown is the frozen receipt, written by the wallet path too, so an
	// admin editing the pricing table afterwards can never make a completed charge look
	// wrong. business_profiles has no fee_breakdown column — it lives in metadata.
	merged := mergeMetaJSON(prof.Metadata, "feePaystack", map[string]any{
		"reference":           reference,
		"status":              "success",
		"registrationFeeKobo": cacKobo,
		"platformFeeKobo":     price.PlatformFeeKobo,
		"totalKobo":           total,
		"serviceKey":          price.ServiceKey,
	})
	setters := map[string]any{
		"fee_kobo":       cacKobo,
		"fee_ledger_ref": "paystack:" + reference,
		"metadata":       mustJSON(mergeMetaJSON(merged, "feeBreakdown", breakdown)),
	}
	if err := s.repo.updateFields(ctx, prof.ID, userID, "fee.paid", map[string]any{"feeKobo": cacKobo, "reference": reference, "source": "paystack", "serviceKey": price.ServiceKey}, setters); err != nil {
		return nil, err
	}
	return s.repo.GetProfile(ctx, prof.ID)
}

// feePaystackTarget is the amount a pending Paystack checkout must cover, plus the split
// to book. It prefers the freeze written at init time; when the profile predates that
// field (or the metadata was hand-edited away) it resolves the live price instead, which
// is exactly the pre-migration behavior for such rows.
func (s *Service) feePaystackTarget(ctx context.Context, prof *BusinessProfile) (int64, RegistryPrice) {
	if frozen, ok := frozenPaystackPrice(prof.Metadata); ok {
		return frozen.PriceKobo, frozen
	}
	live, err := s.priceFor(ctx, prof.EntityType)
	if err != nil {
		// No usable price row AND no frozen checkout amount. Fall back to the compiled
		// defaults rather than refusing a payment the gateway already took: the money has
		// moved, so the only correct action is to book what the checkout asked for.
		return s.totalFeeKobo(), RegistryPrice{
			ServiceKey: ServiceKeyFor(prof.EntityType), Label: "configured default",
			PriceKobo: s.totalFeeKobo(), PlatformFeeKobo: s.platformFeeKobo, IsActive: true,
		}
	}
	return live.PriceKobo, live
}

// recordPaystackFeeLedger posts the balanced double-entry for a Paystack-funded CAC
// registration fee. Two legs, both DR the settlement (gateway-held funds) account:
//   - platform fee → CR paymax_revenue (income recognised)
//   - CAC fee      → CR provider_clearing (a pass-through payable to the registry)
//
// Best-effort and idempotent (unique per-leg idempotency keys); errors are logged via
// the ledger's own duplicate-tolerant path and never surfaced to the caller.
func (s *Service) recordPaystackFeeLedger(ctx context.Context, reference string, price RegistryPrice) {
	settle, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountSettlement)
	if err != nil {
		return
	}
	rev, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountPaymaxRevenue)
	if err != nil {
		return
	}
	clearing, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountProviderClearing)
	if err != nil {
		return
	}
	ref := "cac_fee_paystack:" + reference
	platformKobo, cacKobo := price.PlatformFeeKobo, price.CACCreditKobo()
	if platformKobo > 0 {
		_ = s.ledger.PostJournal(ctx, ledger.JournalEntry{
			Reference: ref, IdempotencyKey: reference + ":platform", AmountKobo: platformKobo,
			DebitAccountID: settle.ID, CreditAccountID: rev.ID,
			Description: "CAC registration platform fee (Paystack)",
		})
	}
	_ = s.ledger.PostJournal(ctx, ledger.JournalEntry{
		Reference: ref, IdempotencyKey: reference + ":cac", AmountKobo: cacKobo,
		DebitAccountID: settle.ID, CreditAccountID: clearing.ID,
		Description: "CAC registration fee pass-through (Paystack)",
	})
}

// SubmitRegistration submits the reserved name + details to CAC (name_reserved →
// registration_submitted, then → under_review when the provider queues review).
// Requires the fee to be paid. Idempotent on the Idempotency-Key at the wallet layer;
// a re-submit after a provider ref exists returns the current state.
func (s *Service) SubmitRegistration(ctx context.Context, userID, businessID, idemKey string) (*BusinessProfile, error) {
	if strings.TrimSpace(idemKey) == "" {
		return nil, ErrMissingIdemKey
	}
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	// Idempotent replay: already submitted → return current state.
	if prof.CACRegistrationRef != "" {
		return prof, nil
	}
	if prof.FeeLedgerRef == "" {
		return nil, ErrFeeNotPaid
	}
	if prof.Status != StatusNameReserved {
		return nil, ErrConflict
	}
	props, err := s.repo.ListProprietors(ctx, prof.ID)
	if err != nil {
		return nil, err
	}
	cprops := make([]cac.Proprietor, 0, len(props))
	for _, p := range props {
		cprops = append(cprops, cac.Proprietor{
			FullName: p.FullName, Role: p.Role, SharePct: p.SharePct, Phone: p.Phone, Email: p.Email,
			// Masked tails only — raw BVN/NIN are not persisted; a production submit
			// re-collects raw identity at capture time and forwards it here.
			BVN: "", NIN: "",
		})
	}
	sub, err := s.provider.SubmitRegistration(ctx, cac.RegistrationRequest{
		EntityType:     cac.EntityType(prof.EntityType),
		ProposedName:   prof.ProposedName,
		LineOfBusiness: prof.LineOfBusiness,
		ReservationRef: prof.CACReservationRef,
		Address:        metaString(prof.Metadata, "address"),
		Objects:        metaString(prof.Metadata, "objects"),
		Proprietors:    cprops,
		FeeKobo:        prof.FeeKobo, // the ₦15,000 registration fee, forwarded to CAC in the submission payload
	})
	if err != nil {
		return nil, wrapProvider(err)
	}
	setters := map[string]any{"cac_registration_ref": sub.Ref}
	if err := s.repo.transition(ctx, prof.ID, StatusRegistrationSubmitted, []Status{StatusNameReserved}, userID, "registration.submitted",
		map[string]any{"ref": sub.Ref, "status": sub.Status}, setters); err != nil {
		return nil, err
	}
	// Provider may immediately queue review.
	if sub.Status == "under_review" {
		_ = s.repo.transition(ctx, prof.ID, StatusUnderReview, []Status{StatusRegistrationSubmitted}, userID, "registration.under_review", nil, nil)
	}
	return s.repo.GetProfile(ctx, prof.ID)
}

// RefreshStatus polls CAC for a submitted registration and advances the state
// machine (registration_submitted/under_review → registered | rejected). Read-only
// for terminal profiles.
func (s *Service) RefreshStatus(ctx context.Context, userID, businessID string) (*BusinessProfile, error) {
	prof, err := s.ownedProfile(ctx, userID, businessID)
	if err != nil {
		return nil, err
	}
	if IsTerminal(prof.Status) || prof.CACRegistrationRef == "" {
		return prof, nil
	}
	st, err := s.provider.GetRegistrationStatus(ctx, prof.CACRegistrationRef)
	if err != nil {
		return nil, wrapProvider(err)
	}
	switch st.State {
	case "under_review":
		_ = s.repo.transition(ctx, prof.ID, StatusUnderReview, []Status{StatusRegistrationSubmitted}, userID, "registration.under_review", nil, nil)
	case "registered":
		setters := map[string]any{}
		if st.RCOrBNNumber != "" {
			setters["rc_or_bn_number"] = st.RCOrBNNumber
		}
		if st.RegisteredName != "" {
			setters["legal_name"] = st.RegisteredName
		}
		if st.CertificateURL != "" {
			setters["certificate_url"] = st.CertificateURL
		}
		setters["registered_at"] = time.Now()
		_ = s.repo.transition(ctx, prof.ID, StatusRegistered, []Status{StatusRegistrationSubmitted, StatusUnderReview}, userID, "registration.registered",
			map[string]any{"rcOrBnNumber": st.RCOrBNNumber}, setters)
	case "rejected":
		_ = s.repo.transition(ctx, prof.ID, StatusRejected, []Status{StatusRegistrationSubmitted, StatusUnderReview}, userID, "registration.rejected",
			map[string]any{"reason": st.Reason}, nil)
	case "failed":
		_ = s.repo.transition(ctx, prof.ID, StatusFailed, []Status{StatusRegistrationSubmitted, StatusUnderReview}, userID, "registration.failed",
			map[string]any{"reason": st.Reason}, nil)
	}
	return s.repo.GetProfile(ctx, prof.ID)
}

// StartVerifyExisting looks up + verifies an EXISTING registered business by its
// RC/BN number (draft → submitted → verified | rejected).
func (s *Service) StartVerifyExisting(ctx context.Context, userID string, req VerifyExistingRequest) (*BusinessProfile, error) {
	if strings.TrimSpace(req.RCOrBNNumber) == "" {
		return nil, ErrValidation
	}
	entityType := req.EntityType
	if entityType == "" {
		entityType = EntityBusinessName
	}
	id, err := s.repo.InsertProfile(ctx, userID, entityType, ModeVerifyExisting, "", "", "", StatusDraft, map[string]any{"rcOrBnNumber": req.RCOrBNNumber})
	if err != nil {
		return nil, err
	}
	// draft → submitted (lookup in flight).
	if err := s.repo.transition(ctx, id, StatusSubmitted, []Status{StatusDraft}, userID, "verify.submitted", map[string]any{"rcOrBnNumber": req.RCOrBNNumber}, nil); err != nil {
		return nil, err
	}
	ver, err := s.provider.VerifyEntity(ctx, req.RCOrBNNumber)
	if err != nil {
		_ = s.repo.transition(ctx, id, StatusFailed, []Status{StatusSubmitted}, userID, "verify.failed", map[string]any{"error": err.Error()}, nil)
		return nil, wrapProvider(err)
	}
	if !ver.Found {
		_ = s.repo.transition(ctx, id, StatusRejected, []Status{StatusSubmitted}, userID, "verify.not_found", map[string]any{"rcOrBnNumber": req.RCOrBNNumber}, nil)
		return s.repo.GetProfile(ctx, id)
	}
	setters := map[string]any{
		"legal_name":          ver.Name,
		"rc_or_bn_number":     req.RCOrBNNumber,
		"verification_source": s.provider.Name(),
	}
	if ver.Type != "" {
		setters["entity_type"] = normalizeEntityType(ver.Type)
	}
	if len(ver.LineOfBusiness) > 0 {
		// data.line_of_business is the only source for the "Line of business" row the
		// verify screen renders; the column is text, so the list is joined. Never
		// overwrite an existing value with an empty answer (the len guard above).
		setters["line_of_business"] = strings.Join(ver.LineOfBusiness, ", ")
	}
	if regAt := timeutil.ParseTimePtr(ver.RegisteredAt); regAt != nil {
		setters["registered_at"] = *regAt
	}
	if err := s.repo.transition(ctx, id, StatusVerified, []Status{StatusSubmitted}, userID, "verify.verified",
		map[string]any{"name": ver.Name, "status": ver.Status}, setters); err != nil {
		// A unique-violation here means this user already verified this exact number.
		if errors.Is(err, ErrDuplicate) {
			return nil, ErrDuplicate
		}
		return nil, err
	}
	return s.repo.GetProfile(ctx, id)
}

func (s *Service) GetMyBusiness(ctx context.Context, userID, id string) (*BusinessProfile, error) {
	return s.ownedProfile(ctx, userID, id)
}

// GetCertificate returns the CAC certificate URL for a registered business. If the
// URL isn't stored yet but the registration is complete, it polls CAC once to fetch
// it. Returns ErrCertNotReady (404) until a certificate is available.
func (s *Service) GetCertificate(ctx context.Context, userID, id string) (string, error) {
	prof, err := s.ownedProfile(ctx, userID, id)
	if err != nil {
		return "", err
	}
	if prof.CertificateURL != "" {
		return prof.CertificateURL, nil
	}
	// Registered but certificate not captured yet, or still processing — poll once.
	if prof.CACRegistrationRef != "" && !IsTerminal(prof.Status) {
		if refreshed, rErr := s.RefreshStatus(ctx, userID, id); rErr == nil && refreshed.CertificateURL != "" {
			return refreshed.CertificateURL, nil
		}
	} else if prof.Status == StatusRegistered && prof.CACRegistrationRef != "" {
		// Terminal-registered but URL missing: re-query CAC directly for the cert.
		if st, sErr := s.provider.GetRegistrationStatus(ctx, prof.CACRegistrationRef); sErr == nil && st.CertificateURL != "" {
			_ = s.repo.updateFields(ctx, id, userID, "certificate.fetched",
				map[string]any{"certificateUrl": st.CertificateURL}, map[string]any{"certificate_url": st.CertificateURL})
			return st.CertificateURL, nil
		}
	}
	return "", ErrCertNotReady
}

func (s *Service) ListMine(ctx context.Context, userID string) ([]BusinessProfile, error) {
	list, err := s.repo.ListByUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	if list == nil {
		list = []BusinessProfile{}
	}
	return list, nil
}

// HasVerifiedBusiness is the merchant-upgrade gate: true when the user has a
// verified or registered CAC business. Called by the onboarding/grant path before
// granting a merchant role. Defense-in-depth: when the service was built with
// AllowSandboxVerified=false (production), rows whose verification_source is the
// deterministic sandbox ('cac-sandbox') do NOT count — a fabricated verification
// must never satisfy a privilege grant even if one was persisted before the
// fail-closed provider shipped.
func (s *Service) HasVerifiedBusiness(ctx context.Context, userID string) bool {
	ok, err := s.repo.HasVerified(ctx, userID, s.allowSandboxVerified)
	if err != nil {
		return false // fail-closed
	}
	return ok
}

func (s *Service) AdminList(ctx context.Context, status, mode string, limit int) ([]BusinessProfile, error) {
	list, err := s.repo.AdminList(ctx, status, mode, limit)
	if err != nil {
		return nil, err
	}
	if list == nil {
		list = []BusinessProfile{}
	}
	return list, nil
}

func (s *Service) AdminGet(ctx context.Context, id string) (*BusinessProfile, error) {
	return s.repo.GetProfile(ctx, id)
}

// AdminApprove is a manual override: it moves a business to its success terminal
// (verified for verify_existing, registered for register_new) and audits the action.
func (s *Service) AdminApprove(ctx context.Context, adminID, id string) (*BusinessProfile, error) {
	prof, err := s.repo.GetProfile(ctx, id)
	if err != nil {
		return nil, err
	}
	if prof.Mode == ModeVerifyExisting {
		if err := s.repo.transition(ctx, id, StatusVerified, []Status{StatusSubmitted, StatusUnderReview}, adminID, "admin.approved", map[string]any{"override": true}, nil); err != nil {
			return nil, err
		}
	} else {
		setters := map[string]any{"registered_at": time.Now()}
		if err := s.repo.transition(ctx, id, StatusRegistered, []Status{StatusRegistrationSubmitted, StatusUnderReview}, adminID, "admin.approved", map[string]any{"override": true}, setters); err != nil {
			return nil, err
		}
	}
	return s.repo.GetProfile(ctx, id)
}

// AdminReject moves any non-terminal profile to rejected with a reason (audited).
func (s *Service) AdminReject(ctx context.Context, adminID, id, reason string) (*BusinessProfile, error) {
	if strings.TrimSpace(reason) == "" {
		return nil, ErrValidation
	}
	prof, err := s.repo.GetProfile(ctx, id)
	if err != nil {
		return nil, err
	}
	if IsTerminal(prof.Status) {
		return nil, ErrConflict
	}
	from := []Status{StatusDraft, StatusNameCheck, StatusNameReserved, StatusRegistrationSubmitted, StatusUnderReview, StatusSubmitted}
	if err := s.repo.transition(ctx, id, StatusRejected, from, adminID, "admin.rejected", map[string]any{"reason": reason}, nil); err != nil {
		return nil, err
	}
	return s.repo.GetProfile(ctx, id)
}

func (s *Service) ownedProfile(ctx context.Context, userID, id string) (*BusinessProfile, error) {
	prof, err := s.repo.GetProfile(ctx, id)
	if err != nil {
		return nil, err
	}
	if prof.UserID != userID {
		return nil, ErrForbidden
	}
	return prof, nil
}

func wrapProvider(err error) error {
	if err == nil {
		return nil
	}
	// Disabled provider (production, credentials absent) → 503, not 502: the rail
	// is unconfigured, not upstream-erroring. Fail-closed either way.
	if errors.Is(err, cac.ErrUnavailable) {
		return errors.Join(ErrProviderUnavailable, err)
	}
	return errors.Join(ErrProvider, err)
}

// maskTail returns a masked identity tail (last 4 chars) e.g. '*******1234'. Empty
// input yields empty output. Never stores/returns the full identity number.
func maskTail(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if len(s) <= 4 {
		return strings.Repeat("*", len(s))
	}
	return strings.Repeat("*", len(s)-4) + s[len(s)-4:]
}

func normalizeEntityType(t string) string {
	switch strings.ToLower(strings.TrimSpace(t)) {
	case "company", "rc":
		return string(EntityCompany)
	case "incorporated_trustee", "trustee", "it":
		return string(EntityIncorporatedTrustee)
	default:
		return string(EntityBusinessName)
	}
}

func metaString(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}

// mergeMetaJSON returns a JSON-serialisable metadata map with key set to val,
// preserving existing entries (used as a transition setter for metadata).
func mergeMetaJSON(existing map[string]any, key string, val any) map[string]any {
	out := map[string]any{}
	maps.Copy(out, existing)
	out[key] = val
	return out
}

// mustJSON marshals v to []byte for a jsonb column. On error it returns an empty
// JSON object so a metadata encode failure never aborts a transition.
func mustJSON(v any) []byte {
	return jsonx.MarshalOr(v, []byte("{}"))
}
