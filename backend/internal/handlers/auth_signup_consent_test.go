package handlers

// Sign-up consent recording.
//
// WHY THIS EXISTS AT ALL. The mobile sign-up screen asks two questions — "I agree
// to the Terms and Conditions" and "send me offers". A checkbox that only lives in
// the client is a claim, not a consent: nothing can later answer "did this account
// accept the terms, and from what address, when?" and a marketing mailer has no
// lawful basis to read. The durable ledger for that is public.user_consents
// (FOOD-UAT-H-001), which is append-only, newest-row-wins, and fail-closed (no row
// means NOT consented).
//
// WHY HERE RATHER THAN IN A SEPARATE AUTHENTICATED CALL. Registration is the only
// moment every account is guaranteed to pass through, and on the OTP path there is
// NO session after /api/auth/register — authStore derives "needs a code" from an
// empty access token — so a client-side POST to the existing authenticated consent
// route would 401 for every new user. The server already holds the new user id
// here, so the write belongs beside referral attribution, on the same seam and with
// the same best-effort contract.
//
// WHAT IS DELIBERATELY NOT ENFORCED SERVER-SIDE. The two fields are optional on the
// wire. /api/auth/register is shared: frontend-web/src/features/auth/loginFlow.ts
// posts to it without them, and apps/mobile-starter predates them. A
// binding:"required" would 400 every one of those callers — a breaking change to a
// published endpoint, decided here by an app redesign. Acceptance is therefore
// gated in the mobile form, and this seam records what a client reports. Making it
// a hard server-side rule is a separate change that must first give every caller a
// way to answer.
//
// NAMING, because two 'terms' already exist. user_consents.kind='terms' here is the
// PLATFORM terms and conditions accepted at sign-up. The referral module's 'terms'
// is a different document (earnings_terms) filed in the versioned referral_consents
// table behind an authenticated route. Do not conflate them.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/services"
)

type recordedConsent struct {
	userID string
	in     SignupConsents
}

type recordingConsenter struct {
	mu    sync.Mutex
	calls []recordedConsent
	err   error
}

func (c *recordingConsenter) fn() SignupConsenter {
	return func(_ context.Context, userID string, in SignupConsents) error {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.calls = append(c.calls, recordedConsent{userID, in})
		return c.err
	}
}

func (c *recordingConsenter) recorded() []recordedConsent {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]recordedConsent(nil), c.calls...)
}

func newConsentRegisterRouter(t *testing.T, result *services.RegisterResult, consenter SignupConsenter) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	h := NewAuthHandler(&stubAuthService{result: result}, nil, noopAudit{})
	if consenter != nil {
		h.WithSignupConsent(consenter)
	}
	r := gin.New()
	r.POST("/api/auth/register", h.Register)
	return r
}

// Same body the existing register tests use, plus the consent choices. A distinct
// helper rather than an edit to registerBody(): that one is shared by thirteen
// tests whose subject is OTP and budget gating, and growing it would make those
// tests silently carry consent fields.
func registerBodyWithConsents(terms, marketing bool) map[string]any {
	return map[string]any{
		"email":          "new.user@example.com",
		"password":       "correct-horse-battery",
		"firstName":      "Ada",
		"lastName":       "Lovelace",
		"acceptsTerms":   terms,
		"marketingOptIn": marketing,
	}
}

// postWithProvenance sets the two request facts the consent ledger is supposed to
// capture. post() in otp_handler_test.go cannot: it takes no headers, and an
// httptest request's default User-Agent is "Go-http-client/1.1" while RemoteAddr is
// 192.0.2.1, so reusing it would assert on fixtures rather than on the handler.
func postWithProvenance(t *testing.T, r *gin.Engine, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/register", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "SpotlightApp/2.4.0 (Android 14; Pixel 8)")
	req.RemoteAddr = "197.210.56.33:52114"
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// THE point of the seam: an accepted T&C must reach the ledger, keyed to the id of
// the account that was just created.
func TestRegisterRecordsTheTermsGrantForTheNewAccount(t *testing.T) {
	calls := &recordingConsenter{}
	r := newConsentRegisterRouter(t,
		&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, calls.fn())

	if w := postWithProvenance(t, r, registerBodyWithConsents(true, false)); w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %s", w.Code, w.Body.String())
	}

	got := calls.recorded()
	if len(got) != 1 {
		t.Fatalf("consenter called %d times, want exactly 1", len(got))
	}
	if got[0].userID != "u1" {
		t.Errorf("consent filed for user %q, want the newly registered id", got[0].userID)
	}
	if !got[0].in.Terms {
		t.Errorf("Terms = %v, want true", got[0].in.Terms)
	}
	if got[0].in.Marketing {
		t.Errorf("Marketing = %v, want false — an unchecked opt-in must not be recorded as granted", got[0].in.Marketing)
	}
}

