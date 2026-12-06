package doctor

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Live-DB suite for issue #1016: the HL-2 licence-expiry auto-suspend must take the
// clinician offline EVERYWHERE, not just in the review table.
//
// The bug these pin: SuspendExpiredDoctorLicences wrote only
// doctor_profiles.verification/is_published. The patient directory is the `doctors`
// table (telemedicine ListDoctors filters d.is_available=TRUE and, for
// available_now, d.is_online=TRUE), and the doctor's own app reads
// doctor_profiles.presence/is_online — so an expired-licence suspension left a
// clinician showing "Online · Accepting instant" to patients and to themselves while
// the console reported them suspended. The data-layer guard cannot rescue it:
// doctors_block_when_suspended (20271099000090) is BEFORE INSERT OR UPDATE OF
// is_available, is_online ON doctors, so a doctor_profiles-only write never invokes
// it, and reconcile_doctors_presence() excludes suspended profiles by design. The
// stale online row is therefore unreachable by every mechanism in the repo.
//
// The fixtures are the state approval actually leaves behind (Decide -> the directory
// projection, then the clinician's own PUT /presence), so these fail on the real
// wire. Sweep results are asserted per row, never globally: a dev database holds other
// authors' fixtures, so the count a shared sweep returns is not a fact about this
// test. Runs only with TEST_DATABASE_URL set; owns and cleans its rows.

// seedOnlineApprovedDoctor walks the real path to "an approved, listed, ONLINE
// clinician whose licence is about to be swept": pending submission -> admin approval
// (which projects the directory row) -> the clinician's own presence toggle (the only
// thing that ever sets doctors.is_online) -> a backdated licence_expiry.
func seedOnlineApprovedDoctor(t *testing.T, pool *pgxpool.Pool, expiredFor time.Duration) (userID string, expiry time.Time) {
	t.Helper()
	reviewer := seedReviewer(t, pool)
	userID, verificationID := seedPendingDoctor(t, pool)
	approve(t, pool, reviewer, verificationID)

	if err := setPresence(t, pool, userID, "online"); err != nil {
		t.Fatalf("setPresence(online): %v", err)
	}

	expiry = time.Now().Add(-expiredFor)
	if _, err := pool.Exec(context.Background(),
		`UPDATE doctor_verifications SET licence_expiry = $2 WHERE user_id = $1`,
		userID, expiry.Format("2006-01-02")); err != nil {
		t.Fatalf("backdate licence: %v", err)
	}
	return userID, expiry
}

// sweepState is the six flags the two client surfaces actually render, plus the
// directory row count so "no row" stays distinguishable from "row that is false".
type sweepState struct {
	verification string
	published    bool
	presence     string
	profileOn    bool
	dirAvailable bool
	dirOnline    bool
	dirRows      int
}

