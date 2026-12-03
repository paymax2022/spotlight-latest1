package business

// Fail-closed provider mapping (w9 prod probe): when the CAC provider is the
// disabled adapter (credentials absent + sandbox disallowed, i.e. production),
// its cac.ErrUnavailable must surface as ErrProviderUnavailable → 503, NOT the
// generic ErrProvider → 502 and NEVER as fabricated sandbox data.

import (
	"errors"
	"fmt"
	"net/http"
	"testing"

	"spotlight/backend/internal/provider/cac"
)

func TestWrapProviderMapsUnavailableTo503(t *testing.T) {
	err := wrapProvider(cac.ErrUnavailable)
	if !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("wrapProvider(cac.ErrUnavailable)=%v, want ErrProviderUnavailable", err)
	}
	if errors.Is(err, ErrProvider) {
		t.Fatalf("ErrUnavailable must NOT map to generic ErrProvider: %v", err)
	}
	if code := errMap.Code(err); code != http.StatusServiceUnavailable {
		t.Fatalf("errMap code=%d, want 503", code)
	}
}

func TestWrapProviderKeepsGenericErrors502(t *testing.T) {
	err := wrapProvider(errors.New("cac: server error 500"))
	if !errors.Is(err, ErrProvider) {
		t.Fatalf("generic provider err must map to ErrProvider: %v", err)
	}
	if errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("generic provider err must NOT map to ErrProviderUnavailable: %v", err)
	}
	if code := errMap.Code(err); code != http.StatusBadGateway {
		t.Fatalf("errMap code=%d, want 502", code)
	}
}

// TestVerifyLookupOutcome pins the branch table of the verify rail.
//
// "CAC holds no such RC/BN" reaches the domain in two different shapes: the sandbox answers a
// found:false body, and the real gateway answers CAC's documented HTTP 400 + "not found" text,
// which the provider normalises into cac.ErrNotFound (see api_wire_test.go). Both are the same
// domain fact, so both must end the verification as a rejected profile. Before this table only
// the first was handled, so a mistyped number in production took the fault branch: a 502 that
// tells the member to retry a lookup that will never succeed, over a `failed` row.
//
// A fault must stay a fault — an unconfigured rail, a rejected credential or a transport error is
// not evidence that a business does not exist, and answering "not registered" to those is the
// fail-OPEN direction this whole file exists to refuse.
func TestVerifyLookupOutcome_MissVersusFault(t *testing.T) {
	cases := []struct {
		name          string
		ver           cac.EntityVerification
		err           error
		wantMiss      bool
		wantFault     bool
		wantFaultCode int
	}{
		{
			name: "registered record",
			ver:  cac.EntityVerification{Found: true, Name: "ACME FOODS LTD", Status: "active"},
		},
		{
			name:     "found:false body (sandbox miss)",
			ver:      cac.EntityVerification{Found: false},
			wantMiss: true,
		},
		{
			name:     "CAC documented 400 miss",
			err:      fmt.Errorf("cac: %w: company not found", cac.ErrNotFound),
			wantMiss: true,
		},
		{
			name:     "bare ErrNotFound sentinel",
			err:      cac.ErrNotFound,
			wantMiss: true,
		},
		{
			name:     "ErrNotFound re-wrapped twice",
			err:      fmt.Errorf("entity lookup: %w", fmt.Errorf("cac: %w: RC0000000", cac.ErrNotFound)),
			wantMiss: true,
		},
		{
			name:          "provider not configured",
			err:           cac.ErrUnavailable,
			wantFault:     true,
			wantFaultCode: http.StatusServiceUnavailable,
		},
		{
			name:          "credential rejected",
			err:           fmt.Errorf("cac: %w", cac.ErrUnauthorized),
			wantFault:     true,
			wantFaultCode: http.StatusBadGateway,
		},
		{
			name:          "gateway 500",
			err:           errors.New("cac: server error 500"),
			wantFault:     true,
			wantFaultCode: http.StatusBadGateway,
		},
		{
			name:          "empty number refused by the adapter",
			err:           errors.New("cac: verify entity: empty RC/BN number"),
			wantFault:     true,
			wantFaultCode: http.StatusBadGateway,
		},
		{
			name:          "transport-level 404 stays a fault",
			err:           errors.New("cac: unexpected status 404: <html>not found</html>"),
			wantFault:     true,
			wantFaultCode: http.StatusBadGateway,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			miss, fault := verifyLookupOutcome(tc.ver, tc.err)
			if miss != tc.wantMiss {
				t.Errorf("miss = %v, want %v", miss, tc.wantMiss)
			}
			if fault != tc.wantFault {
				t.Errorf("fault = %v, want %v", fault, tc.wantFault)
			}
			// The two branches are exclusive: a row cannot be both "CAC says no" and
			// "we could not ask", because that is the difference between rejecting a
			// business and asking the member to try again.
			if miss && fault {
				t.Fatal("miss and fault must not both be set")
			}
			if tc.wantFault {
				// The fault path's HTTP consequence is unchanged by this fix.
				if code := errMap.Code(wrapProvider(tc.err)); code != tc.wantFaultCode {
					t.Errorf("fault code = %d, want %d", code, tc.wantFaultCode)
				}
			}
			if tc.wantMiss {
				// A miss must not be reported through wrapProvider at all: that is the bug.
				if errors.Is(wrapProvider(tc.err), ErrNotFound) {
					t.Error("wrapProvider would not surface a miss as ErrNotFound, so the miss branch cannot rely on it")
				}
			}
		})
	}
}
