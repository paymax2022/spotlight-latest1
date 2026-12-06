package paystackcheckout

// PURE tests — no live gateway, no DB, no crowdfunding service. All three
// collaborators are in-memory fakes, so the money-safety invariants this
// package exists for are exercised in isolation:
//
//   - InitiateCheckout freezes the VALIDATED contribution amount. A donation is
//     the one card rail where the payer chooses the number, so the guard here is
//     not "ignore the client amount" (restaurant/estate) but "validate it once,
//     then never let anything else move it" (issue #5).
//   - The amount the gateway is asked to collect is the amount QuoteContribution
//     returned, and a replay reuses the FROZEN value — not whatever the retry
//     would validate against a moved campaign.
//   - OnChargeSuccess books at most once per reference (ClaimForProcessing) and
//     NEVER refunds twice or books with a client-resend amount.
//   - Any post-charge refusal (amount drift, booking failure) refunds the FULL
//     verified amount before returning, and a refund that itself fails leaves an
//     honest non-"refunded" status for ops to find.
//   - Nothing on this rail credits a wallet: the fake contributor is the only
//     path to money movement, and it is asserted to receive the verified kobo.
//
// Mirrors backend/internal/restaurant/paystackcheckout/service_test.go case for
// case, so a reviewer can diff the two rails rather than re-derive them.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"testing"

	"spotlight/backend/internal/crowdfunding"
	"spotlight/backend/internal/provider"
)

// ── fakes ────────────────────────────────────────────────────────────────

type fakeGateway struct {
	mu sync.Mutex

	initResp *provider.InitializePaymentResponse
	initErr  error

	verifyStatus *provider.PaymentStatus
	verifyErr    error

	refundResult *provider.RefundResult
	refundErr    error
	// refundEmpty models a gateway that answers 200 with an unusable body: no
	// result object and no error. "Did the money go back?" must then stay unknown.
	refundEmpty bool

	initCalls   []provider.InitializePaymentRequest
	verifyCalls []string
	refundCalls []struct {
		reference  string
		amountKobo int64
	}
}

func (f *fakeGateway) InitializePayment(_ context.Context, req provider.InitializePaymentRequest) (*provider.InitializePaymentResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.initCalls = append(f.initCalls, req)
	if f.initErr != nil {
		return nil, f.initErr
	}
	if f.initResp != nil {
		return f.initResp, nil
	}
	return &provider.InitializePaymentResponse{Reference: req.Reference, AuthorizationURL: "https://paystack.test/" + req.Reference}, nil
}

func (f *fakeGateway) VerifyPayment(_ context.Context, reference string) (*provider.PaymentStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.verifyCalls = append(f.verifyCalls, reference)
	if f.verifyErr != nil {
		return nil, f.verifyErr
	}
	return f.verifyStatus, nil
}

func (f *fakeGateway) RefundPayment(_ context.Context, reference string, amountKobo int64) (*provider.RefundResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.refundCalls = append(f.refundCalls, struct {
		reference  string
		amountKobo int64
	}{reference, amountKobo})
	if f.refundErr != nil {
		return nil, f.refundErr
	}
	if f.refundEmpty {
		return nil, nil
	}
	if f.refundResult != nil {
		return f.refundResult, nil
	}
	return &provider.RefundResult{Reference: reference, Status: "processed", AmountKobo: amountKobo}, nil
}

type fakeContributor struct {
	mu sync.Mutex

	// quoteAmount is what the campaign validation returns. A donation carries no
	// server-side price, so this is "the amount, once accepted as legal" — it is
	// still a function call rather than a pass-through so the test can prove the
	// rail routes the number through the domain before charging.
	quoteAmount int64
	quoteErr    error

	booked  *crowdfunding.Contribution
	bookErr error

	quoteCalls []crowdfunding.ContributeRequest
	bookCalls  []struct {
		campaignID    string
		contributorID string
		req           crowdfunding.ContributeRequest
		verifiedKobo  int64
	}
}

func (f *fakeContributor) QuoteContribution(_ context.Context, _, _ string, req crowdfunding.ContributeRequest) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.quoteCalls = append(f.quoteCalls, req)
	if f.quoteErr != nil {
		return 0, f.quoteErr
	}
	return f.quoteAmount, nil
}

func (f *fakeContributor) ContributePaystackFunded(_ context.Context, campaignID, contributorID string, req crowdfunding.ContributeRequest, verifiedAmountKobo int64) (*crowdfunding.Contribution, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.bookCalls = append(f.bookCalls, struct {
		campaignID    string
		contributorID string
		req           crowdfunding.ContributeRequest
		verifiedKobo  int64
	}{campaignID, contributorID, req, verifiedAmountKobo})
	if f.bookErr != nil {
		return nil, f.bookErr
	}
	if f.booked != nil {
		return f.booked, nil
	}
	return &crowdfunding.Contribution{ID: "contrib-1", AmountKobo: verifiedAmountKobo, Status: "escrowed"}, nil
}

func (f *fakeContributor) bookCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.bookCalls)
}

type fakeIntents struct {
	mu      sync.Mutex
	byRef   map[string]*intentRecord
	byKey   map[string]string // idempotencyKey -> reference
	putErr  error             // models a store-level refusal (e.g. a foreign key clash)
	markErr error             // models the store refusing a status write after the fact
}

func newFakeIntents() *fakeIntents {
	return &fakeIntents{byRef: map[string]*intentRecord{}, byKey: map[string]string{}}
}

func (f *fakeIntents) PutIntent(_ context.Context, in intentRecord) (*intentRecord, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.putErr != nil {
		return nil, false, f.putErr
	}
	if ref, ok := f.byKey[in.IdempotencyKey]; ok {
		existing := f.byRef[ref]
		cp := *existing
		return &cp, false, nil
	}
	cp := in
	f.byRef[in.Reference] = &cp
	f.byKey[in.IdempotencyKey] = in.Reference
	return nil, true, nil
}

