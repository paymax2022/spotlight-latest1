package paystackcheckout

// PURE handler tests — gin test contexts, in-memory fakes, no DB and no live
// gateway. They pin the HTTP contract the client and contracts/openapi.yaml are
// written against, and three properties that only the handler can guarantee:
//
//	H1 route shape — the two contracted paths mount INSIDE the real crowdfunding
//	   group, next to the wallet rail's POST /campaigns/:id/contribute. Gin panics
//	   on a wildcard/static tree clash, so registering against the sibling routes
//	   is the only way to prove the mount is legal (a compile-time-correct handler
//	   can still crash the whole router at boot).
//	H2 refusal-before-charge — every pre-flight refusal (no auth, no key, no
//	   billable email, bad amount) must leave gateway.initCalls empty. An intent
//	   that reaches Paystack before validation is a charge nobody authorised.
//	H3 status parity — the domain gate sentinels map to the SAME statuses the
//	   wallet rail's writeContributeErr gives them (409 for paused/not-accepting/
//	   not-reviewed/deadline, 404 for a missing campaign, 409+code for an
//	   idempotency clash). A card rail that answers 422 where the wallet rail
//	   answers 409 makes the client show a different error for the same problem.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/crowdfunding"
	"spotlight/backend/internal/provider"
)

// ── helpers ──────────────────────────────────────────────────────────────

type handlerFixture struct {
	gw   *fakeGateway
	con  *fakeContributor
	int  *fakeIntents
	svc  *Service
	h    *Handler
	root *gin.Engine
}

