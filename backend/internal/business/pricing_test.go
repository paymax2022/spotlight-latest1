package business

// Registration pricing (migration 20272500000000). The requirement these tests lock is
// the merchant-facing one: ₦20,000 for a Business Name, ₦100,000 for an LLC, collected at
// the final submission step, editable by an admin without a deploy.
//
// The trap this package almost shipped: price_kobo is the WHOLE amount the merchant pays
// and platform_fee_kobo is a share carved OUT of it, whereas the pre-migration constants
// were ADDITIVE (fee + platform = total). A test that only checks "the debit happened"
// cannot tell those apart — both charge something. So these tests pin the arithmetic in
// both directions and read the seed literals straight out of the migration file.

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// seedRegistryPrices mirrors the INSERT in
// supabase/migrations/20272500000000_business_registry_prices.sql. TestSeedMigrationStill
// MatchesTheGoMirror proves the two have not drifted.
var seedRegistryPrices = []RegistryPrice{
	{ServiceKey: PriceKeyBN, Label: "Business Name registration", PriceKobo: 2_000_000, PlatformFeeKobo: 200_000},
	{ServiceKey: PriceKeyLLC, Label: "LLC (private company) registration", PriceKobo: 10_000_000, PlatformFeeKobo: 200_000},
	{ServiceKey: PriceKeyDefault, Label: "Business registration (other entity types)", PriceKobo: 1_700_000, PlatformFeeKobo: 200_000},
}

const nairaToKobo = 100

func pricePtr(v int64) *int64 { return &v }
func boolPtr(v bool) *bool    { return &v }

// TestSeedPrices_AreTheContractAmounts locks the two numbers the merchant is told, as
// NAIRA converted to kobo — so a change to either figure has to be a deliberate edit here
// with the requirement in hand, not a typo in a migration.
func TestSeedPrices_AreTheContractAmounts(t *testing.T) {
	byKey := map[string]RegistryPrice{}
	for _, p := range seedRegistryPrices {
		byKey[p.ServiceKey] = p
	}
	cases := []struct {
		key       string
		naira     int64
		wantTotal int64
	}{
		{PriceKeyBN, 20_000, 20_000 * nairaToKobo},    // ₦20,000 payable by the merchant
		{PriceKeyLLC, 100_000, 100_000 * nairaToKobo}, // ₦100,000 payable by the merchant
		// `default` reproduces the pre-migration pair exactly: ₦15,000 pass-through +
		// ₦2,000 platform = ₦17,000. Anything else silently re-prices every
		// incorporated_trustee registration on the day this lands.
		{PriceKeyDefault, 17_000, (15_000 + 2_000) * nairaToKobo},
	}
	for _, tc := range cases {
		p, ok := byKey[tc.key]
		if !ok {
			t.Fatalf("seed is missing service_key %q — the money path would fail closed with ErrPriceNotConfigured", tc.key)
		}
		if p.PriceKobo != tc.wantTotal {
			t.Errorf("%s: price_kobo = %d, want %d (₦%s)", tc.key, p.PriceKobo, tc.wantTotal, strconv.FormatInt(tc.naira, 10))
		}
		if p.PlatformFeeKobo <= 0 || p.PlatformFeeKobo >= p.PriceKobo {
			t.Errorf("%s: platform fee %d must sit strictly inside the merchant price %d", tc.key, p.PlatformFeeKobo, p.PriceKobo)
		}
	}
}

// TestCACCreditKobo_IsCarvedOutOfThePrice is the polarity lock. If someone reads the old
// additive model back into these columns, the merchant is overcharged by the platform fee
// and every test that only asserts "a debit happened" stays green.
func TestCACCreditKobo_IsCarvedOutOfThePrice(t *testing.T) {
	bn := seedRegistryPrices[0]
	if got := bn.CACCreditKobo(); got != 1_800_000 {
		t.Errorf("BN pass-through = %d, want 1800000 (price 2000000 minus platform 200000)", got)
	}
	// The invariant, stated as the merchant would: what they pay is what is debited —
	// never price + platform.
	if sum := bn.CACCreditKobo() + bn.PlatformFeeKobo; sum != bn.PriceKobo {
		t.Errorf("legs sum to %d, want the merchant-payable price %d", sum, bn.PriceKobo)
	}
	if bn.CACCreditKobo()+bn.PlatformFeeKobo == bn.PriceKobo+bn.PlatformFeeKobo {
		t.Fatal("additive reading detected: price must already CONTAIN the platform fee")
	}
}

