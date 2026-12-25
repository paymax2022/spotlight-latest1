package transport

// Offline tests for the pooling HTTP surface (WP-C2).
//
// The live-DB suites own the money; what these own is the three things only the handler
// layer can be wrong about, and each of them was wrong in a way no service test could see:
//
//   - the ERROR SHAPE: a pooling refusal must reach the client as the contract's
//     {error, code, currentVersion} with the service's REASON string intact. A mapper that
//     flattened *pooling.Error into a 500 would have turned every POOL_FULL into "internal
//     server error" and left a rider retrying a pool that is full forever.
//   - the ENVELOPE KEYS: contracts says {pooling}, {pool, quote}, {pools}, {requests},
//     {verified, participant}, {pool, eligibility, driverVisible}, journalEntries. A key
//     spelled differently is a screen that renders nothing while the endpoint answers 200.
//   - the FAIL-CLOSED half of the flag: an environment where the routes are mounted but the
//     dial is off must answer 403 with a reason, not serve pooled money and not 500.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/transport/pooling"
)

// newPoolHTTPTestService returns a Service whose pool is real but dials nothing (port 1).
// pgxpool.New is lazy, so no route that refuses before querying touches it — which is the
// point: a flag-off or validation-off answer must not need a database.
func newPoolHTTPTestService(t *testing.T) *Service {
	t.Helper()
	db, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(db.Close)
	return &Service{db: db}
}

// withPoolingFlags sets the package dials for one test and restores them after, because
// poolingFlags is process-wide state shared with the live-DB suites in the same binary.
func withPoolingFlags(t *testing.T, enabled, shadow, discovery bool) {
	t.Helper()
	prev := poolFlags()
	SetPoolingFlags(enabled, shadow, discovery)
	t.Cleanup(func() { SetPoolingFlags(prev.enabled, prev.shadow, prev.discovery) })
}

// jsonBody decodes a response body, failing the test on anything that is not JSON — a 500
// rendered by a framework default is not the contract's error shape.
func jsonBody(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("body is not a JSON object (%s): %q", err, rec.Body.String())
	}
	return m
}

func TestRespondPoolErrCarriesCodeStatusAndReason(t *testing.T) {
	// Every declared code, at the status the contract pairs with it, with the refusal's
	// reason as the human-readable `error`. This is the table a client switches on.
	cases := []struct {
		code   pooling.ErrorCode
		status int
	}{
		{pooling.CodeNotFound, http.StatusNotFound},
		{pooling.CodeNotAuthorized, http.StatusForbidden},
		{pooling.CodeFull, http.StatusConflict},
		{pooling.CodeStaleVersion, http.StatusConflict},
		{pooling.CodeStateConflict, http.StatusConflict},
		{pooling.CodeExpired, http.StatusConflict},
		{pooling.CodeInviteInvalid, http.StatusGone},
		{pooling.CodeCommissionUnfunded, http.StatusPaymentRequired},
		{pooling.CodeRouteInfeasible, http.StatusUnprocessableEntity},
		{pooling.CodePaymentMethodUnsupported, http.StatusUnprocessableEntity},
		{pooling.CodeConsentRequired, http.StatusUnprocessableEntity},
		{pooling.CodeEligibilityUnknown, http.StatusUnprocessableEntity},
	}
	for _, tc := range cases {
		reason := "because " + string(tc.code)
		err := pooling.NewError(tc.code, "%s", reason)
		gin.SetMode(gin.TestMode)
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		respondPoolErr(c, err)

		if rec.Code != tc.status {
			t.Fatalf("%s → %d, want %d (the status the contract pairs with this code)", tc.code, rec.Code, tc.status)
		}
		body := jsonBody(t, rec)
		if body["code"] != string(tc.code) {
			t.Fatalf("%s body code = %v, want the contract enum string", tc.code, body["code"])
		}
		if body["error"] != reason {
			t.Fatalf("%s body error = %v, want the refusal's reason verbatim — a driver must see WHY", tc.code, body["error"])
		}
		if _, ok := body["currentVersion"]; ok {
			t.Fatalf("%s body carries currentVersion although no version was captured", tc.code)
		}
	}
}

