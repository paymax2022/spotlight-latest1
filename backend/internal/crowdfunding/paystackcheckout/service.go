package paystackcheckout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"

	"spotlight/backend/internal/crowdfunding"
	"spotlight/backend/internal/provider"
)

// Gateway is the Paystack surface this rail needs. It is a slice of
// provider.PaystackProvider rather than the concrete type so the money-safety
// tests can count calls: for a rail that refunds its own mistakes, "the refund was
// actually issued" has to be asserted, not assumed from an error code.
type Gateway interface {
	InitializePayment(ctx context.Context, req provider.InitializePaymentRequest) (*provider.InitializePaymentResponse, error)
	VerifyPayment(ctx context.Context, reference string) (*provider.PaymentStatus, error)
	RefundPayment(ctx context.Context, reference string, amountKobo int64) (*provider.RefundResult, error)
}

// Contributor is the crowdfunding surface. Two calls, and the pair is the whole
// point of the seam:
//
//   - QuoteContribution validates the payer's amount against the campaign (exists,
//     not deleted, active, not paused, review ACTIVE, not past deadline) and
//     returns the number this rail will ask Paystack to collect. It is a function
//     call, not a pass-through, so the card rail cannot drift from the wallet
//     rail's gates — a paused campaign that still takes cards is a money bug, and
//     the only defence is that both rails ask the same code.
//   - ContributePaystackFunded books the escrow at the VERIFIED amount. It is the
//     external-funding twin of the wallet rail's Contribute (mirroring restaurant's
//     PlaceOrderPaystackFunded) and shares its post-money core, so
//     escrow → commission split → release → funded-check behave identically no
//     matter which way the kobo arrived.
type Contributor interface {
	QuoteContribution(ctx context.Context, campaignID, contributorID string, req crowdfunding.ContributeRequest) (int64, error)
	ContributePaystackFunded(ctx context.Context, campaignID, contributorID string, req crowdfunding.ContributeRequest, verifiedAmountKobo int64) (*crowdfunding.Contribution, error)
}

// IntentStore is the frozen-intent ledger for this rail. PutIntent returns
// (existing, inserted) rather than a bare error so a replay can be distinguished
// from a fresh intent — a replay must reuse the frozen reference/amount, and
// "did I just create this?" is the only way to know which number wins.
type IntentStore interface {
	PutIntent(ctx context.Context, in intentRecord) (existing *intentRecord, inserted bool, err error)
	GetByReference(ctx context.Context, reference string) (*intentRecord, error)
	ClaimForProcessing(ctx context.Context, reference string) (bool, error)
	MarkStatus(ctx context.Context, reference, status string, contributionID, refundReference *string) error
	GetByContributionID(ctx context.Context, contributionID string) (*intentRecord, error)
}

type Service struct {
	gateway     Gateway
	contributor Contributor
	intents     IntentStore
	// audit is nil until SetAuditor is called; every call site goes through
	// recordAudit, which treats nil as "stdout only".
	audit Auditor
	// initiateEnabled is FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED, read once at
	// boot by mountCrowdfundingContributionCheckout. It gates NEW checkouts ONLY.
	initiateEnabled bool
}

func NewService(gateway Gateway, contributor Contributor, intents IntentStore) *Service {
	// Default ON: every test and every direct caller of NewService gets a working
	// rail, and the composition root is the only place that knows about config — the
	// same "default on, the flag is what turns it off" posture the shared engine
	// documents (transport/paystackcheckout/engine.go:361).
	return &Service{gateway: gateway, contributor: contributor, intents: intents, initiateEnabled: true}
}

// SetInitiateEnabled gates NEW card checkouts. Off refuses InitiateCheckout; the
// status route and the webhook confirmer stay wired, because money already captured
// must still be readable and confirmable. See ErrCheckoutDisabled.
func (s *Service) SetInitiateEnabled(enabled bool) { s.initiateEnabled = enabled }

