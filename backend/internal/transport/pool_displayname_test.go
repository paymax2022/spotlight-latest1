package transport

// Rank 11: the roster's legal name is a server-side boundary, not a client courtesy.
//
// participantCols selects COALESCE(NULLIF(up.full_name,''), up.display_name) — a legal
// full name — and participantRow.view copied it verbatim onto the wire for every plane,
// leaving the first-name-plus-initial rule (DRV-09) to `poolParticipantName` in the app
// (`mobile-app/reactnative/src/features/mobility/utils/poolingWire.ts:436-441`, whose own
// comment admits the payload "carries a legal full name"). Anything that is not the app —
// a proxy log, a modified client, a screen-reader cache, the admin roster served to a
// commuter's own token — saw the whole name. These tests pin what each viewer may learn.
//
// They are offline on purpose: they exercise the projection, not a database, so they run
// in `go test ./internal/transport/` with no TEST_DATABASE_URL, which is more than the
// live-DB suites in this package can say.

import (
	"testing"

	"spotlight/backend/internal/transport/pooling"
)

func TestPoolParticipantViewClampsTheLegalNameOutsideAdmin(t *testing.T) {
	const full = "Chinedu Obi Wang"
	seat := func(riderID string) participantRow {
		name := full
		return participantRow{
			ID: "m-" + riderID, RiderID: riderID, Role: pooling.RoleJoiner,
			State: pooling.StateApproved, DisplayName: &name,
		}
	}

	// A commuter reading someone else's seat. This is the rail the audit called the
	// leak: the answer used to be the legal name, clamped only after arrival.
	other := seat("r-1").view(poolViewer{userID: "r-2"}, nil)
	if other.DisplayName != "Chinedu W." {
		t.Errorf("another commuter's seat: DisplayName = %q, want the DRV-09 form %q", other.DisplayName, "Chinedu W.")
	}
	// The avatar letters come from the same projection, or the app is left rendering
	// "CO" beside "Chinedu W." — initialsOf takes the first two fields, so the legal
	// name and the clamped name disagree whenever there are more than two.
	if other.Initials != "CW" {
		t.Errorf("another commuter's seat: Initials = %q, want %q to agree with the name shown", other.Initials, "CW")
	}

	// The driver is told who to expect by a code and a first name, which is the product
	// rule, so the driver plane is clamped too even though it may see rider ids.
	drv := seat("r-1").view(poolViewer{userID: "drv-1", identified: true}, nil)
	if drv.DisplayName != "Chinedu W." || drv.Initials != "CW" {
		t.Errorf("driver plane: got %q / %q, want %q / %q", drv.DisplayName, drv.Initials, "Chinedu W.", "CW")
	}
	if drv.RiderID != "r-1" {
		t.Errorf("driver plane: RiderID = %q, want the id to stay — hand-off needs it, DRV-09 does not", drv.RiderID)
	}

	// Own seat: a commuter is allowed their own name.
	mine := seat("r-1").view(poolViewer{userID: "r-1"}, nil)
	if mine.DisplayName != full {
		t.Errorf("own seat: DisplayName = %q, want the caller's own legal name %q", mine.DisplayName, full)
	}

	// Support and the admin console are the planes that must identify a passenger — for a
	// void, a dispute, or the PIN lock rank 6 leaves them holding. They keep the whole name.
	admin := seat("r-1").view(poolViewer{userID: "admin", identified: true, fullNames: true}, nil)
	if admin.DisplayName != full || admin.Initials != "CO" {
		t.Errorf("admin plane: got %q / %q, want %q / %q", admin.DisplayName, admin.Initials, full, "CO")
	}
}

func TestPoolParticipantViewClampDoesNotInventOrVanish(t *testing.T) {
	one := "Bola"
	two := "Bola A."
	blank := ""
	for _, tc := range []struct {
		label string
		raw   *string
		want  string
	}{
		// One word: nothing to abbreviate, so no invented initial and no truncation.
		{"single word", &one, "Bola"},
		// Already-clamped input must survive unchanged rather than losing to "Bola.":
		// the rule is idempotent or an app that re-renders a clamped value corrupts it.
		{"already clamped", &two, "Bola A."},
		{"empty name", &blank, ""},
		// An absent name stays absent. "Passenger" is the app's fallback for a missing
		// label (`poolingWire.ts:438`); the wire inventing one would be a new fiction.
		{"null name", nil, ""},
	} {
		row := participantRow{ID: "m-1", RiderID: "r-1", State: pooling.StateApproved, DisplayName: tc.raw}
		v := row.view(poolViewer{userID: "r-2"}, nil)
		if v.DisplayName != tc.want {
			t.Errorf("%s: DisplayName = %q, want %q", tc.label, v.DisplayName, tc.want)
		}
		if len(tc.want) > 0 && v.DisplayName == "" {
			t.Errorf("%s: clamped to nothing", tc.label)
		}
	}
}

func TestPoolAdminRailsKeepTheLegalName(t *testing.T) {
	// The projection field exists to be set deliberately, not defaulted. If a future rail
	// hands a commuter's token an admin viewer, this is the test that says so.
	name := "Amina Bello"
	row := participantRow{ID: "m-1", RiderID: "r-1", Role: pooling.RolePrimary,
		State: pooling.StateApproved, DisplayName: &name}
	anon := row.view(poolViewer{}, nil)
	if anon.DisplayName != "Amina B." {
		t.Errorf("unidentified viewer: DisplayName = %q, want %q", anon.DisplayName, "Amina B.")
	}
	support := row.view(poolViewer{userID: "admin", identified: true, fullNames: true}, nil)
	if support.DisplayName != name {
		t.Errorf("support viewer: DisplayName = %q, want the legal name %q", support.DisplayName, name)
	}
}