func TestRespondPoolErrCarriesCurrentVersionForCASRefusals(t *testing.T) {
	// POOL_STALE_VERSION is only actionable if the client learns the version to refetch,
	// which is why pooling.Error.WithCurrentVersion exists and why it must survive the hop.
	err := pooling.NewError(pooling.CodeStaleVersion, "the pool moved while you were deciding").WithCurrentVersion(7)
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	respondPoolErr(c, err)

	body := jsonBody(t, rec)
	// encoding/json reads int64 back as float64; 7 must be exact, not a string.
	v, ok := body["currentVersion"].(float64)
	if !ok || v != 7 {
		t.Fatalf("currentVersion = %#v, want the number 7", body["currentVersion"])
	}
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409", rec.Code)
	}
}

func TestRespondPoolErrKeepsTransportCodedErrors(t *testing.T) {
	// The rails WP-B and the PIN state machine already speak the transport error shape, and
	// the driver app reads them today. Rewriting their status or code here would break a
	// screen this task was told not to change: a commission shortfall is 402 POOL_COMMISSION_
	// UNFUNDED with its own message, and the solo tier gate stays 403 DRIVER_NOT_APPROVED.
	for _, tc := range []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"commission unfunded", commissionUnfunded("top up to accept"), http.StatusPaymentRequired, codePoolCommissionUnfunded},
		{"tier gate", codedErr(http.StatusForbidden, CodeNotApproved, "not an approved driver"), http.StatusForbidden, CodeNotApproved},
		{"pin locked", codedErr(http.StatusTooManyRequests, CodePinLocked, "too many attempts"), http.StatusTooManyRequests, CodePinLocked},
	} {
		gin.SetMode(gin.TestMode)
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		respondPoolErr(c, tc.err)
		if rec.Code != tc.status {
			t.Fatalf("%s: status = %d, want %d", tc.name, rec.Code, tc.status)
		}
		if got := jsonBody(t, rec)["code"]; got != tc.code {
			t.Fatalf("%s: code = %v, want %q", tc.name, got, tc.code)
		}
	}
}

func TestRespondPoolErrUnknownErrorDoesNotLeak(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	respondPoolErr(c, errors.New("transport: pooling: select trip_pools: pq: permission denied for table trip_pools"))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	body := rec.Body.String()
	for _, secret := range []string{"trip_pools", "permission denied", "pq:"} {
		if strings.Contains(body, secret) {
			t.Fatalf("500 body leaks internals (%q): %s", secret, body)
		}
	}
}