func (f *fakeIntents) GetByReference(_ context.Context, reference string) (*intentRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.byRef[reference]
	if !ok {
		return nil, ErrUnknownReference
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeIntents) ClaimForProcessing(_ context.Context, reference string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.byRef[reference]
	if !ok || rec.Status != "pending" {
		return false, nil
	}
	rec.Status = "processing"
	return true, nil
}

func (f *fakeIntents) MarkStatus(_ context.Context, reference, status string, contributionID, refundReference *string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec, ok := f.byRef[reference]
	if !ok {
		return errors.New("not found")
	}
	// markErr models the store refusing the write AFTER the money moved: the row
	// genuinely stays in its previous status, which is the state ops has to be told
	// about (service.go's CRITICAL branch).
	if f.markErr != nil {
		return f.markErr
	}
	rec.Status = status
	if contributionID != nil {
		rec.ContributionID = contributionID
	}
	if refundReference != nil {
		rec.RefundReference = refundReference
	}
	return nil
}

func (f *fakeIntents) GetByContributionID(_ context.Context, contributionID string) (*intentRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, rec := range f.byRef {
		if rec.ContributionID != nil && *rec.ContributionID == contributionID {
			cp := *rec
			return &cp, nil
		}
	}
	return nil, ErrUnknownReference
}

func (f *fakeIntents) status(t *testing.T, reference string) string {
	t.Helper()
	rec, err := f.GetByReference(context.Background(), reference)
	if err != nil {
		t.Fatalf("intent %s disappeared: %v", reference, err)
	}
	return rec.Status
}

// ── helpers ──────────────────────────────────────────────────────────────

func sampleReq(idemKey string) crowdfunding.ContributeRequest {
	return crowdfunding.ContributeRequest{AmountKobo: 50_000, IdempotencyKey: idemKey}
}

func successStatus(amountKobo int64) *provider.PaymentStatus {
	return &provider.PaymentStatus{Status: "success", AmountKobo: amountKobo}
}

func newSvc(gw *fakeGateway, ctr *fakeContributor) (*Service, *fakeIntents) {
	intents := newFakeIntents()
	return NewService(gw, ctr, intents), intents
}

// ── InitiateCheckout ─────────────────────────────────────────────────────

func TestInitiateCheckout_ChargesTheValidatedAmount(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, _ := newSvc(gw, ctr)

	out, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-1"), "a@b.com", "https://cb")
	if err != nil {
		t.Fatalf("InitiateCheckout: %v", err)
	}
	if out.AmountKobo != 50_000 {
		t.Errorf("AmountKobo = %d, want the validated 50000", out.AmountKobo)
	}
	if len(gw.initCalls) != 1 || gw.initCalls[0].AmountKobo != 50_000 {
		t.Errorf("gateway InitializePayment = %+v, want amount 50000", gw.initCalls)
	}
	if len(ctr.quoteCalls) != 1 || ctr.quoteCalls[0].AmountKobo != 50_000 {
		t.Errorf("domain validation calls = %+v, want one call carrying the requested amount", ctr.quoteCalls)
	}
}

// TestInitiateCheckout_UsesOwnReferencePrefix is the webhook-routing invariant:
// webhooks dispatch to this rail by prefix (see webhooks.RegisterPrefixConfirmer
// and the existing "foodorder-"/"duespay-" cases). A reference this package
// cannot claim is a confirmation that never arrives, i.e. money taken with no
// contribution recorded.
func TestInitiateCheckout_UsesOwnReferencePrefix(t *testing.T) {
	gw := &fakeGateway{}
	svc, _ := newSvc(gw, &fakeContributor{quoteAmount: 10_000})

	out, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-pfx"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if !strings.HasPrefix(out.Reference, ReferencePrefix) {
		t.Errorf("reference = %q, want the %q prefix this rail confirms webhooks on", out.Reference, ReferencePrefix)
	}
	if ReferencePrefix != "cfcontrib-" {
		t.Errorf("ReferencePrefix = %q, want %q: it must be unique repo-wide (^[a-z0-9]+-$, Paystack refuses ':') and distinct from feespay-/foodorder-/rideorder-/duespay-", ReferencePrefix, "cfcontrib-")
	}
}

func TestInitiateCheckout_RejectsUnauthenticated(t *testing.T) {
	gw := &fakeGateway{}
	svc, _ := newSvc(gw, &fakeContributor{quoteAmount: 1000})
	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "", sampleReq("idem-anon"), "a@b.com", "")
	if !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("err = %v, want ErrUnauthenticated", err)
	}
	if len(gw.initCalls) != 0 {
		t.Errorf("gateway was called for an anonymous payer: %+v", gw.initCalls)
	}
}

func TestInitiateCheckout_RejectsMissingCampaign(t *testing.T) {
	svc, _ := newSvc(&fakeGateway{}, &fakeContributor{quoteAmount: 1000})
	_, err := svc.InitiateCheckout(context.Background(), "", "user-1", sampleReq("idem-nocamp"), "a@b.com", "")
	if !errors.Is(err, ErrMissingCampaign) {
		t.Fatalf("err = %v, want ErrMissingCampaign", err)
	}
}

func TestInitiateCheckout_RejectsMissingIdempotencyKey(t *testing.T) {
	gw := &fakeGateway{}
	svc, _ := newSvc(gw, &fakeContributor{quoteAmount: 1000})
	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq(""), "a@b.com", "")
	if !errors.Is(err, ErrIdempotencyRequired) {
		t.Fatalf("err = %v, want ErrIdempotencyRequired", err)
	}
	if len(gw.initCalls) != 0 {
		t.Errorf("gateway was called without an idempotency key — a retry could double-charge: %+v", gw.initCalls)
	}
}

