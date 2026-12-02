package app

import (
	"context"
	"errors"
	"testing"

	providerInterfaces "spotlight/backend/internal/provider"
)

type stubResolver struct {
	providerInterfaces.DisbursementProvider
	name  string
	err   error
	calls *int
}

func (s stubResolver) ResolveAccount(_ context.Context, bankCode, acct string) (*providerInterfaces.AccountResolution, error) {
	*s.calls++
	if s.err != nil {
		return nil, s.err
	}
	return &providerInterfaces.AccountResolution{AccountName: s.name, AccountNumber: acct, BankCode: bankCode}, nil
}

// TestNameEnquiryResolver_ResolvesViaPaystack proves the configured provider
// answers and its holder name is returned verbatim.
func TestNameEnquiryResolver_ResolvesViaPaystack(t *testing.T) {
	ctx := context.Background()
	var pCalls int
	paystack := stubResolver{name: "PAYSTACK NAME", calls: &pCalls}

	r := newNameEnquiryResolver(paystack)
	res, err := r.ResolveAccount(ctx, "057", "0123456789")
	if err != nil || res.AccountName != "PAYSTACK NAME" || pCalls != 1 {
		t.Fatalf("paystack must answer: res=%+v err=%v calls=%d", res, err, pCalls)
	}
}

// TestNameEnquiryResolver_BlankOrErrorIsNotAnAnswer proves a blank holder name or
// a provider error surfaces as an error — never a made-up name.
func TestNameEnquiryResolver_BlankOrErrorIsNotAnAnswer(t *testing.T) {
	ctx := context.Background()
	var calls int
	if _, err := newNameEnquiryResolver(stubResolver{err: errors.New("invalid bank code"), calls: &calls}).
		ResolveAccount(ctx, "50211", "0123456789"); err == nil {
		t.Fatal("a failing provider must surface an error")
	}
	if _, err := newNameEnquiryResolver(stubResolver{name: "  ", calls: &calls}).
		ResolveAccount(ctx, "057", "0123456789"); err == nil {
		t.Fatal("a blank account name must not count as an answer")
	}
}

// TestNameEnquiryResolver_SkipsNilProviderAndReportsNoProvider proves the nil-
// tolerance that lets a provider-less boot stand: a nil client yields no
// resolver at all (callers keep "no provider ⇒ no verification").
func TestNameEnquiryResolver_SkipsNilProviderAndReportsNoProvider(t *testing.T) {
	var pCalls int
	paystack := stubResolver{name: "PAYSTACK NAME", calls: &pCalls}

	if r := newNameEnquiryResolver(nil); r != nil {
		t.Fatal("no configured provider must give nil, not a mock")
	}
	// A single configured provider behind an unconfigured slot still resolves.
	if r := newNameEnquiryResolver(paystack); r == nil {
		t.Fatal("paystack alone should still resolve")
	}
}