func readSweepState(t *testing.T, pool *pgxpool.Pool, userID string) sweepState {
	t.Helper()
	ctx := context.Background()
	var s sweepState
	if err := pool.QueryRow(ctx,
		`SELECT verification, is_published, presence, is_online FROM doctor_profiles WHERE user_id = $1`, userID).
		Scan(&s.verification, &s.published, &s.presence, &s.profileOn); err != nil {
		t.Fatalf("read profile state: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM doctors WHERE user_id = $1 AND is_available),
		       EXISTS (SELECT 1 FROM doctors WHERE user_id = $1 AND is_online),
		       (SELECT COUNT(*) FROM doctors WHERE user_id = $1)`, userID).
		Scan(&s.dirAvailable, &s.dirOnline, &s.dirRows); err != nil {
		t.Fatalf("read directory state: %v", err)
	}
	return s
}

func TestLiveDB_LicenceSweepTakesExpiredDoctorOfflineInDirectory(t *testing.T) {
	pool := liveDirectoryDB(t)
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)

	before := readSweepState(t, pool, userID)
	if before.presence != "online" || !before.profileOn {
		t.Fatalf("fixture is not what the bug starts from: presence=%s profile_online=%v", before.presence, before.profileOn)
	}
	if !before.dirAvailable || !before.dirOnline {
		t.Fatalf("fixture is not listed/online in the directory: available=%v online=%v", before.dirAvailable, before.dirOnline)
	}

	// Through the service the scheduler handler calls, not just the repository.
	n, err := reviewService(pool).RunLicenceSweep(context.Background(), time.Now())
	if err != nil {
		t.Fatalf("RunLicenceSweep: %v", err)
	}
	if n < 1 {
		t.Fatalf("RunLicenceSweep suspended %d rows, want at least the seeded doctor", n)
	}

	after := readSweepState(t, pool, userID)
	if after.verification != "suspended" {
		t.Errorf("profile verification = %q, want suspended", after.verification)
	}
	if after.published {
		t.Error("is_published=true after the licence sweep — the console says suspended, the profile says listable")
	}
	if after.presence != "offline" || after.profileOn {
		t.Errorf("profile presence = %q / is_online=%v after the sweep — the provider app still shows this doctor Online", after.presence, after.profileOn)
	}
	if after.dirAvailable {
		t.Error("doctors.is_available=true after the licence sweep — the suspended clinician is still in the patient directory")
	}
	if after.dirOnline {
		t.Error(`doctors.is_online=true after the licence sweep — the suspended clinician is still on the patient "Available now" rail`)
	}
}

// A current licence must not be touched: the sweep's guard is expiry, not presence.
// Without this control, "clear the flags on suspend" would also pass for a sweep that
// logs every clinician out.
func TestLiveDB_LicenceSweepLeavesCurrentLicenceOnline(t *testing.T) {
	pool := liveDirectoryDB(t)
	reviewer := seedReviewer(t, pool)
	userID, verificationID := seedPendingDoctor(t, pool)
	approve(t, pool, reviewer, verificationID) // Decide sets licence_expiry = +2 years
	if err := setPresence(t, pool, userID, "online"); err != nil {
		t.Fatalf("setPresence(online): %v", err)
	}

	if _, err := reviewService(pool).RunLicenceSweep(context.Background(), time.Now()); err != nil {
		t.Fatalf("RunLicenceSweep: %v", err)
	}

	after := readSweepState(t, pool, userID)
	if after.verification != "approved" {
		t.Fatalf("a clinician with a current licence was suspended: verification=%q", after.verification)
	}
	if after.presence != "online" || !after.profileOn {
		t.Errorf("a clinician with a current licence was logged out: presence=%q is_online=%v", after.presence, after.profileOn)
	}
	if !after.dirAvailable || !after.dirOnline {
		t.Errorf("a clinician with a current licence lost the directory row: available=%v online=%v", after.dirAvailable, after.dirOnline)
	}
}

// Suspension must not manufacture a directory row for a profile that has none — the
// rule SetPresence and the reject path already hold. The profile-side flags still
// have to clear, because that is what the provider app reads.
func TestLiveDB_LicenceSweepWithoutDirectoryRowStillClearsProfile(t *testing.T) {
	pool := liveDirectoryDB(t)
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)
	if _, err := pool.Exec(context.Background(), `DELETE FROM doctors WHERE user_id = $1`, userID); err != nil {
		t.Fatalf("delist fixture: %v", err)
	}

	if _, err := reviewService(pool).RunLicenceSweep(context.Background(), time.Now()); err != nil {
		t.Fatalf("RunLicenceSweep: %v", err)
	}

	after := readSweepState(t, pool, userID)
	if after.dirRows != 0 {
		t.Errorf("the sweep left %d directory row(s) for a doctor it must not list", after.dirRows)
	}
	if after.presence != "offline" || after.profileOn {
		t.Errorf("profile presence = %q / is_online=%v after the sweep with no directory row", after.presence, after.profileOn)
	}
}

// The repository's own header claims the sweep is idempotent ("already-suspended rows
// are skipped"). Re-running must be a no-op, which also proves the new write did not
// move the state into something a second pass re-touches.
func TestLiveDB_LicenceSweepSecondRunChangesNothing(t *testing.T) {
	pool := liveDirectoryDB(t)
	userID, _ := seedOnlineApprovedDoctor(t, pool, 30*24*time.Hour)
	ctx := context.Background()

	if _, err := reviewService(pool).RunLicenceSweep(ctx, time.Now()); err != nil {
		t.Fatalf("first sweep: %v", err)
	}
	first := readSweepState(t, pool, userID)
	if _, err := reviewService(pool).RunLicenceSweep(ctx, time.Now()); err != nil {
		t.Fatalf("second sweep: %v", err)
	}
	second := readSweepState(t, pool, userID)

	if first != second {
		t.Errorf("a re-run changed the state: %+v then %+v", first, second)
	}
	if second.verification != "suspended" {
		t.Errorf("verification = %q after two sweeps, want suspended", second.verification)
	}
}