func TestInitiateCheckout_RejectsAmountBelowMinimum(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 50}
	svc, _ := newSvc(gw, ctr)

	req := sampleReq("idem-min")
	req.AmountKobo = 50 // 50 kobo: below the ₦1 floor the wallet rail enforces (binding:"min=100")
	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", req, "a@b.com", "")
	if !errors.Is(err, ErrInvalidAmount) {
		t.Fatalf("err = %v, want ErrInvalidAmount", err)
	}
	if len(gw.initCalls) != 0 || len(ctr.quoteCalls) != 0 {
		t.Errorf("sub-minimum amount reached the gateway/domain: init=%+v quote=%+v", gw.initCalls, ctr.quoteCalls)
	}
}

// TestInitiateCheckout_PropagatesCampaignGate: the campaign gates (deleted,
// paused, closed, past deadline, review not ACTIVE) already exist on the wallet
// rail and MUST be the same calls here. If the card rail re-implemented them it
// could drift, and a paused campaign that still accepts cards is a money bug.
func TestInitiateCheckout_PropagatesCampaignGate(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteErr: crowdfunding.ErrCampaignPaused}
	svc, _ := newSvc(gw, ctr)

	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-paused"), "a@b.com", "")
	if !errors.Is(err, crowdfunding.ErrCampaignPaused) {
		t.Fatalf("err = %v, want the domain's ErrCampaignPaused unwrapped", err)
	}
	if len(gw.initCalls) != 0 {
		t.Errorf("checkout opened for a paused campaign: %+v", gw.initCalls)
	}
}

// TestInitiateCheckout_StoreRefusalDoesNotOpenCheckout covers fail-closed
// ordering: if the intent store rejects the record (the UNIQUE(idempotency_key)
// index firing on a key another contributor already used), the rail must not
// hand out a Paystack URL — otherwise the stranger's key becomes a live charge
// with no intent behind it, and the confirm step has nothing to cross-check.
func TestInitiateCheckout_StoreRefusalDoesNotOpenCheckout(t *testing.T) {
	gw := &fakeGateway{}
	intents := newFakeIntents()
	intents.putErr = ErrIdempotencyKeyConflict
	svc := NewService(gw, &fakeContributor{quoteAmount: 20_000}, intents)

	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-clash"), "a@b.com", "")
	if !errors.Is(err, ErrIdempotencyKeyConflict) {
		t.Fatalf("err = %v, want ErrIdempotencyKeyConflict", err)
	}
	if len(gw.initCalls) != 0 {
		t.Errorf("gateway InitializePayment ran after the intent store refused: %+v", gw.initCalls)
	}
}

// A Paystack initialize failure must be TYPED, not a bare internal error: the
// client needs a retryable signal (502), and ops must be able to tell "the gateway
// was unreachable" from "our code threw". The intent row stays 'pending' — nothing
// was charged, so the same key on retry re-serves the frozen amount.
func TestInitiateCheckout_GatewayFailureIsTypedAndLeavesIntentPending(t *testing.T) {
	gw := &fakeGateway{initErr: errors.New("dial tcp: i/o timeout")}
	ctr := &fakeContributor{quoteAmount: 25_000}
	svc, intents := newSvc(gw, ctr)

	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-gw"), "a@b.com", "")
	if !errors.Is(err, ErrGatewayUnavailable) {
		t.Fatalf("err = %v, want it to wrap ErrGatewayUnavailable", err)
	}
	rec := intents.byRef[referenceFor("idem-gw")]
	if rec == nil {
		t.Fatal("the intent must survive a gateway failure — it is the record of the frozen quote")
	}
	if rec.Status != statusPending {
		t.Fatalf("intent after a gateway failure = %q, want pending", rec.Status)
	}
	if ctr.bookCount() != 0 {
		t.Fatal("nothing may be booked when the gateway refused to open a session")
	}
}

func TestInitiateCheckout_ReplayReusesFrozenAmount(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 10_000}
	svc, _ := newSvc(gw, ctr)

	req := sampleReq("idem-replay")
	first, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", req, "a@b.com", "")
	if err != nil {
		t.Fatalf("first initiate: %v", err)
	}

	// The payer edits the amount between the two calls with the SAME key. The
	// replay must return the FIRST frozen amount — a retry may not silently
	// re-quote onto a different charge while keeping one reference.
	ctr.quoteAmount = 900_000
	second, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", req, "a@b.com", "")
	if err != nil {
		t.Fatalf("replay initiate: %v", err)
	}
	if second.AmountKobo != first.AmountKobo {
		t.Errorf("replay amount = %d, want the frozen first-attempt amount %d", second.AmountKobo, first.AmountKobo)
	}
	if second.Reference != first.Reference {
		t.Errorf("replay reference = %s, want the same reference %s", second.Reference, first.Reference)
	}
	if got := gw.initCalls[len(gw.initCalls)-1].AmountKobo; got != first.AmountKobo {
		t.Errorf("gateway was asked for %d on the replay, want the frozen %d", got, first.AmountKobo)
	}
}

func TestInitiateCheckout_ReplayOnAnotherCampaignConflicts(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	req := sampleReq("idem-cross-campaign")
	first, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", req, "a@b.com", "")
	if err != nil {
		t.Fatalf("first initiate: %v", err)
	}

	// Same payer, same key, DIFFERENT campaign — the client's "reset the draft but
	// reuse the in-flight key" bug, or a hand-built request. The frozen row belongs
	// to camp-1: adopting its reference while answering with campaignID would send the
	// payer to a checkout whose money lands in camp-1 (booking reads rec.CampaignID at
	// service.go:226) under a receipt naming camp-2. Amount edits are deliberately
	// frozen (see TestInitiateCheckout_ReplayReusesFrozenAmount) because the payer
	// chose that number; the BENEFICIARY is not a number to freeze.
	second, err := svc.InitiateCheckout(context.Background(), "camp-2", "user-1", req, "a@b.com", "")
	if !errors.Is(err, ErrIdempotencyKeyConflict) {
		t.Fatalf("err = %v, want ErrIdempotencyKeyConflict — a key is scoped to one campaign", err)
	}
	if second != nil {
		t.Errorf("a conflicted replay returned %+v, want no intent", second)
	}
	// Nothing may be quoted to the gateway for the rejected campaign, and the first
	// row must be untouched.
	if len(gw.initCalls) != 1 {
		t.Errorf("gateway opened %d sessions, want 1 — the conflict must be caught before InitializePayment", len(gw.initCalls))
	}
	if got := intents.byRef[first.Reference].CampaignID; got != "camp-1" {
		t.Errorf("stored intent campaign = %q, want camp-1", got)
	}
}

