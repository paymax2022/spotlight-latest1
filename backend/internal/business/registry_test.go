package business

// Gates for the widened CAC surface (registry_lookup.go, registry_purchase.go,
// registry_apply.go, registry_task.go).
//
// These are the refusals the whole suite exists to guarantee, and each one is a fail-closed
// assertion rather than a happy path:
//
//   - an unwired or minimal provider must answer 503, never 200 with empty data and never a
//     fabricated registry record;
//   - a purchasable rail with no price row must refuse BEFORE a task row exists and before a
//     debit — the ordering is what makes "no half-state" true, and a nil repository is the
//     instrument that proves it (any earlier repo touch would panic here);
//   - an application id that is not yours must read exactly like an id that does not exist;
//   - a BVN/NIN or a base64 document must never reach the stored draft.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"spotlight/backend/internal/provider/cac"

	"github.com/gin-gonic/gin"
)

// minimalProvider implements ONLY the five-method BusinessRegistryProvider port, the shape a
// test stub or a third-party adapter has. It must never satisfy cac.VAS.
type minimalProvider struct{}

func (minimalProvider) Name() string { return "minimal-stub" }

func (minimalProvider) CheckNameAvailability(context.Context, string, string) (cac.Availability, error) {
	return cac.Availability{}, nil
}

func (minimalProvider) ReserveName(context.Context, string, cac.Applicant) (cac.Reservation, error) {
	return cac.Reservation{}, nil
}

func (minimalProvider) SubmitRegistration(context.Context, cac.RegistrationRequest) (cac.Submission, error) {
	return cac.Submission{}, nil
}

func (minimalProvider) GetRegistrationStatus(context.Context, string) (cac.RegistrationStatus, error) {
	return cac.RegistrationStatus{}, nil
}

func (minimalProvider) VerifyEntity(context.Context, string) (cac.EntityVerification, error) {
	return cac.EntityVerification{}, nil
}

var _ cac.BusinessRegistryProvider = minimalProvider{}

// ---------------------------------------------------------------- provider widening ----------

func TestMustVAS_RefusesAnythingButTheFullSurface(t *testing.T) {
	// The minimal port is a valid provider and must NOT widen.
	if v, ok := cac.AsVAS(minimalProvider{}); ok || v != nil {
		t.Fatalf("AsVAS(minimalProvider) = (%v,%v), want (nil,false)", v, ok)
	}
	if _, err := cac.MustVAS(minimalProvider{}); !errors.Is(err, cac.ErrUnavailable) {
		t.Fatalf("MustVAS(minimalProvider) err = %v, want cac.ErrUnavailable", err)
	}
	// Production with no CAC_API_KEY: cac.New fails closed to the disabled adapter, which the
	// sandboxed dev build widens and this does not.
	disabled := cac.New(cac.Config{})
	if disabled.Name() != cac.ProviderNameDisabled {
		t.Fatalf("cac.New(zero Config) = %q, want %q (AllowSandbox must default false)", disabled.Name(), cac.ProviderNameDisabled)
	}
	if _, ok := cac.AsVAS(disabled); ok {
		t.Fatal("the disabled provider must not advertise the VAS surface")
	}
	// Both real implementations do offer it, so the assertion above is a capability test and
	// not an interface that nothing can satisfy.
	sandbox := cac.New(cac.Config{AllowSandbox: true})
	if _, err := cac.MustVAS(sandbox); err != nil {
		t.Fatalf("MustVAS(sandbox) = %v, want the sandbox provider to implement the full surface", err)
	}
}

// TestRegistryError_KeepsTheThreeAnswersApart locks the read-plane classifier. "Not
// registered", "not configured" and "could not ask" must not collapse into one status: a
// merchant decides differently on each, and 404-vs-502 is the difference between closing the
// form and retrying it.
func TestRegistryError_KeepsTheThreeAnswersApart(t *testing.T) {
	cases := []struct {
		name   string
		in     error
		wantIs error
		wantOK int
	}{
		{"cac not found", fmt.Errorf("%w: RC1234567", cac.ErrNotFound), ErrNotFound, http.StatusNotFound},
		{"unconfigured", cac.ErrUnavailable, ErrProviderUnavailable, http.StatusServiceUnavailable},
		{"transport fault", errors.New("cac: dial tcp: connection refused"), ErrProvider, http.StatusBadGateway},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := registryError(tc.in)
			if !errors.Is(got, tc.wantIs) {
				t.Fatalf("registryError(%v) = %v, want %v", tc.in, got, tc.wantIs)
			}
			if code := errMap.Code(got); code != tc.wantOK {
				t.Fatalf("errMap code = %d, want %d", code, tc.wantOK)
			}
		})
	}
	// A nil provider is a configuration fact too — never a 200.
	if _, err := NewService(Deps{}).vas(); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("vas() with no provider = %v, want ErrProviderUnavailable", err)
	}
}