// newHandlerFixture mounts the rail the way finance_routes.go does: on the
// /api/finance/crowdfunding group, WITH the wallet rail's sibling routes
// registered first, so any gin routing-tree conflict is a test failure rather
// than a boot-time panic in production.
//
// The X-Test-User-* middleware stands in for RequireAuthContext, which is what
// puts user_id / user_email into the gin context in production. Requests then go
// through engine.ServeHTTP, so path params, the Idempotency-Key read and the
// {data:…} envelope are all exercised as the client sees them.
func newHandlerFixture(t *testing.T) *handlerFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	f := &handlerFixture{gw: &fakeGateway{}, con: &fakeContributor{}, int: newFakeIntents()}
	// A campaign that accepts the request's ₦5,000.00 by default. Tests that care
	// about the QUOTE override this (see TestInitiate_SuccessIs201WithFrozenAmount)
	// rather than relying on the zero value, which the rail refuses.
	f.con.quoteAmount = 500_000
	f.svc = NewService(f.gw, f.con, f.int)
	f.root = gin.New()
	f.root.Use(func(c *gin.Context) {
		if v := c.GetHeader("X-Test-User-Id"); v != "" {
			c.Set("user_id", v)
		}
		if v := c.GetHeader("X-Test-User-Email"); v != "" {
			c.Set("user_email", v)
		}
		c.Next()
	})
	group := f.root.Group("/api/finance/crowdfunding")
	// Siblings from internal/app/finance_routes.go (cfGroup).
	group.POST("/campaigns/:id/contribute", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	group.GET("/campaigns/:id", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	group.POST("/campaigns/:id/release", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	// cfcreator.Register puts /contributions and /contributions/:id on THIS same
	// group (creator/handler.go:341-343) and runs before this rail in
	// finance_routes.go. Registered here in that real order because gin's tree has
	// historically refused a static sibling of a wildcard at the same position, and
	// a refusal is a panic at process start — every crowdfunding route down, not
	// just this one.
	group.GET("/contributions", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	group.GET("/contributions/:id", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	group.POST("/contributions/:id/refund-request", func(c *gin.Context) { c.Status(http.StatusNotImplemented) })
	f.h = RegisterCrowdfundingContributionPaystackCheckout(group, f.svc)
	return f
}

// do issues one request and returns the recorded response.
// callerID "" means the auth middleware never set user_id (→ unauthenticated).
func (f *handlerFixture) do(t *testing.T, method, path, body, idemHeader, callerID, callerEmail string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(context.Background(), method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if idemHeader != "" {
		req.Header.Set("Idempotency-Key", idemHeader)
	}
	if callerID != "" {
		req.Header.Set("X-Test-User-Id", callerID)
	}
	if callerEmail != "" {
		req.Header.Set("X-Test-User-Email", callerEmail)
	}
	rec := httptest.NewRecorder()
	f.root.ServeHTTP(rec, req)
	return rec
}

func (f *handlerFixture) postInitiate(t *testing.T, path, body, idemHeader, callerID, callerEmail string) *httptest.ResponseRecorder {
	t.Helper()
	return f.do(t, http.MethodPost, path, body, idemHeader, callerID, callerEmail)
}

func (f *handlerFixture) getStatus(t *testing.T, path, idemHeader, callerID, callerEmail string) *httptest.ResponseRecorder {
	t.Helper()
	return f.do(t, http.MethodGet, path, "", idemHeader, callerID, callerEmail)
}

// assertNoGatewayCalls is the H2 gate: a refusal must be a refusal BEFORE Paystack
// is asked for a session, so "the payer was never charged" is provable rather than
// assumed.
func (f *handlerFixture) assertNoGatewayCalls(t *testing.T) {
	t.Helper()
	f.gw.mu.Lock()
	defer f.gw.mu.Unlock()
	if len(f.gw.initCalls) != 0 {
		t.Fatalf("InitializePayment was called %d time(s) for a request that must be refused first: %+v", len(f.gw.initCalls), f.gw.initCalls)
	}
}

func bodyMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("response is not JSON (%v): %s", err, rec.Body.String())
	}
	return out
}

func dataOf(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	d, ok := bodyMap(t, rec)["data"].(map[string]any)
	if !ok {
		t.Fatalf("expected a {data:{…}} envelope, got %s", rec.Body.String())
	}
	return d
}

func (f *handlerFixture) seed(t *testing.T, rec intentRecord) {
	t.Helper()
	_, inserted, err := f.int.PutIntent(context.Background(), rec)
	if err != nil || !inserted {
		t.Fatalf("seed intent: inserted=%v err=%v", inserted, err)
	}
}

// ── H1 route shape ───────────────────────────────────────────────────────

func TestRegister_NilGroupStillReturnsAHandler(t *testing.T) {
	gin.SetMode(gin.TestMode)
	if RegisterCrowdfundingContributionPaystackCheckout(nil, NewService(&fakeGateway{}, &fakeContributor{}, newFakeIntents())) == nil {
		t.Fatal("a nil group must not panic and must still hand back the handler (the webhook confirmer needs the service, not the routes)")
	}
}

func TestRegister_MountsTheTwoContractedRoutes(t *testing.T) {
	f := newHandlerFixture(t)
	// Unauthenticated POST to the contracted initiate path: 401 proves the route
	// exists (an unmounted path answers 404).
	rec := f.postInitiate(t, "/api/finance/crowdfunding/campaigns/c1/contribute/paystack/initiate", `{"amount_kobo":500000}`, "", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated initiate = %d, want 401 (route mounted?): %s", rec.Code, rec.Body.String())
	}
	rec = f.getStatus(t, "/api/finance/crowdfunding/contributions/paystack/cfcontrib-x/status", "", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d, want 401 (route mounted?): %s", rec.Code, rec.Body.String())
	}
}

// ── H2 initiate refusals must not reach the gateway ──────────────────────

func TestInitiate_RejectsUnauthenticated(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "k-1", "", "a@b.co")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401; %s", rec.Code, rec.Body.String())
	}
	f.assertNoGatewayCalls(t)
}

func TestInitiate_RejectsMissingIdempotencyKey(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "", "u-1", "a@b.co")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "idempotency_key_required" {
		t.Fatalf("error = %v, want idempotency_key_required", got)
	}
	f.assertNoGatewayCalls(t)
}

// The key may ride in the body (the wallet rail's shape) or the header (every
// card rail's shape); the header is the contract's parameter and must win.
func TestInitiate_HeaderKeyWinsOverBodyKey(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000,"idempotency_key":"body-key"}`, "header-key", "u-1", "a@b.co")
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; %s", rec.Code, rec.Body.String())
	}
	ref, _ := dataOf(t, rec)["reference"].(string)
	if ref != ReferencePrefix+"header-key" {
		t.Fatalf("reference = %q, want %q (the contracted header parameter must override the body)", ref, ReferencePrefix+"header-key")
	}
	if len(f.gw.initCalls) != 1 || f.gw.initCalls[0].IdempotencyKey != "header-key" {
		t.Fatalf("gateway saw %+v — the header key must be what reaches Paystack", f.gw.initCalls)
	}
}

func TestInitiate_RejectsSubMinimumAmount(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":50}`, "k-1", "u-1", "a@b.co")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; %s", rec.Code, rec.Body.String())
	}
	// The BINDING floor answers invalid_input; the post-quote floor below answers
	// invalid_amount. Naming them apart is what proves the 400 came from the
	// request body and not from a domain accident.
	if got := bodyMap(t, rec)["error"]; got != "invalid_input" {
		t.Fatalf("error = %v, want invalid_input (the body contract)", got)
	}
	f.assertNoGatewayCalls(t)
}

