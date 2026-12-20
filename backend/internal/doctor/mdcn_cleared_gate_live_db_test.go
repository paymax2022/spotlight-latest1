package doctor

// Live-DB suite for issue #1016 item 6: the credential gate read an OR of two
// approval signals and no negative signal at all, so a clinician the licence sweep
// suspended stayed bookable and stayed an authorized prescriber.
//
// The asymmetry is structural, not accidental. Read off the live constraints:
// doctor_verifications_status_check allows unsubmitted/pending/needs_info/approved/rejected,
// while doctor_profiles_verification_check adds 'suspended'. A suspension CANNOT be recorded
// in the table the gate treats as the system of record. It is recorded in
// doctor_profiles.verification, which the OR'd read consulted only as a second way to
// say yes. MDCNCleared makes the profile's negative state outrank the verification's
// stale positive one.
//
// Runs only with TEST_DATABASE_URL set.

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func setProfileVerificationState(t *testing.T, pool *pgxpool.Pool, userID, verification string) {
	t.Helper()
	tag, err := pool.Exec(context.Background(),
		`UPDATE doctor_profiles SET verification = $2 WHERE user_id = $1`, userID, verification)
	if err != nil {
		t.Fatalf("set profile verification=%q: %v", verification, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("profile row for %s not found (rows affected %d)", userID, tag.RowsAffected())
	}
}

func setVerificationStatus(t *testing.T, pool *pgxpool.Pool, userID, status string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(),
		`UPDATE doctor_verifications SET status = $2 WHERE user_id = $1`, userID, status); err != nil {
		t.Fatalf("set verification status=%q: %v", userID, err)
	}
}

// The gate must follow a real suspension end to end: approved clinician -> licence
// expires -> the sweep suspends -> not cleared. Driving it through the sweep (not a
// hand-written UPDATE) is the point: the gate and the writer must agree on which
// column carries the negative state.
func TestLiveDB_MDCNCleared_FalseAfterLicenceSweep(t *testing.T) {
	pool := liveDirectoryDB(t)
	ctx := context.Background()
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)

	if cleared, err := MDCNCleared(ctx, pool, userID); err != nil || !cleared {
		t.Fatalf("an approved clinician with a current-enough record must be cleared, got cleared=%v err=%v", cleared, err)
	}

	if _, err := reviewService(pool).RunLicenceSweep(ctx, time.Now()); err != nil {
		t.Fatalf("RunLicenceSweep: %v", err)
	}
	if s := readSweepState(t, pool, userID); s.verification != "suspended" {
		t.Fatalf("fixture did not reach the suspended state the gate must honour: %q", s.verification)
	}

	// doctor_verifications.status cannot hold 'suspended', so the approval row survives
	// the sweep. Prove that here rather than assuming it: if a future migration lets the
	// sweep clear the verification row too, this test's premise needs revisiting.
	var verifStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM doctor_verifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, userID).
		Scan(&verifStatus); err != nil {
		t.Fatalf("read verification status: %v", err)
	}
	if verifStatus != "approved" {
		t.Logf("note: the sweep left doctor_verifications.status=%q (this test's premise assumes 'approved')", verifStatus)
	}

	cleared, err := MDCNCleared(ctx, pool, userID)
	if err != nil {
		t.Fatalf("MDCNCleared after sweep: %v", err)
	}
	if cleared {
		t.Fatal("a swept (suspended) clinician is still MDCN-cleared — the stale approved signal outranked the suspension")
	}
}

// Each revoking profile state must refuse, whatever the verification row says.
func TestLiveDB_MDCNCleared_RevokingProfileStatesRefuse(t *testing.T) {
	pool := liveDirectoryDB(t)
	ctx := context.Background()
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)

	for _, state := range []string{"suspended", "rejected", "needs_info"} {
		setProfileVerificationState(t, pool, userID, state)
		setVerificationStatus(t, pool, userID, "approved") // the stale positive signal the sweep cannot clear
		cleared, err := MDCNCleared(ctx, pool, userID)
		if err != nil {
			t.Fatalf("MDCNCleared(%s): %v", state, err)
		}
		if cleared {
			t.Errorf("verification='approved' with doctor_profiles.verification=%q must not be cleared", state)
		}
	}
}

// 'unsubmitted' and 'pending' are not decisions. A clinician whose verification row the
// console approved while their profile row lagged behind stays cleared — the behaviour
// both gate sites had before this change, pinned so the fix cannot silently narrow it.
func TestLiveDB_MDCNCleared_NonDecisionsDoNotOverride(t *testing.T) {
	pool := liveDirectoryDB(t)
	ctx := context.Background()
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)

	for _, state := range []string{"unsubmitted", "pending"} {
		setProfileVerificationState(t, pool, userID, state)
		setVerificationStatus(t, pool, userID, "approved")
		cleared, err := MDCNCleared(ctx, pool, userID)
		if err != nil {
			t.Fatalf("MDCNCleared(%s): %v", state, err)
		}
		if !cleared {
			t.Errorf("verification='approved' with profile %q must stay cleared — a lagging profile row is not a revocation", state)
		}
	}
}

// Either positive signal alone is enough; neither negative signal present.
func TestLiveDB_MDCNCleared_PositiveSignals(t *testing.T) {
	pool := liveDirectoryDB(t)
	ctx := context.Background()

	// Approved verification, profile approved: cleared.
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)
	if cleared, err := MDCNCleared(ctx, pool, userID); err != nil || !cleared {
		t.Fatalf("both signals approved: cleared=%v err=%v", cleared, err)
	}

	// No verification row at all, only the profile mirror (the legacy pre-assisted
	// shape SetProfileVerification writes).
	legacy := uuid.New().String()
	if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1::uuid,$2)`,
		legacy, legacy+"@gate-seed.test"); err != nil {
		t.Fatalf("seed legacy user: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO doctor_profiles (user_id, name, verification, is_published)
		VALUES ($1::uuid,'Dr Legacy','approved',true)`, legacy); err != nil {
		t.Fatalf("seed legacy profile: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM doctor_profiles WHERE user_id=$1::uuid`, legacy)
		_, _ = pool.Exec(bg, `DELETE FROM auth.users WHERE id=$1::uuid`, legacy)
	})
	if cleared, err := MDCNCleared(ctx, pool, legacy); err != nil || !cleared {
		t.Fatalf("profile-only approval: cleared=%v err=%v", cleared, err)
	}

	// A stranger's user id with no rows at all: refused, not an error, not cleared.
	ghost := uuid.New().String()
	cleared, err := MDCNCleared(ctx, pool, ghost)
	if err != nil {
		t.Fatalf("no rows must not error: %v", err)
	}
	if cleared {
		t.Fatal("a clinician with no verification and no profile must not be cleared")
	}
}

// A malformed/unresolvable user id must fail closed (an error, false) rather than
// reading as "not cleared" through a swallowed scan error — the gate callers decide
// money and prescriptions on this value.
func TestLiveDB_MDCNCleared_BadUserIDFailsClosed(t *testing.T) {
	pool := liveDirectoryDB(t)
	cleared, err := MDCNCleared(context.Background(), pool, "not-a-uuid")
	if err == nil {
		t.Fatal("an unparseable user id must surface an error, not a silent verdict")
	}
	if cleared {
		t.Fatal("an errored lookup must never read as cleared")
	}
}
