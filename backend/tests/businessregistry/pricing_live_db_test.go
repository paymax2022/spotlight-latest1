package businessregistry_test

// LIVE-DB coverage for the admin-editable registration price store (Stage B). The unit
// tests in internal/business/pricing_test.go can only prove the paths that stop BEFORE a
// store (validation refusals, the nil-Repository fallback); these prove what only a real
// Postgres can answer: the seeded contract amounts, that a re-price lands on the very next
// read with no cache, that an omitted isActive cannot retire a live row, that an inactive
// row reads as not-configured (so resolution falls through to `default`), and that a bad
// body leaves the stored row byte-for-byte untouched.
//
// Every test restores the row it moved, because business_registry_prices is shared seed
// state — a probe must not leave an operator's price changed. Skips unless TEST_DATABASE_URL
// is set.

import (
	"context"
	"errors"
	"testing"
	"time"

	"spotlight/backend/internal/business"
)

// priceSnapshot captures the row a test is about to move and restores it on cleanup.
//
// The restore gets its own context on purpose: t.Context() is already cancelled by the
// time t.Cleanup functions run, so reusing it silently fails every restore (measured, not
// theorised — the probe rows stayed moved).
func priceSnapshot(t *testing.T, repo *business.Repository, key string) {
	t.Helper()
	ctx := t.Context()
	all, err := repo.ListRegistryPrices(ctx)
	if err != nil {
		t.Fatalf("list registry prices: %v", err)
	}
	for _, p := range all {
		if p.ServiceKey != key {
			continue
		}
		prior := p
		t.Cleanup(func() {
			ctx, cancel := restoreCtx()
			defer cancel()
			if _, err := repo.UpsertRegistryPrice(ctx, prior, prior.UpdatedBy); err != nil {
				t.Errorf("restore %q after the test moved it: %v", key, err)
			}
		})
		return
	}
	// No prior row: retire whatever the test inserts so no price row is left pointing at
	// probe amounts (a DELETE is not assumed to be allowed by the RLS policy).
	t.Cleanup(func() {
		ctx, cancel := restoreCtx()
		defer cancel()
		if _, err := repo.UpsertRegistryPrice(ctx, business.RegistryPrice{
			ServiceKey: key, Label: "retired by pricing_live_db_test",
			PriceKobo: 0, PlatformFeeKobo: 0, IsActive: false,
			Reason: "retired by pricing_live_db_test cleanup",
		}, ""); err != nil {
			t.Errorf("retire probe row %q: %v", key, err)
		}
	})
}

// restoreCtx is a live context for a t.Cleanup write. It is deliberately NOT derived from
// t.Context() and its cancel is not a t.Cleanup — a cleanup registered after it would run
// first (LIFO) and cancel the very write it is meant to protect.
func restoreCtx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 20*time.Second)
}

func TestLiveDB_RegistryPrices_SeededContractAmounts(t *testing.T) {
	pool := liveDB(t)
	t.Cleanup(pool.Close)
	ctx := t.Context()
	repo := business.NewRepository(pool)

	for _, want := range []struct {
		key      string
		total    int64
		platform int64
	}{
		{business.PriceKeyBN, 2_000_000, 200_000},   // ₦20,000 payable by the merchant
		{business.PriceKeyLLC, 10_000_000, 200_000}, // ₦100,000 payable by the merchant
		{business.PriceKeyDefault, 1_700_000, 200_000},
	} {
		p, err := repo.GetRegistryPrice(ctx, want.key)
		if err != nil {
			t.Fatalf("GetRegistryPrice(%q): %v — is migration 20272500000000 applied here?", want.key, err)
		}
		if p.PriceKobo != want.total || p.PlatformFeeKobo != want.platform {
			t.Errorf("row %q = (%d,%d), want the contract amounts (%d,%d)",
				want.key, p.PriceKobo, p.PlatformFeeKobo, want.total, want.platform)
		}
		if !p.IsActive {
			t.Errorf("row %q is inactive — the migration seed must leave every priced service live", want.key)
		}
		// The pass-through is the REMAINDER, never an addition on top of the price.
		if p.CACCreditKobo() != want.total-want.platform {
			t.Errorf("row %q CACCreditKobo=%d, want %d", want.key, p.CACCreditKobo(), want.total-want.platform)
		}
	}
}