func TestReadRails_FailClosedWhenTheProviderIsNotWidened(t *testing.T) {
	s := NewService(Deps{Provider: minimalProvider{}})
	ctx := context.Background()
	calls := map[string]func() error{
		"RegistryLookup":      func() error { _, err := s.RegistryLookup(ctx, "RC1234567", "company"); return err },
		"RegistryLookupByTIN": func() error { _, err := s.RegistryLookupByTIN(ctx, "00123456789"); return err },
		"Affiliates": func() error {
			_, err := s.AffiliatesByIDentity(ctx, AffiliateSearch{FirstName: "A", LastName: "B"})
			return err
		},
		"Companies":          func() error { _, err := s.CompaniesByName(ctx, CompanySearch{Name: "acme"}); return err },
		"LineOfBusiness":     func() error { _, err := s.LineOfBusiness(ctx, "RC1234567", "company"); return err },
		"OutstandingYears":   func() error { _, err := s.OutstandingYears(ctx, "RC1234567", "company"); return err },
		"FilingYears":        func() error { _, err := s.FilingYears(ctx, "RC1234567", "company"); return err },
		"AnnualReturnsQuote": func() error { _, err := s.AnnualReturnsQuote(ctx, "RC1234567", "company"); return err },
		"PurchasableRail": func() error {
			_, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{ServiceKey: PriceKeyVRCCompany, RCNumber: "VRC1"})
			return err
		},
		"CreateApplication": func() error {
			_, err := s.CreateApplication(ctx, "u1", EngineBN, map[string]any{"businessName": "x"})
			return err
		},
	}
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			err := call()
			// Purchase/apply reach their own earlier gates (price, repository); a rail that
			// refuses for a DIFFERENT reason still refuses, so only assert non-success here and
			// pin the provider contract where the provider is the first check.
			if err == nil {
				t.Fatal("rail succeeded with an unwidened provider — it fabricated an answer")
			}
			if !errors.Is(err, ErrProviderUnavailable) && !errors.Is(err, ErrPriceNotConfigured) &&
				!errors.Is(err, ErrNotFound) && !errors.Is(err, ErrValidation) {
				t.Fatalf("unexpected refusal %v", err)
			}
			if errors.Is(err, ErrProviderUnavailable) && errMap.Code(err) != http.StatusServiceUnavailable {
				t.Fatalf("provider refusal mapped to %d, want 503", errMap.Code(err))
			}
		})
	}
}

// --------------------------------------------------------------------------- purchase -------

func TestPurchase_GatesRunBeforeAnyRowOrDebit(t *testing.T) {
	// repo == nil and ledger == nil: any code path that touches either panics, so a clean
	// refusal on every case below IS the ordering proof.
	s := NewService(Deps{Provider: minimalProvider{}})
	ctx := context.Background()

	t.Run("unknown service key is 422 and names the priced set", func(t *testing.T) {
		_, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{ServiceKey: "certificate_download", RCNumber: "RC1"})
		if !errors.Is(err, ErrValidation) {
			t.Fatalf("err = %v, want ErrValidation", err)
		}
		if errMap.Code(err) != http.StatusUnprocessableEntity {
			t.Fatalf("code = %d, want 422", errMap.Code(err))
		}
		for _, k := range PremiumServiceKeys() {
			if !strings.Contains(err.Error(), k) {
				t.Fatalf("refusal must list purchasable keys, %q missing from: %v", k, err)
			}
		}
	})

	t.Run("registration keys are not one-call purchases", func(t *testing.T) {
		for _, k := range []string{PriceKeyBN, PriceKeyLLC, PriceKeyDefault} {
			if _, ok := premiumRails[k]; ok {
				t.Errorf("%q must not be purchasable: registrations are billed by SubmitApplication", k)
			}
			if _, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{ServiceKey: k, RCNumber: "RC1"}); !errors.Is(err, ErrValidation) {
				t.Errorf("Purchase(%q) err = %v, want ErrValidation", k, err)
			}
		}
	})

	t.Run("missing Idempotency-Key is 400", func(t *testing.T) {
		_, err := s.Purchase(ctx, "u1", "   ", PurchaseInput{ServiceKey: PriceKeyVRCCompany, RCNumber: "RC1"})
		if !errors.Is(err, ErrMissingIdemKey) {
			t.Fatalf("err = %v, want ErrMissingIdemKey", err)
		}
		if errMap.Code(err) != http.StatusBadRequest {
			t.Fatalf("code = %d, want 400", errMap.Code(err))
		}
	})

	t.Run("no subject is 422", func(t *testing.T) {
		_, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{ServiceKey: PriceKeyVRCCompany})
		if !errors.Is(err, ErrValidation) {
			t.Fatalf("err = %v, want ErrValidation", err)
		}
		if !strings.Contains(strings.ToLower(err.Error()), "rcnumber") {
			t.Errorf("refusal %v must name rcNumber", err)
		}
	})

	t.Run("annual returns refuse an empty filing list", func(t *testing.T) {
		_, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{ServiceKey: PriceKeyAnnualReturnsFiling, RCNumber: "RC1"})
		if !errors.Is(err, ErrValidation) {
			t.Fatalf("err = %v, want ErrValidation (nothing to file)", err)
		}
		if !strings.Contains(err.Error(), "financialYear") {
			t.Errorf("refusal %v must tell the client to read the outstanding years first", err)
		}
		if _, err := s.Purchase(ctx, "u1", "key-1", PurchaseInput{
			ServiceKey: PriceKeyAnnualReturnsFiling, RCNumber: "RC1",
			Filings: []AnnualReturnYear{{FinancialYear: "  "}},
		}); !errors.Is(err, ErrValidation) {
			t.Fatalf("blank financialYear err = %v, want ErrValidation", err)
		}
	})

	t.Run("an unpriced rail is 503 and leaves nothing behind", func(t *testing.T) {
		for _, key := range PremiumServiceKeys() {
			_, err := s.Purchase(ctx, "u1", "key-"+key, PurchaseInput{
				ServiceKey: key, RCNumber: "RC1234567",
				Filings: []AnnualReturnYear{{FinancialYear: "2024"}},
			})
			if !errors.Is(err, ErrPriceNotConfigured) {
				t.Errorf("Purchase(%s) err = %v, want ErrPriceNotConfigured", key, err)
				continue
			}
			if code := errMap.Code(err); code != http.StatusServiceUnavailable {
				t.Errorf("Purchase(%s) code = %d, want 503", key, code)
			}
		}
	})
}

