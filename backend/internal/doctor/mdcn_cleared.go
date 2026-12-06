package doctor

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// querier is satisfied by both *pgxpool.Pool and pgx.Tx, so the credential read below can
// run on its own or inside a transaction the caller already holds.
type querier interface {
	QueryRow(ctx context.Context, query string, args ...any) pgx.Row
}

// RevokingProfileStates are the doctor_profiles.verification values that take a
// clinician's credential away. 'unsubmitted' and 'pending' are absent on purpose: they are
// not decisions, and a profile row that lags behind an approval the review console already
// recorded must not lock a clinician out (that lag is what SetProfileVerification and the
// telemedicine admin mirror could both leave behind before this predicate existed).
var RevokingProfileStates = []string{"suspended", "rejected", "needs_info"}

// mdcnClearedSQL is the one credential predicate every consumer shares.
//
// The positive half is the historical OR: an assisted-MDCN approval is recorded in
// doctor_verifications.status and mirrored onto doctor_profiles.verification, and legacy
// rows exist on one side only.
//
// The negative half is what the OR could not express, and the two CHECK constraints say why.
// Read off the live database: doctor_verifications_status_check allows
// unsubmitted/pending/needs_info/approved/rejected, while doctor_profiles_verification_check
// adds 'suspended'. A revocation is therefore not a legal value of the column the OR reads
// first, and can only ever land on doctor_profiles.verification — so reading the two approval
// columns without the revocation column let a swept or manually suspended clinician keep
// booking consultations and issuing prescriptions (issue #1016 item 6).
const mdcnClearedSQL = `
	SELECT (
		       EXISTS (SELECT 1 FROM doctor_verifications v
		               WHERE v.user_id = $1 AND v.status = 'approved')
		    OR EXISTS (SELECT 1 FROM doctor_profiles p
		               WHERE p.user_id = $1 AND p.verification = 'approved')
	       )
	   AND NOT EXISTS (SELECT 1 FROM doctor_profiles p
		               WHERE p.user_id = $1
		                 AND p.verification = ANY($2::text[]))`

// MDCNCleared reports whether the clinician holds a usable MDCN credential right now.
//
// Fail-closed by construction: an unreadable user id returns an error, and every caller
// treats an error as "not cleared" rather than proceeding. A user with no verification row
// and no profile row is simply not cleared.
//
// It does not consult doctor_verifications.licence_expiry. That is a deliberate open
// question, not an oversight: an expired licence is what *triggers* the sweep, and making
// expiry itself the gate would let booking and prescribing fail the instant a licence date
// passes but before the sweep (and its patient notifications) has run. Tracked as an owner
// decision in issue #1016.
func MDCNCleared(ctx context.Context, q querier, userID string) (bool, error) {
	var cleared bool
	if err := q.QueryRow(ctx, mdcnClearedSQL, userID, RevokingProfileStates).Scan(&cleared); err != nil {
		return false, fmt.Errorf("doctor: MDCN credential check for %s: %w", userID, err)
	}
	return cleared, nil
}
