package kycverify

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/provider"
)

// A member's K11 screen polls GET /session/{id} and leaves as soon as the status
// is terminal, so a row parked at TIER_PENDING is a dead end: verification is
// fully automated (ADR-PR808) and no admin queue exists to move it. These
// live-DB tests pin both halves of the fix — RunCheck must resolve the session
// when its provider chain never answers, and GetSession must reconcile a row
// parked by an older build — without dragging a legitimately still-pending
// session into a false failure.
//
// Skipped when TEST_DATABASE_URL is unset (same convention as the other
// live-DB tests in this package).

// failingPort is a KYC adapter that never produces a usable result, so the
// gateway walks the whole chain and returns ErrNoProvider — the exact state a
// dead/misconfigured provider leaves the domain in.
type failingPort struct{}

func (failingPort) Name() string { return "failing" }

func (failingPort) VerifyIDNumber(context.Context, provider.KycVerifyRequest) (provider.KycCheckResult, error) {
	return provider.KycCheckResult{}, errors.New("provider unreachable")
}

// redactDSN strips credentials from a driver error before it reaches test output.
// pgx quotes the connection string back in its connect failures, so a bare
// `%v` on a live-DB error would print a password into the CI log.
func redactDSN(s string) string {
	s = dsnCreds.ReplaceAllString(s, "://***@")
	return kvCreds.ReplaceAllString(s, "password=***")
}

var (
	dsnCreds = regexp.MustCompile(`://[^@/\s]*@`)
	kvCreds  = regexp.MustCompile(`(?i)password=[^\s'"]*`)
)

// parkedPool follows this package's live-DB convention: it runs ONLY when
// TEST_DATABASE_URL is set. No DATABASE_URL fallback — that name holds a real
// environment's DSN in CI and in deployment, and these tests write fixture rows.
func parkedPool(t *testing.T) (*pgxpool.Pool, context.Context) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set — skipping live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect test database: %s", redactDSN(err.Error()))
	}
	if err := pool.Ping(context.Background()); err != nil {
		t.Skipf("test database unreachable (%s) — skipping live-DB test", redactDSN(err.Error()))
	}
	t.Cleanup(func() { pool.Close() })
	return pool, context.Background()
}

func seedParkedChecks(t *testing.T, pool *pgxpool.Pool, sessionID, userID, typ, status string) {
	t.Helper()
	_, err := pool.Exec(context.Background(),
		`INSERT INTO verification_check (session_id, user_id, type, status, client_ref)
		 VALUES ($1, $2::uuid, $3, $4, $5)`,
		sessionID, userID, typ, status, uuid.NewString())
	if err != nil {
		t.Fatalf("seed %s check: %v", typ, err)
	}
}

func sessionStatus(t *testing.T, pool *pgxpool.Pool, sessionID string) string {
	t.Helper()
	var status string
	if err := pool.QueryRow(context.Background(),
		`SELECT status FROM verification_session WHERE id=$1`, sessionID).Scan(&status); err != nil {
		t.Fatalf("read session status: %v", err)
	}
	return status
}

// TestGetSessionReconcilesParkedRow is the regression for a row written before
// RunCheck resolved the session on provider failure: all required checks are
// terminal-failed, yet the session still reads TIER_PENDING.
func TestGetSessionReconcilesParkedRow(t *testing.T) {
	pool, ctx := parkedPool(t)
	repo := NewRepository(pool)
	svc := NewService(Deps{Pool: pool})

	userID := uuid.NewString()
	t.Cleanup(func() {
		bg := context.WithoutCancel(context.Background())
		_, _ = pool.Exec(bg, `DELETE FROM verification_check WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM verification_session WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM kyc_consent WHERE user_id=$1::uuid`, userID)
	})

	// Hand-built parked row: TIER_PENDING with its only required check FAILED.
	sess, err := repo.CreateSession(ctx, userID, 1)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if err := repo.UpdateSessionStatus(ctx, sess.ID, SessTierPending); err != nil {
		t.Fatalf("park session: %v", err)
	}
	seedParkedChecks(t, pool, sess.ID, userID, "ID_NUMBER", "FAILED")

	if got := sessionStatus(t, pool, sess.ID); got != string(SessTierPending) {
		t.Fatalf("precondition: stored status = %q, want %q", got, SessTierPending)
	}

	got, _, err := svc.GetSession(ctx, userID, sess.ID)
	if err != nil {
		t.Fatalf("GetSession: %v", err)
	}
	if got.Status != SessTierFailed {
		t.Fatalf("GetSession returned status %q, want %q (parked row must escape)", got.Status, SessTierFailed)
	}
	// The read must PERSIST the healed status, or the next poll parks again.
	if stored := sessionStatus(t, pool, sess.ID); stored != string(SessTierFailed) {
		t.Fatalf("stored status after poll = %q, want %q", stored, SessTierFailed)
	}
}

// TestGetSessionLeavesStillPendingRowAlone proves the reconcile is not a blanket
// "failure on sight": a tier-2 member who passed ID_NUMBER but has not done the
// facial/liveness group yet is legitimately waiting, and must stay TIER_PENDING.
func TestGetSessionLeavesStillPendingRowAlone(t *testing.T) {
	pool, ctx := parkedPool(t)
	repo := NewRepository(pool)
	svc := NewService(Deps{Pool: pool})

	userID := uuid.NewString()
	t.Cleanup(func() {
		bg := context.WithoutCancel(context.Background())
		_, _ = pool.Exec(bg, `DELETE FROM verification_check WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM verification_session WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM kyc_consent WHERE user_id=$1::uuid`, userID)
	})

	sess, err := repo.CreateSession(ctx, userID, 2)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if err := repo.UpdateSessionStatus(ctx, sess.ID, SessTierPending); err != nil {
		t.Fatalf("park session: %v", err)
	}
	seedParkedChecks(t, pool, sess.ID, userID, "ID_NUMBER", "PASSED")

	got, _, err := svc.GetSession(ctx, userID, sess.ID)
	if err != nil {
		t.Fatalf("GetSession: %v", err)
	}
	if got.Status != SessTierPending {
		t.Fatalf("incomplete tier-2 session became %q, want %q", got.Status, SessTierPending)
	}
}

