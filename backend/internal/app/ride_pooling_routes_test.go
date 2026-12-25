package app

// Route-mount gate for ride pooling (WP-C2).
//
// The bug this test exists to make impossible is the one that shipped: five work packages
// built a pooling service that compiled, a contract that declared twenty operations, and a
// client that called them — and nothing registered a single route, so every one of those
// paths 404ed in an environment where every package's own tests were green. No package test
// can see that, because the absence lives in the composition root. Only a test that boots
// the real router and asks it can.
//
// Two directions are asserted on purpose:
//   - flag ON: each declared path RESOLVES (gin found a route), which shows as 401 from the
//     finance group's auth guard — an unauthenticated reach is not a pass here either;
//   - flag OFF: the pooling paths are 404 while a neighbouring mobility path still answers,
//     which is the rollback the runbook describes ("routes unmount") rather than a router
//     that simply never had them.
//
// Same call shape as TestCrowdfundingPaystackCheckoutRoutesMount: pgxpool.New is lazy, so
// registration never dials and this stays an offline test.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/config"
)

// poolingRoutes is every path contracts/transport.openapi.yaml declares under the pooling
// tags, spelled with concrete values for the path parameters. If a route is added to the
// contract and not to this table, the contract-vs-router drift test fails.
var poolingRoutes = []struct {
	name   string
	method string
	path   string
}{
	{"ride pooling view", http.MethodGet, "/api/finance/mobility/rides/t-1/pooling"},
	{"ride pooling consent", http.MethodPost, "/api/finance/mobility/rides/t-1/pooling/consent"},
	{"ride pooling share", http.MethodPost, "/api/finance/mobility/rides/t-1/pooling/share"},
	{"nearby pools", http.MethodGet, "/api/finance/mobility/pools/nearby?lat=6.52&lng=3.37"},
	{"pool preview", http.MethodGet, "/api/finance/mobility/pools/p-1/preview?pickupLat=6.52&pickupLng=3.37&dropoffLat=6.45&dropoffLng=3.39"},
	{"pool join", http.MethodPost, "/api/finance/mobility/pools/p-1/join"},
	{"pool invite create", http.MethodPost, "/api/finance/mobility/pools/p-1/invites"},
	{"pool invite revoke", http.MethodDelete, "/api/finance/mobility/pools/p-1/invites/i-1"},
	{"pool invite resolve", http.MethodGet, "/api/finance/mobility/pool-invites/tok-1"},
	{"pool requests", http.MethodGet, "/api/finance/mobility/pools/p-1/requests"},
	{"pool request decide", http.MethodPost, "/api/finance/mobility/pools/p-1/requests/m-1/decide"},
	{"pool withdraw", http.MethodPost, "/api/finance/mobility/pools/p-1/withdraw"},
	{"pool close", http.MethodPost, "/api/finance/mobility/pools/p-1/close"},
	{"driver verify participant pin", http.MethodPost, "/api/finance/driver/trips/t-1/pooling/participants/m-1/verify-pin"},
	{"driver accept sharing", http.MethodPost, "/api/finance/driver/trips/t-1/accept-sharing"},
	{"driver decline sharing", http.MethodPost, "/api/finance/driver/trips/t-1/decline-sharing"},
	{"driver pool detail", http.MethodGet, "/api/finance/driver/pools/p-1"},
	{"admin pool list", http.MethodGet, "/api/finance/admin/transport/pools"},
	{"admin pool detail", http.MethodGet, "/api/finance/admin/transport/pools/p-1"},
	{"admin pool void", http.MethodPost, "/api/finance/admin/transport/pools/p-1/void"},
}

