package app

// Composition-root gate test for the crowdfunding card rail (issue #5).
//
// registerFinanceRoutes is DB-free to call — pgxpool.New is lazy and paystack.New
// only stores a key — so this can assert the thing no package-level test can: that
// the rail flag gates NEW checkouts only, while the status read stays mounted and
// authenticated whatever it says. A card rail that mounts because someone turned
// crowdfunding on is a money path nobody authorised; one that never mounts because
// the gate looks at the wrong field is a dead feature CI cannot see; and one whose
// STATUS route disappears with the flag loses the receipt of everyone who paid
// seconds earlier — which is what TestCrowdfundingPaystackCheckoutRoutesMount
// "flag off" is about.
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

	// The rail flag gates NEW checkouts only. The status read stays mounted either
	// way, because it is not a convenience: paystackcheckout's package doc calls it
	// "the self-heal read", and it is the ONLY path that settles a donation when
	// Paystack cannot reach the webhook (localhost, preview deploys, a dropped
	// production event). Unmounting it on a flag flip turns "we are switching the
	// card rail off" into "the people who already paid have no receipt" — and the
	// money is already captured at that point. Same rule the shared engine documents
	// (transport/paystackcheckout/engine.go:361 SetInitiateEnabled) and top5events
	// carries (card_checkout.go:112, "Confirmation, status and the sweep stay live").
	//
	// What the flag DOES change is asserted in the package's own suite
	// (TestInitiateCheckout_RefusesWhenTheRailFlagIsOff), because an unauthenticated
	// request here cannot tell a mounted-but-refusing route from an absent one — the
	// auth guard answers 401 first, which is exactly what this test needs to see.
	cases := []struct {
		name       string
		checkoutOn bool
	}{
		{name: "flag off", checkoutOn: false},
		{name: "flag on", checkoutOn: true},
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
				if rec.Code == http.StatusNotFound {
					t.Fatalf("%s %s → 404 with the rail flag %t: the route is not mounted, so a capture made "+
						"before the flip can never be read back or confirmed", method, path, tc.checkoutOn)
				}
				if rec.Code != http.StatusUnauthorized {
					// Mounted, and the auth guard is what answers: a route that is
					// reachable without authentication would let anyone open a
					// checkout session — or read — someone else's money.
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
