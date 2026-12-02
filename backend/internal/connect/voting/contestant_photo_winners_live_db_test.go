package connectvoting

// LIVE-DB test for the winners card's contestant photo — the third read of
// `contestants.photo_url` in this package, after the roster (#1172) and the
// voter's receipts.
//
// Why live: the unit tests can pin `resolveContestantPhoto` and
// `withWinnerPhotos`, but the symptom lives in the seam — `Repository.ListWinners`
// joins the column into `EditionWinner.ContestantPhoto`, and only a real row makes
// the JSON the phone receives provable. A mock would accept a winners SELECT that
// forgets the join, a `publishedOnly` gate that leaks an unpublished winner, or a
// service method that returns the repository slice untouched, and production would
// answer with the raw upload blob. That is exactly what the mobile app cannot
// render: `contestantPhotoUri` deliberately returns undefined for a blob, so
// WinnersSection drew a monogram for every declared winner whose photo came from
// the registration flow while the leaderboard beside it drew the face.
//
// GATED ON TEST_DATABASE_URL only (see railTestPool):
//
//	TEST_DATABASE_URL='postgres://paymax:paymax@localhost:5432/paymax?sslmode=disable' \
//	  go test ./internal/connect/voting/ -run TestLiveDB_WinnersPhoto -v

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// seedPublishedWinner files one edition winner whose contestant row carries
// `stored` in photo_url, with the declaration published and the contest's results
// published so the public read is expected to answer. Returns the contest id and
// the contestant id.
func seedPublishedWinner(t *testing.T, pool *pgxpool.Pool, stored string) (contestID, contestantID string) {
	t.Helper()
	ctx := context.Background()

	contestID = railTestContest(t, pool, 0)
	contestantID = uuid.NewString()

	// edition_winners FKs are ON DELETE CASCADE to both parents, so removing the
	// contestant removes the winner row; registered after railTestContest's own
	// cleanup, hence run before it (t.Cleanup is LIFO).
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM public.contestants WHERE id = $1`, contestantID)
	})

	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contestants (id, name, photo_url, connect_contest_id, status, is_active)
		VALUES ($1, 'ZZ winners photo', $2, $3::uuid, 'approved', true)`,
		contestantID, stored, contestID); err != nil {
		t.Fatalf("seed contestant: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.edition_winners (connect_contest_id, contestant_id, declaration_status)
		VALUES ($1::uuid, $2::uuid, 'published')`, contestID, contestantID); err != nil {
		t.Fatalf("seed winner: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE public.connect_contests SET results_status = 'results_published' WHERE id = $1::uuid`,
		contestID); err != nil {
		t.Fatalf("publish results: %v", err)
	}
	return contestID, contestantID
}

// The winners read must hand out the photo reader URL, not the stored blob — and
// the row must really hold a blob, or this test proves nothing.
func TestLiveDB_WinnersPhotoIsResolvedOnTheWire(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	blob := uploadBlobFor(photoObjectKey)
	contestID, contestantID := seedPublishedWinner(t, pool, blob)

	var stored string
	if err := pool.QueryRow(ctx, `SELECT photo_url FROM public.contestants WHERE id = $1`, contestantID).
		Scan(&stored); err != nil {
		t.Fatalf("read back stored photo: %v", err)
	}
	if stored != blob {
		t.Fatalf("fixture photo_url = %q, want the upload blob verbatim — the trigger did not store what the wizard sent", stored)
	}

	repo := NewRepository(pool)
	svc := NewService(repo, nil, nil, nil, nil)
	svc.SetMediaBaseURL("https://web.test")

	out, err := svc.ListWinners(ctx, contestID, true)
	if err != nil {
		t.Fatalf("ListWinners: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("winners = %d rows, want 1", len(out))
	}
	want := "https://web.test/api/v1/contestants/" + contestantID + "/photo"
	if out[0].ContestantPhoto != want {
		t.Errorf("contestant_photo = %q, want %q", out[0].ContestantPhoto, want)
	}
	if strings.HasPrefix(out[0].ContestantPhoto, "{") {
		t.Error("the raw upload blob reached the wire — the phone renders initials for it")
	}
}

// Without a media base the reader path stays root-relative, the same shape the
// roster returns, so the client that knows its own origin is the one that
// absolutises it.
func TestLiveDB_WinnersPhotoWithoutMediaBaseStaysRootRelative(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	contestID, contestantID := seedPublishedWinner(t, pool, uploadBlobFor(photoObjectKey))

	svc := NewService(NewRepository(pool), nil, nil, nil, nil)
	out, err := svc.ListWinners(ctx, contestID, true)
	if err != nil {
		t.Fatalf("ListWinners: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("winners = %d rows, want 1", len(out))
	}
	want := "/api/v1/contestants/" + contestantID + "/photo"
	if out[0].ContestantPhoto != want {
		t.Errorf("contestant_photo = %q, want %q", out[0].ContestantPhoto, want)
	}
}

// A pasted external photo is not ours to route and must survive the resolution
// untouched; an empty column must stay empty so the app draws its placeholder.
func TestLiveDB_WinnersPhotoKeepsForeignAndEmptyValues(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	for _, tc := range []struct{ name, stored, want string }{
		{"pasted url", "https://cdn.example/winner.png", "https://cdn.example/winner.png"},
		{"empty", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			contestID, contestantID := seedPublishedWinner(t, pool, tc.stored)
			svc := NewService(NewRepository(pool), nil, nil, nil, nil)
			out, err := svc.ListWinners(ctx, contestID, true)
			if err != nil {
				t.Fatalf("ListWinners: %v", err)
			}
			if len(out) != 1 {
				t.Fatalf("winners = %d rows, want 1 (contestant %s)", len(out), contestantID)
			}
			if out[0].ContestantPhoto != tc.want {
				t.Errorf("contestant_photo = %q, want %q", out[0].ContestantPhoto, tc.want)
			}
		})
	}
}

// The resolution must not disturb the visibility gate this read exists to enforce:
// a declared-but-not-published winner is invisible to the public read and present
// for the admin one.
func TestLiveDB_WinnersPhotoResolutionKeepsThePublishGate(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	contestID, contestantID := seedPublishedWinner(t, pool, uploadBlobFor(photoObjectKey))
	if _, err := pool.Exec(ctx, `
		UPDATE public.edition_winners SET declaration_status = 'declared' WHERE contestant_id = $1::uuid`,
		contestantID); err != nil {
		t.Fatalf("retract declaration: %v", err)
	}

	svc := NewService(NewRepository(pool), nil, nil, nil, nil)
	pub, err := svc.ListWinners(ctx, contestID, true)
	if err != nil {
		t.Fatalf("ListWinners(published): %v", err)
	}
	if len(pub) != 0 {
		t.Errorf("public read returned %d rows for an unpublished declaration", len(pub))
	}
	all, err := svc.ListWinners(ctx, contestID, false)
	if err != nil {
		t.Fatalf("ListWinners(all): %v", err)
	}
	if len(all) != 1 {
		t.Fatalf("admin read = %d rows, want 1", len(all))
	}
	want := "/api/v1/contestants/" + contestantID + "/photo"
	if all[0].ContestantPhoto != want {
		t.Errorf("admin contestant_photo = %q, want %q", all[0].ContestantPhoto, want)
	}
}