// TestPoolRoutesRefuseWhilePoolingIsOff is the seam's defensive half: the router only mounts
// these paths under FEATURE_RIDE_POOLING_ENABLED, so arriving here with the dial off means
// the mount and the flag disagree. Every one must answer the contract's 403 with a reason —
// not 200 (money served behind a flag nobody audited), not 500, and not a DB error.
func TestPoolRoutesRefuseWhilePoolingIsOff(t *testing.T) {
	withPoolingFlags(t, false, false, false)
	svc := newPoolHTTPTestService(t)
	h := NewHandler(svc)

	gin.SetMode(gin.TestMode)
	r := gin.New()
	mob := r.Group("/api/finance/mobility")
	mob.GET("/rides/:id/pooling", h.RidePooling)
	mob.POST("/rides/:id/pooling/consent", h.RidePoolingConsent)
	mob.POST("/rides/:id/pooling/share", h.RidePoolingShare)
	mob.GET("/pools/nearby", h.NearbyPools)
	mob.GET("/pools/:id/preview", h.PoolPreviewHandler)
	mob.POST("/pools/:id/join", h.PoolJoin)
	mob.POST("/pools/:id/invites", h.PoolCreateInvite)
	mob.DELETE("/pools/:id/invites/:inviteId", h.PoolRevokeInvite)
	mob.GET("/pool-invites/:token", h.PoolResolveInvite)
	// The web landing page mounts the same handler on the unauthenticated group (ride_pooling_routes.go:114).
	mobPublic := r.Group("/api/finance/mobility/public")
	mobPublic.GET("/pool-invites/:token", h.PoolResolveInvite)
	mob.GET("/pools/mine", h.MyPoolSeats)
	mob.GET("/pools/:id/requests", h.PoolRequests)
	mob.POST("/pools/:id/requests/:participantId/decide", h.PoolDecide)
	mob.POST("/pools/:id/withdraw", h.PoolWithdraw)
	mob.POST("/pools/:id/close", h.PoolClose)
	drv := r.Group("/api/finance/driver")
	drv.POST("/trips/:id/pooling/participants/:participantId/verify-pin", h.DriverVerifyParticipantPin)
	drv.POST("/trips/:id/accept-sharing", h.DriverAcceptSharing)
	drv.POST("/trips/:id/decline-sharing", h.DriverDeclineSharing)
	drv.GET("/pools/:id", h.DriverPoolDetail)

	const body = `{"consented":true,"decision":"approved","reason":"x y z","seats_offered":3,"pin":"1234",` +
		`"note":"hi","close_reason":"OWNER_CLOSED","expected_version":1,` +
		`"pickup":{"lat":6.5,"lng":3.3},"dest":{"lat":6.4,"lng":3.4}}`
	cases := []struct{ method, path string }{
		{http.MethodPost, "/api/finance/mobility/rides/t-1/pooling/consent"},
		{http.MethodPost, "/api/finance/mobility/rides/t-1/pooling/share"},
		{http.MethodGet, "/api/finance/mobility/pools/nearby?lat=6.52&lng=3.37"},
		{http.MethodGet, "/api/finance/mobility/pools/p-1/preview?pickupLat=6.5&pickupLng=3.3&dropoffLat=6.4&dropoffLng=3.4"},
		{http.MethodPost, "/api/finance/mobility/pools/p-1/join"},
		{http.MethodPost, "/api/finance/mobility/pools/p-1/invites"},
		{http.MethodDelete, "/api/finance/mobility/pools/p-1/invites/i-1"},
		{http.MethodGet, "/api/finance/mobility/pool-invites/tok"},
		{http.MethodGet, "/api/finance/mobility/public/pool-invites/tok"},
		{http.MethodGet, "/api/finance/mobility/pools/mine"},
		{http.MethodGet, "/api/finance/mobility/pools/p-1/requests"},
		{http.MethodPost, "/api/finance/mobility/pools/p-1/requests/m-1/decide"},
		{http.MethodPost, "/api/finance/mobility/pools/p-1/withdraw"},
		{http.MethodPost, "/api/finance/mobility/pools/p-1/close"},
		{http.MethodPost, "/api/finance/driver/trips/t-1/pooling/participants/m-1/verify-pin"},
		{http.MethodPost, "/api/finance/driver/trips/t-1/accept-sharing"},
		{http.MethodPost, "/api/finance/driver/trips/t-1/decline-sharing"},
		{http.MethodGet, "/api/finance/driver/pools/p-1"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s → %d %s, want 403 from the service-side flag guard", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		b := jsonBody(t, rec)
		if b["code"] != string(pooling.CodeNotAuthorized) {
			t.Fatalf("%s %s → code %v, want POOL_NOT_AUTHORIZED", tc.method, tc.path, b["code"])
		}
		if s, _ := b["error"].(string); !strings.Contains(s, "not enabled") {
			t.Fatalf("%s %s → error %q, want the reason that says why it was refused", tc.method, tc.path, b["error"])
		}
	}
}

// TestRidePoolingViewStaysMountedWhenOff pins the one rider read that is deliberately NOT
// flag-gated: a pool that exists must stay readable to its participants after a rollback, and
// the answer to a read against an unreachable database must be a 5xx that leaks nothing.
func TestRidePoolingViewStaysMountedWhenOff(t *testing.T) {
	withPoolingFlags(t, false, false, false)
	h := NewHandler(newPoolHTTPTestService(t))
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/finance/mobility/rides/:id/pooling", h.RidePooling)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/finance/mobility/rides/t-1/pooling", nil))
	if rec.Code == http.StatusOK {
		t.Fatal("200 from an unreachable database: a read must not answer success it did not earn")
	}
	if rec.Code < http.StatusInternalServerError {
		t.Fatalf("status = %d, want a fail-closed 5xx (the route is mounted; only the DB is absent)", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "connection refused") || strings.Contains(rec.Body.String(), "127.0.0.1") {
		t.Fatalf("error body leaks the dial target: %s", rec.Body.String())
	}
}

