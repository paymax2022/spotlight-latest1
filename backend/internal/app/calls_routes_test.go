package app

// Orchestrator wiring for the shared LiveKit call rail.
//
// Each module grew its own OpenCall + Handler.Call pair (ride, food, connect,
// pharmacy, lab) and each one fails closed with 503 while no rail is attached —
// which is exactly the trap: a half-wired deployment looks healthy in tests and
// serves 404 (route never mounted) or 503 (rail never injected) to real users.
// These tests pin both halves of the wiring at the level the router actually
// builds, DB-free: pgxpool.New is lazy, so registration runs without a server.

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/config"
)

// lazyPool is a pool that never dials: registration and the pre-query rail check
// both run against it without a database.
func lazyPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func liveKitConfig() config.Config {
	return config.Config{
		AppEnv:                 "test",
		FeatureLiveKitEnabled:  true,
		LiveKitURL:             "wss://rtc.example.com",
		LiveKitAPIKey:          "APISecretKey000000",
		LiveKitAPISecret:       strings.Repeat("s", 32),
		LiveKitTokenTTLSeconds: 600,
	}
}

// TestCallRailFor pins the three rail states: flag off ⇒ nil (the modules answer
// 503), flag on with usable creds ⇒ a rail, flag on with unusable creds ⇒ nil
// again. A broken-but-non-nil rail would mint tokens for a server it cannot
// reach, which is the failure mode registerLiveKit already refuses for live rooms.
func TestCallRailFor(t *testing.T) {
	if got := callRailFor(config.Config{AppEnv: "test"}); got != nil {
		t.Errorf("FEATURE_LIVEKIT_ENABLED off must give a nil rail, got %+v", got)
	}
	if got := callRailFor(liveKitConfig()); got == nil {
		t.Error("FEATURE_LIVEKIT_ENABLED on with usable creds must give a rail")
	}
	if got := callRailFor(config.Config{AppEnv: "test", FeatureLiveKitEnabled: true}); got != nil {
		t.Errorf("LiveKit creds missing must fail closed to a nil rail, got %+v", got)
	}
}

// TestCallRoutesMounted asserts every call endpoint exists on the canonical
// path each module's client calls, with LiveKit OFF — an unmounted route 404s,
// and a 404 gives the app nothing to show the user.
func TestCallRoutesMounted(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pool := lazyPool(t)

	r := gin.New()
	registerFinanceRoutes(r, config.Config{
		AppEnv:                       "test",
		DatabaseURL:                  "postgres://postgres:postgres@127.0.0.1:1/postgres",
		FeatureTransportEnabled:      true,
		FeatureRestaurantEnabled:     true,
		FeatureHealthEnabled:         true,
		FeatureHealthPharmacyEnabled: true,
		FeatureHealthLabEnabled:      true,
	}, nil, nil, pool, nil, platformGuards{})
	r2 := gin.New()
	registerConnectRoutes(r2, config.Config{
		AppEnv:                "test",
		DatabaseURL:           "postgres://postgres:postgres@127.0.0.1:1/postgres",
		FeatureConnectEnabled: true,
	}, nil, nil, pool, nil)

	for _, want := range []struct{ method, path string }{
		{"POST", "/api/finance/mobility/trips/:id/call"}, // rider side
		{"POST", "/api/finance/driver/trips/:id/call"},   // driver side
		{"POST", "/api/finance/restaurant/orders/:orderId/call"},
		{"POST", "/api/finance/health/pharmacy/orders/:id/call"},
		{"POST", "/api/finance/health/lab/orders/:id/call"},
	} {
		if !routeExists(r, want.method, want.path) {
			t.Errorf("finance call route missing: %s %s", want.method, want.path)
		}
	}
	if !routeExists(r2, "POST", "/api/v1/connect/conversations/:id/call") {
		t.Error("connect call route missing: POST /api/v1/connect/conversations/:id/call")
	}
}

// TestHealthCallRailsInjected proves the rail reaches the health services, not
// just the route table. OpenCall checks the rail BEFORE it touches the database,
// so ErrUnavailable means "never injected" and any other error means the rail is
// wired and the call simply has no order behind it (the pool never dials).
func TestHealthCallRailsInjected(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pool := lazyPool(t)
	const someOrder = "11111111-1111-1111-1111-111111111111"

	r := gin.New()
	fin := r.Group("/api/finance")
	phOn := RegisterHealthPharmacy(fin, r.Group("/api/health/pharmacy/admin"), pool, nil, nil, liveKitConfig(), nil, nil)
	labOn := RegisterHealthLab(r.Group("/api/finance"), r.Group("/api/health/lab/admin"), pool, nil, nil, liveKitConfig(), nil)
	if phOn == nil || labOn == nil {
		t.Fatal("health registers must hand back their services for rail injection")
	}
	if _, err := phOn.OpenCall(context.Background(), someOrder, "user-1", ""); errors.Is(err, calls.ErrUnavailable) {
		t.Error("pharmacy call rail was not injected while FEATURE_LIVEKIT_ENABLED is on")
	}
	if _, err := labOn.OpenCall(context.Background(), someOrder, "user-1", ""); errors.Is(err, calls.ErrUnavailable) {
		t.Error("lab call rail was not injected while FEATURE_LIVEKIT_ENABLED is on")
	}

	r2 := gin.New()
	fin2 := r2.Group("/api/finance")
	phOff := RegisterHealthPharmacy(fin2, r2.Group("/api/health/pharmacy/admin"), pool, nil, nil, config.Config{AppEnv: "test"}, nil, nil)
	labOff := RegisterHealthLab(r2.Group("/api/finance"), r2.Group("/api/health/lab/admin"), pool, nil, nil, config.Config{AppEnv: "test"}, nil)
	for name, err := range map[string]error{
		"pharmacy": mustErr(func() error { _, e := phOff.OpenCall(context.Background(), someOrder, "user-1", ""); return e }),
		"lab":      mustErr(func() error { _, e := labOff.OpenCall(context.Background(), someOrder, "user-1", ""); return e }),
	} {
		if !errors.Is(err, calls.ErrUnavailable) {
			t.Errorf("%s with LiveKit off must fail closed with ErrUnavailable (503), got %v", name, err)
		}
	}
}

func mustErr(f func() error) error { return f() }