// ── OnChargeSuccess ──────────────────────────────────────────────────────

func TestOnChargeSuccess_BooksContributionAndConfirms(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-42", AmountKobo: 50_000, Status: "escrowed"}}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-ok"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}

	res, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw-ref")
	if err != nil {
		t.Fatalf("OnChargeSuccess: %v", err)
	}
	if res.Status != "confirmed" || res.ContributionID == nil || *res.ContributionID != "contrib-42" {
		t.Errorf("result = %+v, want confirmed/contrib-42", res)
	}
	if ctr.bookCount() != 1 {
		t.Fatalf("ContributePaystackFunded called %d times, want 1", ctr.bookCount())
	}
	if ctr.bookCalls[0].verifiedKobo != 50_000 {
		t.Errorf("verified amount passed through = %d, want 50000", ctr.bookCalls[0].verifiedKobo)
	}
	// The contributor and campaign come from the FROZEN intent, not from a
	// re-derived request — otherwise a replayed webhook could move money to a
	// different campaign.
	if ctr.bookCalls[0].campaignID != "camp-1" || ctr.bookCalls[0].contributorID != "user-1" {
		t.Errorf("book targeted %+v, want camp-1/user-1 from the intent", ctr.bookCalls[0])
	}
	if len(gw.refundCalls) != 0 {
		t.Errorf("refund called on a successful booking: %+v", gw.refundCalls)
	}
	// Assert the stored row, not only the returned value: the poll and the
	// reconciliation query both read the table, and a confirmation that lives only
	// in the webhook handler's return value is invisible to both.
	if s := intents.status(t, intent.Reference); s != "confirmed" {
		t.Errorf("intent status = %s, want confirmed", s)
	}
	stored, _ := intents.GetByReference(context.Background(), intent.Reference)
	if stored.ContributionID == nil || *stored.ContributionID != "contrib-42" {
		t.Errorf("stored contribution_id = %v, want contrib-42", stored.ContributionID)
	}
}

// TestOnChargeSuccess_BooksTheValidatedVerifiedAmount: a donation is the one rail
// where the payer supplies the number, so at booking time there are three candidate
// amounts - the raw request inside the frozen RequestJSON, the intent's validated
// amount, and Paystack's verified capture. This pins that the rail books the
// VERIFIED one, and it is written with the raw request DISTINCT from the other two on
// purpose: an earlier version used one value for all three and could not tell an
// implementation that passed req.AmountKobo (the client's number, thawed from JSON)
// from one that passed the gateway's.
//
// quoteAmount != req.AmountKobo stands in for any campaign rule that adjusts an
// amount (a floor, a step, a match cap). verified must equal the FROZEN intent amount
// for the cross-check to pass at all, so "verified differs from frozen" belongs to
// TestOnChargeSuccess_AmountMismatchRefundsFullVerifiedAmount; what is provable here is
// which of the two equal numbers the book call reads.
func TestOnChargeSuccess_BooksTheValidatedVerifiedAmount(t *testing.T) {
	const (
		rawRequestKobo = 15_000 // what the payer typed
		validatedKobo  = 20_000 // what the campaign's rules accept, and what Paystack is asked for
		verifiedKobo   = 20_000 // what the gateway confirms it captured
	)
	gw := &fakeGateway{verifyStatus: successStatus(verifiedKobo)}
	ctr := &fakeContributor{quoteAmount: validatedKobo, booked: &crowdfunding.Contribution{ID: "contrib-7", AmountKobo: verifiedKobo}}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1",
		crowdfunding.ContributeRequest{AmountKobo: rawRequestKobo, IdempotencyKey: "idem-validated"}, "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if intent.AmountKobo != validatedKobo {
		t.Fatalf("checkout asks Paystack for %d, want the validated %d, never the raw request %d", intent.AmountKobo, validatedKobo, rawRequestKobo)
	}
	if got := gw.initCalls[len(gw.initCalls)-1].AmountKobo; got != validatedKobo {
		t.Errorf("gateway was asked for %d, want the validated %d", got, validatedKobo)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err != nil {
		t.Fatalf("OnChargeSuccess: %v", err)
	}
	if ctr.bookCalls[0].verifiedKobo != verifiedKobo {
		t.Errorf("booked %d, want the verified %d (not the raw request %d)", ctr.bookCalls[0].verifiedKobo, verifiedKobo, rawRequestKobo)
	}
	// The frozen request must still reach the domain intact: ContributePaystackFunded
	// re-runs the campaign gates on the caller's original request, so a truncated or
	// rewritten thaw would silently skip validation.
	if ctr.bookCalls[0].req.AmountKobo != rawRequestKobo {
		t.Errorf("decoded intent request amount = %d, want the raw %d preserved verbatim for the domain's own re-validation",
			ctr.bookCalls[0].req.AmountKobo, rawRequestKobo)
	}
	if ctr.bookCalls[0].req.IdempotencyKey != "idem-validated" {
		t.Errorf("decoded idempotency key = %q, want it preserved through the freeze", ctr.bookCalls[0].req.IdempotencyKey)
	}
}