func TestPoolHandlerRejectsMalformedRequests(t *testing.T) {
	withPoolingFlags(t, true, false, true)
	h := NewHandler(newPoolHTTPTestService(t))
	gin.SetMode(gin.TestMode)
	r := gin.New()
	mob := r.Group("/api/finance/mobility")
	mob.GET("/pools/nearby", h.NearbyPools)
	mob.GET("/pools/:id/preview", h.PoolPreviewHandler)
	mob.POST("/pools/:id/requests/:participantId/decide", h.PoolDecide)

	// A missing or junk coordinate is a client bug, answered 400 — never read as 0,0,
	// which in the Gulf of Guinea would return "nothing nearby" with total confidence.
	for _, tc := range []struct{ path, want string }{
		{"/api/finance/mobility/pools/nearby", "lat"},
		{"/api/finance/mobility/pools/nearby?lat=abc&lng=3.3", "lat"},
		{"/api/finance/mobility/pools/p-1/preview?pickupLat=6.5&pickupLng=3.3&dropoffLat=6.4", "dropoffLng"},
	} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, tc.path, nil))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("GET %s → %d, want 400", tc.path, rec.Code)
		}
		if s, _ := jsonBody(t, rec)["error"].(string); !strings.Contains(s, tc.want) {
			t.Fatalf("GET %s → error %q, want it to name the missing parameter %q", tc.path, s, tc.want)
		}
	}

	// decision is an enum on the wire, and the service's refusal for a bad one is a
	// 422 POOL_* — so the handler keeps the cheap check to the values it can prove wrong.
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/finance/mobility/pools/p-1/requests/m-1/decide",
		strings.NewReader(`{"decision":"maybe","expected_version":1}`))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("decide with decision=maybe → %d %s, want 400", rec.Code, rec.Body.String())
	}
}

// ─── admin handlers, offline ─────────────────────────────────────────────────

func TestAdminPoolVoidRequiresAReason(t *testing.T) {
	// A void an operator cannot later explain is the failure this endpoint exists to
	// prevent, so the reason is validated before any money is touched — and the answer is
	// the transport error shape with a code, not a bare string.
	ah := NewAdminHandler(&AdminService{svc: newPoolHTTPTestService(t)})
	gin.SetMode(gin.TestMode)
	r := gin.New()
	admin := r.Group("/api/finance/admin/transport/pools")
	admin.POST("/:id/void", ah.PoolVoid)

	for _, tc := range []struct{ name, body string }{
		{"absent body", ""},
		{"empty reason", `{"reason":""}`},
		{"too short", `{"reason":"ab"}`},
		{"too long", `{"reason":"` + strings.Repeat("x", 501) + `"}`},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/finance/admin/transport/pools/p-1/void", strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s → %d %s, want 400 before anything is released", tc.name, rec.Code, rec.Body.String())
		}
		if got := jsonBody(t, rec)["code"]; got != CodeInvalidState {
			t.Fatalf("%s → code %v, want %s", tc.name, got, CodeInvalidState)
		}
	}
}

