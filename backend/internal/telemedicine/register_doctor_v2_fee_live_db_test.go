package telemedicine_test

// LIVE-DB regression: POST /v1/telemedicine/doctor/register (RegisterDoctorV2)
// must work WITHOUT a fee.
//
// The health-premium V2 request has no consult_fee_kobo field at all, but the
// V2 INSERT omitted the column entirely — and doctors.consult_fee_kobo was
// BIGINT NOT NULL with no DEFAULT (CHECK >= 100 from the legacy 2026-06-16
// schema, which only made sense while the V1 request carried a required fee).
// Every V2 register therefore died with SQLSTATE 23502 and the handler mapped
// it to a bare 500: the doctor-onboarding front door was dead-on-arrival in
// every environment (proved 2026-12-17 against an origin/main binary + fully
// migrated local stack).
//
// Contract after the fix (migration 20272700000000 + service/model change):
//   - the INSERT always writes the column; absent request fee ⇒ 0,
//   - 0 means "unpriced" — BookAppointment already fails closed with
//     "consultation fee is not bookable" until a fee or a package is set,
//   - an explicit fee must satisfy the API floor (>= 100) and persists.
// Skips unless TEST_DATABASE_URL is set.

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/telemedicine"
)

func v2FeePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping telemedicine V2-register live-DB test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// seedAuthUser inserts a minimal auth.users row for the doctors.user_id FK and
// registers cleanup for it.
func seedAuthUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	ctx := context.Background()
	id := uuid.New().String()
	if _, err := pool.Exec(ctx,
		`INSERT INTO auth.users (id,email) VALUES ($1::uuid,$2) ON CONFLICT DO NOTHING`,
		id, id[:8]+"@seed.test"); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM doctors WHERE user_id=$1::uuid`, id)
		_, _ = pool.Exec(bg, `DELETE FROM auth.users WHERE id=$1::uuid`, id)
	})
	return id
}

func TestLiveDB_RegisterDoctorV2_WithoutFeePersistsUnpricedDoctor(t *testing.T) {
	pool := v2FeePool(t)
	ctx := context.Background()
	svc := telemedicine.NewService(pool, nil)
	user := seedAuthUser(t, pool)

	doc, err := svc.RegisterDoctorV2(ctx, user, telemedicine.RegisterDoctorV2Request{
		FullName:        "Dr No Fee",
		Email:           user[:8] + "@seed.test",
		Phone:           "08030000000",
		Specialty:       "general",
		YearsExperience: 4,
		MDCNNumber:      "MDCN/TEST/NOFEE",
	})
	if err != nil {
		t.Fatalf("RegisterDoctorV2 without a fee must succeed (2026-12-17: SQLSTATE 23502): %v", err)
	}
	if doc == nil || doc.ID == "" {
		t.Fatal("no doctor returned")
	}

	var fee int64
	if err := pool.QueryRow(ctx,
		`SELECT consult_fee_kobo FROM doctors WHERE id=$1::uuid`, doc.ID).Scan(&fee); err != nil {
		t.Fatalf("read back: %v", err)
	}
	if fee != 0 {
		t.Fatalf("absent fee must persist as 0 (= unpriced, fail-closed at booking), got %d", fee)
	}
	if doc.IsAvailable {
		t.Fatal("a freshly registered doctor must NOT be bookable-visible before verification")
	}
}

func TestLiveDB_RegisterDoctorV2_ExplicitFeePersists(t *testing.T) {
	pool := v2FeePool(t)
	ctx := context.Background()
	svc := telemedicine.NewService(pool, nil)
	user := seedAuthUser(t, pool)

	doc, err := svc.RegisterDoctorV2(ctx, user, telemedicine.RegisterDoctorV2Request{
		FullName:        "Dr Priced",
		Email:           user[:8] + "p@seed.test",
		Phone:           "08060000000",
		Specialty:       "cardiology",
		YearsExperience: 9,
		MDCNNumber:      "MDCN/TEST/PRICED",
		ConsultFeeKobo:  350_000,
	})
	if err != nil {
		t.Fatalf("RegisterDoctorV2 with a fee: %v", err)
	}
	var fee int64
	if err := pool.QueryRow(ctx,
		`SELECT consult_fee_kobo FROM doctors WHERE id=$1::uuid`, doc.ID).Scan(&fee); err != nil {
		t.Fatalf("read back: %v", err)
	}
	if fee != 350_000 {
		t.Fatalf("explicit fee must persist verbatim, got %d", fee)
	}
}