// TestServiceKeyFor covers the mapping that decides which row a registration is priced
// from. Unmapped entity types MUST reach `default`, never a nil/empty key that would miss
// every row and 503 the payment.
func TestServiceKeyFor(t *testing.T) {
	cases := []struct {
		in   EntityType
		want string
	}{
		{EntityBusinessName, PriceKeyBN},
		{EntityCompany, PriceKeyLLC},
		{EntityIncorporatedTrustee, PriceKeyDefault},
		{EntityType(""), PriceKeyDefault},
		{EntityType("limited_partnership"), PriceKeyDefault},
	}
	for _, tc := range cases {
		if got := ServiceKeyFor(tc.in); got != tc.want {
			t.Errorf("ServiceKeyFor(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestPriceKeyShapeMatchesTheTable: the Go validator and the Postgres CHECK are the same
// regex. A divergence means either a 500 where a 422 belongs, or a key the table would
// have rejected.
func TestPriceKeyShapeMatchesTheTable(t *testing.T) {
	for _, key := range []string{PriceKeyBN, PriceKeyLLC, PriceKeyDefault, "certificate_download"} {
		if !priceKeyRE.MatchString(key) {
			t.Errorf("service_key %q is rejected by the Go regex but was seeded by the migration", key)
		}
	}
	for _, bad := range []string{"", "BN_Registration", "bn-reg", "bn registration", strings.Repeat("a", 65)} {
		if priceKeyRE.MatchString(bad) {
			t.Errorf("service_key %q must be rejected (table CHECK is ^[a-z0-9_]{1,64}$)", bad)
		}
	}
}

// TestSetPriceRefusesBeforeTouchingAStore — every rejectable body must be a 422
// (ErrValidation), and the reject must happen with repo==nil so it cannot depend on a
// database being up. A price the table would refuse is never sent to it.
func TestSetPriceRefusesBeforeTouchingAStore(t *testing.T) {
	s := NewService(Deps{}) // no Repo: a nil-repo Service must still validate
	cases := []struct {
		name string
		in   AdminPriceInput
	}{
		{"empty key", AdminPriceInput{ServiceKey: "", Label: "x", PriceKobo: pricePtr(100), PlatformFeeKobo: pricePtr(0)}},
		{"uppercase key", AdminPriceInput{ServiceKey: "BN_Registration", Label: "x", PriceKobo: pricePtr(100), PlatformFeeKobo: pricePtr(0)}},
		{"missing label", AdminPriceInput{ServiceKey: "bn_registration", Label: "   ", PriceKobo: pricePtr(100), PlatformFeeKobo: pricePtr(0)}},
		{"negative price", AdminPriceInput{ServiceKey: "bn_registration", Label: "x", PriceKobo: pricePtr(-1), PlatformFeeKobo: pricePtr(0)}},
		{"negative platform fee", AdminPriceInput{ServiceKey: "bn_registration", Label: "x", PriceKobo: pricePtr(100), PlatformFeeKobo: pricePtr(-1)}},
		{"platform fee above price", AdminPriceInput{ServiceKey: "bn_registration", Label: "x", PriceKobo: pricePtr(200_000), PlatformFeeKobo: pricePtr(500_000)}},
		{"omitted price", AdminPriceInput{ServiceKey: "bn_registration", Label: "x", PlatformFeeKobo: pricePtr(0)}},
		{"omitted platform fee", AdminPriceInput{ServiceKey: "bn_registration", Label: "x", PriceKobo: pricePtr(200_000)}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := s.SetPrice(t.Context(), "admin-1", tc.in)
			if !errors.Is(err, ErrValidation) {
				t.Fatalf("SetPrice err = %v, want ErrValidation (422)", err)
			}
			if code := errMap.Code(err); code != http.StatusUnprocessableEntity {
				t.Fatalf("errMap code = %d, want 422", code)
			}
			// The message must name the field, or the console can only show "invalid".
			msg := strings.ToLower(err.Error())
			if !strings.Contains(msg, "pricekobo") && !strings.Contains(msg, "platformfeekobo") &&
				!strings.Contains(msg, "servicekey") && !strings.Contains(msg, "label") {
				t.Errorf("ErrValidation message %q names no field", err)
			}
		})
	}
	// A well-formed body passes validation and only then discovers there is no store.
	if _, err := s.SetPrice(t.Context(), "admin-1", AdminPriceInput{
		ServiceKey: "bn_registration", Label: "Business Name registration",
		PriceKobo: pricePtr(2_000_000), PlatformFeeKobo: pricePtr(200_000), IsActive: boolPtr(true),
	}); !errors.Is(err, ErrPriceNotConfigured) {
		t.Fatalf("valid body with no repository: err = %v, want ErrPriceNotConfigured", err)
	}
}

// TestNilRepoPrice_FallsBackToTheCompiledPair: a Service wired without a Repository (unit
// tests, and any future non-DB caller) keeps charging the Deps pair. This is the ONLY
// place the constants reach the money path — a live lookup that finds no row fails closed
// instead of falling back (see ErrPriceNotConfigured).
func TestNilRepoPrice_FallsBackToTheCompiledPair(t *testing.T) {
	s := NewService(Deps{})
	p, err := s.priceFor(t.Context(), EntityBusinessName)
	if err != nil {
		t.Fatalf("priceFor on a nil repo: %v", err)
	}
	if p.PriceKobo != s.totalFeeKobo() {
		t.Errorf("fallback total = %d, want %d", p.PriceKobo, s.totalFeeKobo())
	}
	if p.CACCreditKobo() != DefaultRegistrationFeeKobo {
		t.Errorf("fallback pass-through = %d, want %d", p.CACCreditKobo(), DefaultRegistrationFeeKobo)
	}
	if p.ServiceKey != PriceKeyBN {
		t.Errorf("fallback must still report the key it maps to, got %q", p.ServiceKey)
	}
	// Injected Deps are honoured verbatim.
	custom := NewService(Deps{FeeKobo: 900_000, PlatformFeeKobo: 100_000})
	cp, err := custom.priceFor(t.Context(), EntityCompany)
	if err != nil {
		t.Fatalf("priceFor(custom): %v", err)
	}
	if cp.PriceKobo != 1_000_000 || cp.PlatformFeeKobo != 100_000 || cp.CACCreditKobo() != 900_000 {
		t.Errorf("custom pair = %+v, want total 1000000 / platform 100000 / cac 900000", cp)
	}
	// A non-positive injected sentinel is not a "free registration" escape hatch.
	if zero := NewService(Deps{FeeKobo: -5}); zero.feeKobo != DefaultRegistrationFeeKobo {
		t.Errorf("FeeKobo=-5 must fall back to the default, got %d", zero.feeKobo)
	}
}

// TestErrPriceNotConfiguredIs503: an unpriced service is a configuration fact. It must not
// surface as a 502 (which reads as "CAC is down") or a 500.
func TestErrPriceNotConfiguredIs503(t *testing.T) {
	if code := errMap.Code(fmt.Errorf("%w: bn_registration", ErrPriceNotConfigured)); code != http.StatusServiceUnavailable {
		t.Fatalf("errMap code = %d, want 503", code)
	}
	if errors.Is(ErrPriceNotConfigured, ErrProvider) {
		t.Fatal("ErrPriceNotConfigured must not be swept into the provider bucket")
	}
}

// TestFrozenPaystackPrice_ReadsWhatJSONBActuallyDecodes. The checkout amount is frozen in
// metadata at init so a mid-flight reprice cannot orphan a payment; jsonb numbers arrive
// as float64, so an int64 type assertion here would silently miss every real row and
// quietly revert the rail to a live re-read.
func TestFrozenPaystackPrice(t *testing.T) {
	meta := map[string]any{
		"feePaystack": map[string]any{
			"reference": "cacfee_x", "status": "pending",
			"registrationFeeKobo": float64(1_800_000),
			"platformFeeKobo":     float64(200_000),
			"totalKobo":           float64(2_000_000),
			"serviceKey":          "bn_registration",
		},
	}
	p, ok := frozenPaystackPrice(meta)
	if !ok {
		t.Fatal("frozen checkout price must be readable from a jsonb-decoded map")
	}
	if p.PriceKobo != 2_000_000 || p.PlatformFeeKobo != 200_000 || p.CACCreditKobo() != 1_800_000 {
		t.Fatalf("frozen split = %+v, want 2000000/200000/1800000", p)
	}
	if p.ServiceKey != "bn_registration" {
		t.Errorf("frozen row must carry its service key, got %q", p.ServiceKey)
	}

	bad := []struct {
		name string
		meta map[string]any
	}{
		{"no block", map[string]any{}},
		{"wrong type", map[string]any{"feePaystack": "pending"}},
		{"legs do not add up", map[string]any{"feePaystack": map[string]any{
			"registrationFeeKobo": float64(1_500_000), "platformFeeKobo": float64(200_000), "totalKobo": float64(2_000_000),
		}}},
		{"zero total", map[string]any{"feePaystack": map[string]any{
			"registrationFeeKobo": float64(0), "platformFeeKobo": float64(0), "totalKobo": float64(0),
		}}},
		{"missing a leg", map[string]any{"feePaystack": map[string]any{
			"platformFeeKobo": float64(200_000), "totalKobo": float64(2_000_000),
		}}},
	}
	for _, tc := range bad {
		if _, ok := frozenPaystackPrice(tc.meta); ok {
			t.Errorf("%s: must NOT be treated as a frozen price (fall back to the live row instead)", tc.name)
		}
	}
}

// TestSeedMigrationStillMatchesTheGoMirror reads the actual seed literals out of
// 20272500000000_business_registry_prices.sql. Drift between the two is exactly the failure
// this file exists to catch: the code would keep charging ₦20,000 while the DB seeded
// something else, and the requirement number would live in neither place honestly.
//
// Skips (never fails) when the migrations directory is not visible from this package — a
// backend-only checkout has no root to reach, and that is not a pricing bug.
func TestSeedMigrationStillMatchesTheGoMirror(t *testing.T) {
	path := filepath.Join("..", "..", "..", "supabase", "migrations", "20272500000000_business_registry_prices.sql")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("migration file not reachable from this checkout (%v) — seed mirror is untested here", err)
	}
	sql := string(raw)
	// VALUES rows: ('key', 'label', <price>, <platform>, 'reason')
	rowRE := regexp.MustCompile(`\('([a-z0-9_]+)',\s*'[^']*',\s*(\d+),\s*(\d+),`)
	matches := rowRE.FindAllStringSubmatch(sql, -1)
	if len(matches) == 0 {
		t.Fatalf("no seed rows parsed from %s — the INSERT changed shape, fix this test before trusting it", path)
	}
	seeded := map[string][2]int64{}
	for _, m := range matches {
		price, perr := strconv.ParseInt(m[2], 10, 64)
		platform, qerr := strconv.ParseInt(m[3], 10, 64)
		if perr != nil || qerr != nil {
			t.Fatalf("unparsable seed numbers for %s: %q %q", m[1], m[2], m[3])
		}
		seeded[m[1]] = [2]int64{price, platform}
	}
	if len(seeded) != len(seedRegistryPrices) {
		t.Errorf("migration seeds %d services, the Go mirror lists %d", len(seeded), len(seedRegistryPrices))
	}
	for _, want := range seedRegistryPrices {
		got, ok := seeded[want.ServiceKey]
		if !ok {
			t.Errorf("migration seeds no %q row, but the Go mirror expects it", want.ServiceKey)
			continue
		}
		if got[0] != want.PriceKobo {
			t.Errorf("%s: migration price_kobo = %d, Go mirror = %d", want.ServiceKey, got[0], want.PriceKobo)
		}
		if got[1] != want.PlatformFeeKobo {
			t.Errorf("%s: migration platform_fee_kobo = %d, Go mirror = %d", want.ServiceKey, got[1], want.PlatformFeeKobo)
		}
		if got[1] > got[0] {
			t.Errorf("%s: seeded platform fee %d exceeds price %d — the table's CHECK would reject the seed", want.ServiceKey, got[1], got[0])
		}
	}
	// The permission the console gates on must be seeded by this same file.
	if !strings.Contains(sql, "'business.registry.pricing'") {
		t.Error("migration must seed the business.registry.pricing permission the admin routes gate on")
	}
}
