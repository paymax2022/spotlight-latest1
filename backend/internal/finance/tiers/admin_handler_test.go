package tiers_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"spotlight/backend/internal/finance/tiers"
)

type fakeTierReader struct {
	tier tiers.Tier
	err  error
	got  string
}

func (f *fakeTierReader) GetUserTier(_ context.Context, id string) (tiers.Tier, error) {
	f.got = id
	return f.tier, f.err
}

func adminTierRouter(r tiers.TierReader) *gin.Engine {
	gin.SetMode(gin.TestMode)
	e := gin.New()
	e.GET("/tiers/:user_id", tiers.AdminGetTier(r))
	return e
}

func TestAdminGetTier_ReturnsRawLimits(t *testing.T) {
	cases := []struct {
		tier         tiers.Tier
		daily, maxBa int64
	}{
		{0, 0, 0},
		{1, 5_000_000, 30_000_000},
		{3, 0, 0},
	}
	for _, tc := range cases {
		f := &fakeTierReader{tier: tc.tier}
		w := httptest.NewRecorder()
		adminTierRouter(f).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/u1", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("tier %d: status %d", tc.tier, w.Code)
		}
		var body struct {
			Tier                int   `json:"tier"`
			DailyDebitLimitKobo int64 `json:"dailyDebitLimitKobo"`
			MaxBalanceKobo      int64 `json:"maxBalanceKobo"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Tier != int(tc.tier) || body.DailyDebitLimitKobo != tc.daily || body.MaxBalanceKobo != tc.maxBa {
			t.Errorf("tier %d: got %+v", tc.tier, body)
		}
		if f.got != "u1" {
			t.Errorf("user id not passed through: %q", f.got)
		}
	}
}

func TestAdminGetTier_ErrorIsSanitized500(t *testing.T) {
	f := &fakeTierReader{err: errors.New("pq: secret internal detail")}
	w := httptest.NewRecorder()
	adminTierRouter(f).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/u1", nil))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status %d", w.Code)
	}
	if strings.Contains(w.Body.String(), "secret internal detail") {
		t.Errorf("leaked internal error: %s", w.Body.String())
	}
}

// An account with no user_profiles row is a DATA state, not a server fault: the
// tier SELECT returns zero rows and pgx reports ErrNoRows. Answering 500 made the
// admin user page print "Loading account tier failed (HTTP 500): internal server
// error" for every such account — 24,019 of the 32,924 platform_users rows in the
// local dev database — so an admin could not tell "this account has no wallet
// profile" from "the read is broken". 404 + a plain message is the honest answer.
//
// This changes the ADMIN READ only. Service.GetUserTier still returns Tier0 with a
// non-nil error, which is what every wallet/debit gate reads to fail closed; the
// gate behaviour is covered by service_test.go and is untouched here.
func TestAdminGetTier_NoProfileRowIs404(t *testing.T) {
	f := &fakeTierReader{err: fmt.Errorf("tiers: get tier for user u1: %w", pgx.ErrNoRows)}
	w := httptest.NewRecorder()
	adminTierRouter(f).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/u1", nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("no-profile read must be 404, got %d: %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "ErrNoRows") || strings.Contains(w.Body.String(), "pgx") {
		t.Errorf("leaked the driver error: %s", w.Body.String())
	}
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToLower(body.Error), "profile") {
		t.Errorf("message must name the missing wallet profile, got %q", body.Error)
	}
}

// A wrapped ErrNoRows must still be 404 — the service wraps with %w, so an exact
// -equality test would silently regress to 500.
func TestAdminGetTier_WrappedErrNoRowsIs404(t *testing.T) {
	inner := fmt.Errorf("scan: %w", pgx.ErrNoRows)
	f := &fakeTierReader{err: fmt.Errorf("tiers: get tier for user u1: %w", inner)}
	w := httptest.NewRecorder()
	adminTierRouter(f).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/u1", nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("wrapped ErrNoRows must be 404, got %d: %s", w.Code, w.Body.String())
	}
}
