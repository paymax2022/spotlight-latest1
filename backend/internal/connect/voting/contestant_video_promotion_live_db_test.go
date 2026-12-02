package connectvoting

// LIVE-DB test for the contestant video profile's whole server-side arc:
// the wizard's answer → promote_registration_to_contestant → contestants.video_url
// → the roster row the phone and the admin console read.
//
// Why live: every step is a contract with a different plane. The column, its
// DEFAULT and the function body live in the database; the JSONB keys the test
// writes are the ones frontend-web's catalog (publicProfile.profileVideo, and the
// reality-show wizard's legacy media.introVideo) actually produces; the SQL the
// repository emits is the one that must now carry video_url. A mock accepts a
// SELECT that forgot the column and a fixture that misspells a key — and the
// symptom in production is the silent one the photo already had: the voter's
// profile simply has no player.
//
// GATED ON TEST_DATABASE_URL only (see railTestPool):
//
//	TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres' \
//	  go test ./internal/connect/voting/ -run TestLiveDB_ContestantVideo -v

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// wizardForm builds form_data the way the registration wizard leaves it: a JSON
// object whose values are the upload blobs verbatim. Marshalled rather than
// hand-concatenated because a blob is itself JSON, and the nested quotes are what
// makes the column reject the document.
func wizardForm(t *testing.T, answers map[string]string) string {
	t.Helper()
	encoded, err := json.Marshal(answers)
	if err != nil {
		t.Fatalf("build form_data: %v", err)
	}
	return string(encoded)
}

// uploadBlobFor is the exact shape /api/registration/uploads returns, and the
// reason the roster cannot sign the key itself: the bytes went to R2 only if the
// web deployment had credentials, otherwise to that server's own disk.
func uploadBlobFor(key string) string {
	return fmt.Sprintf(`{"fileName":"%s","previewUrl":"/api/registration/uploads/%s","storageKey":"%s"}`,
		key, key, key)
}