func TestInitiate_RejectsMissingAmount(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{}`, "k-1", "u-1", "a@b.co")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "invalid_input" {
		t.Fatalf("error = %v, want invalid_input — amount_kobo is required by the body contract", got)
	}
	f.assertNoGatewayCalls(t)
}

// The billing-email rule is shared: an account email Paystack would reject falls
// back to the supplied one, and if neither is billable the refusal is a 422 that
// happens BEFORE any quote or intent exists.
// The rail re-checks the floor AFTER the domain quotes (defense in depth: a
// future campaign rule could legitimately return a smaller number than was
// asked for, and Paystack must never be shown a sub-₦1 quote).
func TestInitiate_RejectsSubMinimumQuote(t *testing.T) {
	f := newHandlerFixture(t)
	f.con.quoteAmount = 50
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "k-1", "u-1", "a@b.co")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "invalid_amount" {
		t.Fatalf("error = %v, want invalid_amount", got)
	}
	f.assertNoGatewayCalls(t)
}

// Precedence: the Idempotency-Key check runs BEFORE the billing-email resolve,
// same as estate's and restaurant's Initiate. Two refusals that both apply must
// surface the actionable one first — and the order is only pinned by a request
// that is bad in both ways at once.
func TestInitiate_MissingKeyOutranksUnbillableEmail(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000,"email":"x@localhost"}`, "", "u-1", "x@localhost")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 idempotency_key_required (not %d email_required); %s",
			rec.Code, http.StatusUnprocessableEntity, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "idempotency_key_required" {
		t.Fatalf("error = %v, want idempotency_key_required", got)
	}
}

func TestInitiate_RejectsUnbillableEmailBeforeAnyWork(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "k-1", "u-1", "user@localhost")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "email_required" {
		t.Fatalf("error = %v, want email_required", got)
	}
	f.assertNoGatewayCalls(t)
	if len(f.int.byRef) != 0 {
		t.Fatalf("an unbillable-email request must not leave an intent row behind, got %d", len(f.int.byRef))
	}
}

func TestInitiate_PrefersTheAccountEmailWhenBillable(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.do(t, http.MethodPost, initiatePath, `{"amount_kobo":500000,"email":"someone@else.test"}`, "k-1", "u-1", "real@payer.ng")
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; %s", rec.Code, rec.Body.String())
	}
	if len(f.gw.initCalls) != 1 || f.gw.initCalls[0].Email != "real@payer.ng" {
		t.Fatalf("gateway email = %+v, want the account address", f.gw.initCalls)
	}
}

func TestInitiate_SuccessIs201WithFrozenAmount(t *testing.T) {
	f := newHandlerFixture(t)
	f.con.quoteAmount = 750_000 // the domain's validated number, not the raw 500000 in the body
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "k-1", "u-1", "a@b.co")
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; %s", rec.Code, rec.Body.String())
	}
	data := dataOf(t, rec)
	if data["reference"] != ReferencePrefix+"k-1" {
		t.Fatalf("reference = %v, want %sk-1", data["reference"], ReferencePrefix)
	}
	if data["amountKobo"] != float64(750_000) {
		t.Fatalf("amountKobo = %v, want the validated 750000 (never the raw client figure)", data["amountKobo"])
	}
	if au, _ := data["authorizationUrl"].(string); !strings.HasPrefix(au, "https://") {
		t.Fatalf("authorizationUrl = %v, want the gateway URL", data["authorizationUrl"])
	}
	if data["campaignId"] != "c1" {
		t.Fatalf("campaignId = %v, want c1 from the path", data["campaignId"])
	}
}

