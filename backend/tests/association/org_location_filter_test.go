package association_test

// The Associations browse screen gained a multi-select location filter. These
// tests are the contract for the server half of it, and every one of them was
// written and run BEFORE the filter existed: they failed (first as a compile
// error on the new signature, then as a real assertion failure once the
// parameter was accepted and ignored), and only then did the WHERE clause land.
//
// Live-DB, same harness as live_db_integration_test.go — skipped when
// TEST_DATABASE_URL is unset. Each test seeds its own rows under a unique uuid
// suffix so it cannot collide with whatever else lives in the dev database, and
// relies on deleteOrganisation's FK walk for cleanup.
//
// Why the rule is "typed HQ text OR a state chapter" rather than one column:
// assoc_organisations.location is a single nullable free-text field (the wizard
// placeholder is "e.g. Lagos, Nigeria"), while an association that IS organised
// by state records that as one assoc_chapters row per state — see
// mobile-app/reactnative/app/association/create/structure.tsx, whose STATEWIDE
// path calls addChapter({name: state}). An organisation with chapters but no HQ
// text is exactly the "association has multi location" case the filter exists
// for, so a location-column-only predicate would answer it with an empty list.

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/association"
)

// seedListedOrg inserts a published organisation with an optional HQ location
// and any number of STATE chapters, and returns its name. The name is unique so
// an assertion can identify the row without depending on result ordering.
func seedListedOrg(t *testing.T, ctx context.Context, pool *pgxpool.Pool, location string, chapters ...string) string {
	t.Helper()
	name := "LocFilter " + uuid.New().String()[:8]
	var loc any
	if location != "" {
		loc = location
	}
	id := uuid.New().String()
	if _, err := pool.Exec(ctx, `
		INSERT INTO assoc_organisations (id, name, category, group_type, approval_rule, published, location)
		VALUES ($1, $2, 'Professional', 'CLOSED', 'ADMIN', true, $3)`, id, name, loc); err != nil {
		t.Fatalf("seed organisation %s: %v", name, err)
	}
	t.Cleanup(func() { deleteOrganisation(context.Background(), pool, id) })
	for _, ch := range chapters {
		if _, err := pool.Exec(ctx,
			`INSERT INTO assoc_chapters (id, organisation_id, name, level) VALUES ($1, $2, $3, 'STATE')`,
			uuid.New().String(), id, ch); err != nil {
			t.Fatalf("seed chapter %s on %s: %v", ch, name, err)
		}
	}
	return name
}

func listedNames(orgs []association.OrganisationSummary) map[string]bool {
	got := map[string]bool{}
	for _, o := range orgs {
		got[o.Name] = true
	}
	return got
}

func assertListed(t *testing.T, got map[string]bool, want bool, name string) {
	t.Helper()
	if got[name] != want {
		verb, hint := "included", "an organisation that should not match the selection leaked in"
		if want {
			verb, hint = "omitted", "an organisation that should match the selection is missing"
		}
		t.Errorf("result %s %q — %s", verb, name, hint)
	}
}

func TestGetOrganisations_LocationFilterMatchesTypedHQText(t *testing.T) {
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	lagos := seedListedOrg(t, ctx, pool, "Lagos, Nigeria")
	kano := seedListedOrg(t, ctx, pool, "Kano, Nigeria")

	orgs, err := svc.GetOrganisations(ctx, "", []string{"Lagos"}, 100, 0)
	if err != nil {
		t.Fatalf("GetOrganisations: %v", err)
	}
	got := listedNames(orgs)
	assertListed(t, got, true, lagos)
	assertListed(t, got, false, kano)
}

func TestGetOrganisations_LocationFilterAlsoMatchesStateChapters(t *testing.T) {
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	// No HQ text at all: the association's locations ARE its chapters.
	byChapter := seedListedOrg(t, ctx, pool, "", "Enugu", "Abia")
	other := seedListedOrg(t, ctx, pool, "Kano, Nigeria")

	for _, want := range []string{"Enugu", "Abia"} {
		orgs, err := svc.GetOrganisations(ctx, "", []string{want}, 100, 0)
		if err != nil {
			t.Fatalf("GetOrganisations(%s): %v", want, err)
		}
		got := listedNames(orgs)
		assertListed(t, got, true, byChapter)
		assertListed(t, got, false, other)
	}
}

