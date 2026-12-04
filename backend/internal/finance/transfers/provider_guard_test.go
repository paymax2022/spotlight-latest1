package transfers_test

// The transfers API used to copy `provider` from the request body straight into
// bank_transfers.provider / bank_transfer_recipients.provider (service.go:558 and
// service_ext.go:188 both did `strutil.Or(req.Provider, registry.Default())`), and
// nothing anywhere checked that name against the registry. So an authenticated
// caller could POST {"provider":"monnify"} — a rail removed from the codebase on
// 2026-12-02 (ADR-011 superseded) — and:
//
//   - bank_transfers accepts it: migration 20260819000000 leaves the CHECK as
//     provider IN ('paystack','monnify'), so the write succeeds;
//   - bank_transfer_recipients has NO check on the column at all, so any string
//     is storable;
//   - disbursement.failoverOrder then *skips* the unknown name, so the payout
//     still fires on Paystack — the row just keeps lying about which rail
//     handled it; and
//   - service.go:694 (`registry.ByName(bt.Provider)`) refuses to re-fire a payout
//     whose stored provider is unregistered, with money already debited to
//     suspense. A leg that dies between the provider call and the status UPDATE
//     therefore leaves a row that no retry can land.
//
// That is the last live Monnify write path, and it is the hole the contracts say
// does not exist: contracts/openapi.yaml:3576 promises "the API never writes it"
// and :3602 "the API accepts only paystack on write". These tests make those
// sentences true by construction. The refusal must happen BEFORE the registry is
// asked and before any DB call, which is what the zero-call assertions prove.

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"spotlight/backend/internal/finance/transfers"
	"spotlight/backend/internal/provider"
	"spotlight/backend/internal/provider/disbursement"
)

// paystackNamedProvider is registered under the one name production routes today.
// Every lookup fails on purpose: a request that reaches it has already passed the
// guard, so the tests can tell "refused" from "allowed and then unresolvable" by
// which sentinel and which call count they see.
type paystackNamedProvider struct{ calls *int }

func (p paystackNamedProvider) Name() string { return "paystack" }
func (p paystackNamedProvider) ListBanks(context.Context) ([]provider.Bank, error) {
	*p.calls++
	return nil, errors.New("paystack: offline in test")
}
func (p paystackNamedProvider) ResolveAccount(context.Context, string, string) (*provider.AccountResolution, error) {
	*p.calls++
	return nil, errors.New("paystack: offline in test")
}
func (p paystackNamedProvider) CreateTransferRecipient(context.Context, provider.RecipientRequest) (*provider.Recipient, error) {
	*p.calls++
	return nil, errors.New("paystack: offline in test")
}
func (p paystackNamedProvider) InitiatePayout(context.Context, provider.PayoutRequest) (*provider.PayoutResponse, error) {
	*p.calls++
	return nil, errors.New("paystack: offline in test")
}
func (p paystackNamedProvider) GetTransferStatus(context.Context, string) (*provider.PayoutStatus, error) {
	*p.calls++
	return nil, errors.New("paystack: offline in test")
}
func (p paystackNamedProvider) VerifyWebhookSignature([]byte, string) bool { return false }
func (p paystackNamedProvider) ParseWebhook([]byte) (*provider.WebhookEvent, error) {
	return nil, errors.New("paystack: offline in test")
}

func guardedService() (*transfers.Service, *int) {
	calls := 0
	reg := disbursement.NewRegistry(
		disbursement.Config{DefaultProvider: "paystack", FailoverEnabled: false},
		paystackNamedProvider{calls: &calls},
	)
	// Nil pool/ledger/tiers/pins: any code path that reaches them panics, so a
	// clean sentinel answer is itself proof the guard ran first.
	return transfers.NewService(nil, nil, nil, nil, reg), &calls
}

// The rail names this arc retired. Each must be refused, not silently swapped.
var retiredRails = []string{"monnify", "flutterwave", "squad"}

func TestProviderGuard_PureTable(t *testing.T) {
	names := []string{"paystack"}
	cases := []struct {
		preferred string
		want      bool
		why       string
	}{
		{"", true, "empty means use the registry default"},
		{"paystack", true, "registered rail"},
		{"monnify", false, "retired 2026-12-02, still readable on legacy rows"},
		{"flutterwave", false, "never wired"},
		{"squad", false, "never wired"},
		{"Paystack", false, "the registry map is case-sensitive; a near-miss must not persist"},
		{" paystack", false, "whitespace is not a normalization the API promises"},
		{"anything-else", false, "an invented name must not reach a column"},
	}
	for _, c := range cases {
		if got := transfers.ProviderIsRoutable(names, c.preferred); got != c.want {
			t.Errorf("ProviderIsRoutable(%v, %q) = %v, want %v (%s)", names, c.preferred, got, c.want, c.why)
		}
	}
	// A registry with nothing registered refuses every explicit name — the guard
	// must not treat an empty list as "allow anything".
	if transfers.ProviderIsRoutable(nil, "paystack") {
		t.Error("ProviderIsRoutable(nil, \"paystack\") = true, want false")
	}
	if !transfers.ProviderIsRoutable(nil, "") {
		t.Error("ProviderIsRoutable(nil, \"\") = false, want true (default is still the default)")
	}
}