func TestInitiate_GatewayFailureIsRetryable502NotASilentSuccess(t *testing.T) {
	f := newHandlerFixture(t)
	f.gw.initErr = fmt.Errorf("paystack: dial tcp: connection refused")
	rec := f.postInitiate(t, initiatePath, `{"amount_kobo":500000}`, "k-1", "u-1", "a@b.co")
	if rec.Code == http.StatusCreated {
		t.Fatalf("a failed initialize must not answer 201: %s", rec.Body.String())
	}
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502 — the contracted retryable upstream failure; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "gateway_unavailable" {
		t.Fatalf("error = %v, want gateway_unavailable", got)
	}
	// 502 must not leak the provider's own text to the payer.
	if strings.Contains(rec.Body.String(), "connection refused") {
		t.Fatalf("upstream error text leaked: %s", rec.Body.String())
	}
}

// ── H3 status mapping (gate parity with writeContributeErr) ──────────────

func TestFail_MapsSentinelsOntoTheContractedStatuses(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cases := []struct {
		err      error
		status   int
		errCode  string
		wantCode string // substring of the body, "" = none required
	}{
		{ErrUnauthenticated, http.StatusUnauthorized, "unauthenticated", ""},
		{ErrMissingCampaign, http.StatusBadRequest, "missing_campaign", ""},
		{ErrIdempotencyRequired, http.StatusBadRequest, "idempotency_key_required", ""},
		{ErrInvalidAmount, http.StatusBadRequest, "invalid_amount", ""},
		{crowdfunding.ErrContributionBelowMinimum, http.StatusBadRequest, "invalid_amount", ""},
		{ErrUnknownReference, http.StatusNotFound, "unknown_reference", ""},
		{crowdfunding.ErrCampaignNotFound, http.StatusNotFound, "", ""},
		{ErrChargeNotSuccessful, http.StatusConflict, "charge_not_successful", ""},
		{ErrAmountMismatch, http.StatusConflict, "amount_mismatch", ""},
		{crowdfunding.ErrVerifiedAmountMismatch, http.StatusConflict, "amount_mismatch", ""},
		{ErrIdempotencyKeyConflict, http.StatusConflict, "idempotency_key_conflict", `"code":"idempotency_key_conflict"`},
		{crowdfunding.ErrCampaignPaused, http.StatusConflict, "", ""},
		{crowdfunding.ErrCampaignNotAccepting, http.StatusConflict, "", ""},
		{crowdfunding.ErrCampaignNotReviewed, http.StatusConflict, "", ""},
		{crowdfunding.ErrCampaignDeadline, http.StatusConflict, "", ""},
		{ErrVerifyUnavailable, http.StatusServiceUnavailable, "verify_unavailable", ""},
		{ErrGatewayUnavailable, http.StatusBadGateway, "gateway_unavailable", ""},
		{ErrInvalidIdempotencyKey, http.StatusBadRequest, "invalid_idempotency_key", ""},
		{ErrCheckoutDisabled, http.StatusNotFound, "checkout_disabled", ""},
		{fmt.Errorf("wrapped: %w", ErrAmountMismatch), http.StatusConflict, "amount_mismatch", ""},
	}
	for _, tc := range cases {
		h := NewHandler(NewService(&fakeGateway{}, &fakeContributor{}, newFakeIntents()))
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/x", nil)
		h.fail(c, tc.err)
		if rec.Code != tc.status {
			t.Errorf("%v → %d, want %d", tc.err, rec.Code, tc.status)
			continue
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Errorf("%v → non-JSON body %s", tc.err, rec.Body.String())
			continue
		}
		if tc.errCode != "" && body["error"] != tc.errCode {
			t.Errorf("%v → error %v, want %q", tc.err, body["error"], tc.errCode)
		}
		if tc.wantCode != "" && !strings.Contains(rec.Body.String(), tc.wantCode) {
			t.Errorf("%v → body must carry %s, got %s", tc.err, tc.wantCode, rec.Body.String())
		}
		// A user-facing refusal must always carry a readable message.
		if msg, _ := body[keyMessage].(string); msg == "" {
			t.Errorf("%v → %d response has no %q field: %s", tc.err, rec.Code, keyMessage, rec.Body.String())
		}
	}
}

// Anything unmapped fails CLOSED as a 500 — never as a 2xx the client reads as
// "your donation went through".
func TestFail_UnknownErrorIs500(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewHandler(NewService(&fakeGateway{}, &fakeContributor{}, newFakeIntents()))
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/x", nil)
	h.fail(c, fmt.Errorf("ledger: unexpected"))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "ledger: unexpected") {
		t.Fatalf("internal error text must not leak to the client: %s", rec.Body.String())
	}
}

