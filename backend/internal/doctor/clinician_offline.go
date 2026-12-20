package doctor

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"
)

// execer is satisfied by both *pgxpool.Pool and pgx.Tx, so the offline write below can
// run on its own or inside a transaction the caller already holds. It has to be able to
// do both: the compliance console locks the profile and writes its audit row in one
// transaction, and the licence sweep has to move several clinicians atomically — neither
// can be made to commit early by a helper that opens its own transaction, and neither can
// be left with a half-applied state by a helper that writes the two tables on its own.
type execer interface {
	Exec(ctx context.Context, query string, args ...any) (pgconn.CommandTag, error)
}

// TakeClinicianOffline is the single owner of "this clinician is not listed and not
// reachable": one statement pair over doctor_profiles (the table the review console and
// the provider's own app read) and doctors (the table the patient directory filters).
//
// Before this existed the state was written by four callers with four different column
// sets, and each omission was a live defect:
//
//   - telemedadmin/compliance (manual suspend) wrote all six columns.
//   - SuspendExpiredDoctorLicences (the HL-2 auto-sweep) wrote two, so a doctor
//     suspended for an expired MDCN licence stayed is_available/is_online in the patient
//     directory and stayed presence='online' in their own app (issue #1016).
//   - SetProfileVerification(publish=false) wrote four, leaving doctors.is_online and
//     doctor_profiles.presence true.
//   - the telemedicine admin mirror wrote one.
//
// doctors_block_when_suspended (20271099000090) is not a fallback for the missing
// writes: it is BEFORE INSERT OR UPDATE OF is_available, is_online ON doctors, so it only
// runs when something writes the directory row, and it is not applied in production yet
// (issue #1016 item 4, tracked in #712). The write that does the suspending has to own
// the whole state.
//
// Zero rows on the directory side is normal — a profile that was never listed has no
// doctors row — and an UPDATE never creates one, which is the rule SetPresence
// holds for the same reason: suspending must not list anyone.
func TakeClinicianOffline(ctx context.Context, ex execer, userID, verification string) error {
	if verification == "approved" {
		// Reachable by any future caller, and the one mistake this helper must not
		// make silently: an approval written through the offline path would delist and
		// log out the clinician while the review table says they are cleared.
		return fmt.Errorf("doctor: TakeClinicianOffline refuses verification=%q — an approved clinician is not offline", verification)
	}
	if _, err := ex.Exec(ctx, `
		UPDATE doctor_profiles
		SET verification=$2, is_published=false, is_online=false, presence='offline', updated_at=now()
		WHERE user_id=$1`, userID, verification); err != nil {
		return fmt.Errorf("doctor: suspend profile %s as %s: %w", userID, verification, err)
	}
	if _, err := ex.Exec(ctx, `
		UPDATE doctors SET is_available=false, is_online=false WHERE user_id=$1`, userID); err != nil {
		return fmt.Errorf("doctor: de-list directory row %s: %w", userID, err)
	}
	return nil
}