func TestPremiumRefs_AreDeterministicAndDistinct(t *testing.T) {
	// Determinism is the replay mechanism: FindTaskByFeeRef looks the row up by the first of
	// these, so a random suffix would turn every retry into a second charge.
	if a, b := premiumFeeRef("key-1"), premiumFeeRef(" key-1 "); a != b {
		t.Errorf("premiumFeeRef must be whitespace-stable: %q vs %q", a, b)
	}
	if premiumFeeRef("key-1") == premiumPlatformRef("key-1") {
		t.Fatal("the two legs of one purchase cannot share a ledger reference")
	}
	// The registration refs come from the task id, the purchase refs from the caller's key:
	// two different replay handles, and they must stay visibly distinct in the ledger.
	cacReg, platReg := taskFeeRefs("t1")
	cacReg2, _ := taskFeeRefs("t2")
	if cacReg == platReg {
		t.Fatal("the two legs of one registration cannot share a ledger reference")
	}
	if cacReg == cacReg2 {
		t.Fatal("fee references must not collide across tasks")
	}
	if cacReg == premiumFeeRef("key-1") || platReg == premiumPlatformRef("key-1") {
		t.Fatal("a registration ref must not equal a purchase ref")
	}
	if strings.HasPrefix(cacReg, "cac_service_fee:") {
		t.Fatalf("registration ref %q looks like a purchase ref", cacReg)
	}
}

func TestTaskDone_DecidesReplayNotRecall(t *testing.T) {
	done := []string{TaskSubmitted, TaskApproved, TaskDelivered, TaskAwaitingQuery, TaskRejected}
	for _, st := range done {
		if !taskDone(&RegistryTask{Status: st}) {
			t.Errorf("status %q must count as answered (a replay must not spend at CAC again)", st)
		}
	}
	// 'paid' and 'failed' are the two states with no recorded answer, and a debit already
	// behind them — exactly the ones worth retrying against the same key.
	for _, st := range []string{TaskDraft, TaskPaid, TaskInProgress, TaskFailed, TaskCancelled} {
		if taskDone(&RegistryTask{Status: st}) {
			t.Errorf("status %q must stay retryable", st)
		}
	}
}

func TestReceiptOf_ReservesDocumentURLsAndNeverBytes(t *testing.T) {
	task := &RegistryTask{ID: "t1", Status: TaskDelivered, Payload: map[string]any{
		"result": map[string]any{"document": map[string]any{
			"url": "https://cdn.example/cert.pdf", "fileName": "cert.pdf",
			"mimeType": "application/pdf", "base64": "QUJD",
		}},
	}}
	rec := receiptOf(task, true)
	if rec == nil || rec.Document == nil {
		t.Fatal("a delivered document purchase must re-serve its document")
	}
	if rec.Document.Base64 != "" {
		t.Fatal("a replay cannot return bytes that were deliberately never stored")
	}
	if rec.Document.URL == "" || !rec.Replayed {
		t.Fatalf("receipt = %+v, want the stored url and replayed=true", rec)
	}
	// Paid with no answer recorded must not pretend to be a receipt.
	if r := receiptOf(&RegistryTask{Status: TaskPaid}, true); r.Data != nil || r.Document != nil {
		t.Errorf("unanswered task produced %+v", r)
	}
}

// ------------------------------------------------------------------------ ownership ---------

func TestTaskRoutes_ReportNotFoundForForeignAndMalformedIdsAlike(t *testing.T) {
	// repo == nil is the strictest version of "not yours": every task read must answer the
	// same 404 whether the id is a well-formed UUID belonging to someone else or nonsense. A
	// 403 for one shape and a 404 for the other makes the API an id-existence oracle.
	s := NewService(Deps{Provider: minimalProvider{}})
	ctx := context.Background()
	foreign := "5f0f8950-9a3b-4a1e-9d2c-7b1c2d3e4f50"
	for _, id := range []string{foreign, "does-not-exist", "", "1"} {
		if _, err := s.Application(ctx, "u1", id); !errors.Is(err, ErrNotFound) {
			t.Errorf("Application(%q) err = %v, want ErrNotFound", id, err)
		}
		if _, err := s.PatchApplication(ctx, "u1", id, map[string]any{"a": 1}); !errors.Is(err, ErrNotFound) {
			t.Errorf("PatchApplication(%q) err = %v, want ErrNotFound", id, err)
		}
		if _, err := s.RunStep(ctx, "u1", id, "validate", nil); !errors.Is(err, ErrNotFound) {
			t.Errorf("RunStep(%q) err = %v, want ErrNotFound", id, err)
		}
		if _, err := s.SubmitApplication(ctx, "u1", id, "key-1", nil); !errors.Is(err, ErrNotFound) {
			t.Errorf("SubmitApplication(%q) err = %v, want ErrNotFound", id, err)
		}
		if errMap.Code(ErrNotFound) != http.StatusNotFound {
			t.Fatal("the task refusal must be a 404")
		}
	}
}

// ------------------------------------------------------------------- PII in the draft -------