// InitiateCheckout validates + freezes the contribution amount, then opens the
// Paystack session. Nothing is escrowed here: an abandoned checkout leaves a
// 'pending' intent and no ledger rows, which is the correct end state.
func (s *Service) InitiateCheckout(ctx context.Context, campaignID, contributorID string, req crowdfunding.ContributeRequest, email, callbackURL string) (*CheckoutIntent, error) {
	// First check, before the contributor is even resolved: a rail the operator has
	// switched off must open no gateway session, write no intent row and quote no
	// campaign. Everything AFTER this point is deliberately left live — see
	// TestOnChargeSuccess_ConfirmsAfterTheFlagGoesOff for why the confirmation path
	// cannot share this gate.
	if !s.initiateEnabled {
		return nil, ErrCheckoutDisabled
	}
	if strings.TrimSpace(contributorID) == "" {
		return nil, ErrUnauthenticated
	}
	if strings.TrimSpace(campaignID) == "" {
		return nil, ErrMissingCampaign
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		return nil, ErrIdempotencyRequired
	}
	// The key becomes the gateway reference verbatim (referenceFor), so its shape is
	// Paystack's problem before it is ours: an out-of-charset key is an
	// "Invalid character in transaction reference" refusal at initialize — a 502 the
	// payer retries forever. Refusing here names the actual bug (the caller's mint) and
	// opens no session. See model.go's maxIdempotencyKeyLen for why the accepted set is
	// narrower than Paystack's own.
	if len(req.IdempotencyKey) > maxIdempotencyKeyLen || !idempotencyKeyRe.MatchString(req.IdempotencyKey) {
		return nil, ErrInvalidIdempotencyKey
	}
	// Same floor as the wallet rail's binding:"required,min=100" (₦1). Checked
	// before the domain call so a sub-minimum number is never quoted to Paystack.
	if req.AmountKobo < 100 {
		return nil, ErrInvalidAmount
	}

	reference := referenceFor(req.IdempotencyKey)

	amountKobo, err := s.contributor.QuoteContribution(ctx, campaignID, contributorID, req)
	if err != nil {
		return nil, err
	}
	if amountKobo < 100 {
		return nil, ErrInvalidAmount
	}

	reqJSON, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("paystackcheckout: encode request: %w", err)
	}

	existing, inserted, err := s.intents.PutIntent(ctx, intentRecord{
		Reference:      reference,
		CampaignID:     campaignID,
		ContributorID:  contributorID,
		RequestJSON:    reqJSON,
		AmountKobo:     amountKobo,
		IdempotencyKey: req.IdempotencyKey,
		Status:         statusPending,
	})
	if err != nil {
		// Fail closed BEFORE the gateway call. Initialising a session for an intent
		// we could not record would hand the payer a URL whose confirmation has
		// nothing to cross-check against — the exact shape of a silent lost donation.
		return nil, err
	}
	if !inserted && existing != nil {
		// Idempotent replay: reuse the FROZEN reference/amount from the first
		// attempt. A donation has no server-side price to re-derive, so the frozen
		// number IS the contract with Paystack; the payer who wants to give a
		// different amount must use a new Idempotency-Key.
		//
		// The CAMPAIGN is not frozen material, it is the payer's choice of who gets
		// the money, so a replay that changes it is key misuse rather than a retry:
		// adopting the old reference while answering with the new campaign id would
		// send the payer to a checkout booked against rec.CampaignID (service.go:226)
		// under a receipt naming a campaign they did not choose. Refuse with the same
		// 409 the wallet rail gives for this case
		// (internal/crowdfunding/service.go:268, post-merge audit D4).
		if existing.CampaignID != campaignID {
			return nil, ErrIdempotencyKeyConflict
		}
		reference = existing.Reference
		amountKobo = existing.AmountKobo
	}

	resp, err := s.gateway.InitializePayment(ctx, provider.InitializePaymentRequest{
		Email:          email,
		AmountKobo:     amountKobo,
		Reference:      reference,
		CallbackURL:    callbackURL,
		IdempotencyKey: req.IdempotencyKey,
	})
	if err != nil {
		// Typed as ErrGatewayUnavailable: an unreachable Paystack is the caller's
		// retry to make (502), not our bug to page on (500). The intent row is left
		// 'pending' by design — the frozen quote is exactly what a retry needs.
		return nil, fmt.Errorf("%w: initialize: %v", ErrGatewayUnavailable, err)
	}

	s.recordAudit(contributorID, auditActionInitiated, reference, map[string]any{
		"campaignId": campaignID,
		"amountKobo": amountKobo,
		// A replay is the payer re-opening a checkout they already started. Flagged:
		// two rows for one reference is the normal explanation for a
		// duplicate-payment complaint, and the frozen amount proves only one number
		// was ever quoted.
		"replayed": !inserted,
	}, "info")

	return &CheckoutIntent{
		Reference:        reference,
		AuthorizationURL: resp.AuthorizationURL,
		AccessCode:       resp.AccessCode,
		AmountKobo:       amountKobo,
		CampaignID:       campaignID,
	}, nil
}