func TestOnChargeSuccess_UnknownReferenceIsBenign(t *testing.T) {
	svc, _ := newSvc(&fakeGateway{}, &fakeContributor{})
	_, err := svc.OnChargeSuccess(context.Background(), "cfcontrib-does-not-exist", "gw")
	if !errors.Is(err, ErrUnknownReference) {
		t.Fatalf("err = %v, want ErrUnknownReference", err)
	}
}

// TestOnChargeSuccess_NonSuccessStatusMovesNothing: a failed/abandoned charge
// must not book, must not refund (nothing was collected), and must leave the
// intent pending so a genuine later success still confirms.
func TestOnChargeSuccess_NonSuccessStatusMovesNothing(t *testing.T) {
	gw := &fakeGateway{verifyStatus: &provider.PaymentStatus{Status: "failed", AmountKobo: 50_000}}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-fail"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrChargeNotSuccessful) {
		t.Fatalf("err = %v, want ErrChargeNotSuccessful", err)
	}
	if ctr.bookCount() != 0 {
		t.Errorf("contribution booked for a charge that never succeeded")
	}
	if len(gw.refundCalls) != 0 {
		t.Errorf("refund attempted for a charge that never collected money: %+v", gw.refundCalls)
	}
	if s := intents.status(t, intent.Reference); s != "pending" {
		t.Errorf("intent status = %s, want pending", s)
	}
}

// TestOnChargeSuccess_AcceptsTheGatewayStatusInAnyCase: paystack passes
// data.status through untouched (internal/provider/paystack/paystack.go:108 does no
// normalization), and the sibling top5events rail already compares with
// strings.EqualFold (top5events/card_checkout.go:433). A case-sensitive != "success"
// folds a COMPLETED charge into ErrChargeNotSuccessful: the card is captured, the
// intent stays 'pending', and nothing books it. Refusing is only safe for statuses the
// money has not arrived on, so the comparison must be case-insensitive while
// 'failed'/'pending' keep refusing.
func TestOnChargeSuccess_AcceptsTheGatewayStatusInAnyCase(t *testing.T) {
	gw := &fakeGateway{verifyStatus: &provider.PaymentStatus{Status: "SUCCESS", AmountKobo: 50_000}}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-upper", AmountKobo: 50_000, Status: "released"}}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-upper"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err != nil {
		t.Fatalf("OnChargeSuccess(err = %v) — an uppercase success must book, not strand a captured charge in pending", err)
	}
	if ctr.bookCount() != 1 {
		t.Errorf("booked %d times, want 1", ctr.bookCount())
	}
	if s := intents.status(t, intent.Reference); s != statusConfirmed {
		t.Errorf("intent status = %q, want %q", s, statusConfirmed)
	}

	// The other half of the guard: a not-yet-paid charge in ANY case stays refused,
	// so this is a case fix and not a "treat everything as success" fix.
	for _, notYet := range []string{"FAILED", "Pending", "Abandoned", ""} {
		gw2 := &fakeGateway{verifyStatus: &provider.PaymentStatus{Status: notYet, AmountKobo: 50_000}}
		ctr2 := &fakeContributor{quoteAmount: 50_000}
		svc2, _ := newSvc(gw2, ctr2)
		in2, err := svc2.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-upper-"+notYet), "a@b.com", "")
		if err != nil {
			t.Fatalf("initiate %q: %v", notYet, err)
		}
		if _, err := svc2.OnChargeSuccess(context.Background(), in2.Reference, "gw"); !errors.Is(err, ErrChargeNotSuccessful) {
			t.Errorf("status %q err = %v, want ErrChargeNotSuccessful", notYet, err)
		}
		if ctr2.bookCount() != 0 {
			t.Errorf("status %q booked %d times, want 0", notYet, ctr2.bookCount())
		}
	}
}

func TestOnChargeSuccess_AmountMismatchRefundsFullVerifiedAmount(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(200_000)} // Paystack actually collected 200k
	ctr := &fakeContributor{quoteAmount: 50_000}             // but the frozen intent says 50k
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-mismatch"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	// Force the drift the cross-check exists for: rewrite the frozen intent's
	// amount after the gateway was told to collect it.
	intents.mu.Lock()
	intents.byRef[intent.Reference].AmountKobo = 50_000
	intents.mu.Unlock()

	_, err = svc.OnChargeSuccess(context.Background(), intent.Reference, "gw")
	if !errors.Is(err, ErrAmountMismatch) {
		t.Fatalf("err = %v, want ErrAmountMismatch", err)
	}
	if ctr.bookCount() != 0 {
		t.Errorf("contribution booked despite an amount mismatch — the ledger would not balance")
	}
	if len(gw.refundCalls) != 1 {
		t.Fatalf("refund calls = %d, want exactly 1", len(gw.refundCalls))
	}
	if gw.refundCalls[0].amountKobo != 200_000 {
		t.Errorf("refunded amount = %d, want the FULL verified amount 200000 (not the frozen intent amount)", gw.refundCalls[0].amountKobo)
	}
	if s := intents.status(t, intent.Reference); s != "refunded" {
		t.Errorf("intent status = %s, want refunded", s)
	}
}

func TestOnChargeSuccess_BookingFailureRefundsAndMarksOrderFailed(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, bookErr: errors.New("crowdfunding: campaign closed")}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-bookfail"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err == nil {
		t.Fatal("expected an error when the contribution could not be booked")
	}
	if len(gw.refundCalls) != 1 {
		t.Fatalf("refund calls = %d, want exactly 1 (Paystack already collected the money)", len(gw.refundCalls))
	}
	if gw.refundCalls[0].amountKobo != 50_000 {
		t.Errorf("refunded %d, want the verified 50000", gw.refundCalls[0].amountKobo)
	}
	if s := intents.status(t, intent.Reference); s != "refunded" {
		t.Errorf("intent status = %s, want refunded", s)
	}
}

