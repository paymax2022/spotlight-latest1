package connectvoting

// LIVE-DB test for the stage roster's contestant photo — the fourth and last read of
// `contestants.photo_url` in this package, after the roster and receipts (#1172) and
// the winners list (#1193).
//
// Why live: the unit test can pin `withStagePhotos`, but the symptom lives in the seam
// — `Repository.GetContestantsByStage` COALESCEs the column into
// `StageContestant.PhotoURL` from a three-way LEFT JOIN, and only a real assignment
// row proves the SELECT still returns the contestant at all. A mock would accept a
// service method that hands the repository slice back untouched, and both mounted
// routes (the member group's GET /contests/:id/stages/:stageNum/contestants and the
// admin group's guarded copy) would answer with the raw upload blob.
//
// GATED ON TEST_DATABASE_URL only (see railTestPool):
//
//	TEST_DATABASE_URL='postgres://paymax:paymax@localhost:5432/paymax?sslmode=disable' \
//	  go test ./internal/connect/voting/ -run TestLiveDB_StagePhoto -v

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// seedStageContestant files one contestant in stage 1 of a throwaway contest, with
// `stored` in its photo_url. `contestant_stage_assignments.contest_id` points at the
// legacy `contests` table, not `connect_contests`, so this fixture needs its own
// contest row rather than railTestContest. Returns the contest id and contestant id.
func seedStageContestant(t *testing.T, pool *pgxpool.Pool, stored string) (contestID, contestantID string) {
	t.Helper()
	ctx := context.Background()

	contestID = uuid.NewString()
	contestantID = uuid.NewString()

	// Registered before the inserts so a failed insert still cleans up, and in
	// child-to-parent order because contestants.contest_id is ON DELETE SET NULL
	// while the assignment cascade hangs off both parents.
	t.Cleanup(func() {
		c := context.WithoutCancel(ctx)
		_, _ = pool.Exec(c, `DELETE FROM public.contestant_stage_assignments WHERE contestant_id = $1::uuid`, contestantID)
		_, _ = pool.Exec(c, `DELETE FROM public.contestants WHERE id = $1`, contestantID)
		_, _ = pool.Exec(c, `DELETE FROM public.contests WHERE id = $1`, contestID)
	})

	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contests (id, name, status)
		VALUES ($1, 'ZZ stage photo fixture', 'active')`, contestID); err != nil {
		t.Fatalf("seed contest: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contestants (id, name, photo_url, contest_id, status, is_active)
		VALUES ($1, 'ZZ stage photo', $2, $3::uuid, 'approved', true)`,
		contestantID, stored, contestID); err != nil {
		t.Fatalf("seed contestant: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.contestant_stage_assignments (contestant_id, contest_id, stage_number)
		VALUES ($1::uuid, $2::uuid, 1)`, contestantID, contestID); err != nil {
		t.Fatalf("seed stage assignment: %v", err)
	}
	return contestID, contestantID
}

// The stage read must hand out the photo reader URL, not the stored blob — and the
// row must really hold a blob, or the assertion proves nothing.
func TestLiveDB_StagePhotoIsResolvedOnTheWire(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	blob := uploadBlobFor(photoObjectKey)
	contestID, contestantID := seedStageContestant(t, pool, blob)

	var stored string
	if err := pool.QueryRow(ctx, `SELECT photo_url FROM public.contestants WHERE id = $1`, contestantID).
		Scan(&stored); err != nil {
		t.Fatalf("read back stored photo: %v", err)
	}
	if stored != blob {
		t.Fatalf("fixture photo_url = %q, want the upload blob verbatim", stored)
	}

	svc := NewService(NewRepository(pool), nil, nil, nil, nil)
	svc.SetMediaBaseURL("https://web.test")

	out, err := svc.GetContestantsByStage(ctx, contestID, 1)
	if err != nil {
		t.Fatalf("GetContestantsByStage: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("stage roster = %d rows, want 1", len(out))
	}
	want := "https://web.test/api/v1/contestants/" + contestantID + "/photo"
	if out[0].PhotoURL != want {
		t.Errorf("photo_url = %q, want %q", out[0].PhotoURL, want)
	}
	if strings.HasPrefix(out[0].PhotoURL, "{") {
		t.Error("the raw upload blob reached the wire — the caller renders nothing for it")
	}
}

// With no media base configured the reader path stays root-relative, the same shape
// the roster and the winners list return.
func TestLiveDB_StagePhotoWithoutMediaBaseStaysRootRelative(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	contestID, contestantID := seedStageContestant(t, pool, uploadBlobFor(photoObjectKey))

	svc := NewService(NewRepository(pool), nil, nil, nil, nil)
	out, err := svc.GetContestantsByStage(ctx, contestID, 1)
	if err != nil {
		t.Fatalf("GetContestantsByStage: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("stage roster = %d rows, want 1", len(out))
	}
	want := "/api/v1/contestants/" + contestantID + "/photo"
	if out[0].PhotoURL != want {
		t.Errorf("photo_url = %q, want %q", out[0].PhotoURL, want)
	}
}

// A pasted external photo is not ours to route and must survive untouched; an empty
// column must stay empty so the caller draws its placeholder.
func TestLiveDB_StagePhotoKeepsForeignAndEmptyValues(t *testing.T) {
	pool := railTestPool(t)
	ctx := context.Background()

	for _, tc := range []struct{ name, stored, want string }{
		{"pasted url", "https://cdn.example/stage.png", "https://cdn.example/stage.png"},
		{"empty", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			contestID, contestantID := seedStageContestant(t, pool, tc.stored)
			svc := NewService(NewRepository(pool), nil, nil, nil, nil)
			out, err := svc.GetContestantsByStage(ctx, contestID, 1)
			if err != nil {
				t.Fatalf("GetContestantsByStage: %v", err)
			}
			if len(out) != 1 {
				t.Fatalf("stage roster = %d rows, want 1 (contestant %s)", len(out), contestantID)
			}
			if out[0].PhotoURL != tc.want {
				t.Errorf("photo_url = %q, want %q", out[0].PhotoURL, tc.want)
			}
		})
	}
}