// OnChargeSuccess is the only path that moves money on this rail, and it is the
// same six steps the restaurant rail uses, in this order, because every ordering
// alternative has a failure mode:
//
//  1. resolve the intent — an unknown reference is benign, not an error to retry;
//  2. VERIFY BEFORE CLAIMING — if Paystack cannot be reached, the intent must stay
//     'pending' so a later webhook or poll can still confirm it. Claiming first and
//     then failing to verify strands it in 'processing' with no owner;
//  3. atomic claim — this is what makes ten concurrent webhook deliveries book once;
//  4. cross-check the verified amount against the FROZEN intent amount;
//  5. book through the domain (external escrow, never a wallet credit);
//  6. mark confirmed with the contribution id.
//
// Any post-charge refusal refunds the FULL verified amount — refunding the frozen
// quote would leave a residual capture on the payer's card.
func (s *Service) OnChargeSuccess(ctx context.Context, reference, gatewayReference string) (*CheckoutStatus, error) {
	rec, err := s.intents.GetByReference(ctx, reference)
	if err != nil {
		return nil, err
	}
	if rec.Status != statusPending {
		// Already terminal (or another racer is mid-flight): report, never re-act.
		return statusOf(rec), nil
	}

	status, err := s.gateway.VerifyPayment(ctx, reference)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrVerifyUnavailable, err)
	}
	// Case-insensitive on purpose: the paystack adapter passes data.status through
	// without normalizing (internal/provider/paystack/paystack.go:108), and a strict
	// != "success" would fold a completed capture into ErrChargeNotSuccessful — money
	// taken, intent left 'pending', nothing booked. Same reading as the sibling
	// top5events rail (strings.EqualFold at top5events/card_checkout.go:433).
	if status == nil || !strings.EqualFold(status.Status, "success") {
		return nil, ErrChargeNotSuccessful
	}

	claimed, err := s.intents.ClaimForProcessing(ctx, reference)
	if err != nil {
		return nil, fmt.Errorf("paystackcheckout: claim: %w", err)
	}
	if !claimed {
		// A concurrent delivery won. Its outcome is now the truth for this
		// reference; re-read rather than acting on this goroutine's stale copy.
		fresh, rerr := s.intents.GetByReference(ctx, reference)
		if rerr != nil {
			return nil, rerr
		}
		return statusOf(fresh), nil
	}

	if status.AmountKobo != rec.AmountKobo {
		log.Printf("[crowdfunding/paystackcheckout] amount mismatch for %s: frozen %d kobo, verified %d kobo — refunding the verified amount",
			reference, rec.AmountKobo, status.AmountKobo)
		s.refundAndMark(ctx, rec, status.AmountKobo, statusAmountMismatch)
		return nil, ErrAmountMismatch
	}

	req, err := rec.decodeRequest()
	if err != nil {
		s.refundAndMark(ctx, rec, status.AmountKobo, statusOrderFailed)
		return nil, err
	}

	// status.AmountKobo is deliberately the gateway's number, not req.AmountKobo (the
	// payer's raw figure, thawed from RequestJSON) and not a fresh client value. Past
	// the cross-check above, status.AmountKobo == rec.AmountKobo is a fact, so the
	// choice reads as cosmetic — it is not: it is what keeps the rail honest if that
	// gate is ever relaxed, and a mutation from here to req.AmountKobo is caught by
	// TestOnChargeSuccess_BooksTheValidatedVerifiedAmount.
	contribution, err := s.contributor.ContributePaystackFunded(ctx, rec.CampaignID, rec.ContributorID, req, status.AmountKobo)
	if err != nil {
		// The card was already charged, so the money cannot stay where it is.
		log.Printf("[crowdfunding/paystackcheckout] booking failed for %s: %v — refunding", reference, err)
		s.refundAndMark(ctx, rec, status.AmountKobo, statusOrderFailed)
		return nil, fmt.Errorf("paystackcheckout: book contribution: %w", err)
	}

	contributionID := contribution.ID
	if err := s.intents.MarkStatus(ctx, reference, statusConfirmed, &contributionID, nil); err != nil {
		// Money is committed and the contribution exists: this is a bookkeeping
		// failure, NOT a refund case. Refunding here would reverse a donation the
		// campaign has already received credit for. Loud, so ops can close the row.
		log.Printf("[crowdfunding/paystackcheckout] CRITICAL: contribution %s booked for %s but the intent could not be marked confirmed: %v",
			contribution.ID, reference, err)
		s.recordAudit(rec.ContributorID, auditActionConfirmUnrecorded, reference, map[string]any{
			"contributionId": contribution.ID,
			"amountKobo":     status.AmountKobo,
			"storeError":     err.Error(),
		}, "critical")
		return nil, fmt.Errorf("paystackcheckout: mark confirmed: %w", err)
	}

	_ = gatewayReference // recorded by the webhook layer on the payment row; the intent keys on reference.
	confirmed := map[string]any{
		"contributionId": contribution.ID,
		"amountKobo":     status.AmountKobo,
	}
	if gatewayReference != "" {
		// Set on the webhook path; empty when the payer's own poll confirmed the
		// charge, and an empty string would read as "Paystack gave no id".
		confirmed["gatewayReference"] = gatewayReference
	}
	s.recordAudit(rec.ContributorID, auditActionConfirmed, reference, confirmed, "info")
	return &CheckoutStatus{Reference: reference, Status: statusConfirmed, ContributionID: &contributionID, AmountKobo: status.AmountKobo}, nil
}