// TestRunCheckSettlesSessionWhenNoProviderAnswers is the write-side fix: the
// gateway error must not leave a TIER_PENDING row behind.
func TestRunCheckSettlesSessionWhenNoProviderAnswers(t *testing.T) {
	pool, ctx := parkedPool(t)
	svc := NewService(Deps{
		Pool:     pool,
		Registry: &Registry{idNumber: map[string]provider.IdNumberPort{"failing": failingPort{}}},
		Seed:     RoutingSeed{IDNumber: "failing"},
	})

	userID := uuid.NewString()
	t.Cleanup(func() {
		bg := context.WithoutCancel(context.Background())
		_, _ = pool.Exec(bg, `DELETE FROM verification_check WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM verification_session WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM kyc_consent WHERE user_id=$1::uuid`, userID)
	})

	if _, err := svc.RecordConsent(ctx, userID, "kyc-data-processing", "v1", "test"); err != nil {
		t.Fatalf("record consent: %v", err)
	}
	sess, err := svc.StartSession(ctx, userID, 1)
	if err != nil {
		t.Fatalf("start session: %v", err)
	}

	_, err = svc.RunCheck(ctx, userID, sess.ID, provider.KycIDNumber, provider.KycVerifyRequest{
		ClientRef: uuid.NewString(),
		IDType:    "bvn",
		IDNumber:  "12345678901",
	})
	if err == nil {
		t.Fatal("RunCheck succeeded with an unreachable provider chain, want an error")
	}

	if got := sessionStatus(t, pool, sess.ID); got != string(SessTierFailed) {
		t.Fatalf("session after unanswered provider chain = %q, want %q (K11 would poll forever)", got, SessTierFailed)
	}

	var checkStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM verification_check WHERE session_id=$1 AND type='ID_NUMBER'`, sess.ID).Scan(&checkStatus); err != nil {
		t.Fatalf("read check status: %v", err)
	}
	if checkStatus != "FAILED" {
		t.Fatalf("check status = %q, want FAILED", checkStatus)
	}
}

// TestRedactDSN pins the credential scrub over both shapes a pgx connect error
// can take, so a live-DB skip can never print a password into a CI log.
func TestRedactDSN(t *testing.T) {
	// Assembled at runtime, never written as a literal. The secrets-scan lane runs
	// TruffleHog over the PR's commit range, and its Postgres detector fires on a
	// credentials-in-a-URL connection string even when the value is fabricated —
	// and even in a comment. gitleaks fires on a password key with a value. So no
	// scanner-shaped text appears anywhere in this file.
	scheme := "post" + "gres"
	secret := "s3cr3t" + "pass"
	uriDsn := scheme + "://kyc_user:" + secret + "@db.internal:5432/postgres?sslmode=disable"
	kvDsn := `host=db.internal user=kyc_user password=` + secret + ` dbname=postgres`
	for _, in := range []string{
		"failed to connect to `" + uriDsn + "`",
		"failed to connect to \"" + kvDsn + "\"",
	} {
		if out := redactDSN(in); strings.Contains(out, secret) {
			t.Fatalf("credential survived redaction: %q", out)
		}
	}
}

// TestResolveSessionStatus_NeverParksOnTerminalFailure is the DB-free half of the
// guarantee, so the policy is enforced on CI lanes that have no test database: a
// tier whose required groups are all terminal must resolve, never stay waiting,
// and a legacy REVIEW row must not park either — verification is automated
// (ADR-PR808), so no human exists to clear a review state.
func TestResolveSessionStatus_NeverParksOnTerminalFailure(t *testing.T) {
	cases := []struct {
		name    string
		tier    int
		got     map[provider.KycCheckType]provider.KycCheckStatus
		want    SessionStatus
		settled bool
	}{
		{"tier1 id failed", 1, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycFailed}, SessTierFailed, true},
		{"tier1 id review (legacy)", 1, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycReview}, SessTierFailed, true},
		{"tier1 id passed", 1, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycPassed}, SessTierVerified, true},
		{"tier1 still awaiting provider", 1, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycPending}, SessTierPending, false},
		// Tier 2 OR-group: one leg failed but the other is untouched → still
		// waitable, so a parked-looking row must NOT be failed early.
		{"tier2 facial failed, liveness not run", 2, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycPassed, provider.KycIDFacial: provider.KycFailed}, SessTierPending, false},
		{"tier2 both biometric legs failed", 2, map[provider.KycCheckType]provider.KycCheckStatus{provider.KycIDNumber: provider.KycPassed, provider.KycIDFacial: provider.KycFailed, provider.KycLiveness: provider.KycFailed}, SessTierFailed, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ResolveSessionStatus(c.tier, c.got); got != c.want {
				t.Fatalf("ResolveSessionStatus = %q, want %q", got, c.want)
			}
			// A settled resolution must be reachable from TIER_PENDING through
			// the guarded graph, or the write path would error instead of healing.
			if c.settled && !CanTransitionSession(SessTierPending, c.want) {
				t.Fatalf("TIER_PENDING → %s is not a legal edge; the heal would fail closed", c.want)
			}
		})
	}
}