func TestSanitizeDraft_MasksIdentityNumbersAndDropsFilesAndServerKeys(t *testing.T) {
	in := map[string]any{
		"businessName":        "Acme Trading",
		"bvn":                 "12345678901",
		"nin":                 "AB1234567",
		"signatory":           map[string]any{"identityNumber": "9988776655", "name": "Ada"},
		"MeansOfID":           "iVBORw0KGgoAAAANSUhEUg==",
		"passport":            strings.Repeat("A", 4096),
		"supporting_document": "data:application/pdf;base64,JVBERi0xLjQ=",
		"result":              map[string]any{"forged": true},
		"feeBreakdown":        map[string]any{"totalKobo": float64(1)},
		"application":         map[string]any{"nested": true},
		"steps":               []any{"forged"},
		"huge":                strings.Repeat("x", draftMaxString+1),
	}
	out, err := sanitizeDraft(in)
	if err != nil {
		t.Fatalf("sanitizeDraft: %v", err)
	}
	if got := out["bvn"]; got != "*******8901" {
		t.Errorf("bvn = %v, want the masked tail only", got)
	}
	// maskTail keeps the LAST FOUR characters and stars the rest: enough for a human to match a
	// row, not enough to use the number.
	for _, tc := range []struct{ in, want string }{{"12345678901", "*******8901"}, {"AB1234567", "*****4567"}} {
		if got := maskTail(tc.in); got != tc.want {
			t.Errorf("maskTail(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if got := out["nin"]; got != "*****4567" {
		t.Errorf("nin = %v, want %q", got, "*****4567")
	}
	sig, _ := out["signatory"].(map[string]any)
	if sig == nil || sig["identityNumber"] != "******6655" {
		t.Errorf("nested identityNumber = %v, want %q", sig, "******6655")
	}
	if sig != nil && sig["name"] != "Ada" {
		t.Errorf("ordinary nested fields must survive sanitising, got %v", sig["name"])
	}
	for _, k := range []string{"MeansOfID", "passport", "supporting_document"} {
		if out[k] != fileOmittedMarker {
			t.Errorf("%s = %v, want %q", k, out[k], fileOmittedMarker)
		}
	}
	if out["huge"] != oversizedMarker {
		t.Errorf("oversized string = %v, want %q", out["huge"], oversizedMarker)
	}
	for _, k := range []string{"result", "feeBreakdown", "application", "steps"} {
		if _, present := out[k]; present {
			t.Errorf("server-owned key %q reached the stored draft — a client could fabricate 'paid'", k)
		}
	}
	// The point of the whole exercise: no raw identity digit sequence survives anywhere.
	raw, _ := json.Marshal(out)
	for _, leak := range []string{"12345678901", "9988776655", "iVBORw0KGgo"} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("draft payload still contains %q", leak)
		}
	}
}

func TestSanitizeDraft_RefusesUnboundedNesting(t *testing.T) {
	deep := map[string]any{}
	cur := deep
	for i := 0; i < draftMaxDepth+2; i++ {
		next := map[string]any{}
		cur["child"] = next
		cur = next
	}
	if _, err := sanitizeDraft(deep); !errors.Is(err, ErrValidation) {
		t.Fatalf("deeply nested draft err = %v, want ErrValidation", err)
	}
	// Arrays are bounded the same way — a 10 MB list is a DoS, not a form field.
	if _, err := sanitizeValue([]any{map[string]any{"a": 1}}, 0); err != nil {
		t.Fatalf("shallow array must pass: %v", err)
	}
}

// TestSubmitGate_PlaceholderDocumentsAreNotAFiling is the money-side half of the document rule.
// sanitizeDraft replaces every file field with "[omitted:file]", so a business-name draft read back
// from its own row can only ever hold a placeholder — and SubmitApplication calls this BEFORE the
// debit, so the answer is a named 422 rather than ₦20,000 spent on a submission CAC must reject.
func TestSubmitGate_PlaceholderDocumentsAreNotAFiling(t *testing.T) {
	realDoc := map[string]any{"proprietor": map[string]any{
		"passport":  strings.Repeat("A", 512),
		"signature": "data:image/png;base64,AAAA",
	}}
	if err := requireProprietorDocs(realDoc); err != nil {
		t.Fatalf("a draft carrying real bytes must pass: %v", err)
	}

	cases := []struct {
		name   string
		merged map[string]any
		field  string // the key the refusal must name, when one is missing
	}{
		{"no proprietor", map[string]any{"proposedName": "ACME"}, "proprietor"},
		{"proprietor not an object", map[string]any{"proprietor": "ACME"}, "proprietor"},
		{"never attached", map[string]any{"proprietor": map[string]any{"passport": "abc", "signature": ""}}, "proprietor.signature"},
		{"sanitize marker", map[string]any{"proprietor": map[string]any{"passport": fileOmittedMarker, "signature": fileOmittedMarker}}, "proprietor.passport"},
		{"oversize marker", map[string]any{"proprietor": map[string]any{"passport": oversizedMarker, "signature": strings.Repeat("B", 64)}}, "proprietor.passport"},
	}
	for _, tc := range cases {
		err := requireProprietorDocs(tc.merged)
		if !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v, want ErrValidation", tc.name, err)
			continue
		}
		// The message has to name the field: a member reading "invalid request" cannot tell which
		// photograph the app lost.
		if !strings.Contains(err.Error(), tc.field) {
			t.Errorf("%s: refusal %q does not name %q", tc.name, err, tc.field)
		}
	}

	// Conditional documents stay optional, or this gate would refuse filings CAC accepts.
	if err := requireProprietorDocs(map[string]any{"proprietor": map[string]any{
		"passport": "AAAA", "signature": "BBBB", "meansOfId": nil,
	}}); err != nil {
		t.Errorf("an absent meansOfId must not block the filing: %v", err)
	}
}

// ------------------------------------------------------------------------ LP / LLP ----------

