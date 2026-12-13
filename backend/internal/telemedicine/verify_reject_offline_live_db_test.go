package telemedicine_test

// Live-DB coverage for issue #1016's third suspension writer: the admin console's
// verify/reject mirror (telemedicine/admin_service.go). It mirrored the decision onto
// doctor_profiles.verification and nothing else, so an admin who rejected a clinician
// left that clinician published, presence='online', and available/online in the patient
// directory — the same class of hole the licence sweep had, reached from a different
// button. These tests pin the reject direction through the shared owner write
// (doctor.TakeClinicianOffline) and keep the approve direction online, because routing
// an approval through the offline path would delist the doctor it just cleared.

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/doctor"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/telemedicine"

	goredis "github.com/redis/go-redis/v9"
)

// seedListedOnlineClinician is a clinician the patient app can currently see: a listed,
// online directory row, a published online profile, and a PENDING MDCN submission the
// admin console is about to decide on.
func seedListedOnlineClinician(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	ctx := context.Background()
	userID := uuid.New().String()
	directoryID := uuid.New().String()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("fixture %q: %v", sql, err)
		}
	}
	exec(`INSERT INTO auth.users (id,email) VALUES ($1::uuid,$2)`, userID, userID+"@reject-seed.test")
	exec(`INSERT INTO doctor_profiles (user_id, name, verification, is_published, presence, is_online)
	      VALUES ($1::uuid,'Dr Reject Mirror','pending',true,'online',true)`, userID)
	exec(`INSERT INTO doctors (id, user_id, name, specialty, consult_fee_kobo, is_available, is_online)
	      VALUES ($1::uuid,$2::uuid,'Dr Reject Mirror','general',175000,TRUE,TRUE)`, directoryID, userID)
	exec(`INSERT INTO doctor_verifications (user_id, status, kind) VALUES ($1::uuid,'pending','initial')`, userID)
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM doctor_verifications WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM doctors WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM doctor_profiles WHERE user_id=$1::uuid`, userID)
		_, _ = pool.Exec(bg, `DELETE FROM auth.users WHERE id=$1::uuid`, userID)
	})
	return userID
}

func adminVerifyService(pool *pgxpool.Pool) *telemedicine.Service {
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))
	return telemedicine.NewService(pool, settlement.NewService(pool, led)).
		WithTiers(tiers.NewService(pool)).
		WithAudit(doctor.NewRepository(pool))
}

type offlineFlags struct {
	verification string
	published    bool
	presence     string
	profileOn    bool
	dirAvailable bool
	dirOnline    bool
}

func readOfflineFlags(t *testing.T, pool *pgxpool.Pool, userID string) offlineFlags {
	t.Helper()
	var f offlineFlags
	if err := pool.QueryRow(context.Background(), `
		SELECT verification, is_published, presence, is_online
		FROM doctor_profiles WHERE user_id = $1::uuid`, userID).
		Scan(&f.verification, &f.published, &f.presence, &f.profileOn); err != nil {
		t.Fatalf("read profile flags: %v", err)
	}
	if err := pool.QueryRow(context.Background(), `
		SELECT EXISTS (SELECT 1 FROM doctors WHERE user_id = $1::uuid AND is_available),
		       EXISTS (SELECT 1 FROM doctors WHERE user_id = $1::uuid AND is_online)`, userID).
		Scan(&f.dirAvailable, &f.dirOnline); err != nil {
		t.Fatalf("read directory flags: %v", err)
	}
	return f
}

func TestLiveDB_VerifyDoctor_RejectTakesClinicianOfflineEverywhere(t *testing.T) {
	pool := adminPool(t)
	ctx := context.Background()
	reviewer := seedAdminReviewer(t, ctx, pool)
	userID := seedListedOnlineClinician(t, pool)

	if _, err := adminVerifyService(pool).VerifyDoctor(ctx, reviewer, userID,
		telemedicine.AdminVerifyDoctorRequest{Decision: "rejected", Reason: "MDCN licence lapsed"}); err != nil {
		t.Fatalf("reject: %v", err)
	}

	f := readOfflineFlags(t, pool, userID)
	if f.verification != "rejected" {
		t.Errorf("doctor_profiles.verification = %q, want rejected", f.verification)
	}
	if f.published {
		t.Error("is_published=true after an admin rejection — the console refused the clinician, the profile still lists them")
	}
	if f.presence != "offline" || f.profileOn {
		t.Errorf("profile presence=%q is_online=%v after an admin rejection — the provider app still shows Online", f.presence, f.profileOn)
	}
	if f.dirAvailable {
		t.Error("doctors.is_available=true after an admin rejection — the refused clinician is still in the patient directory")
	}
	if f.dirOnline {
		t.Error(`doctors.is_online=true after an admin rejection — the refused clinician is still on the patient "Available now" rail`)
	}
}

// The approve branch must not gain the offline write: routing it through
// TakeClinicianOffline would delist a clinician the admin just cleared.
func TestLiveDB_VerifyDoctor_ApproveLeavesOnlineClinicianOnline(t *testing.T) {
	pool := adminPool(t)
	ctx := context.Background()
	reviewer := seedAdminReviewer(t, ctx, pool)
	userID := seedListedOnlineClinician(t, pool)

	if _, err := adminVerifyService(pool).VerifyDoctor(ctx, reviewer, userID,
		telemedicine.AdminVerifyDoctorRequest{Decision: "approved"}); err != nil {
		t.Fatalf("approve: %v", err)
	}

	f := readOfflineFlags(t, pool, userID)
	if f.verification != "approved" {
		t.Fatalf("verification = %q, want approved", f.verification)
	}
	if f.presence != "online" || !f.profileOn {
		t.Errorf("approving logged the clinician out: presence=%q is_online=%v", f.presence, f.profileOn)
	}
	if !f.dirAvailable || !f.dirOnline {
		t.Errorf("approving de-listed the clinician: available=%v online=%v", f.dirAvailable, f.dirOnline)
	}
}
