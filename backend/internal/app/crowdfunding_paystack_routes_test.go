package app

// Composition-root gate test for the crowdfunding card rail (issue #5).
//
// registerFinanceRoutes is DB-free to call — pgxpool.New is lazy and paystack.New
// only stores a key — so this can assert the thing no package-level test can: that
// the two contracted routes exist ONLY when FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_
// ENABLED is on, and that the gate reads that flag rather than the module's master
// switch. A card rail that mounts because someone turned crowdfunding on is a
// money path nobody authorised; one that never mounts because the gate looks at the
// wrong field is a dead feature that CI cannot see.
//
// Same call shape as TestFXCardRoutesMounted (fx_cards_routes_test.go:22-40).

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/config"
	"spotlight/backend/internal/crowdfunding/paystackcheckout"
	"spotlight/backend/internal/top5events"
	"spotlight/backend/internal/webhooks"
)

func TestCrowdfundingPaystackCheckoutRoutesMount(t *testing.T) {
	const (
		initiate = "/api/finance/crowdfunding/campaigns/c-1/contribute/paystack/initiate"
		status   = "/api/finance/crowdfunding/contributions/paystack/cfcontrib-x/status"
	)

	cases := []struct {
		name        string
		checkoutOn  bool
		wantMounted bool
	}{
		{name: "flag off", checkoutOn: false, wantMounted: false},
		{name: "flag on", checkoutOn: true, wantMounted: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// A lazy pool: registration never dials.
			pool, err := pgxpool.New(context.Background(), "postgres://postgres:postgres@127.0.0.1:1/postgres")
			if err != nil {
				t.Fatalf("pgxpool.New: %v", err)
			}
			defer pool.Close()

			gin.SetMode(gin.TestMode)
			r := gin.New()
			// PaystackSecretKey is what produces paystackClient; without it the rail
			// has no gateway and the block is inert by design.
			registerFinanceRoutes(r, config.Config{
				AppEnv:      "test",
				DatabaseURL: "postgres://postgres:postgres@127.0.0.1:1/postgres",
				// The module master switch ON in both cases: only the checkout flag may
				// change the answer.
				FeatureCrowdfundingEnabled:                 true,
				FeatureCrowdfundingPaystackCheckoutEnabled: tc.checkoutOn,
				PaystackSecretKey:                          "sk_test_wiring",
			}, nil, nil, pool, nil, platformGuards{})

			for _, path := range []string{initiate, status} {
				method := http.MethodPost
				if path == status {
					method = http.MethodGet
				}
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), method, path, nil))
				mounted := rec.Code != http.StatusNotFound
				if mounted != tc.wantMounted {
					t.Fatalf("%s %s → %d, mounted=%v, want mounted=%v", method, path, rec.Code, mounted, tc.wantMounted)
				}
				if tc.wantMounted && rec.Code != http.StatusUnauthorized {
					// Mounted, and the auth guard is what answers: a route that is
					// reachable without authentication would let anyone open a
					// checkout session for someone else's campaign.
					t.Fatalf("%s %s → %d, want 401 from the auth guard", method, path, rec.Code)
				}
			}
		})
	}
}

// The reference prefix is the webhook dispatcher's only routing key:
// PaystackHandler.handleChargeSuccess walks the registered prefixes in order and
// the first match owns the money. If "cfcontrib-" ever collided with, or became a
// prefix of, another rail's literal, a stranger's charge.success would be booked
// into campaign escrow (or mine handed to them). Asserted against the dispatcher's
// own exported constants rather than a copy of them, and the adapter is pinned to
// the seam type so a signature drift is a compile failure, not a silently
// unregistered rail.
var _ webhooks.PrefixConfirmer = contributionConfirmer{}

func TestContributionConfirmerRegistersWithoutPrefixCollision(t *testing.T) {
	claimed := []string{
		webhooks.FeesReferencePrefix,
		webhooks.RestaurantOrderReferencePrefix,
		webhooks.RideOrderReferencePrefix,
		webhooks.DuesOrderReferencePrefix,
		top5events.CardReferencePrefix,
		paystackcheckout.ReferencePrefix,
	}
	for i, a := range claimed {
		for j, b := range claimed {
			if i == j || a == "" {
				continue
			}
			if a == b || strings.HasPrefix(a, b) || strings.HasPrefix(b, a) {
				t.Fatalf("prefixes %q and %q overlap — webhook dispatch would route one rail's charge into the other's ledger", a, b)
			}
		}
	}

	// The production call itself — same function the wiring block runs, so this
	// proves the app's registration rather than a copy of it.
	h := webhooks.NewPaystackHandler(nil, nil, nil, nil)
	registerCrowdfundingContributionWebhook(h, paystackcheckout.NewService(nil, nil, nil))
	found := false
	for _, p := range h.PrefixConfirmerPrefixes() {
		if p == paystackcheckout.ReferencePrefix {
			found = true
		}
	}
	if !found {
		t.Fatalf("PrefixConfirmerPrefixes() = %v, want it to include %q", h.PrefixConfirmerPrefixes(), paystackcheckout.ReferencePrefix)
	}
	// Nil halves of the call must be no-ops, not boot panics: the webhook handler is
	// only built when a Paystack client exists, and this registration runs inside
	// that gate.
	registerCrowdfundingContributionWebhook(nil, paystackcheckout.NewService(nil, nil, nil))
	registerCrowdfundingContributionWebhook(h, nil)
}