// TestCreateApplication_RefusesPartnershipsBeforeAnyWrite is the ₦100,000 guard. LP/LLP are
// lookup-only in the documented API, so a draft that looked registrable would take the fee at
// submit and then fail at CAC. repo is nil here: the refusal must land before the insert.
func TestCreateApplication_RefusesPartnershipsBeforeAnyWrite(t *testing.T) {
	s := NewService(Deps{Provider: minimalProvider{}})
	for _, ct := range []string{"lp", "LP", "limited_partnership", "Limited Partnership", "llp", "limited_liability_partnership"} {
		_, err := s.CreateApplication(context.Background(), "u1", EngineLLC, map[string]any{"companyType": ct, "companyName": "X"})
		if !errors.Is(err, ErrValidation) {
			t.Fatalf("companyType %q: err = %v, want ErrValidation", ct, err)
		}
		if !strings.Contains(err.Error(), "looked up") {
			t.Errorf("companyType %q: refusal %v must tell the member LP/LLP are readable", ct, err)
		}
	}
	// A legitimate type reaches the repository (nil here), never the partnership refusal.
	if _, err := s.CreateApplication(context.Background(), "u1", EngineLLC, map[string]any{"companyType": "private_company"}); errors.Is(err, ErrValidation) {
		t.Fatalf("private_company must not be refused as a partnership: %v", err)
	}
	// " BN " normalises to a real engine, so it must get past the validation gate (and stop at
	// the unwired store): casing and padding are not a reason to refuse a merchant.
	if _, err := s.CreateApplication(context.Background(), "u1", " BN ", map[string]any{"businessName": "x"}); errors.Is(err, ErrValidation) {
		t.Errorf(`engine " BN " must normalise, not refuse: %v`, err)
	}
	// Only bn/llc are application engines; document rails are purchases.
	for _, eng := range []string{EngineAnnual, EngineVRC, EngineLookup, "", PriceKeyBN} {
		if _, err := s.CreateApplication(context.Background(), "u1", eng, nil); !errors.Is(err, ErrValidation) {
			t.Errorf("engine %q: err = %v, want ErrValidation", eng, err)
		}
	}
}