func TestAdminPoolListRejectsUnparseableExceptionOnly(t *testing.T) {
	ah := NewAdminHandler(&AdminService{svc: newPoolHTTPTestService(t)})
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/finance/admin/transport/pools", ah.PoolList)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/finance/admin/transport/pools?exceptionOnly=maybe", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("exceptionOnly=maybe → %d, want 400 rather than a silent false", rec.Code)
	}
	// A blank value means "not asked", which is a normal first page, not an error.
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/finance/admin/transport/pools", nil))
	if rec.Code == http.StatusBadRequest {
		t.Fatal("an unfiltered pool list was refused as a bad filter")
	}
}

// ─── wire shapes the admin console reads ────────────────────────────────────

func TestPoolAdminDetailSerialisesTheContractKeys(t *testing.T) {
	// The fragment the console renders names exactly these eight keys. `journalEntries` in
	// particular appeared nowhere in the Go code before WP-C2, which is why the screen said
	// the endpoint "does not return journalEntries yet". A renamed key is that bug again —
	// silently, behind a 200, on a screen that shows nothing.
	raw, err := json.Marshal(PoolAdminDetailView{
		Pool:              &PoolView{ID: "p-1", TripID: "t-1", State: "OPEN"},
		Participants:      []PoolParticipantView{{ID: "m-1"}},
		Invites:           []PoolInviteView{{ID: "i-1"}},
		JournalEntries:    []PoolJournalEntryView{{Reference: "trip:t-1:pool:p-1:hold", Operation: "DEBIT/CREDIT"}},
		Exceptions:        []PoolExceptionView{{Kind: "STRANDED_ESCROW"}},
		SettlementSummary: poolSettlementSummary(poolSummaryInput{}),
	})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, k := range []string{"pool", "quote", "participants", "invites", "settlementSummary", "journalEntries", "exceptions", "exceptionCount"} {
		if _, ok := got[k]; !ok {
			t.Fatalf("PoolAdminDetail JSON has no %q key: %s", k, raw)
		}
	}
	// exceptionCount is nullable and null means "the count read failed" — a 0 there would
	// talk an operator out of an escalation, so it must be emitted rather than omitted.
	if !strings.Contains(string(raw), `"exceptionCount":null`) {
		t.Fatalf("exceptionCount must serialise as null when the count is unknown, not be omitted: %s", raw)
	}
	if !strings.Contains(string(raw), `"settlementState":"UNKNOWN"`) {
		t.Fatalf("a pool whose reads all failed must report UNKNOWN, not NONE: %s", raw)
	}
	// An empty trail is [] rather than null, so the console renders "no ledger rows" instead
	// of a blank cell that looks like a rendering failure.
	if !strings.Contains(string(raw), `"journalEntries":[`) {
		t.Fatalf("journalEntries must be an array even when empty: %s", raw)
	}
}

func TestPoolJournalEntryKeys(t *testing.T) {
	balanced := true
	raw, err := json.Marshal(PoolJournalEntryView{Reference: "r", Operation: "DEBIT/CREDIT",
		AmountKobo: poolInt64(50_000), ParticipantID: poolStr("m-1"), DebitAccount: poolStr("wallet"),
		CreditAccount: poolStr("commission_hold"), IdempotencyKey: "k", CreatedAt: poolTime(time.Now()),
		Balanced: &balanced})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, k := range []string{"reference", "operation", "amountKobo", "participantId", "debitAccount", "creditAccount", "idempotencyKey", "createdAt", "balanced"} {
		if _, ok := got[k]; !ok {
			t.Fatalf("PoolJournalEntry JSON has no %q key: %s", k, raw)
		}
	}
}