// CheckStatus is the contributor's poll and the rail's self-heal: a missed
// webhook is recoverable because the same code path runs on the payer's own read.
func (s *Service) CheckStatus(ctx context.Context, reference string) (*CheckoutStatus, error) {
	rec, err := s.intents.GetByReference(ctx, reference)
	if err != nil {
		return nil, err
	}
	if rec.Status != statusPending {
		return statusOf(rec), nil
	}

	res, err := s.OnChargeSuccess(ctx, reference, "")
	if err == nil {
		return res, nil
	}
	// "Not paid yet" and "could not ask Paystack" are both still-pending for a
	// poller. The mobile screen must not read either as a failure: the SDK's own
	// onSuccess may already have fired, and a red error here oscillates with
	// 'pending' on every retry.
	if errors.Is(err, ErrChargeNotSuccessful) || errors.Is(err, ErrVerifyUnavailable) {
		return &CheckoutStatus{Reference: reference, Status: statusPending}, nil
	}
	// A mismatch or booking refusal has already been recorded on the row by
	// refundAndMark — but only the RECORDING is guaranteed, not the reversal: when the
	// gateway refused the refund, the row keeps 'amount_mismatch'/'order_failed' with a
	// NULL refund_reference and waits in the manual-reconciliation queue. So the poller
	// gets a 200 carrying that terminal status rather than an error code, which is also
	// why contracts/openapi.yaml documents these as status values on this route and
	// marks 409 here as the double-fault case (this re-read itself failing).
	fresh, rerr := s.intents.GetByReference(ctx, reference)
	if rerr != nil {
		return nil, err
	}
	return statusOf(fresh), nil
}

// OwnerContributorID resolves the contributor a reference belongs to, so the
// status route can 404 a stranger's reference instead of leaking that it exists
// (and what it paid). Same rule as restaurant's OwnerCustomerID.
func (s *Service) OwnerContributorID(ctx context.Context, reference string) (string, error) {
	rec, err := s.intents.GetByReference(ctx, reference)
	if err != nil {
		return "", err
	}
	return rec.ContributorID, nil
}

// ContributionIDForReference is the reverse lookup the campaign-detail screen uses
// to show "your ₦X contribution" without a second round trip.
func (s *Service) ContributionIDForReference(ctx context.Context, reference string) (string, bool, error) {
	rec, err := s.intents.GetByReference(ctx, reference)
	if err != nil {
		return "", false, err
	}
	if rec.ContributionID == nil {
		return "", false, nil
	}
	return *rec.ContributionID, true, nil
}

