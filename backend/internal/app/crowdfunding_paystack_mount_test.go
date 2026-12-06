package app

// Second seam test for issue #5's card rail.
//
// The composition root used to attach the rail with three inline statements inside a
// 2000-line registerFinanceRoutes function, whose webhook handler is a local. Nothing
// outside that function could therefore observe two of the three seams: a refactor
// that dropped cfCheckoutSvc.SetAuditor(auditSink) or the webhook registration leaves
// every test green while the rail loses its audit trail (or is confirmed only by the
// payer's poll, never by charge.success).
//
// mountCrowdfundingContributionCheckout moves those statements behind a signature:
// this test drives the REAL function and asserts the routes and the webhook prefix it
// produced, and the auditor can no longer go missing because it is a required
// argument. Passing nil is still possible and still means "stdout only" — that is the
// documented local posture, and the residual risk this test cannot reach.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/crowdfunding/paystackcheckout"
	"spotlight/backend/internal/webhooks"
)

type recordingAuditor struct {
	mu     sync.Mutex
	action []string
}

func (r *recordingAuditor) LogAction(_, _, action, _, _, _ string, _, _ map[string]any, _, _, _ string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.action = append(r.action, action)
}

func TestMountCrowdfundingContributionCheckoutAttachesBothExternalSeams(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	group := r.Group("/api/finance/crowdfunding")
	h := webhooks.NewPaystackHandler(nil, nil, nil, nil)
	svc := paystackcheckout.NewService(nil, nil, nil)

	mountCrowdfundingContributionCheckout(group, h, svc, &recordingAuditor{}, true)

	const initiate = "/api/finance/crowdfunding/campaigns/0f0e0d0c-0b0a-4908-8706-050403020100/contribute/paystack/initiate"
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodPost, initiate, nil))
	if rec.Code == http.StatusNotFound {
		t.Fatalf("POST %s → 404: the mount wired the dispatcher but never mounted the HTTP routes", initiate)
	}

	// The other half: a rail that is mounted but not registered can only be
	// confirmed by the payer polling. Paystack's own retry is the primary path, and
	// an unregistered prefix silently drops every charge.success for this rail.
	found := false
	for _, p := range h.PrefixConfirmerPrefixes() {
		if p == paystackcheckout.ReferencePrefix {
			found = true
		}
	}
	if !found {
		t.Fatalf("PrefixConfirmerPrefixes() = %v, want %q registered by the mount call",
			h.PrefixConfirmerPrefixes(), paystackcheckout.ReferencePrefix)
	}

	// Boot-safety: the seams are optional halves of the same call. A nil group is
	// the "no routes" case, a nil handler the "no webhook pipeline" case (the
	// handler only exists when a Paystack client does), a nil service nothing to
	// mount at all. None of them may panic — this runs during route registration, so
	// a panic here is every finance route down, not just this rail's.
	mountCrowdfundingContributionCheckout(nil, nil, paystackcheckout.NewService(nil, nil, nil), nil, true)
	mountCrowdfundingContributionCheckout(group, h, nil, nil, true)
}