func TestCompanyTypeFor(t *testing.T) {
	cases := []struct {
		in      map[string]any
		want    cac.CompanyType
		wantErr bool
	}{
		{map[string]any{}, cac.CompanyPrivateLimitedByShares, false},
		{map[string]any{"companyType": "public_company_limited_by_shares"}, cac.CompanyPublicLimitedByShares, false},
		{map[string]any{"companyType": "public unlimited company"}, cac.CompanyPublicUnlimited, false},
		{map[string]any{"companyType": "public_company"}, "", true},
		{map[string]any{"companyType": "PRIVATE COMPANY LIMITED BY SHARES"}, cac.CompanyPrivateLimitedByShares, false},
		{map[string]any{"companyType": "limited_partnership"}, "", true},
		{map[string]any{"companyType": "unlimited"}, "", true},
	}
	for _, tc := range cases {
		got, err := companyTypeFor(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("companyTypeFor(%v) = %q, want a refusal", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("companyTypeFor(%v) err = %v", tc.in, err)
		}
		if got != tc.want {
			t.Errorf("companyTypeFor(%v) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestBoundedIntField is the generate_objects count gate. A draft field that sizes an upstream
// generation (and, on the sandbox twin, a make()) must be refused rather than clamped: "count":
// 1e9 from a form is a client bug or an attack, and silently filing 25 objects for someone who
// asked for a billion is a wrong answer that still costs ₦100,000 to submit.
func TestBoundedIntField(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   map[string]any
		want int
	}{
		{"absent uses the default", map[string]any{}, defaultObjectCount},
		{"null uses the default", map[string]any{"count": nil}, defaultObjectCount},
		{"one", map[string]any{"count": float64(1)}, 1},
		{"ceiling is inclusive", map[string]any{"count": float64(cac.MaxObjectsToGenerate)}, cac.MaxObjectsToGenerate},
	} {
		got, err := boundedIntField(tc.in, "count", defaultObjectCount, cac.MaxObjectsToGenerate)
		if err != nil {
			t.Errorf("%s: err = %v, want %d", tc.name, err, tc.want)
		}
		if got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
	for _, tc := range []struct {
		name string
		in   any
	}{
		{"zero", float64(0)},
		{"negative", float64(-5)},
		{"above the ceiling", float64(cac.MaxObjectsToGenerate + 1)},
		{"astronomical", 1e12},
		{"fractional", 2.5},
		{"a string", "3"},
		{"a bool", true},
	} {
		_, err := boundedIntField(map[string]any{"count": tc.in}, "count", defaultObjectCount, cac.MaxObjectsToGenerate)
		if !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v, want ErrValidation (422)", tc.name, err)
		}
		if err != nil && !strings.Contains(err.Error(), "count") {
			t.Errorf("%s: refusal %q must name the field the client sent", tc.name, err)
		}
	}
	// The step refuses before the provider is consulted, so a hostile count never reaches an
	// allocation at all. provider is the sandbox twin: had the refusal not landed, this call would
	// have generated objects instead of erroring.
	s := NewService(Deps{Provider: cac.New(cac.Config{AllowSandbox: true})})
	v, err := cac.MustVAS(s.provider)
	if err != nil {
		t.Fatalf("sandbox must widen to VAS: %v", err)
	}
	if _, _, _, err := s.runLLCStep(context.Background(), v, &RegistryTask{}, "generate_objects",
		map[string]any{"count": float64(1e12), "natureOfBusiness": []any{"software"}}); !errors.Is(err, ErrValidation) {
		t.Errorf("runLLCStep(generate_objects, 1e12) err = %v, want ErrValidation", err)
	}
	// And a legal draft still works end to end on the sandbox.
	data, _, _, err := s.runLLCStep(context.Background(), v, &RegistryTask{}, "generate_objects",
		map[string]any{"count": float64(4), "natureOfBusiness": []any{"software"}})
	if err != nil {
		t.Fatalf("legal count refused: %v", err)
	}
	if len(data.(cac.GeneratedObjects).ObjectsOfMem) != 4 {
		t.Errorf("got %+v, want 4 objects", data)
	}
}

func TestShareInput(t *testing.T) {
	// First registration may omit the price (CAC's default 1 × ₦1 structure).
	if _, err := shareInput(map[string]any{}, "ref", false); err != nil {
		t.Errorf("initial share registration without pricePerShare: %v", err)
	}
	// Any count change must carry a price, or the allotment CAC books is not the one the
	// merchant paid for.
	_, err := shareInput(map[string]any{"ordinaryIssuedShare": float64(100)}, "ref", true)
	if !errors.Is(err, ErrValidation) {
		t.Fatalf("update without pricePerShare err = %v, want ErrValidation", err)
	}
	if _, err := shareInput(map[string]any{"ordinaryIssuedShare": float64(100), "pricePerShare": float64(1)}, "ref", true); err != nil {
		t.Errorf("update with pricePerShare: %v", err)
	}
	if _, err := shareInput(map[string]any{"preferenceIssuedShare": float64(-1)}, "ref", false); !errors.Is(err, ErrValidation) {
		t.Errorf("negative share count err = %v, want ErrValidation", err)
	}
}

// --------------------------------------------------------------------------- catalog --------

func TestPremiumRails_MapIsSelfConsistent(t *testing.T) {
	engines := map[string]bool{EngineBN: true, EngineLLC: true, EngineAnnual: true, EngineVRC: true, EngineLookup: true}
	statuses := map[string]bool{TaskDraft: true, TaskInProgress: true, TaskAwaitingQuery: true, TaskPaid: true,
		TaskSubmitted: true, TaskApproved: true, TaskDelivered: true, TaskRejected: true, TaskFailed: true, TaskCancelled: true}
	for key, rail := range premiumRails {
		if !priceKeyRE.MatchString(key) {
			t.Errorf("service key %q would be rejected by the pricing table CHECK", key)
		}
		if premiumLabels[key] == "" {
			t.Errorf("%q has no console label — an admin cannot price what the UI cannot name", key)
		}
		if !engines[rail.engine] {
			t.Errorf("%q: engine %q is outside the tasks table CHECK allowlist", key, rail.engine)
		}
		if !statuses[rail.terminal] {
			t.Errorf("%q: terminal status %q is outside the tasks table CHECK allowlist", key, rail.terminal)
		}
	}
	// Every brief requirement has a rail. This list is the user's request, verbatim enough to
	// be the acceptance criterion.
	for _, key := range []string{
		PriceKeySingleService, PriceKeyStatusReport, PriceKeyGenerateTin, PriceKeyAnnualReturnsFiling,
		PriceKeyVRCCompany, PriceKeyVRCAffiliates, PriceKeyVRCShareCapital, PriceKeyVRCShareDistrib,
		PriceKeyVRCCharges, PriceKeyVRCWindingUp, PriceKeyVRCCertificate, PriceKeyVRCStatusReport,
	} {
		if _, ok := premiumRails[key]; !ok {
			t.Errorf("required rail %q is missing from premiumRails", key)
		}
	}
}

// TestTaskVocabulary_MatchesTheMigrationCHECK reads the engine and status allowlists out of the
// tasks migration itself, the way TestSeedMigrationStillMatchesTheGoMirror reads the prices seed.
// The maps inside TestPremiumRails_MapIsSelfConsistent are Go constants, so they can only prove
// the code is internally consistent; this proves the DATABASE agrees. A row whose engine is
// outside the SQL list is an INSERT that fails at runtime — the honest symptom is a 500 on submit,
// which no unit test of the Go map would ever show.
func TestTaskVocabulary_MatchesTheMigrationCHECK(t *testing.T) {
	path := filepath.Join("..", "..", "..", "supabase", "migrations", "20272500000001_business_registry_tasks.sql")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("migration file not reachable from this checkout (%v) — the SQL allowlists are untested here", err)
	}
	sql := string(raw)
	in := func(column string) []string {
		m := regexp.MustCompile(`(?s)CHECK\s*\(\s*` + column + `\s+IN\s*\(([^)]*)\)`).FindStringSubmatch(sql)
		if m == nil {
			t.Fatalf("no CHECK (%s IN ...) parsed from %s — the constraint changed shape, fix this test before trusting it", column, path)
		}
		var out []string
		for _, q := range regexp.MustCompile(`'([a-z_]+)'`).FindAllStringSubmatch(m[1], -1) {
			out = append(out, q[1])
		}
		if len(out) == 0 {
			t.Fatalf("CHECK (%s IN ...) parsed but held no quoted values", column)
		}
		return out
	}
	assertSameSet := func(label string, fromSQL, fromGo []string) {
		have := map[string]bool{}
		for _, v := range fromSQL {
			have[v] = true
		}
		want := map[string]bool{}
		for _, v := range fromGo {
			want[v] = true
		}
		for _, v := range fromGo {
			if !have[v] {
				t.Errorf("Go engine constant %q is NOT in the SQL CHECK — a task using it would fail its INSERT", v)
			}
		}
		for _, v := range fromSQL {
			if !want[v] {
				t.Errorf("SQL CHECK allows %s %q but no Go constant names it — the table is wider than the code", label, v)
			}
		}
		if len(fromSQL) != len(fromGo) {
			t.Errorf("%s vocabulary differs: SQL lists %d values, Go declares %d", label, len(fromSQL), len(fromGo))
		}
	}
	assertSameSet("engine", in("engine"), []string{EngineBN, EngineLLC, EngineAnnual, EngineVRC, EngineLookup})
	assertSameSet("status", in("status"), []string{TaskDraft, TaskInProgress, TaskAwaitingQuery, TaskPaid,
		TaskSubmitted, TaskApproved, TaskDelivered, TaskRejected, TaskFailed, TaskCancelled})

	// The service_key pattern must accept the keys the dispatch table can emit, and the partial
	// unique index must cover exactly the two multi-step registration engines.
	if !regexp.MustCompile(`service_key\s+text\s+NOT NULL\s+CHECK \(service_key ~ '\^\[a-z0-9_\]\{1,64\}\$'\)`).MatchString(sql) {
		t.Error("service_key CHECK no longer reads ^[a-z0-9_]{1,64}$ — re-check priceKeyRE against it")
	}
	for _, key := range append(PremiumServiceKeys(), PriceKeyBN, PriceKeyLLC, PriceKeyDefault) {
		if !priceKeyRE.MatchString(key) {
			t.Errorf("%q would be rejected by the tasks table service_key CHECK", key)
		}
	}
	uniqueOn := regexp.MustCompile(`(?s)CREATE UNIQUE INDEX[^;]*?WHERE provider_ref IS NOT NULL AND provider_ref <> '' AND engine IN \(([^)]*)\)`).FindStringSubmatch(sql)
	if uniqueOn == nil {
		t.Fatal("the per-engine unique index on provider_ref is gone — a retried submit could mint a second CAC application and a second debit")
	}
	for _, want := range []string{"'bn'", "'llc'"} {
		if !strings.Contains(uniqueOn[1], want) {
			t.Errorf("unique index does not cover engine %s", want)
		}
	}
	if strings.Contains(uniqueOn[1], "'vrc'") {
		t.Error("the unique index covers the document engines — buying the same certificate twice is legitimate")
	}
	// Ownership must be enforced in the table, not only in the query.
	if !regexp.MustCompile(`user_id\s+uuid\s+NOT NULL\s+REFERENCES auth\.users\(id\) ON DELETE CASCADE`).MatchString(sql) {
		t.Error("user_id is no longer a NOT NULL FK to auth.users — orphaned tasks would outlive their owner")
	}
}

func TestPricingCatalog_ListsEveryPriceableKey(t *testing.T) {
	s := NewService(Deps{}) // no repo → no stored rows, which is the honest state of a fresh DB
	rows, err := s.PricingCatalog(context.Background())
	if err != nil {
		t.Fatalf("PricingCatalog: %v", err)
	}
	byKey := map[string]PricingCatalogRow{}
	for _, r := range rows {
		byKey[r.ServiceKey] = r
	}
	// The three seeded registration keys are always resolvable (default fall-through), so the
	// console must not nag about them; the twelve premium rails are strict and every one of them
	// needs a price before it can be bought.
	for _, k := range []string{PriceKeyBN, PriceKeyLLC, PriceKeyDefault} {
		r, ok := byKey[k]
		if !ok {
			t.Fatalf("catalog is missing registration key %q", k)
		}
		if r.Kind != "registration" || r.NeedsPrice {
			t.Errorf("%q = %+v, want kind=registration needsPrice=false", k, r)
		}
	}
	if len(rows) != 3+len(PremiumServiceKeys()) {
		t.Errorf("catalog has %d rows, want %d", len(rows), 3+len(PremiumServiceKeys()))
	}
	for _, k := range PremiumServiceKeys() {
		r, ok := byKey[k]
		if !ok {
			t.Fatalf("catalog is missing premium key %q", k)
		}
		if r.Kind != "premium" || !r.NeedsPrice || r.HasPrice {
			t.Errorf("%q = %+v, want kind=premium needsPrice=true hasPrice=false", k, r)
		}
		if r.Label == k {
			t.Errorf("%q fell back to its key as a label", k)
		}
	}
}

// ------------------------------------------------------------ entity type vocabulary --------

func TestVASEntityTypeForAndLPFamily(t *testing.T) {
	cases := []struct {
		in        string
		want      cac.VASEntityType
		wantLPish bool
	}{
		{"business_name", cac.VASBusinessName, false},
		{"BN", cac.VASBusinessName, false},
		{"lp", cac.VASLimitedPartnership, true},
		{"limited partnership", cac.VASCompany, false},
		{"LLP", cac.VASLimitedLiabilityPartnership, true},
		{"incorporated_trustee", cac.VASIncorporatedTrustee, false},
		{"", cac.VASCompany, false},
		{"RC1234567", cac.VASCompany, false},
	}
	for _, tc := range cases {
		got := VASEntityTypeFor(tc.in)
		if got != tc.want {
			t.Errorf("VASEntityTypeFor(%q) = %q, want %q", tc.in, got, tc.want)
		}
		if IsLPFamily(got) != tc.wantLPish {
			t.Errorf("IsLPFamily(%q) = %v, want %v", got, IsLPFamily(got), tc.wantLPish)
		}
	}
	// A number's shape must never pick the entity type: BN and RC numbers are not
	// distinguishable, and guessing would read the wrong CAC record.
	if VASEntityTypeFor("RC1234567") != cac.VASCompany || VASEntityTypeFor("BN1234567") != cac.VASCompany {
		t.Error("entity type must not be inferred from the number prefix")
	}
}

// ------------------------------------------------------------------ the money primitive -----

// TestPost_RefusesWhenTheMoneyServicesAreAbsent locks the one guard inside the module's single
// charge path. Every paid rail (BN, LLC, annual returns, the twelve document services) goes
// through post(), so a deployment that wired a pricing store without a wallet must refuse with
// 503 — not panic halfway through a CAC call that already took the merchant's data.
func TestPost_RefusesWhenTheMoneyServicesAreAbsent(t *testing.T) {
	svc := NewService(Deps{Provider: cac.New(cac.Config{})})
	err := svc.post(context.Background(), twoLegCharge{
		UserID: "u1", CACRef: "cac_registration_fee:task-1", PlatformRef: "cac_platform_fee:task-1",
		IdemKey: "idem-1",
		Price:   RegistryPrice{ServiceKey: "business_name_registration", PriceKobo: 2_000_000, PlatformFeeKobo: 300_000, IsActive: true},
	})
	if err == nil {
		t.Fatal("post() with no wallet or ledger returned nil — the real request would panic instead")
	}
	if !errors.Is(err, ErrProviderUnavailable) {
		t.Errorf("post() err = %v, want it to wrap ErrProviderUnavailable", err)
	}
	if code := errMap.Code(err); code != http.StatusServiceUnavailable {
		t.Errorf("errMap code = %d, want 503", code)
	}
}

// ----------------------------------------------------------------------------- routes -------

func TestRegistryRoutesAreMountedAndRefuseClosed(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	g := r.Group("/api/finance")
	Register(g, nil, RouteDeps{Provider: cac.New(cac.Config{})}) // disabled provider, no pool

	do := func(method, path string, body string, headers map[string]string) *httptest.ResponseRecorder {
		var req *http.Request
		if body == "" {
			req = httptest.NewRequest(method, path, nil)
		} else {
			req = httptest.NewRequest(method, path, strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("X-User-Id", "u1")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	cases := []struct {
		name   string
		method string
		path   string
		body   string
		head   map[string]string
		want   int
		assert func(t *testing.T, body string)
	}{
		{
			name:   "purchase without an idempotency key is refused before anything else",
			method: http.MethodPost, path: "/api/finance/business/registry/purchases",
			body: `{"serviceKey":"vrc_company","rcNumber":"RC1"}`, want: http.StatusBadRequest,
			assert: func(t *testing.T, b string) {
				if !strings.Contains(strings.ToLower(b), "idempotency-key") {
					t.Errorf("400 body %s must name the missing header", b)
				}
			},
		},
		{
			name:   "entity read on an unwired provider is 503, not an empty 200",
			method: http.MethodGet, path: "/api/finance/business/registry/entity?rc=RC1234567",
			want: http.StatusServiceUnavailable,
			assert: func(t *testing.T, b string) {
				if strings.Contains(b, "\"data\"") {
					t.Errorf("503 body %s must not carry a data envelope", b)
				}
			},
		},
		{
			name:   "affiliates read needs a name, not just a phone",
			method: http.MethodGet, path: "/api/finance/business/registry/affiliates?phone=08012345678",
			want: http.StatusUnprocessableEntity,
		},
		{
			name:   "a task id nobody owns is a 404",
			method: http.MethodGet, path: "/api/finance/business/registry/tasks/5f0f8950-9a3b-4a1e-9d2c-7b1c2d3e4f50",
			want: http.StatusNotFound,
		},
		{
			// Money route: the handler checks the header before the task is read, so a retry
			// without one cannot reach the debit even for a task that does exist.
			name:   "submit without the idempotency key is 400",
			method: http.MethodPost, path: "/api/finance/business/registry/tasks/5f0f8950-9a3b-4a1e-9d2c-7b1c2d3e4f50/submit",
			body: `{}`, want: http.StatusBadRequest,
			assert: func(t *testing.T, b string) {
				if !strings.Contains(strings.ToLower(b), "idempotency-key") {
					t.Errorf("400 body %s must name the missing header", b)
				}
			},
		},
		{
			name:   "submit with the key still cannot see a foreign task",
			method: http.MethodPost, path: "/api/finance/business/registry/tasks/5f0f8950-9a3b-4a1e-9d2c-7b1c2d3e4f50/submit",
			body: `{}`, head: map[string]string{"Idempotency-Key": "k1"}, want: http.StatusNotFound,
		},
		{
			name:   "an unknown purchase key is 422 even before the provider is asked",
			method: http.MethodPost, path: "/api/finance/business/registry/purchases",
			body: `{"serviceKey":"nope","rcNumber":"RC1"}`,
			head: map[string]string{"Idempotency-Key": "k1"},
			want: http.StatusUnprocessableEntity,
		},
		{
			name:   "the annual-returns quote is a read and needs no key",
			method: http.MethodGet, path: "/api/finance/business/registry/annual-returns/quote?rc=RC1",
			want: http.StatusServiceUnavailable,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := do(tc.method, tc.path, tc.body, tc.head)
			if w.Code != tc.want {
				t.Fatalf("%s %s = %d, want %d (body %s)", tc.method, tc.path, w.Code, tc.want, w.Body.String())
			}
			if tc.assert != nil {
				tc.assert(t, w.Body.String())
			}
		})
	}

	// Static routes must not be swallowed by the sibling /business/:id param route — this 404
	// is the task id, not "route not found", and gin would have panicked at Register otherwise.
	if w := do(http.MethodGet, "/api/finance/business/registry/tasks", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("GET /registry/tasks = %d, want 404 from the missing repository", w.Code)
	}
	if w := do(http.MethodGet, "/api/finance/business/registry/companies?name=acme", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Errorf("GET /registry/companies = %d, want 503 from the disabled provider", w.Code)
	}
}