func TestRidePoolingRoutesMount(t *testing.T) {
	if len(poolingRoutes) != 20 {
		t.Fatalf("poolingRoutes has %d entries, want 20 (the contract declares 20 pooling operations)", len(poolingRoutes))
	}
	for _, tc := range []struct {
		name string
		on   bool
	}{
		{name: "flag on", on: true},
		{name: "flag off", on: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
			if err != nil {
				t.Fatalf("pgxpool.New: %v", err)
			}
			defer pool.Close()

			gin.SetMode(gin.TestMode)
			r := gin.New()
			registerFinanceRoutes(r, config.Config{
				AppEnv:      "test",
				DatabaseURL: "postgres://postgres:postgres@127.0.0.1:1/postgres",
				// The module this rail lives under stays ON in both cases: only the
				// pooling dial may change the answer. Otherwise the flag-off half would
				// pass for the wrong reason — the whole transport block vanishing —
				// which the /mobility/home control below catches.
				FeatureTransportEnabled:   true,
				FeatureRidePoolingEnabled: tc.on,
			}, nil, nil, pool, nil, platformGuards{})

			for _, rt := range poolingRoutes {
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), rt.method, rt.path, nil))
				if !tc.on {
					if rec.Code != http.StatusNotFound {
						t.Fatalf("%s %s → %d with pooling OFF, want 404: the rollback must unmount the rail, "+
							"not leave a live money path reachable behind a flag nobody audited", rt.method, rt.path, rec.Code)
					}
					continue
				}
				if rec.Code == http.StatusNotFound {
					t.Fatalf("%s %s (%s) → 404: the contract declares this operation and the router has no route for it. "+
						"This is the exact defect WP-C2 closed; the wiring in ride_pooling_routes.go lost it again.",
						rt.method, rt.path, rt.name)
				}
				if rec.Code != http.StatusUnauthorized {
					t.Fatalf("%s %s → %d, want 401 from the auth guard (a pooling route reachable without a token "+
						"is a seat, a hold or an admin void anyone can call)", rt.method, rt.path, rec.Code)
				}
			}

			if !tc.on {
				// The flag-off 404s above must not be the router answering 404 for
				// EVERYTHING: if the transport block itself never mounted, the assertion
				// would pass for the wrong reason.
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/finance/mobility/home", nil))
				if rec.Code == http.StatusNotFound {
					t.Fatal("/api/finance/mobility/home → 404: the transport block did not mount at all, so the pooling 404s above prove nothing")
				}
			}
		})
	}
}

// TestRidePoolingDiscoveryFlagIsIndependent pins the split the contract documents:
// FEATURE_RIDE_POOLING_DISCOVERY gates nearby search SEPARATELY from the master switch, so a
// deployment can run pooling without exposing a locator feed. The route stays mounted (the
// service refuses it), which is what the assertion below proves — a 404 would make an old
// deep link indistinguishable from a disabled feature.
func TestRidePoolingDiscoveryFlagIsIndependent(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	registerFinanceRoutes(r, config.Config{
		AppEnv:                             "test",
		DatabaseURL:                        "postgres://postgres:postgres@127.0.0.1:1/postgres",
		FeatureTransportEnabled:            true,
		FeatureRidePoolingEnabled:          true,
		FeatureRidePoolingDiscoveryEnabled: false,
	}, nil, nil, pool, nil, platformGuards{})

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/finance/mobility/pools/nearby?lat=6.52&lng=3.37", nil))
	if rec.Code == http.StatusNotFound {
		t.Fatal("nearby search unmounted while pooling is on: discovery has its own flag, and the refusal is the service's answer, not the router's")
	}
}

// TestRidePoolingPublicInviteResolveIsMountedWithoutAuth pins the invite leg the web landing
// page depends on. An invitation is opened by a commuter who may not have an account, and on
// the authed group alone that stranger met 401 "missing bearer token" on a link that promised
// them a seat — while the URL the backend mints points at the public web origin.
//
// The assertions are deliberately weaker than the table above and for the same reason: the
// pool is unreachable, so a resolved route answers 5xx from the service, not 200. What is
// being proven is the mount and the guard, which is exactly the class of defect that shipped
// once (a route nobody registered) and the class a success-path test cannot see offline.
func TestRidePoolingPublicInviteResolveIsMountedWithoutAuth(t *testing.T) {
	for _, tc := range []struct {
		name string
		on   bool
	}{
		{name: "flag on", on: true},
		{name: "flag off", on: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
			if err != nil {
				t.Fatalf("pgxpool.New: %v", err)
			}
			defer pool.Close()
			gin.SetMode(gin.TestMode)
			r := gin.New()
			registerFinanceRoutes(r, config.Config{
				AppEnv:                    "test",
				DatabaseURL:               "postgres://postgres:postgres@127.0.0.1:1/postgres",
				FeatureTransportEnabled:   true,
				FeatureRidePoolingEnabled: tc.on,
			}, nil, nil, pool, nil, platformGuards{})

			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet,
				"/api/finance/mobility/public/pool-invites/tok-1", nil))
			if !tc.on {
				if rec.Code != http.StatusNotFound {
					t.Fatalf("public invite resolve → %d with pooling OFF, want 404: the rollback unmounts the whole rail, "+
						"including the leg a stranger can reach", rec.Code)
				}
				return
			}
			if rec.Code == http.StatusNotFound {
				t.Fatal("public invite resolve → 404: the web landing page has no backend to call, so every minted invite link is dead")
			}
			if rec.Code == http.StatusUnauthorized {
				t.Fatal("public invite resolve → 401: the share recipient is exactly the person with no session; the token is the credential")
			}
			// Set before the service call in PoolResolveInvite, so it is present on this
			// fail-closed answer too — which is the proof the header is on the endpoint and
			// not on one branch of it.
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("public invite resolve Cache-Control = %q, want no-store: an invite URL is pasted into chat apps, "+
					"and a cached resolve keeps a stranger's ride readable after the seat is gone", got)
			}
		})
	}
}