// TestLiveDB_SetPrice_LandsOnTheNextRead is the property the whole table exists for: an
// admin edit changes what the NEXT payment costs, with no deploy and no cache.
func TestLiveDB_SetPrice_LandsOnTheNextRead(t *testing.T) {
	pool := liveDB(t)
	t.Cleanup(pool.Close)
	ctx := t.Context()
	repo := business.NewRepository(pool)
	svc := business.NewService(business.Deps{Repo: repo})
	priceSnapshot(t, repo, business.PriceKeyBN)

	before, err := repo.GetRegistryPrice(ctx, business.PriceKeyBN)
	if err != nil {
		t.Fatalf("baseline read: %v", err)
	}
	total, platform := int64(3_000_000), int64(300_000)
	if before.PriceKobo == total && before.PlatformFeeKobo == platform {
		t.Fatalf("baseline already equals the probe amounts (%d/%d) — the write would prove nothing", total, platform)
	}
	in := business.AdminPriceInput{
		ServiceKey: business.PriceKeyBN, Label: "Business Name registration",
		PriceKobo: &total, PlatformFeeKobo: &platform,
		Reason: "pricing_live_db_test re-price probe",
	}
	out, err := svc.SetPrice(ctx, "", in)
	if err != nil {
		t.Fatalf("SetPrice: %v", err)
	}
	if out.PriceKobo != total || out.PlatformFeeKobo != platform || out.ServiceKey != business.PriceKeyBN {
		t.Fatalf("SetPrice returned %+v, want the probe amounts", out)
	}
	// Uncached: a fresh read of the ACTIVE row sees the new numbers immediately.
	after, err := repo.GetRegistryPrice(ctx, business.PriceKeyBN)
	if err != nil {
		t.Fatalf("read after re-price: %v", err)
	}
	if after.PriceKobo != total || after.PlatformFeeKobo != platform {
		t.Fatalf("live read = (%d,%d), want the re-priced (%d,%d)", after.PriceKobo, after.PlatformFeeKobo, total, platform)
	}
	if !after.IsActive {
		t.Errorf("an edit that omitted isActive retired the price — it must preserve the row's flag")
	}
	if after.Reason != in.Reason {
		t.Errorf("reason = %q, want %q", after.Reason, in.Reason)
	}
}