func TestPoolAdminRowCarriesSummaryAndCount(t *testing.T) {
	one := 2
	raw, err := json.Marshal(PoolAdminRow{PoolView: PoolView{ID: "p-1", State: "OPEN"},
		SettlementSummary: PoolSettlementSummaryView{SettlementState: poolStr(poolAdminSettleDisputed)},
		ExceptionCount:    &one})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	// The list row is Pool ALONE at the top level (contracts uses allOf, not a wrapper), so
	// id/state must be siblings of settlementSummary, never nested under a "pool" key.
	for _, k := range []string{"id", "state", "settlementSummary", "exceptionCount"} {
		if _, ok := got[k]; !ok {
			t.Fatalf("admin list row is not flat: no %q key: %s", k, raw)
		}
	}
}

// ─── the derived settlement answer ───────────────────────────────────────────

func TestPoolSettlementSummaryDistinguishesUnknownFromZero(t *testing.T) {
	locked := int64(90_000)
	open := &poolRow{ID: "p-1", State: "OPEN"}
	ended := &poolRow{ID: "p-1", State: "SETTLED", CommissionLockedKobo: &locked}
	full := poolSummaryInput{p: ended, agg: poolMemberAgg{total: 2, approved: 2, settled: 2, settledKobo: 400_000},
		aggOK: true, capsOK: true, captured: locked, excOK: true}
	// The common pool: three commuters asked, two were accepted, both paid, and the whole
	// commission was captured. The unanswered request is not a debt, so the money answer is
	// SETTLED — while the seat count the operator reads still says three asked.
	unanswered := poolSummaryInput{p: ended,
		agg:   poolMemberAgg{total: 3, approved: 2, settled: 2, settledKobo: 400_000},
		aggOK: true, capsOK: true, captured: locked, excOK: true}

	cases := []struct {
		name  string
		in    poolSummaryInput
		state string
		// outstanding is what the console shows as "still owed"; nil means the key is null.
		outstanding *int64
	}{
		{"a failed participant read is UNKNOWN but still shows the known lock", poolSummaryInput{p: ended, capsOK: true, excOK: true}, poolAdminSettleUnknown, poolInt64(90_000)},
		{"a failed capture read is UNKNOWN and owes no number", poolSummaryInput{p: ended, aggOK: true, excOK: true}, poolAdminSettleUnknown, nil},
		{"a failed exception read is UNKNOWN", poolSummaryInput{p: ended, aggOK: true, capsOK: true}, poolAdminSettleUnknown, poolInt64(90_000)},
		{"a critical exception is DISPUTED whoever the money looks like", poolSummaryInput{p: ended, agg: full.agg, aggOK: true,
			capsOK: true, captured: locked, hasCritical: true, excOK: true}, poolAdminSettleDisputed, poolInt64(0)},
		{"an OPEN pool has nothing settled yet", poolSummaryInput{p: open, aggOK: true, capsOK: true, excOK: true}, poolAdminSettleNone, nil},
		{"an ended pool with no money moved anywhere is NONE", poolSummaryInput{p: ended, aggOK: true, capsOK: true, excOK: true}, poolAdminSettleNone, poolInt64(locked)},
		{"captured commission but an approved seat still unpaid is PARTIAL", poolSummaryInput{p: ended,
			agg:   poolMemberAgg{total: 2, approved: 2, settled: 1, settledKobo: 200_000},
			aggOK: true, capsOK: true, captured: locked, excOK: true}, poolAdminSettlePartial, poolInt64(0)},
		{"an approved seat paid but the lock not fully captured is PARTIAL", poolSummaryInput{p: ended,
			agg:   poolMemberAgg{total: 2, approved: 2, settled: 2, settledKobo: 400_000},
			aggOK: true, capsOK: true, captured: locked - 1, excOK: true}, poolAdminSettlePartial, poolInt64(1)},
		{"a request nobody answered is not a debt", unanswered, poolAdminSettleSettled, poolInt64(0)},
		{"every seat paid and the whole lock captured is SETTLED", full, poolAdminSettleSettled, poolInt64(0)},
	}
	for _, tc := range cases {
		got := poolSettlementSummary(tc.in)
		if got.SettlementState == nil || *got.SettlementState != tc.state {
			t.Fatalf("%s: state = %v, want %s", tc.name, ptrStr(got.SettlementState), tc.state)
		}
		switch {
		case tc.outstanding == nil && got.OutstandingKobo != nil:
			t.Fatalf("%s: outstanding = %d, want null (nothing was ever locked — null is not 0)", tc.name, *got.OutstandingKobo)
		case tc.outstanding != nil && got.OutstandingKobo == nil:
			t.Fatalf("%s: outstanding = null, want %d", tc.name, *tc.outstanding)
		case tc.outstanding != nil && *got.OutstandingKobo != *tc.outstanding:
			t.Fatalf("%s: outstanding = %d, want %d", tc.name, *got.OutstandingKobo, *tc.outstanding)
		}
		if tc.state == poolAdminSettleUnknown && !tc.in.aggOK {
			// The participant aggregate is what the counts come from: unread means null,
			// never a confident 0.
			if got.SettledKobo != nil || got.ParticipantCount != nil {
				t.Fatalf("%s: an unread aggregate must not produce numbers, got settled=%v count=%v", tc.name,
					ptrI64(got.SettledKobo), ptrI(got.ParticipantCount))
			}
		}
	}
	// The settlement STATE ignores the unanswered request; the seat COUNTS do not. An
	// operator looking at "2 of 3" must still be able to see that three people asked, or the
	// console silently hides the fact that a commuter was never answered.
	got := poolSettlementSummary(unanswered)
	if ptrI(got.ParticipantCount) != 3 || ptrI(got.SettledCount) != 2 {
		t.Fatalf("an answered-two-of-three pool reports %v of %v seats, want 2 of 3 — the money verdict and "+
			"the seat tally are different questions", ptrI(got.SettledCount), ptrI(got.ParticipantCount))
	}
}

