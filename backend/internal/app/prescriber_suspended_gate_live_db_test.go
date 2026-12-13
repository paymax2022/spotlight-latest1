package app

// Live-DB regression for issue #1016 item 6 on the prescription side: the CR-004
// prescriber gate read the same OR of two approval signals as telemedicine's
// assertDoctorApproved, and neither signal can carry a suspension.
// doctor_verifications.status has no 'suspended' value, so an expired-licence (or
// manual) suspension lives only in doctor_profiles.verification — the one column this
// query never looked at. A suspended clinician therefore kept the ability to issue
// e-prescriptions.
//
// The fixture suspends by writing doctor_profiles alone, which is what the pre-fix
// licence sweep did and what any single-table writer does. It also proves the data-layer
// guard is not the fix: doctors_block_when_suspended fires on writes to `doctors`, so a
// profile-only suspension never invokes it, and it is absent from production entirely
// (#1016 item 4, tracked in #712).
//
// Runs only with TEST_DATABASE_URL set; owns and cleans its rows.

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/testsupport"
)

func prescriberGatePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping prescriber credential-gate live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// seedApprovedPrescriber walks a clinician to "MDCN-approved on both signals": the
// verification row the review console writes plus the profile row it mirrors onto.
func seedApprovedPrescriber(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	ctx := context.Background()
	userID := uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`,
		userID, "rx-gate-"+userID[:8]+"@test.local"); err != nil {
		t.Fatalf("seed auth user: %v", err)
	}
	testsupport.CleanupUser(t, pool, userID)
	if _, err := pool.Exec(ctx,
		`INSERT INTO doctor_verifications (user_id, status, kind) VALUES ($1, 'approved', 'initial')`,
		userID); err != nil {
		t.Fatalf("seed verification: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO doctor_profiles (user_id, name, verification, is_published)
		 VALUES ($1, 'Dr Prescriber', 'approved', true)`, userID); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	return userID
}

func TestLiveDB_PrescriberGate_SuspendedClinicianIsNotAuthorized(t *testing.T) {
	pool := prescriberGatePool(t)
	ctx := context.Background()
	userID := seedApprovedPrescriber(t, pool)
	gate := &prescriberGateAdapter{db: pool}

	if ok, err := gate.IsAuthorizedPrescriber(ctx, userID); err != nil || !ok {
		t.Fatalf("an approved clinician must be an authorized prescriber, got ok=%v err=%v", ok, err)
	}

	// Suspend on the profile only — the state the licence sweep actually leaves behind.
	if _, err := pool.Exec(ctx,
		`UPDATE doctor_profiles SET verification = 'suspended', is_published = false WHERE user_id = $1`,
		userID); err != nil {
		t.Fatalf("suspend profile: %v", err)
	}
	// The stale approval is what the bug feeds on: assert it is still there rather than
	// assuming the suspension path cleaned it up.
	var verifStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM doctor_verifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, userID).
		Scan(&verifStatus); err != nil {
		t.Fatalf("read verification: %v", err)
	}
	if verifStatus != "approved" {
		t.Skipf("fixture's doctor_verifications.status = %q, not the stale 'approved' this test pins", verifStatus)
	}

	if ok, err := gate.IsAuthorizedPrescriber(ctx, userID); err != nil {
		t.Fatalf("gate errored on a suspended clinician: %v", err)
	} else if ok {
		t.Fatal("a suspended clinician still passes the CR-004 prescriber gate — the stale approved verification outranked the suspension")
	}
}

// Rejection must refuse too, and must not depend on this fix to do it (the review
// console writes 'rejected' to both tables) — pinned so a future change to the negative
// list cannot quietly drop it.
func TestLiveDB_PrescriberGate_RejectedProfileIsNotAuthorized(t *testing.T) {
	pool := prescriberGatePool(t)
	ctx := context.Background()
	userID := seedApprovedPrescriber(t, pool)

	if _, err := pool.Exec(ctx,
		`UPDATE doctor_profiles SET verification = 'rejected' WHERE user_id = $1`, userID); err != nil {
		t.Fatalf("reject profile: %v", err)
	}
	if ok, err := (&prescriberGateAdapter{db: pool}).IsAuthorizedPrescriber(ctx, userID); err != nil {
		t.Fatalf("gate errored: %v", err)
	} else if ok {
		t.Fatal("a profile rejected on doctor_profiles only still passes the prescriber gate")
	}
}

// The positive direction must survive: a cleared clinician keeps prescribing, or this
// "fix" would be a lockout.
func TestLiveDB_PrescriberGate_ApprovedClinicianStillAuthorized(t *testing.T) {
	pool := prescriberGatePool(t)
	userID := seedApprovedPrescriber(t, pool)
	// A profile row that lags the decision is not a revocation.
	if _, err := pool.Exec(context.Background(),
		`UPDATE doctor_profiles SET verification = 'pending' WHERE user_id = $1`, userID); err != nil {
		t.Fatalf("lag profile: %v", err)
	}
	ok, err := (&prescriberGateAdapter{db: pool}).IsAuthorizedPrescriber(context.Background(), userID)
	if err != nil {
		t.Fatalf("gate: %v", err)
	}
	if !ok {
		t.Fatal("an approved verification with a lagging profile row lost prescribing rights — only a decision should revoke")
	}
}