// TestOnChargeSuccess_FailedRefundLeavesHonestStatus: if the refund itself
// fails, the intent must NOT claim "refunded" — it keeps the original failure
// reason (and the refund_reference stays NULL, which the migration's CHECK
// forbids for 'refunded') so ops can find it for manual reconciliation.
func TestOnChargeSuccess_FailedRefundLeavesHonestStatus(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(200_000), refundErr: errors.New("paystack: refund service unavailable")}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-refundfail"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrAmountMismatch) {
		t.Fatalf("err = %v, want ErrAmountMismatch", err)
	}
	if s := intents.status(t, intent.Reference); s != "amount_mismatch" {
		t.Errorf("intent status = %s, want amount_mismatch (never falsely 'refunded' when the refund call itself failed)", s)
	}
}

// The real adapter answers a charge Paystack already reversed (customer
// chargeback, or a duplicate refund) with provider.ErrAlreadyReversed. That is the
// money being BACK at the payer — the payer-facing truth is 'refunded', and leaving
// it at 'amount_mismatch' with a "needs manual reconciliation" log sends ops to
// chase a refund that already happened. refund_reference carries the reference the
// gateway keyed the reversal on, which also satisfies the migration's CHECK.
func TestOnChargeSuccess_AlreadyReversedChargeCountsAsRefunded(t *testing.T) {
	gw := &fakeGateway{
		verifyStatus: successStatus(200_000),
		refundErr:    fmt.Errorf("paystack: refund %s: already reversed: %w", "ref-reversed", provider.ErrAlreadyReversed),
	}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-reversed"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrAmountMismatch) {
		t.Fatalf("err = %v, want the caller-visible ErrAmountMismatch regardless of how the reversal resolved", err)
	}
	if s := intents.status(t, intent.Reference); s != "refunded" {
		t.Errorf("intent status = %s, want refunded — the gateway reports the charge reversed, so the payer has their money", s)
	}
	ref := intents.byRef[intent.Reference]
	if ref.RefundReference == nil || *ref.RefundReference == "" {
		t.Errorf("refund_reference = %v, want the reversed transaction's reference (the migration CHECK requires it non-null)", ref.RefundReference)
	}
}

// A nil result with a nil error is a gateway that said nothing usable. "Refunded"
// must be a fact, not an assumption: the status keeps the honest failure reason so
// the reconciliation queue still finds it.
func TestOnChargeSuccess_NilRefundResultIsNotMarkedRefunded(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(200_000), refundEmpty: true}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-nilrefund"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err == nil {
		t.Fatal("an unverifiable refund must not read as a clean confirmation")
	}
	if s := intents.status(t, intent.Reference); s == "refunded" {
		t.Fatal("status 'refunded' asserted from an empty gateway response")
	}
	if ref := intents.byRef[intent.Reference]; ref.RefundReference != nil {
		t.Errorf("refund_reference = %v, want NULL — no refund was ever confirmed", *ref.RefundReference)
	}
}

// A refund the gateway accepted but did not name (res.Reference == "") still means
// the money went back. Falling back to the intent's own reference is what keeps the
// row writable: 'refunded' with a NULL refund_reference is refused by the
// migration's CHECK, and an unwritable status after a real refund would leave a
// paid-back payer stuck at 'amount_mismatch'.
func TestOnChargeSuccess_RefundWithoutAReferenceStillRecordsRefunded(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(200_000), refundResult: &provider.RefundResult{Status: "processed"}}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-norefundref"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrAmountMismatch) {
		t.Fatalf("err = %v, want ErrAmountMismatch (the drift still stands)", err)
	}
	if s := intents.status(t, intent.Reference); s != "refunded" {
		t.Fatalf("intent status = %s, want refunded — the gateway accepted the refund", s)
	}
	ref := intents.byRef[intent.Reference]
	if ref.RefundReference == nil || *ref.RefundReference != intent.Reference {
		t.Fatalf("refund_reference = %v, want the intent reference %s as the fallback", ref.RefundReference, intent.Reference)
	}
}

// TestOnChargeSuccess_ConcurrentDeliveriesActOnce: ten simultaneous webhook
// deliveries for one reference must book exactly once — double-escrowing a
// donation would inflate raised_amount and could fund a campaign twice over.
func TestOnChargeSuccess_ConcurrentDeliveriesActOnce(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-race"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}

	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			_, _ = svc.OnChargeSuccess(context.Background(), intent.Reference, "gw")
		})
	}
	wg.Wait()

	if ctr.bookCount() != 1 {
		t.Errorf("ContributePaystackFunded called %d times across concurrent deliveries, want exactly 1", ctr.bookCount())
	}
	if len(gw.refundCalls) != 0 {
		t.Errorf("losing racers refunded a charge the winner already booked: %+v", gw.refundCalls)
	}
}

// TestOnChargeSuccess_VerifyUnavailableKeepsIntentPending: not reaching
// Paystack's verify endpoint is not a payment failure. If the claim had been
// taken first, the intent would be stuck in 'processing' with no owner to
// recover it — so verify happens BEFORE the claim (restaurant's 2026-09-25 fix).
func TestOnChargeSuccess_VerifyUnavailableKeepsIntentPending(t *testing.T) {
	gw := &fakeGateway{verifyErr: errors.New("dial tcp: i/o timeout")}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-verr"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	_, err = svc.OnChargeSuccess(context.Background(), intent.Reference, "gw")
	if !errors.Is(err, ErrVerifyUnavailable) {
		t.Fatalf("err = %v, want ErrVerifyUnavailable", err)
	}
	if s := intents.status(t, intent.Reference); s != "pending" {
		t.Errorf("intent status = %s, want pending (a transient verify failure must not strand the intent)", s)
	}
}

// ── CheckStatus (the self-heal read) ─────────────────────────────────────