// Marketing consent is what a mailer needs to be lawful, so its absence has to be
// as faithful as its presence.
func TestRegisterRecordsTheMarketingGrantOnlyWhenOptedIn(t *testing.T) {
	for _, want := range []bool{true, false} {
		calls := &recordingConsenter{}
		r := newConsentRegisterRouter(t,
			&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, calls.fn())

		// terms=true keeps exactly one call in play, so Marketing is the only
		// variable: with terms false and marketing false there would be no call at
		// all to inspect.
		body := registerBodyWithConsents(true, want)
		if w := postWithProvenance(t, r, body); w.Code != http.StatusCreated {
			t.Fatalf("opt-in %v: status = %d, want 201", want, w.Code)
		}
		got := calls.recorded()
		if len(got) != 1 {
			t.Fatalf("opt-in %v: consenter called %d times, want 1", want, len(got))
		}
		if got[0].in.Marketing != want {
			t.Errorf("opt-in %v: recorded Marketing = %v", want, got[0].in.Marketing)
		}
	}
}

// Nothing chosen means nothing to record. user_consents is fail-closed — no row
// already means "not consented" — so writing granted=false rows would invent a
// second way to say the same thing, and a withdrawal row would be indistinguishable
// from a never-asked.
func TestRegisterWritesNoConsentRowWhenNothingWasGranted(t *testing.T) {
	calls := &recordingConsenter{}
	r := newConsentRegisterRouter(t,
		&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, calls.fn())

	if w := postWithProvenance(t, r, registerBodyWithConsents(false, false)); w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 — an unrecorded consent is not a registration failure", w.Code)
	}
	if n := len(calls.recorded()); n != 0 {
		t.Errorf("consenter called %d times for a signup that granted nothing", n)
	}
}

// THE oracle guard. A duplicate address returns a decoy result whose UserID is
// uuid.NewString() (auth_service.go: isSignupTakenError → AlreadyExisted) purely so
// the response cannot be told apart from a fresh signup. Filing consent against that
// id would write rows for a person who does not exist — or, since the id is random
// and user_consents has no foreign key, occasionally for someone who does. Consent
// follows the same rule as referral attribution, which is why it sits in the same
// branch.
func TestRegisterRecordsNoConsentForADecoySignup(t *testing.T) {
	calls := &recordingConsenter{}
	r := newConsentRegisterRouter(t, &services.RegisterResult{
		UserID: "00000000-decoy-4000-8000-000000000000", Email: "taken@example.com", AlreadyExisted: true,
	}, calls.fn())

	if w := postWithProvenance(t, r, registerBodyWithConsents(true, true)); w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 — the decoy must still answer like a fresh signup", w.Code)
	}
	if n := len(calls.recorded()); n != 0 {
		t.Errorf("consent recorded %d time(s) against a fabricated user id", n)
	}
}

// The account exists before the consent write happens. Refusing the response here
// would send someone back to a form that says "registration failed" for an account
// that is genuinely theirs — the exact failure the OTP send and the phone patch
// already refuse to cause.
func TestRegisterStillSucceedsWhenTheConsentWriteFails(t *testing.T) {
	calls := &recordingConsenter{err: errors.New("db is down")}
	r := newConsentRegisterRouter(t,
		&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, calls.fn())

	w := postWithProvenance(t, r, registerBodyWithConsents(true, true))
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %s", w.Code, w.Body.String())
	}
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if body["success"] != true {
		t.Errorf("success = %v, want true", body["success"])
	}
	if len(calls.recorded()) != 1 {
		t.Errorf("consenter called %d times, want 1 — the write was attempted", len(calls.recorded()))
	}
}

// A deployment without a pool, or before this seam is wired, must behave exactly as
// it shipped: nil is the documented "no writer" signal, not a nil-pointer crash on
// the busiest new-account path.
func TestRegisterUnchangedWithNoConsenterWired(t *testing.T) {
	r := newConsentRegisterRouter(t,
		&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, nil)

	if w := postWithProvenance(t, r, registerBodyWithConsents(true, true)); w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %s", w.Code, w.Body.String())
	}
}

// Provenance is the reason the ledger is evidence rather than a boolean. The IP must
// travel to the writer raw and be hashed THERE (user_consents stores ip_hash, never
// an address, and the log lines in this handler deliberately avoid listing
// addresses) — so the handler's job is to hand over what the request said.
func TestRegisterHandsTheConsentWriterRequestProvenance(t *testing.T) {
	calls := &recordingConsenter{}
	r := newConsentRegisterRouter(t,
		&services.RegisterResult{UserID: "u1", Email: "new.user@example.com"}, calls.fn())

	if w := postWithProvenance(t, r, registerBodyWithConsents(true, true)); w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", w.Code)
	}
	got := calls.recorded()
	if len(got) != 1 {
		t.Fatalf("consenter called %d times, want 1", len(got))
	}
	if got[0].in.UserAgent != "SpotlightApp/2.4.0 (Android 14; Pixel 8)" {
		t.Errorf("UserAgent = %q, want the request's own User-Agent", got[0].in.UserAgent)
	}
	if got[0].in.IP != "197.210.56.33" {
		t.Errorf("IP = %q, want the client address without its port", got[0].in.IP)
	}
}