func TestPoolOutstandingNeverGoesNegative(t *testing.T) {
	locked := int64(10_000)
	p := &poolRow{CommissionLockedKobo: &locked}
	if v := poolOutstandingKobo(p, 40_000); v == nil || *v != 0 {
		t.Fatalf("captured more than locked → outstanding %v, want 0: a pool cannot owe back more than it locked", v)
	}
	if v := poolOutstandingKobo(&poolRow{}, 5); v != nil {
		t.Fatalf("a pool that locked nothing → outstanding %v, want nil", *v)
	}
}

func TestPoolCursorRoundTrip(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 30, 0, 123456, time.UTC)
	id := "11111111-2222-3333-4444-555555555555"
	s := encodePoolCursor(now, id)
	at, got, err := decodePoolCursor(s)
	if err != nil {
		t.Fatalf("round trip failed on %q: %v", s, err)
	}
	if !at.Equal(now) || *got != id {
		t.Fatalf("round trip = %v/%v, want %v/%v", at, *got, now, id)
	}
	// An empty cursor is the first page, not a malformed one.
	if a, i, err := decodePoolCursor(""); err != nil || a != nil || i != nil {
		t.Fatalf("empty cursor = %v/%v/%v, want nil/nil/nil", a, i, err)
	}
	for _, bad := range []string{"garbage", now.Format(time.RFC3339Nano) + "~not-a-uuid", "not-a-time~" + id} {
		if _, _, err := decodePoolCursor(bad); err == nil {
			t.Fatalf("cursor %q parsed; a continuation token that silently becomes page 1 would repeat or skip pools", bad)
		}
	}
}

func TestPoolOperationLabelIsDistinctPerMovement(t *testing.T) {
	// A hold, a capture and a release must be three different strings, in a stable order,
	// or an operator reading the trail cannot tell which movement they are looking at.
	hold := poolOperationLabel(map[string]bool{"DEBIT": true, "CREDIT": true})
	release := poolOperationLabel(map[string]bool{"REVERSAL_DEBIT": true, "REVERSAL_CREDIT": true})
	single := poolOperationLabel(map[string]bool{"CREDIT": true})
	if hold != "DEBIT/CREDIT" || release != "REVERSAL_DEBIT/REVERSAL_CREDIT" || single != "CREDIT" {
		t.Fatalf("labels = %q / %q / %q", hold, release, single)
	}
	if hold == release {
		t.Fatal("a release renders identically to the movement it reversed")
	}
	if got := poolOperationLabel(map[string]bool{}); got != "UNKNOWN" {
		t.Fatalf("empty leg set → %q, want UNKNOWN", got)
	}
}

