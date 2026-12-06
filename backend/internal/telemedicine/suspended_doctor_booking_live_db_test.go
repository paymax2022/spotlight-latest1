package telemedicine_test

// Live-DB regression for issue #1016 item 6 on the booking side: assertDoctorApproved
// OR'd the two approval signals and consulted no negative one, so a clinician whose
// licence expired and who was auto-suspended kept taking bookings — the stale
// doctor_verifications.status='approved' row answered for them, because
// doctor_verifications has no 'suspended' status to be written.
//
// The fixture reaches that state by writing doctor_profiles alone, which is what the
// licence sweep did before the shared TakeClinicianOffline write existed and what any
// single-table writer still does. It deliberately does not write the `doctors` row
// afterwards: doctors_block_when_suspended is BEFORE INSERT OR UPDATE OF is_available,
// is_online, so a profile-only suspension never invokes it — and production has no such
// trigger at all (#1016 item 4, tracked in #712). The directory row therefore stays
// is_available=true, exactly as reported.
//
// Runs only with TEST_DATABASE_URL set.

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/telemedicine"

	goredis "github.com/redis/go-redis/v9"
)

// suspendOnProfileOnly is the pre-fix sweep's write: the profile column, nothing else.
func suspendOnProfileOnly(t *testing.T, pool *pgxpool.Pool, userID string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
		UPDATE doctor_profiles SET verification = 'suspended', is_published = false
		WHERE user_id = $1`, userID); err != nil {
		t.Fatalf("suspend profile: %v", err)
	}
}

func TestLiveDB_BookAppointment_SuspendedDoctorIsRefused(t *testing.T) {
	pool := uatFixesPool(t)
	ctx := context.Background()
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))
	svc := telemedicine.NewService(pool, settlement.NewService(pool, led)).WithTiers(tiers.NewService(pool))

	doctorID, doctorUserID, patientID := seedApprovedDoctor(t, ctx, pool, led, 150_000)
	if _, err := pool.Exec(ctx, `
		INSERT INTO doctor_profiles (user_id, name, verification, is_published)
		VALUES ($1::uuid, 'Dr Swept', 'approved', true)`, doctorUserID); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM doctor_profiles WHERE user_id=$1::uuid`, doctorUserID)
	})

	// Control first: this fixture is genuinely bookable, so the refusal below can only
	// come from the credential gate and not from a fixture the booking path rejects.
	if _, err := svc.BookAppointment(ctx, patientID, telemedicine.BookAppointmentRequest{
		DoctorID:       doctorID,
		ScheduledAt:    time.Now().Add(48 * time.Hour).Truncate(time.Second),
		IdempotencyKey: "sweep-control-" + uuid.New().String(),
	}); err != nil {
		t.Fatalf("control booking before suspension: %v", err)
	}

	suspendOnProfileOnly(t, pool, doctorUserID)

	// The directory row must still read available, or this test would be proving the
	// availability check rather than the credential gate.
	var stillAvailable bool
	if err := pool.QueryRow(ctx,
		`SELECT is_available FROM doctors WHERE id = $1`, doctorID).Scan(&stillAvailable); err != nil {
		t.Fatalf("read directory row: %v", err)
	}
	if !stillAvailable {
		t.Fatal("fixture lost doctors.is_available — the profile-only suspension was not left in the stale state #1016 reports")
	}

	_, err := svc.BookAppointment(ctx, patientID, telemedicine.BookAppointmentRequest{
		DoctorID:       doctorID,
		ScheduledAt:    time.Now().Add(50 * time.Hour).Truncate(time.Second),
		IdempotencyKey: "sweep-gate-" + uuid.New().String(),
	})
	if err == nil {
		t.Fatal("a suspended clinician took a booking — assertDoctorApproved let the stale approved verification answer for a suspension")
	}
	if !strings.Contains(err.Error(), "MDCN") {
		t.Fatalf("refusal must come from the credential gate, got: %v", err)
	}
}

// An approved clinician who is listed and whose profile is suspended afterwards — the
// sequence ToggleDoctorAvailability + the pre-fix sweep actually produce — must still be
// refused. The order matters: the profile row is re-inserted AFTER the directory write, so
// doctors_block_when_suspended never fires (it is BEFORE INSERT OR UPDATE OF is_available,
// is_online ON doctors) and the stale-online state survives even on a database that has the
// guard applied. Production has no guard at all (#1016 item 4, tracked in #712).
func TestLiveDB_BookAppointment_SuspendedThenRelistedDoctorIsRefused(t *testing.T) {
	pool := uatFixesPool(t)
	ctx := context.Background()
	led := ledger.NewService(ledger.NewRepository(pool), (*goredis.Client)(nil))
	svc := telemedicine.NewService(pool, settlement.NewService(pool, led)).WithTiers(tiers.NewService(pool))

	doctorID, doctorUserID, patientID := seedApprovedDoctor(t, ctx, pool, led, 150_000)
	if _, err := pool.Exec(ctx, `
		INSERT INTO doctor_profiles (user_id, name, verification, is_published)
		VALUES ($1::uuid, 'Dr Relisted', 'approved', true)`, doctorUserID); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM doctor_profiles WHERE user_id=$1::uuid`, doctorUserID)
	})

	// Lift the directory flag while no profile row can veto it, then record the
	// suspension — one statement pair, the same effect ToggleDoctorAvailability followed
	// by an auto-suspend has in production.
	if _, err := pool.Exec(ctx, `DELETE FROM doctor_profiles WHERE user_id = $1::uuid`, doctorUserID); err != nil {
		t.Fatalf("drop profile for the re-list window: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`UPDATE doctors SET is_available = true, is_online = true WHERE id = $1`, doctorID); err != nil {
		t.Fatalf("re-list: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO doctor_profiles (user_id, name, verification, is_published, presence, is_online)
		VALUES ($1::uuid, 'Dr Relisted', 'suspended', false, 'offline', false)`, doctorUserID); err != nil {
		t.Fatalf("re-seed suspended profile: %v", err)
	}

	var listed bool
	if err := pool.QueryRow(ctx, `SELECT is_available FROM doctors WHERE id = $1`, doctorID).Scan(&listed); err != nil {
		t.Fatalf("read directory row: %v", err)
	}
	if !listed {
		t.Fatal("the fixture lost doctors.is_available — this test needs the stale-online state #1016 reports to exist")
	}

	_, err := svc.BookAppointment(ctx, patientID, telemedicine.BookAppointmentRequest{
		DoctorID:       doctorID,
		ScheduledAt:    time.Now().Add(52 * time.Hour).Truncate(time.Second),
		IdempotencyKey: "sweep-relist-" + uuid.New().String(),
	})
	if err == nil {
		t.Fatal("a suspended clinician who is listed in the directory took a booking")
	}
	if !strings.Contains(err.Error(), "MDCN") {
		t.Fatalf("refusal must come from the credential gate, got: %v", err)
	}
}