// ── status poll: ownership + self-heal ───────────────────────────────────

func TestStatus_UnknownReferenceIs404(t *testing.T) {
	f := newHandlerFixture(t)
	rec := f.getStatus(t, statusPathFor("cfcontrib-nope"), "k", "u-1", "a@b.co")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404; %s", rec.Code, rec.Body.String())
	}
	if got := bodyMap(t, rec)["error"]; got != "unknown_reference" {
		t.Fatalf("error = %v, want unknown_reference", got)
	}
}

// A reference is a bare gateway transaction id, not a secret: without the owner
// check any signed-in user could poll (and self-heal → book) a stranger's charge.
func TestStatus_OtherUsersReferenceIs404AndUntouched(t *testing.T) {
	f := newHandlerFixture(t)
	f.seed(t, intentRecord{
		Reference: ReferencePrefix + "k-theft", CampaignID: "c1", ContributorID: "victim",
		RequestJSON: json.RawMessage(`{"amount_kobo":500000,"idempotency_key":"k-theft"}`),
		AmountKobo:  500000, Status: statusPending, IdempotencyKey: "k-theft",
	})
	rec := f.getStatus(t, statusPathFor(ReferencePrefix+"k-theft"), "", "attacker", "a@b.co")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 for a foreign reference; %s", rec.Code, rec.Body.String())
	}
	if len(f.gw.verifyCalls) != 0 {
		t.Fatalf("a foreign reference must not even be re-verified: %+v", f.gw.verifyCalls)
	}
	if got := f.int.byRef[ReferencePrefix+"k-theft"].Status; got != statusPending {
		t.Fatalf("foreign poll moved the intent to %q — only the owner (or the webhook) may self-heal", got)
	}
}

func TestStatus_OwnerPollSelfHealsAndReportsContribution(t *testing.T) {
	f := newHandlerFixture(t)
	f.seed(t, intentRecord{
		Reference: ReferencePrefix + "k-heal", CampaignID: "c1", ContributorID: "u-1",
		RequestJSON: json.RawMessage(`{"amount_kobo":500000,"idempotency_key":"k-heal"}`),
		AmountKobo:  500000, Status: statusPending, IdempotencyKey: "k-heal",
	})
	f.gw.verifyStatus = &provider.PaymentStatus{Status: "success", AmountKobo: 500000}
	rec := f.getStatus(t, statusPathFor(ReferencePrefix+"k-heal"), "", "u-1", "a@b.co")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; %s", rec.Code, rec.Body.String())
	}
	data := dataOf(t, rec)
	if data["status"] != statusConfirmed {
		t.Fatalf("status = %v, want confirmed after a successful verify; %s", data["status"], rec.Body.String())
	}
	if data["contributionId"] != "contrib-1" {
		t.Fatalf("contributionId = %v, want the booked contribution", data["contributionId"])
	}
	if f.con.bookCount() != 1 {
		t.Fatalf("book calls = %d, want exactly 1", f.con.bookCount())
	}
}

// A still-unpaid checkout must read as pending, not as an error: the client polls
// this while the payer is on the Paystack page.
func TestStatus_UnchargedIntentReadsPending(t *testing.T) {
	f := newHandlerFixture(t)
	f.seed(t, intentRecord{
		Reference: ReferencePrefix + "k-wait", CampaignID: "c1", ContributorID: "u-1",
		RequestJSON: json.RawMessage(`{"amount_kobo":500000,"idempotency_key":"k-wait"}`),
		AmountKobo:  500000, Status: statusPending, IdempotencyKey: "k-wait",
	})
	f.gw.verifyStatus = &provider.PaymentStatus{Status: "abandoned", AmountKobo: 500000}
	rec := f.getStatus(t, statusPathFor(ReferencePrefix+"k-wait"), "", "u-1", "a@b.co")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (a not-yet-paid poll is normal); %s", rec.Code, rec.Body.String())
	}
	if dataOf(t, rec)["status"] != statusPending {
		t.Fatalf("status = %v, want pending", dataOf(t, rec)["status"])
	}
	if f.con.bookCount() != 0 {
		t.Fatal("an abandoned charge must book nothing")
	}
}

const initiatePath = "/api/finance/crowdfunding/campaigns/c1/contribute/paystack/initiate"

func statusPathFor(ref string) string {
	return "/api/finance/crowdfunding/contributions/paystack/" + ref + "/status"
}