func TestPoolTripRefAndStateGuards(t *testing.T) {
	// Both ids are embedded in LIKE patterns, so both must be proven UUIDs first: inside a
	// pattern, % and _ are still wildcards even as a bind parameter (D-13).
	if validTripRef("t-1") || validTripRef("") {
		t.Fatal("validTripRef accepted a non-UUID trip id")
	}
	if !validTripRef("11111111-2222-3333-4444-555555555555") {
		t.Fatal("validTripRef rejected a real UUID")
	}
	for _, s := range []string{"OPEN", "CONFIRMED", "IN_TRIP", "SETTLED", "CANCELLED"} {
		if !isPoolState(s) {
			t.Fatalf("isPoolState(%q) = false, but the contract declares it", s)
		}
	}
	for _, s := range []string{"", "open", "REQUESTED", "DELETED"} {
		if isPoolState(s) {
			t.Fatalf("isPoolState(%q) = true, but it is not in the enum", s)
		}
	}
}

// ptr helpers keep the failure messages readable instead of printing pointer addresses.
func ptrStr(s *string) string {
	if s == nil {
		return "<nil>"
	}
	return *s
}

func ptrI64(v *int64) any {
	if v == nil {
		return "<nil>"
	}
	return *v
}

func ptrI(v *int) any {
	if v == nil {
		return "<nil>"
	}
	return *v
}

// TestPoolInviteURLIsTheRouteTheWebShips pins the minted link, because the invite leg failed
// in staging in two opposite directions and neither was visible from any package's own tests:
// with WEB_APP_BASE_URL unset the API minted PRODUCTION links on staging (so a staging tester
// was sent at the live customer domain), and the path it appends is the client route the web
// app must actually serve. Base unset, base set, base with a trailing slash — the third is the
// TrimRight at SetPoolInviteBaseURL, and a "//" in a share link is a 404 nobody reads as a bug.
func TestPoolInviteURLIsTheRouteTheWebShips(t *testing.T) {
	const token = "AbCdEfGhiJkLmNoPqRsTuVwXyZ0123456789_-A"
	restore := poolInviteBase.Load()
	t.Cleanup(func() { poolInviteBase.Store(restore) })

	t.Run("base unset falls back to the production origin", func(t *testing.T) {
		SetPoolInviteBaseURL("")
		if got, want := poolInviteURL(token), "https://www.spotlightng.com/ride/pool/invite/"+token; got != want {
			t.Fatalf("poolInviteURL = %q, want %q", got, want)
		}
	})
	t.Run("explicit base wins", func(t *testing.T) {
		SetPoolInviteBaseURL("https://x.test")
		if got, want := poolInviteURL(token), "https://x.test/ride/pool/invite/"+token; got != want {
			t.Fatalf("poolInviteURL = %q, want %q", got, want)
		}
	})
	t.Run("trailing slash does not double up", func(t *testing.T) {
		SetPoolInviteBaseURL("https://x.test/")
		if got := poolInviteURL(token); got != "https://x.test/ride/pool/invite/"+token {
			t.Fatalf("poolInviteURL = %q, want no empty path segment in a share link", got)
		}
	})
	t.Run("whitespace-only base is unset, not a broken origin", func(t *testing.T) {
		SetPoolInviteBaseURL("   ")
		if got := poolInviteURL(token); !strings.HasPrefix(got, "https://www.spotlightng.com/") {
			t.Fatalf("poolInviteURL = %q: a blank-but-set dial must not mint a link with no host", got)
		}
	})
}