func TestProviderGuard_RefusedRails(t *testing.T) {
	for _, rail := range retiredRails {
		svc, calls := guardedService()

		_, err := svc.SaveBeneficiary(context.Background(), "user-1", transfers.SaveBeneficiaryRequest{
			AccountNumber: "0123456789", BankCode: "058", Provider: rail,
		})
		if !errors.Is(err, transfers.ErrUnknownProvider) {
			t.Fatalf("SaveBeneficiary(provider=%q) = %v, want ErrUnknownProvider", rail, err)
		}
		if got := transfers.HTTPStatusForError(err); got != http.StatusBadRequest {
			t.Errorf("SaveBeneficiary(provider=%q): status = %d, want 400", rail, got)
		}
		if got := transfers.ErrorCode(err); got != "unknown_provider" {
			t.Errorf("SaveBeneficiary(provider=%q): code = %q, want unknown_provider", rail, got)
		}

		_, err = svc.ResolveAccount(context.Background(), transfers.ResolveAccountRequest{
			AccountNumber: "0123456789", BankCode: "058", Provider: rail,
		})
		if !errors.Is(err, transfers.ErrUnknownProvider) {
			t.Fatalf("ResolveAccount(provider=%q) = %v, want ErrUnknownProvider", rail, err)
		}

		if *calls != 0 {
			t.Fatalf("provider=%q: the guard let the request reach the provider %d time(s); a refused rail must be refused before any lookup", rail, *calls)
		}
	}
}

// A registered name still passes the guard: the answer becomes the 404
// lookup-miss sentinel (the offline test provider cannot resolve), which only
// happens on the far side of the guard. Without this case the suite would stay
// green if someone refused every provider name.
func TestProviderGuard_RegisteredRailStillPasses(t *testing.T) {
	svc, calls := guardedService()

	_, err := svc.SaveBeneficiary(context.Background(), "user-1", transfers.SaveBeneficiaryRequest{
		AccountNumber: "0123456789", BankCode: "058", Provider: "paystack",
	})
	if errors.Is(err, transfers.ErrUnknownProvider) {
		t.Fatalf("SaveBeneficiary(provider=\"paystack\") refused: %v", err)
	}
	if !errors.Is(err, transfers.ErrInvalidAccount) {
		t.Fatalf("SaveBeneficiary(provider=\"paystack\") = %v, want ErrInvalidAccount (guard passed, lookup failed)", err)
	}

	_, err = svc.ResolveAccount(context.Background(), transfers.ResolveAccountRequest{
		AccountNumber: "0123456789", BankCode: "058",
	})
	if errors.Is(err, transfers.ErrUnknownProvider) {
		t.Fatalf("ResolveAccount(provider=\"\") refused: %v — the empty default must stay accepted", err)
	}
	if *calls == 0 {
		t.Fatal("registered rail never reached the provider; the guard is refusing everything")
	}
}

// The money rails take the same field, and their bodies reach the ledger: an
// unregistered name must answer 400 instead of writing a row the retry path
// cannot route. The nil pool makes anything past the guard panic, so returning a
// sentinel is the proof.
func TestProviderGuard_MoneyRailsRefusedBeforeReserve(t *testing.T) {
	svc, _ := guardedService()

	_, err := svc.InitiateBankTransfer(context.Background(), "user-1", transfers.BankTransferRequest{
		AccountNumber: "0123456789", BankCode: "058", AmountKobo: 100_00,
		PIN: "1234", IdempotencyKey: "guard-bank-1", Provider: "monnify",
	})
	if !errors.Is(err, transfers.ErrUnknownProvider) {
		t.Fatalf("InitiateBankTransfer(provider=\"monnify\") = %v, want ErrUnknownProvider", err)
	}
	if got := transfers.HTTPStatusForError(err); got != http.StatusBadRequest {
		t.Errorf("InitiateBankTransfer: status = %d, want 400", got)
	}

	_, err = svc.InitiateBankToBank(context.Background(), "user-1", transfers.BankToBankRequest{
		AccountNumber: "0123456789", BankCode: "058", AmountKobo: 100_00,
		PIN: "1234", IdempotencyKey: "guard-b2b-1", Provider: "monnify",
	})
	if !errors.Is(err, transfers.ErrUnknownProvider) {
		t.Fatalf("InitiateBankToBank(provider=\"monnify\") = %v, want ErrUnknownProvider", err)
	}
}
