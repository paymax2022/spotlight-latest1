package tiers_test

// Live-DB proof that the admin tier read answers 404 — not 500 — for an account
// with no user_profiles row, which is the state the admin user page reported as
// "Loading account tier failed (HTTP 500): internal server error".
//
// The unit test in admin_handler_test.go pins the mapping against a fake reader;
// this pins the PREMISE against the real schema: that Service.GetUserTier's
// `SELECT COALESCE(kyc_tier, 0) FROM user_profiles WHERE id = $1` really yields
// pgx.ErrNoRows for an absent row, and that a present row still answers 200.
//
// GATED ON TEST_DATABASE_URL only — never DATABASE_URL (production pooler):
//
//	export TEST_DATABASE_URL="postgres://postgres:postgres@127.0.0.1:54322/postgres"
//	go test -v -run TestLiveDB_AdminGetTier ./internal/finance/tiers/
//
// Reads only: the absent-row case uses a freshly generated UUID (no INSERT, so it
// cannot collide with a real account), and the present-row case reuses a row the
// database already has.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/tiers"
)

func liveTierPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set — skipping live-DB admin tier read")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect TEST_DATABASE_URL: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping TEST_DATABASE_URL: %v", err)
	}
	return pool
}

func adminTierGet(t *testing.T, svc *tiers.Service, userID string) (int, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	e := gin.New()
	e.GET("/tiers/:user_id", tiers.AdminGetTier(svc))
	w := httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/"+userID, nil))
	var body struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return w.Code, body.Error
}

// An id no table can know about: v4 UUID, so no user_profiles row exists.
func TestLiveDB_AdminGetTier_NoProfileRowIs404(t *testing.T) {
	pool := liveTierPool(t)
	ctx := context.Background()

	var ghost string
	if err := pool.QueryRow(ctx, `SELECT gen_random_uuid()::text`).Scan(&ghost); err != nil {
		t.Fatalf("mint a uuid: %v", err)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM user_profiles WHERE id = $1`, ghost).Scan(&rows); err != nil {
		t.Fatalf("confirm the id is absent: %v", err)
	}
	if rows != 0 {
		t.Fatalf("fixture id %s unexpectedly has %d profile rows", ghost, rows)
	}

	code, msg := adminTierGet(t, tiers.NewService(pool), ghost)
	if code != http.StatusNotFound {
		t.Fatalf("profile-less account: want 404, got %d (%s)", code, msg)
	}
	if msg == "" {
		t.Error("404 must carry a reason the admin can read")
	}
}

// Control: an account that DOES have a profile row must still answer 200 with the
// tier, so the new 404 branch has not swallowed the normal read.
func TestLiveDB_AdminGetTier_ProfileRowStill200(t *testing.T) {
	pool := liveTierPool(t)
	ctx := context.Background()

	var held string
	var storedTier int
	err := pool.QueryRow(ctx, `SELECT id::text, COALESCE(kyc_tier, 0) FROM user_profiles ORDER BY id LIMIT 1`).Scan(&held, &storedTier)
	if err != nil {
		t.Fatalf("read a profile row: %v", err)
	}

	w := httptest.NewRecorder()
	gin.SetMode(gin.TestMode)
	e := gin.New()
	e.GET("/tiers/:user_id", tiers.AdminGetTier(tiers.NewService(pool)))
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tiers/"+held, nil))
	if w.Code != http.StatusOK {
		b, _ := io.ReadAll(w.Body)
		t.Fatalf("account WITH a profile must be 200, got %d: %s", w.Code, b)
	}
	var body struct {
		Tier int `json:"tier"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Tier != storedTier {
		t.Errorf("tier %d does not match user_profiles.kyc_tier %d", body.Tier, storedTier)
	}
}
