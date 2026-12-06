// Package paystackcheckout is the crowdfunding card/bank rail for issue #5:
// it lets a contributor pay a campaign with a card, bank transfer or USSD
// session WITHOUT the money ever landing in — or being debited from — a Spotlight
// wallet.
//
// Why this exists as its own package rather than a flag on the wallet rail: the
// wallet path (crowdfunding.Service.Contribute) is "take kobo that is already
// ours, EscrowGated, release on capture". A card charge is the opposite order of
// operations — the gateway holds the money first, and the ledger may only be
// written once Paystack has confirmed it. The two share everything AFTER the
// money is committed (escrow → split → release → funded check), and that shared
// part is crowdfunding.Service.ContributePaystackFunded; what this package owns
// is the pre-commit sequence, which is where the money can be lost.
//
// The shape is a deliberate copy of backend/internal/restaurant/paystackcheckout
// (the audited card-direct rail, ADR-044), with two crowdfunding-specific
// differences that are load-bearing and commented where they act:
//
//  1. A donation's amount is chosen by the PAYER, so this rail cannot "quote from
//     the server and ignore the client" the way restaurant/estate do. Instead the
//     amount is validated once (campaign gates + the ₦1 floor) and FROZEN into the
//     intent; the confirmed charge is then cross-checked against that frozen
//     number. A client resend is never trusted back.
//  2. Card money must never credit a wallet. Escrow is posted through
//     settlement.EscrowExternal (funding_source='external'), so the KYC-tier
//     wallet-debit gate that the wallet rail enforces is structurally absent
//     here — this is the rule that killed FEATURE_CHECKOUT_TOPUP_TIER0
//     (ADR-042/043) and it holds for donations too.
//
// Confirmation arrives two ways and both funnel into OnChargeSuccess: the shared
// webhook pipeline (webhooks.RegisterPrefixConfirmer, keyed by ReferencePrefix)
// and the contributor's own status poll, which doubles as the self-heal read —
// Paystack cannot webhook a localhost callback, and a missed production webhook
// must not strand a paid-for donation.
package paystackcheckout

import (
	"encoding/json"
	"errors"
	"regexp"

	"spotlight/backend/internal/crowdfunding"
)

// ReferencePrefix marks a Paystack reference as belonging to this rail. It must
// be unique repo-wide: the webhook dispatcher routes on it (existing prefixes are
// "feespay-", "foodorder-", "rideorder-", "duespay-"), and a collision would
// route a stranger's confirmation into campaign escrow.
//
// Paystack's own rule for a transaction reference is "Only -, ., = and alphanumeric
// characters are allowed" (https://paystack.com/docs/api/errors/transaction, error
// "Invalid character in transaction reference"); restaurant learned it from a live
// refusal — see internal/restaurant/paystackcheckout/reference_test.go:11-14. That is
// why this prefix is hyphen-terminated and not feespayment's "feespay:" colon form.
const ReferencePrefix = "cfcontrib-"

// maxIdempotencyKeyLen and idempotencyKeyRe bound the caller-supplied key that
// referenceFor concatenates into that reference verbatim.
//
// The accepted shape is a deliberate STRICT SUBSET of Paystack's rule: letters, digits
// and '-' only. Two reasons, both measured rather than assumed:
//   - '.' is what makes a path unsafe. The reference rides through the frontend-web
//     proxy as a URL segment (app/api/v1/crowdfunding/contributions/paystack/[reference]/status),
//     and '..' is exactly what that guard must keep out; refusing '.' server-side lets
//     the proxy keep a simple, unambiguous character class.
//   - every mint in this repo already lives inside it (food-order-paystack-…, cr-…,
//     fx-…, crypto.randomUUID()), and the one helper that did not —
//     mobile-app/src/utils/idempotency.ts generateIdempotencyKey, which emits
//     "idem_<digits>_<base36>" with underscores — is now bypassed on this rail by
//     newContributionIdempotencyKey. service_test.go's
//     TestInitiateCheckout_AcceptsEveryKeyTheShippedClientsMint pins both halves.
//
// 110 keeps ReferencePrefix(10)+key inside the 120-character bound the BFF proxy
// enforces, so a caller gets the server's invalid_idempotency_key rather than a proxy
// 400 that names no code.
const maxIdempotencyKeyLen = 110

var idempotencyKeyRe = regexp.MustCompile(`^[A-Za-z0-9-]+$`)

// referenceFor derives the gateway reference from the caller's idempotency key,
// so a replay of the same key reproduces the same reference byte-for-byte and
// Paystack's own duplicate-reference behaviour is the backstop to our intent
// replay rather than the mechanism.
func referenceFor(idempotencyKey string) string { return ReferencePrefix + idempotencyKey }

// Intent statuses. The set and the names match
// 20272600000000_crowdfunding_contribution_paystack_intents.sql's CHECK and the
// ContributionCheckoutStatus enum in contracts/openapi.yaml exactly — a status
// this package can write that the schema forbids would fail the insert at
// confirmation time, i.e. after the card was charged.
const (
	statusPending        = "pending"
	statusProcessing     = "processing"
	statusConfirmed      = "confirmed"
	statusAmountMismatch = "amount_mismatch"
	// statusOrderFailed is retained from the restaurant vocabulary rather than
	// renamed to something prettier: it means "the charge succeeded and the
	// contribution could not be booked". Ops tooling and the reconciliation
	// queue already grep for this literal across rails.
	statusOrderFailed = "order_failed"
	statusRefunded    = "refunded"
)