// TestLiveDB_SetPrice_OmittedIsActiveCannotRetire covers the pointer-on-purpose fields: a
// console body that forgets isActive must not silently take a price offline (or put one back).
func TestLiveDB_SetPrice_OmittedIsActiveCannotRetire(t *testing.T) {
	pool := liveDB(t)
	t.Cleanup(pool.Close)
	ctx := t.Context()
	repo := business.NewRepository(pool)
	svc := business.NewService(business.Deps{Repo: repo})
	priceSnapshot(t, repo, business.PriceKeyLLC)

	// Retire the row first, through the API, with the flag explicitly false.
	retired, err := svc.SetPrice(ctx, "", business.AdminPriceInput{
		ServiceKey: business.PriceKeyLLC, Label: "LLC (private company) registration",
		PriceKobo: ptr(9_000_000), PlatformFeeKobo: ptr(0), IsActive: boolp(false),
		Reason: "pricing_live_db_test retirement probe",
	})
	if err != nil {
		t.Fatalf("SetPrice(retire): %v", err)
	}
	if retired.IsActive {
		t.Fatal("isActive=false was sent and ignored")
	}
	// An INACTIVE row must read as not-configured so priceFor falls through to `default`
	// rather than charging a retired amount.
	if _, err := repo.GetRegistryPrice(ctx, business.PriceKeyLLC); !errors.Is(err, business.ErrPriceNotConfigured) {
		t.Fatalf("active-only read of a retired row = %v, want ErrPriceNotConfigured", err)
	}
	// Now an edit that omits isActive must revive nothing: the row stays retired.
	touched, err := svc.SetPrice(ctx, "", business.AdminPriceInput{
		ServiceKey: business.PriceKeyLLC, Label: "LLC (private company) registration",
		PriceKobo: ptr(9_500_000), PlatformFeeKobo: ptr(500_000),
		Reason: "pricing_live_db_test flag-preserving edit",
	})
	if err != nil {
		t.Fatalf("SetPrice(omit isActive): %v", err)
	}
	if touched.IsActive {
		t.Fatal("an edit that omitted isActive re-activated a retired price")
	}
	if touched.PriceKobo != 9_500_000 {
		t.Fatalf("priceKobo = %d, want the newly sent 9500000", touched.PriceKobo)
	}
	// The list view (admin console) still shows it, inactive — an operator must be able to
	// see and re-enable a retired price.
	var seen *business.RegistryPrice
	all, err := repo.ListRegistryPrices(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	for i, p := range all {
		if p.ServiceKey == business.PriceKeyLLC {
			seen = &all[i]
		}
	}
	if seen == nil {
		t.Fatal("a retired row vanished from the admin list")
	}
	if seen.IsActive || seen.PriceKobo != 9_500_000 {
		t.Fatalf("admin list row = %+v, want inactive with the preserved edit", seen)
	}
}

// TestLiveDB_SetPrice_RefusalLeavesTheRowUntouched proves validate-before-write against a
// real store: a 422 body must not have moved money-affecting state.
func TestLiveDB_SetPrice_RefusalLeavesTheRowUntouched(t *testing.T) {
	pool := liveDB(t)
	t.Cleanup(pool.Close)
	ctx := t.Context()
	repo := business.NewRepository(pool)
	svc := business.NewService(business.Deps{Repo: repo})
	priceSnapshot(t, repo, business.PriceKeyBN)

	before, err := repo.GetRegistryPrice(ctx, business.PriceKeyBN)
	if err != nil {
		t.Fatalf("baseline read: %v", err)
	}
	// platform fee ABOVE the payable price is the polarity error the DB CHECK exists to
	// catch; it must be refused as a 422 before the INSERT reaches Postgres.
	bad := business.AdminPriceInput{
		ServiceKey: business.PriceKeyBN, Label: "over-marked",
		PriceKobo: ptr(2_000_000), PlatformFeeKobo: ptr(2_000_001),
	}
	if _, err := svc.SetPrice(ctx, "", bad); !errors.Is(err, business.ErrValidation) {
		t.Fatalf("SetPrice(platform>price) = %v, want ErrValidation", err)
	}
	// A key the table would reject on its CHECK must also be a 422, not a constraint 500.
	wrongKey := business.AdminPriceInput{
		ServiceKey: "BN Registration", Label: "bad key",
		PriceKobo: ptr(2_000_000), PlatformFeeKobo: ptr(0),
	}
	if _, err := svc.SetPrice(ctx, "", wrongKey); !errors.Is(err, business.ErrValidation) {
		t.Fatalf("SetPrice(bad serviceKey) = %v, want ErrValidation", err)
	}
	after, err := repo.GetRegistryPrice(ctx, business.PriceKeyBN)
	if err != nil {
		t.Fatalf("read after refusals: %v", err)
	}
	if after.PriceKobo != before.PriceKobo || after.PlatformFeeKobo != before.PlatformFeeKobo ||
		after.IsActive != before.IsActive || after.Label != before.Label {
		t.Fatalf("refused bodies changed the row: %+v != %+v", after, before)
	}
	if _, err := repo.GetRegistryPrice(ctx, "bn_registration_x"); !errors.Is(err, business.ErrPriceNotConfigured) {
		t.Fatalf("an unseeded key read = %v, want ErrPriceNotConfigured (503, never a compiled fallback)", err)
	}
}

func ptr(v int64) *int64 { return &v }

func boolp(v bool) *bool { return &v }