// TestCheckStatus_SelfHealsPendingIntent is why the status route exists: Paystack
// cannot webhook a localhost callback, and a production webhook can be missed, so
// the contributor's own poll must be able to produce the confirmation.
func TestCheckStatus_SelfHealsPendingIntent(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-9", AmountKobo: 50_000}}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-selfheal"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	res, err := svc.CheckStatus(context.Background(), intent.Reference)
	if err != nil {
		t.Fatalf("CheckStatus: %v", err)
	}
	if res.Status != "confirmed" {
		t.Errorf("status = %s, want confirmed (CheckStatus must self-heal via OnChargeSuccess)", res.Status)
	}
	if ctr.bookCount() != 1 {
		t.Errorf("booked %d times from one self-heal, want 1", ctr.bookCount())
	}
}

func TestCheckStatus_PendingWhenNotYetPaid(t *testing.T) {
	gw := &fakeGateway{verifyStatus: &provider.PaymentStatus{Status: "pending"}}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-notyet"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	res, err := svc.CheckStatus(context.Background(), intent.Reference)
	if err != nil {
		t.Fatalf("CheckStatus should not error while awaiting payment: %v", err)
	}
	if res.Status != "pending" {
		t.Errorf("status = %s, want pending", res.Status)
	}
	if ctr.bookCount() != 0 {
		t.Errorf("unpaid charge was booked")
	}
}

func TestCheckStatus_VerifyTransientErrorStaysPending(t *testing.T) {
	gw := &fakeGateway{verifyErr: errors.New("dial tcp: i/o timeout")}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-transient"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	res, err := svc.CheckStatus(context.Background(), intent.Reference)
	if err != nil {
		t.Fatalf("CheckStatus must not surface a transient verify error, got: %v", err)
	}
	if res.Status != "pending" {
		t.Errorf("status = %s, want pending (a network hiccup calling Paystack is not a payment failure)", res.Status)
	}
}

// ── the intent record ────────────────────────────────────────────────────

// TestIntentRecord_DecodeRequestRoundTrips pins that the exact request survives
// the JSON freeze/thaw the confirm step relies on.
func TestIntentRecord_DecodeRequestRoundTrips(t *testing.T) {
	req := sampleReq("idem-roundtrip")
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	rec := &intentRecord{RequestJSON: b}
	got, err := rec.decodeRequest()
	if err != nil {
		t.Fatalf("decodeRequest: %v", err)
	}
	if got.AmountKobo != req.AmountKobo || got.IdempotencyKey != req.IdempotencyKey {
		t.Errorf("decoded request = %+v, want a faithful copy of %+v", got, req)
	}
}

// TestReferenceFor_StablePerKeyAndPaystackSafe: the reference is derived from the
// caller's key, so a replay must reproduce it byte-for-byte, and it must satisfy
// Paystack's reference charset (the transport engine documents that a ':' is
// refused with "Invalid character in transaction reference").
func TestReferenceFor_StablePerKeyAndPaystackSafe(t *testing.T) {
	a, b := referenceFor("idem-x"), referenceFor("idem-x")
	if a != b {
		t.Fatalf("referenceFor is not deterministic: %q vs %q", a, b)
	}
	if !strings.HasPrefix(a, ReferencePrefix) {
		t.Errorf("referenceFor(%q) = %q, want the %q prefix", "idem-x", a, ReferencePrefix)
	}
	for _, bad := range []string{":", " ", "/", "#"} {
		if strings.Contains(a, bad) {
			t.Errorf("reference %q contains %q, which Paystack refuses in a transaction reference", a, bad)
		}
	}
}

// ── gateway reference charset (issue #5 review, M5) ──────────────────────

// paystackSafeRef is written HERE, independently of the production guard, because a
// test that imports the regexp it is meant to check proves nothing. Same literal as
// internal/restaurant/paystackcheckout/reference_test.go:14, and the rule it encodes is
// Paystack's own: "Only -, ., = and alphanumeric characters are allowed" in a
// transaction reference (paystack.com/docs/api/errors/transaction). Restaurant learned
// this from a live refusal — its comment records that a ':' separator "shipped" because
// the test fake accepts anything.
var paystackSafeRef = regexp.MustCompile(`^[A-Za-z0-9.=-]+$`)

// TestInitiateCheckout_RejectsAGatewayUnsafeIdempotencyKey: referenceFor is a bare
// concatenation (ReferencePrefix + key), so every character the caller picks lands in
// the Paystack reference verbatim. Without a guard the failure mode is a 502 on EVERY
// attempt from a client whose mint is outside the charset — a dead rail that only
// surfaces in production, because both the intents table (reference text PRIMARY KEY,
// no CHECK) and the test fake accept anything.
func TestInitiateCheckout_RejectsAGatewayUnsafeIdempotencyKey(t *testing.T) {
	bad := []string{
		"idem_1783367920471_k3j2h5g1f0",                        // utils/idempotency.ts generateIdempotencyKey (the pre-fix mobile mint)
		"idem_2026-12-06T19:58:40.471Z_1783367920471",          // an ISO-timestamp variant — ':' too
		"key with space",                                       // breaks the URL path
		"../../etc/passwd",                                     // traversal, and '.'+'/' is not a reference
		"key%41", "key#frag", "key?q=1", "keyé", "key<script>", // encoding-sensitive or non-ASCII
		strings.Repeat("k", 111), // 111 + the 10-char prefix = 121 > the 120 the BFF proxy will forward
	}
	for _, key := range bad {
		gw := &fakeGateway{}
		ctr := &fakeContributor{quoteAmount: 50_000}
		svc, intents := newSvc(gw, ctr)

		_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1",
			crowdfunding.ContributeRequest{AmountKobo: 50_000, IdempotencyKey: key}, "a@b.com", "")
		if !errors.Is(err, ErrInvalidIdempotencyKey) {
			t.Errorf("key %q: err = %v, want ErrInvalidIdempotencyKey", key, err)
			continue
		}
		if len(gw.initCalls) != 0 {
			t.Errorf("key %q: gateway was called %d times — the shape must be refused BEFORE a session is opened", key, len(gw.initCalls))
		}
		if len(intents.byRef) != 0 {
			t.Errorf("key %q: stored %d intent rows, want 0", key, len(intents.byRef))
		}
	}
}

