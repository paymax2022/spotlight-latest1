// Hop-level reporting for a failed failover walk.
//
// Context: a member's BVN check failed and the app could only print "Couldn't run
// the check". On the server that was a 503 whose text was `kycverify: no provider
// available for check type` — true, but it named nobody. The one audit line that
// did fire (`event=gateway.failover provider=dojah reason=error`) only covers a
// hop that was ATTEMPTED and answered badly; a hop skipped because its
// credentials are absent, or because its breaker is open, left no trace at all.
// That is the difference between "the vendor rejected our key" and "we never
// configured a second vendor", and it is the question an operator has at 11pm.
//
// These tests pin the two properties that matter: every hop of the chain appears
// in the error with a reason, and no member identifier rides along with it.
package kycverify

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"spotlight/backend/internal/provider"
)

// The reported production shape: dojah configured and rejecting, youverify and
// mock never configured. The error must say which is which.
func TestGateway_NoProviderNamesEveryHop(t *testing.T) {
	reg := NewRegistry()
	reg.register("dojah", &fakeIDNumber{name: "dojah", fail: true})

	gw := NewGateway(reg, idNumberTable("dojah", "youverify", "mock"))
	_, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{ClientRef: "reason-1"})
	if !errors.Is(err, ErrNoProvider) {
		t.Fatalf("want ErrNoProvider, got %v", err)
	}
	for _, want := range []string{"dojah=error", "youverify=not-configured", "mock=not-configured"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q is missing hop detail %q", err, want)
		}
	}
}

// A hop skipped by an open breaker is a third, distinct state: configured, known
// bad a moment ago, deliberately not called. It must read as such and must not be
// invoked (the breaker exists to give the vendor a rest).
func TestGateway_BreakerOpenHopIsNamed(t *testing.T) {
	reg := NewRegistry()
	fake := &fakeIDNumber{name: "dojah", fail: true}
	reg.register("dojah", fake)
	gw := NewGateway(reg, idNumberTable("dojah"))

	if _, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{ClientRef: "reason-2a"}); !errors.Is(err, ErrNoProvider) {
		t.Fatalf("first walk should fail with ErrNoProvider, got %v", err)
	}
	calls := fake.calls

	_, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{ClientRef: "reason-2b"})
	if !errors.Is(err, ErrNoProvider) {
		t.Fatalf("second walk should fail with ErrNoProvider, got %v", err)
	}
	if fake.calls != calls {
		t.Errorf("breaker-open hop must not be invoked: calls went %d → %d", calls, fake.calls)
	}
	if !strings.Contains(err.Error(), "dojah=breaker-open") {
		t.Errorf("error %q must report the hop as breaker-open", err)
	}
}

// Timeouts already carried a providers= list; keep the reason per hop so a slow
// vendor is not confused with a dead one.
func TestGateway_TimeoutHopKeepsItsReason(t *testing.T) {
	withTestBudgets(t, 5*time.Second, 30*time.Millisecond)

	reg := NewRegistry()
	reg.register("dojah", &slowIDNumber{name: "dojah", delay: time.Hour})
	gw := NewGateway(reg, idNumberTable("dojah", "youverify"))

	_, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{ClientRef: "reason-3"})
	if !errors.Is(err, ErrProviderTimeout) {
		t.Fatalf("want ErrProviderTimeout, got %v", err)
	}
	if !strings.Contains(err.Error(), "dojah=timeout") {
		t.Errorf("error %q must report dojah as a timeout", err)
	}
	if !strings.Contains(err.Error(), "youverify=not-configured") {
		t.Errorf("error %q must still name the skipped hop", err)
	}
}

// An unrouted check type is a configuration fact about the routing table, not a
// provider outage; the message has to say which type had no chain.
func TestGateway_EmptyChainNamesTheCheckType(t *testing.T) {
	gw := NewGateway(NewRegistry(), RoutingTable{})
	_, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{ClientRef: "reason-4"})
	if !errors.Is(err, ErrNoProvider) {
		t.Fatalf("want ErrNoProvider for empty chain, got %v", err)
	}
	if !strings.Contains(err.Error(), string(provider.KycIDNumber)) {
		t.Errorf("error %q must name the check type that has no routing", err)
	}
}

// The detail reaches the HTTP layer's error log, and kycverify errors are the kind
// an operator may paste into a ticket. An adapter error text is deliberately NOT
// included: a vendor message can echo the identifier it was queried with, and the
// whole point of this chain (idNumberRequest.ts) is that the BVN/NIN never leaves
// the device unencrypted.
func TestGateway_FailureDetailCarriesNoIdentifier(t *testing.T) {
	const bvn = "12345678901"
	reg := NewRegistry()
	reg.register("dojah", &echoIDNumber{name: "dojah"})
	gw := NewGateway(reg, idNumberTable("dojah", "youverify"))

	_, err := gw.Run(context.Background(), provider.KycIDNumber, provider.KycVerifyRequest{
		ClientRef: "reason-5", IDType: "bvn", IDNumber: bvn,
	})
	if err == nil {
		t.Fatal("expected the walk to fail")
	}
	if strings.Contains(err.Error(), bvn) {
		t.Errorf("error %q leaked the ID number", err)
	}
}

// echoIDNumber fails, but with a message containing the identifier it was asked
// about — the realistic worst case for a vendor error string.
type echoIDNumber struct{ name string }

func (f *echoIDNumber) Name() string { return f.name }
func (f *echoIDNumber) VerifyIDNumber(_ context.Context, req provider.KycVerifyRequest) (provider.KycCheckResult, error) {
	return provider.KycCheckResult{}, errors.New(f.name + ": lookup failed for " + req.IDNumber)
}