// refundAndMark reverses a charge at the gateway and records the outcome. The
// status written depends on whether the refund SUCCEEDED: marking 'refunded' when
// the gateway refused would put a false negative in the reconciliation queue, and
// the migration's CHECK (status='refunded' ⇒ refund_reference NOT NULL) would
// reject it anyway.
func (s *Service) refundAndMark(ctx context.Context, rec *intentRecord, amountKobo int64, failStatus string) {
	finalStatus := failStatus
	var refundRef *string
	gatewayErr := ""
	res, rerr := s.gateway.RefundPayment(ctx, rec.Reference, amountKobo)
	switch {
	case rerr == nil && res != nil:
		ref := res.Reference
		if ref == "" {
			// The adapter backfills this itself; the guard exists because the
			// migration's CHECK makes 'refunded' with a NULL refund_reference an
			// un-writable row, and an unwritable status after a real refund is the
			// worse outcome (the money moved, our record says it did not).
			ref = rec.Reference
		}
		refundRef = &ref
		finalStatus = statusRefunded
	case rerr == nil && res == nil:
		// 200 with no body: the refund is NOT known to have happened. Keep the
		// honest failure reason so the reconciliation queue still finds the row.
		gatewayErr = "gateway returned no refund result object"
		log.Printf("[crowdfunding/paystackcheckout] refund of %s (%d kobo) returned no result object — leaving status %s, needs manual reconciliation",
			rec.Reference, amountKobo, failStatus)
	case errors.Is(rerr, provider.ErrAlreadyReversed):
		// Paystack says this charge is ALREADY reversed (a customer chargeback, or a
		// second refund attempt). That is the money back at the payer: recording
		// 'amount_mismatch'/'order_failed' with a "refund failed" log would send ops
		// to chase a refund that happened. The reversal is keyed on the original
		// transaction reference, so that is what refund_reference carries.
		ref := rec.Reference
		refundRef = &ref
		finalStatus = statusRefunded
		log.Printf("[crowdfunding/paystackcheckout] charge %s was already reversed at the gateway — recording as refunded (reason was %s)",
			rec.Reference, failStatus)
	default:
		gatewayErr = rerr.Error()
		log.Printf("[crowdfunding/paystackcheckout] REFUND FAILED for %s (amount=%d kobo, reason=%s): %v — needs manual reconciliation",
			rec.Reference, amountKobo, failStatus, rerr)
	}
	if merr := s.intents.MarkStatus(ctx, rec.Reference, finalStatus, nil, refundRef); merr != nil {
		log.Printf("[crowdfunding/paystackcheckout] mark %s failed for %s: %v", finalStatus, rec.Reference, merr)
	}

	// Both outcomes are 'warning': in every one of them a card was captured and the
	// platform is either sending the money back or owes someone a phone call. The
	// distinction lives in the action, and 'refund_failed' is the row the
	// reconciliation queue is searched with — reason says which gate refused the
	// booking, amountKobo is always the FULL captured figure (the one that left the
	// payer's card, not the one we quoted).
	if finalStatus == statusRefunded {
		event := map[string]any{"reason": failStatus, "amountKobo": amountKobo}
		if refundRef != nil {
			event["refundReference"] = *refundRef
		}
		s.recordAudit(rec.ContributorID, auditActionRefunded, rec.Reference, event, "warning")
		return
	}
	s.recordAudit(rec.ContributorID, auditActionRefundFailed, rec.Reference, map[string]any{
		"reason": failStatus, "amountKobo": amountKobo, "gatewayError": gatewayErr,
	}, "warning")
}

// statusOf projects a stored intent onto the contract's ContributionCheckoutStatus.
// AmountKobo is exposed only once confirmed — while the row is 'pending' the frozen
// number is our quote, and echoing it back invites a client to treat it as
// authoritative for a later call.
func statusOf(rec *intentRecord) *CheckoutStatus {
	out := &CheckoutStatus{Reference: rec.Reference, Status: rec.Status, ContributionID: rec.ContributionID}
	if rec.Status == statusConfirmed {
		out.AmountKobo = rec.AmountKobo
	}
	return out
}