// seedPromotedRegistration files a registration the way the wizard leaves it and
// promotes it, returning both ids. cleanup uses the registration id because
// promotion is keyed on it (contestants.registration_id, unique WHERE NOT NULL).
func seedPromotedRegistration(t *testing.T, pool *pgxpool.Pool, formData string) (registrationID, contestantID string) {
	t.Helper()
	ctx := context.Background()
	registrationID = uuid.NewString()
	contestID := uuid.NewString()
	slug := "zzvideo-" + contestID[:8]

	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM public.contestants WHERE registration_id = $1`, registrationID)
		_, _ = pool.Exec(c, `DELETE FROM public.registrations WHERE id = $1`, registrationID)
		_, _ = pool.Exec(c, `DELETE FROM public.contests WHERE id = $1`, contestID)
	})

	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contests (id, name, slug, status, category)
		VALUES ($1, $2, $3, 'active', 'Music')`, contestID, "ZZ video promo "+slug, slug); err != nil {
		t.Fatalf("insert contest: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.registrations (id, contest_slug, reference, status, form_data)
		VALUES ($1, $2, $3, 'approved', $4::jsonb)`,
		// registrations.reference_format = '^[A-Z0-9]+-[0-9]+-[A-Z0-9]+$'
		registrationID, slug, "VID-2027210001-ABC", formData); err != nil {
		t.Fatalf("insert registration: %v", err)
	}

	if err := pool.QueryRow(ctx,
		`SELECT public.promote_registration_to_contestant($1::uuid)`, registrationID).
		Scan(&contestantID); err != nil {
		t.Fatalf("promote: %v", err)
	}
	return registrationID, contestantID
}

func storedVideo(t *testing.T, pool *pgxpool.Pool, contestantID string) string {
	t.Helper()
	var video string
	if err := pool.QueryRow(context.Background(),
		`SELECT video_url FROM public.contestants WHERE id = $1`, contestantID).Scan(&video); err != nil {
		t.Fatalf("read promoted contestant: %v", err)
	}
	return video
}

// The new column's DEFAULT, not just its existence: the roster is built from
// legacy rows too, and a nullable video_url would scan into a string as NULL and
// break every promotion path that never mentions the key.
func TestLiveDB_ContestantVideoColumnIsReadyForLegacyRows(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	var notNull, hasDefault bool
	if err := pool.QueryRow(ctx, `
		SELECT attnotnull, atthasdef
		FROM pg_attribute
		WHERE attrelid = 'public.contestants'::regclass AND attname = 'video_url'`).
		Scan(&notNull, &hasDefault); err != nil {
		t.Fatalf("video_url column: %v", err)
	}
	if !notNull || !hasDefault {
		t.Fatalf("video_url attnotnull=%v atthasdef=%v, want NOT NULL with a DEFAULT so rows predating the feature stay scannable", notNull, hasDefault)
	}

	// A row written without the column (the mobile/admin contestant writers do
	// exactly this) must still promote-and-list cleanly.
	contestID := railTestContest(t, pool, 0)
	id := uuid.NewString()
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM public.contestants WHERE id = $1`, id)
	})
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contestants (id, name, connect_contest_id, status, is_active)
		VALUES ($1, 'ZZ no video', $2::uuid, 'approved', true)`, id, contestID); err != nil {
		t.Fatalf("seed contestant without a video: %v", err)
	}

	repo := NewRepository(pool)
	svc := NewService(repo, nil, nil, nil, nil)
	svc.SetMediaBaseURL("https://web.test")
	list, err := svc.ListRoster(ctx, contestID, false, "")
	if err != nil {
		t.Fatalf("ListRoster: %v", err)
	}
	for _, e := range list {
		if e.ContestantID == id && e.VideoURL != "" {
			t.Errorf("contestant with no upload reports VideoURL=%q, want \"\" so the player stays hidden", e.VideoURL)
		}
	}
}

func TestLiveDB_ContestantVideoSurvivesPromotion(t *testing.T) {
	pool := railTestPool(t)
	key := "registration/" + uuid.NewString() + "/profile.mp4"

	_, contestantID := seedPromotedRegistration(t, pool, wizardForm(t, map[string]string{
		"personal.firstName":         "Ada",
		"personal.lastName":          "Nwosu",
		"publicProfile.profilePhoto": uploadBlobFor("registration/u1/p.jpeg"),
		"publicProfile.profileVideo": uploadBlobFor(key),
	}))

	stored := storedVideo(t, pool, contestantID)
	if stored != uploadBlobFor(key) {
		t.Errorf("promoted video_url = %q, want the upload blob %q — the voter reader can only resolve what promotion kept verbatim",
			stored, uploadBlobFor(key))
	}
}

// The reality-show wizard stores its intro clip under the media.* key and has no
// knowledge of the public-profile field; promotion still has to find it.
func TestLiveDB_ContestantVideoFallsBackToIntroUpload(t *testing.T) {
	pool := railTestPool(t)
	key := "registration/" + uuid.NewString() + "/intro.mov"

	_, contestantID := seedPromotedRegistration(t, pool, wizardForm(t, map[string]string{
		"personal.firstName": "Ada",
		"personal.lastName":  "Nwosu",
		"media.introVideo":   uploadBlobFor(key),
	}))

	if got := storedVideo(t, pool, contestantID); got != uploadBlobFor(key) {
		t.Errorf("promoted video_url = %q, want the legacy media.introVideo blob %q", got, uploadBlobFor(key))
	}
}

// An applicant who skips the optional upload must not leave the column holding
// somebody else's key, and a later re-promotion (the function fires on every
// approval) must not erase a video the first pass stored.
func TestLiveDB_ContestantVideoSurvivesRePromotion(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()
	key := "registration/" + uuid.NewString() + "/profile.mp4"

	registrationID, contestantID := seedPromotedRegistration(t, pool, wizardForm(t, map[string]string{
		"personal.firstName":         "Ada",
		"personal.lastName":          "Nwosu",
		"publicProfile.profileVideo": uploadBlobFor(key),
	}))

	// Same registration, now approved with the optional field cleared.
	if _, err := pool.Exec(ctx, `
		UPDATE public.registrations SET form_data = '{"personal.firstName":"Ada","personal.lastName":"Nwosu"}'::jsonb
		WHERE id = $1`, registrationID); err != nil {
		t.Fatalf("clear the optional answer: %v", err)
	}
	var again string
	if err := pool.QueryRow(ctx,
		`SELECT public.promote_registration_to_contestant($1::uuid)`, registrationID).Scan(&again); err != nil {
		t.Fatalf("re-promote: %v", err)
	}
	if again != contestantID {
		t.Fatalf("re-promotion created contestant %s instead of updating %s", again, contestantID)
	}

	if got := storedVideo(t, pool, contestantID); got != uploadBlobFor(key) {
		t.Errorf("video_url after re-promotion = %q, want the stored blob %q — an empty answer means \"unchanged\", not \"delete the applicant's video\"",
			got, uploadBlobFor(key))
	}
}

// The read boundary: the roster must hand out the web reader URL, root-relative
// without an origin and absolutised with one, and must pass through a video this
// app does not store rather than inventing a reader for it.
func TestLiveDB_ContestantVideoRosterResolution(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()
	contestID := railTestContest(t, pool, 0)

	for _, tc := range []struct {
		name   string
		stored string
		want   string
	}{
		{"upload blob becomes the reader URL", uploadBlobFor("registration/u9/profile.mp4"), "%s/api/v1/contestants/%s/video"},
		{"bare key becomes the reader URL", "registration/u9/profile.mp4", "%s/api/v1/contestants/%s/video"},
		{"external URL passes through", "https://cdn.example/clip.mp4", "https://cdn.example/clip.mp4"},
		{"truncated blob hands out nothing", `{"fileName":"clip.mp4"}`, ""},
		{"foreign key hands out nothing", "openmic/artist/clip.mp3", ""},
	} {
		id := uuid.NewString()
		if _, err := pool.Exec(ctx, `
			INSERT INTO public.contestants (id, name, connect_contest_id, status, is_active, video_url)
			VALUES ($1, 'ZZ roster video', $2::uuid, 'approved', true, $3)`, id, contestID, tc.stored); err != nil {
			t.Fatalf("seed %s: %v", tc.name, err)
		}
		t.Cleanup(func() {
			c := context.WithoutCancel(ctx)
			_, _ = pool.Exec(c, `DELETE FROM public.contestants WHERE id = $1`, id)
		})

		repo := NewRepository(pool)
		svc := NewService(repo, nil, nil, nil, nil)
		svc.SetMediaBaseURL("https://web.test")
		list, err := svc.ListRoster(ctx, contestID, false, "")
		if err != nil {
			t.Fatalf("ListRoster (%s): %v", tc.name, err)
		}

		var got string
		found := false
		for _, e := range list {
			if e.ContestantID == id {
				got, found = e.VideoURL, true
			}
		}
		if !found {
			t.Fatalf("%s: row missing from the roster the phone reads", tc.name)
		}

		want := tc.want
		if len(want) > 2 && want[0] == '%' {
			want = fmt.Sprintf(want, "https://web.test", id)
		}
		if got != want {
			t.Errorf("%s: roster VideoURL = %q, want %q", tc.name, got, want)
		}

		// GetContestant is the other read boundary; both must agree.
		single, err := svc.GetContestant(ctx, id, "")
		if err != nil {
			t.Fatalf("GetContestant (%s): %v", tc.name, err)
		}
		if single == nil || single.VideoURL != want {
			t.Errorf("%s: GetRosterEntry VideoURL = %+v, want %q", tc.name, single, want)
		}
	}
}
