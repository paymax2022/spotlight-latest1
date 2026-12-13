package doctor

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// recordingExecer captures the statements TakeClinicianOffline issues without a
// database, so the guard that must fire BEFORE any write can be pinned at the point it
// protects rather than inferred from a live-DB test that only sees the aftermath.
type recordingExecer struct {
	sql []string
}

func (e *recordingExecer) Exec(ctx context.Context, query string, args ...any) (pgconn.CommandTag, error) {
	e.sql = append(e.sql, query)
	return pgconn.CommandTag{}, nil
}

// verification='approved' written through the offline path would delist and log out a
// clinician the caller just cleared. The live-DB suite cannot catch this by omission —
// every current caller passes a non-approved status — so the refusal is the contract.
func TestTakeClinicianOfflineRefusesAnApprovedStatus(t *testing.T) {
	ex := &recordingExecer{}
	err := TakeClinicianOffline(context.Background(), ex, "user-1", "approved")
	if err == nil {
		t.Fatal("TakeClinicianOffline accepted verification='approved' — an approval written here would remove the clinician from the patient directory")
	}
	if len(ex.sql) != 0 {
		t.Errorf("the guard issued %d statement(s) before refusing: %s", len(ex.sql), strings.Join(ex.sql, " | "))
	}
}

// The two statements are the whole point of the helper: the profile write alone is what
// produced issue #1016, and the directory write alone would leave the provider's own app
// showing Online.
func TestTakeClinicianOfflineWritesBothTables(t *testing.T) {
	for _, status := range []string{"suspended", "rejected", "needs_info"} {
		ex := &recordingExecer{}
		if err := TakeClinicianOffline(context.Background(), ex, "user-1", status); err != nil {
			t.Fatalf("%s: %v", status, err)
		}
		if len(ex.sql) != 2 {
			t.Fatalf("%s: issued %d statements, want the profile write and the directory write", status, len(ex.sql))
		}
		if !strings.Contains(ex.sql[0], "doctor_profiles") {
			t.Errorf("%s: first statement does not write doctor_profiles: %s", status, ex.sql[0])
		}
		if !strings.Contains(ex.sql[1], "UPDATE doctors") {
			t.Errorf("%s: second statement does not write the doctors directory row: %s", status, ex.sql[1])
		}
	}
}