// TestInitiateCheckout_AcceptsEveryKeyTheShippedClientsMint is the other half of the
// guard: a charset rule that refuses the app's own mint is a rail outage, not a fix.
// Every literal below is the output shape of a mint helper that exists in this repo,
// written by hand here so changing a helper cannot quietly move the goalposts.
func TestInitiateCheckout_AcceptsEveryKeyTheShippedClientsMint(t *testing.T) {
	good := map[string]string{
		"crowdfunding-contribute-1783367920471-k3j2h5g1f0": "newContributionIdempotencyKey() (mobile-app, this rail)",
		"food-order-paystack-1760000000000-k3j9x2ab":       "features/food/utils newIdempotencyKey (live rail)",
		"cr-1760000000000-k3j9x2ab":                        "features/crypto/utils newIdempotencyKey (live rail)",
		"fx-1760000000000-k3j9x2ab":                        "features/fx/utils newIdempotencyKey (live rail)",
		"3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d":             "crypto.randomUUID()",
		"cf-web-1760000000000":                             "a hand-built server key",
	}
	for key, source := range good {
		gw := &fakeGateway{}
		ctr := &fakeContributor{quoteAmount: 50_000}
		svc, _ := newSvc(gw, ctr)

		out, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1",
			crowdfunding.ContributeRequest{AmountKobo: 50_000, IdempotencyKey: key}, "a@b.com", "")
		if err != nil {
			t.Errorf("%s mint %q: err = %v, want accepted", source, key, err)
			continue
		}
		if !paystackSafeRef.MatchString(out.Reference) {
			t.Errorf("%s mint %q produced reference %q, which Paystack refuses", source, key, out.Reference)
		}
		// The reference must also survive the BFF's own path guard
		// (frontend-web REFERENCE_RE), or the payer could never poll their status.
		if strings.ContainsAny(out.Reference, "_/:?#% ") || out.Reference != ReferencePrefix+key {
			t.Errorf("reference %q is not the plain prefix+key the proxy and webhook router expect", out.Reference)
		}
	}
}

// ── rail flag: initiate-only gating (issue #5 review, M4) ──────────────────────

// TestInitiateCheckout_RefusesWhenTheRailFlagIsOff pins what
// FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED actually controls. Flipping it off
// must stop NEW checkouts; it must not remove the status route or the webhook
// confirmer (internal/app/crowdfunding_paystack_routes_test.go), because a donor who
// paid minutes earlier still has to be able to read their receipt.
func TestInitiateCheckout_RefusesWhenTheRailFlagIsOff(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 50_000}
	svc, intents := newSvc(gw, ctr)

	svc.SetInitiateEnabled(false)
	out, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1",
		crowdfunding.ContributeRequest{AmountKobo: 50_000, IdempotencyKey: "crowdfunding-contribute-1760000000000-abc123"}, "a@b.com", "")
	if !errors.Is(err, ErrCheckoutDisabled) {
		t.Errorf("flag off: err = %v, want ErrCheckoutDisabled", err)
	}
	if out != nil {
		t.Errorf("flag off: got a checkout intent %+v, want none", out)
	}
	if len(gw.initCalls) != 0 {
		t.Errorf("flag off: the gateway was called %d times — a disabled rail must not open a session at all", len(gw.initCalls))
	}
	if len(intents.byRef) != 0 {
		t.Errorf("flag off: stored %d intent rows, want 0", len(intents.byRef))
	}
}

// TestInitiateCheckout_FlagOnIsTheDefault guards the other direction: a Service built
// anywhere else (tests, a future composition root that forgets the call) must take
// checkouts, so a wiring omission cannot silently switch the money rail off.
func TestInitiateCheckout_FlagOnIsTheDefault(t *testing.T) {
	gw := &fakeGateway{}
	svc, _ := newSvc(gw, &fakeContributor{quoteAmount: 50_000})
	_, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1",
		crowdfunding.ContributeRequest{AmountKobo: 50_000, IdempotencyKey: "crowdfunding-contribute-1760000000000-abc124"}, "a@b.com", "")
	if err != nil {
		t.Fatalf("a freshly built Service must accept checkouts, got %v", err)
	}
	if len(gw.initCalls) != 1 {
		t.Fatalf("gateway calls = %d, want 1", len(gw.initCalls))
	}
}

// TestOnChargeSuccess_ConfirmsAfterTheFlagGoesOff is the half that makes the split
// load-bearing: the donor pays while the rail is on, an operator flips the flag (or a
// deploy restarts with it off), and the capture must still reach the ledger. If the
// flag were checked in the confirmation path, the money would sit captured at
// Paystack with no contribution row — and a refund of an already-settled card charge
// is exactly what this rail cannot yet do (crowdfunding.ErrExternalRefundUnsupported).
func TestOnChargeSuccess_ConfirmsAfterTheFlagGoesOff(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-late", AmountKobo: 50_000, Status: "escrowed"}}
	svc, _ := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-flagflip"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate while enabled: %v", err)
	}
	svc.SetInitiateEnabled(false)
	gw.verifyStatus = successStatus(50_000)

	res, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw-ref")
	if err != nil {
		t.Fatalf("OnChargeSuccess with the rail flag off: %v", err)
	}
	if res.Status != "confirmed" {
		t.Errorf("status = %q, want confirmed — a captured card charge must book whatever the flag says now", res.Status)
	}
	if ctr.bookCount() != 1 {
		t.Errorf("booked %d times, want 1", ctr.bookCount())
	}
}
