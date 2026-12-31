package app

// LIVE-DB test for the sign-up consent writer.
//
// What only a real Postgres can prove here: that the INSERT this seam issues actually
// satisfies public.user_consents as migrated (NOT NULL columns, the status CHECK, the
// kind length CHECK), and that ip_hash ends up holding a hash rather than an address.
// A fake or a mock answers whatever the query would have been; it cannot tell you the
// CHECK rejects 'granted ' with a trailing space, which is precisely the class of
// defect that leaves a consent endpoint returning 200 while nothing is filed.
//
// The handler's decision-making — which user id, which branch, best-effort on failure
// — is covered in internal/handlers/auth_signup_consent_test.go and is not repeated
// here.
//
// SKIPPED whenever TEST_DATABASE_URL is unset — same gate as the other live-DB suites
// in this package.
//	export TEST_DATABASE_URL="postgres://postgres:postgres@localhost:54322/postgres"
//	cd backend && go test ./internal/app/... -run SignupConsenter -v

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/handlers"
)

func consentPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set — skipping live-DB test")
	}
	pool, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// No pool, no writer — and the handler treats a nil writer as "record nothing"
// rather than as a failure. This is the shape auth_handler.go's
// `h.signupConsent != nil` guard depends on, and it needs no database to assert.
func TestSignupConsenterNilPoolIsNil(t *testing.T) {
	if fn := NewSignupConsenter(nil); fn != nil {
		t.Error("NewSignupConsenter(nil) returned a writer — registration would attempt a write that cannot work")
	}
}

func readConsentKinds(t *testing.T, pool *pgxpool.Pool, userID string) map[string]map[string]any {
	t.Helper()
	rows, err := pool.Query(t.Context(),
		`SELECT kind, status, source, user_agent, ip_hash FROM public.user_consents WHERE user_id=$1`, userID)
	if err != nil {
		t.Fatalf("read consents: %v", err)
	}
	defer rows.Close()

	// kind -> column -> value. Two grants share a user, so keying by kind is what
	// lets one assertion cover both without depending on row order.
	out := map[string]map[string]any{}
	for rows.Next() {
		var kind, status string
		var source, userAgent, ipHash *string
		if err := rows.Scan(&kind, &status, &source, &userAgent, &ipHash); err != nil {
			t.Fatalf("scan: %v", err)
		}
		out[kind] = map[string]any{"status": status, "source": source, "user_agent": userAgent, "ip_hash": ipHash}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	return out
}

// seedConsentUser files a throwable user id and its cleanup. user_consents has no
// foreign key on user_id (the migration is additive-only and predates any need for
// one), so a row here is not proving an integrity rule — it is proving the write the
// register handler issues lands. A real uuid keeps the CHECK on user_id::uuid honest.
func seedConsentUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	userID := uuid.NewString()
	t.Cleanup(func() {
		c := context.WithoutCancel(context.Background())
		_, _ = pool.Exec(c, `DELETE FROM public.user_consents WHERE user_id=$1`, userID)
	})
	return userID
}

func TestLiveDB_SignupConsenterFilesBothGrants(t *testing.T) {
	pool := consentPool(t)
	userID := seedConsentUser(t, pool)

	fn := NewSignupConsenter(pool)
	if fn == nil {
		t.Fatal("NewSignupConsenter returned nil for a live pool")
	}
	if err := fn(t.Context(), userID, handlers.SignupConsents{
		Terms: true, Marketing: true,
		UserAgent: "SpotlightApp/2.4.0 (Android 14; Pixel 8)",
		IP:        "197.210.56.33",
	}); err != nil {
		t.Fatalf("record: %v", err)
	}

	got := readConsentKinds(t, pool, userID)
	for _, kind := range []string{"terms", "marketing"} {
		row, ok := got[kind]
		if !ok {
			t.Errorf("no %q row filed — the ledger cannot answer whether this account agreed", kind)
			continue
		}
		if row["status"] != "granted" {
			t.Errorf("%q status = %v, want granted (the CHECK only allows granted|withdrawn)", kind, row["status"])
		}
		if d, _ := row["source"].(*string); d == nil || *d != "signup_mobile" {
			t.Errorf("%q source = %v, want signup_mobile so the entry point is distinguishable from the food-checkout writer", kind, row["source"])
		}
		// THE privacy property: the column is ip_hash. A raw address in it would
		// turn a consent ledger into a location log, and the migration's comment
		// says explicitly that it never holds one.
		if h, _ := row["ip_hash"].(*string); h == nil || *h == "" {
			t.Errorf("%q ip_hash is empty — provenance was dropped", kind)
		} else if *h == "197.210.56.33" {
			t.Errorf("%q stored the raw IP address, not a hash", kind)
		}
		if ua, _ := row["user_agent"].(*string); ua == nil || *ua == "" {
			t.Errorf("%q user_agent is empty", kind)
		}
	}
}

// An unchecked box files nothing. "No row" is this table's existing way of saying
// not consented (restaurant.HasActiveConsent returns false for it), so writing a
// second representation of the same fact would give the ledger two dialects.
func TestLiveDB_SignupConsenterFilesOnlyWhatWasGranted(t *testing.T) {
	pool := consentPool(t)
	userID := seedConsentUser(t, pool)

	fn := NewSignupConsenter(pool)
	if err := fn(t.Context(), userID, handlers.SignupConsents{Terms: true, IP: "10.0.0.1"}); err != nil {
		t.Fatalf("record: %v", err)
	}

	got := readConsentKinds(t, pool, userID)
	if _, ok := got["terms"]; !ok {
		t.Error("terms row missing")
	}
	if _, ok := got["marketing"]; ok {
		t.Error("marketing was filed for an opt-in nobody ticked")
	}
	if n := len(got); n != 1 {
		t.Errorf("filed %d kinds, want 1", n)
	}
}

// A retry must not silently become a withdrawal. Append-only means a duplicate
// submission leaves two granted rows and the newest-wins read still reports consent;
// if this seam ever starts UPDATE-ing or DELETE-ing, that property breaks here first.
func TestLiveDB_SignupConsenterIsAppendOnlyOnRepeats(t *testing.T) {
	pool := consentPool(t)
	userID := seedConsentUser(t, pool)

	fn := NewSignupConsenter(pool)
	for i := 0; i < 2; i++ {
		if err := fn(t.Context(), userID, handlers.SignupConsents{Terms: true}); err != nil {
			t.Fatalf("record #%d: %v", i+1, err)
		}
	}

	var rows int
	var granted int
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*), count(*) FILTER (WHERE status='granted') FROM public.user_consents WHERE user_id=$1 AND kind='terms'`,
		userID).Scan(&rows, &granted); err != nil {
		t.Fatalf("count: %v", err)
	}
	if rows != 2 {
		t.Errorf("filed %d terms rows for two submissions, want 2 (append-only)", rows)
	}
	if granted != 2 {
		t.Errorf("%d of %d rows granted, want both", granted, rows)
	}
}