var (
	ErrUnauthenticated     = errors.New("unauthenticated")
	ErrMissingCampaign     = errors.New("missing_campaign")
	ErrIdempotencyRequired = errors.New("idempotency_key_required")
	// ErrInvalidAmount is the pre-flight floor (₦1 = 100 kobo), mirrored from the
	// wallet rail's `binding:"required,min=100"`. It fires BEFORE the domain is
	// asked to validate, so a nonsense number never reaches Paystack as a quote.
	ErrInvalidAmount = errors.New("invalid_amount")
	// ErrIdempotencyKeyConflict surfaces the store's UNIQUE(idempotency_key)
	// refusal: a key another contributor already used. The handler maps it to 409
	// (same code the wallet rail's writeContributeErr uses), and the rail must not
	// open a checkout session after it fires.
	ErrIdempotencyKeyConflict = errors.New("idempotency_key_conflict")
	// ErrChargeNotSuccessful mirrors feespayment: never book, escrow, or refund for
	// a charge the gateway does not report as successful.
	ErrChargeNotSuccessful = errors.New("charge_not_successful")
	// ErrVerifyUnavailable wraps a failure to REACH Paystack's verify endpoint
	// (network error, timeout, transient 5xx) — distinct from ErrChargeNotSuccessful,
	// which means Paystack was reached and explicitly said the charge did not
	// succeed. CheckStatus treats this as "keep polling": a momentary hiccup must
	// not strand a paid-for donation in a customer-facing error (the 2026-09-25
	// restaurant defect, found on a real payment oscillating between "processing"
	// and "unavailable").
	ErrVerifyUnavailable = errors.New("verify_unavailable")
	// ErrAmountMismatch is returned when the verified Paystack amount does not equal
	// the intent's frozen amount. The charge is refunded before this is returned —
	// see refundAndMark.
	ErrAmountMismatch = errors.New("amount_mismatch")
	// ErrUnknownReference: a confirmation or status read arrived for a reference
	// this rail never created an intent for. Benign no-op for callers (404).
	ErrUnknownReference = errors.New("unknown_reference")
	// ErrGatewayUnavailable wraps a Paystack INITIALIZE failure. It is typed so the
	// handler can answer 502 — the retryable upstream code the contract promises —
	// instead of a 500 that reads to the payer as "payments are broken". Nothing has
	// been charged and the intent row stays 'pending', so the same Idempotency-Key
	// on retry re-serves the frozen quote.
	ErrGatewayUnavailable = errors.New("gateway_unavailable")
	// ErrInvalidIdempotencyKey: the caller's Idempotency-Key could not become a legal
	// Paystack reference (see idempotencyKeyRe / maxIdempotencyKeyLen). 400, before any
	// gateway session, so the payer learns it from the API rather than from a
	// Paystack error page.
	ErrInvalidIdempotencyKey = errors.New("invalid_idempotency_key")
	// ErrCheckoutDisabled: FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED is off, so
	// NEW card checkouts are refused. It is the reason the routes stay mounted: the
	// flag has to be able to stop the money going OUT without stopping a capture that
	// already happened from being read back and confirmed.
	ErrCheckoutDisabled = errors.New("checkout_disabled")
)

// intentRecord is one row of public.crowdfunding_contribution_paystack_intents.
// AmountKobo is the frozen number Paystack was asked to collect and is therefore
// the cross-check baseline at confirmation; RequestJSON is the caller's original
// request, kept so the book step re-runs the domain's own validation on the exact
// input rather than on a client resend.
type intentRecord struct {
	Reference       string
	CampaignID      string
	ContributorID   string
	RequestJSON     json.RawMessage
	AmountKobo      int64
	IdempotencyKey  string
	Status          string
	ContributionID  *string
	RefundReference *string
}

func (r *intentRecord) decodeRequest() (crowdfunding.ContributeRequest, error) {
	var req crowdfunding.ContributeRequest
	if err := json.Unmarshal(r.RequestJSON, &req); err != nil {
		return req, errors.New("paystackcheckout: decode frozen request: " + err.Error())
	}
	return req, nil
}

// CheckoutIntent is the initiate response (contract: ContributionCheckout).
// AmountKobo is echoed for display only — nothing downstream reads it back from
// the client.
type CheckoutIntent struct {
	Reference        string `json:"reference"`
	AuthorizationURL string `json:"authorizationUrl"`
	AccessCode       string `json:"accessCode,omitempty"`
	AmountKobo       int64  `json:"amountKobo"`
	CampaignID       string `json:"campaignId"`
}

// CheckoutStatus is the status response (contract:
// ContributionCheckoutStatus). ContributionID is set only once confirmed.
type CheckoutStatus struct {
	Reference      string  `json:"reference"`
	Status         string  `json:"status"`
	ContributionID *string `json:"contributionId,omitempty"`
	AmountKobo     int64   `json:"amountKobo,omitempty"`
}