func TestGetOrganisations_LocationFilterIsORAcrossSelections(t *testing.T) {
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	lagos := seedListedOrg(t, ctx, pool, "Lagos, Nigeria")
	kano := seedListedOrg(t, ctx, pool, "Kano, Nigeria")
	none := seedListedOrg(t, ctx, pool, "Enugu")

	orgs, err := svc.GetOrganisations(ctx, "", []string{"Lagos", "Kano"}, 100, 0)
	if err != nil {
		t.Fatalf("GetOrganisations: %v", err)
	}
	got := listedNames(orgs)
	assertListed(t, got, true, lagos)
	assertListed(t, got, true, kano)
	assertListed(t, got, false, none)
}

func TestGetOrganisations_CommaJoinedLocationParamFilters(t *testing.T) {
	// The exact shape the mobile client sends: ONE `location` param whose value is
	// comma-joined, because axios serialises a JS array as `location[]`, which
	// gin's QueryArray never reads. So the service receives a single-element slice
	// and has to split it — otherwise the filter searches for an association based
	// in a place literally spelled "Lagos,Kano" and returns nothing.
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	lagos := seedListedOrg(t, ctx, pool, "Lagos, Nigeria")
	kano := seedListedOrg(t, ctx, pool, "Kano, Nigeria")
	none := seedListedOrg(t, ctx, pool, "Enugu")

	orgs, err := svc.GetOrganisations(ctx, "", []string{"Lagos,Kano"}, 100, 0)
	if err != nil {
		t.Fatalf("GetOrganisations: %v", err)
	}
	got := listedNames(orgs)
	assertListed(t, got, true, lagos)
	assertListed(t, got, true, kano)
	assertListed(t, got, false, none)
}

func TestGetOrganisations_EmptyLocationSelectionStaysUnfiltered(t *testing.T) {
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	a := seedListedOrg(t, ctx, pool, "Lagos, Nigeria")
	b := seedListedOrg(t, ctx, pool, "") // no location whatsoever

	for _, sel := range [][]string{nil, {}} {
		orgs, err := svc.GetOrganisations(ctx, "", sel, 100, 0)
		if err != nil {
			t.Fatalf("GetOrganisations(nil/empty): %v", err)
		}
		got := listedNames(orgs)
		assertListed(t, got, true, a)
		// The blank-selection list must not silently become "has a location".
		assertListed(t, got, true, b)
	}
}

func TestGetOrganisations_FCTSelectionMatchesAbujaSpelling(t *testing.T) {
	// The picker's option label for the Federal Capital Territory is exactly
	// "FCT - Abuja" (src/data/nigeria.ts), and 22 of the 37 labels are plain
	// state names with no dash. A hand-typed association HQ says "Abuja" or
	// "FCT", never the picker's compound label, so the dashed label has to be
	// matched on its parts — otherwise the most-searched capital in Nigeria
	// returns nothing.
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	abuja := seedListedOrg(t, ctx, pool, "Abuja, FCT")
	lagos := seedListedOrg(t, ctx, pool, "Lagos, Nigeria")

	orgs, err := svc.GetOrganisations(ctx, "", []string{"FCT - Abuja"}, 100, 0)
	if err != nil {
		t.Fatalf("GetOrganisations: %v", err)
	}
	got := listedNames(orgs)
	assertListed(t, got, true, abuja)
	assertListed(t, got, false, lagos)
}

func TestGetOrganisations_LocationFilterCombinesWithSearch(t *testing.T) {
	// Search and location are ANDed at the top level, ORed inside the location
	// list. A naive `WHERE search OR location` would return the sister org.
	pool := liveDBPool(t)
	ctx := context.Background()
	svc := newLiveAssociationService(pool)

	tag := uuid.New().String()[:8]
	suffix := " lc" + tag
	lagos := seedListedOrg(t, ctx, pool, "Lagos")
	kano := seedListedOrg(t, ctx, pool, "Kano")
	// Give the two seeded rows a searchable name sharing one token.
	if _, err := pool.Exec(ctx, `UPDATE assoc_organisations SET name = name || $2 WHERE name = $1`, lagos, suffix); err != nil {
		t.Fatalf("rename lagos: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE assoc_organisations SET name = name || $2 WHERE name = $1`, kano, suffix); err != nil {
		t.Fatalf("rename kano: %v", err)
	}
	lagos += suffix
	kano += suffix

	orgs, err := svc.GetOrganisations(ctx, "lc"+tag, []string{"Lagos"}, 100, 0)
	if err != nil {
		t.Fatalf("GetOrganisations: %v", err)
	}
	got := listedNames(orgs)
	assertListed(t, got, true, lagos)
	assertListed(t, got, false, kano)
}
