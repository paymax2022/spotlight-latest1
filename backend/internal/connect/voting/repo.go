package connectvoting

import (
	"context"
	"errors"
	"fmt"
	"spotlight/backend/go-common/cryptox"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository handles connect_contests + connect_votes reads/writes over a pgx
// pool. Vote inserts are append-only (immutable tally records). All queries are
// parameterized.
type Repository struct {
	db *pgxpool.Pool
}

// NewRepository builds a voting repository.
func NewRepository(db *pgxpool.Pool) *Repository { return &Repository{db: db} }

// The slug is COALESCEd to ” because connect_contests.slug is nullable: rows
// inserted straight into connect_contests (fixtures, mirrors with no contest
// record) have none, and the admin console needs to distinguish "no slug" from
// an unreadable row rather than scanning a NULL into a string.
//
// The locality triple is NOT NULL DEFAULT '' on the table (20272000000000), so it
// scans straight into strings. It must stay in contestColumns: connect_contests is
// the only table this repository reads, so a locality the console saved on
// public.contests reaches a phone only through these three names.
const contestColumns = `id, title, description, status, paid_vote_kobo,
	free_votes_per_user, velocity_per_minute, opens_at, closes_at, created_at, rules_text, banner_image_url, logo_url,
	locality_state, locality_lga, locality_village,
	COALESCE(slug, '') AS slug`

// prizeTextColumn reads the contest's headline "price to be won". The column lives
// on the LEGACY row (contests.prize_pool, written by the console's contest form),
// and 20261223000000_connect_contests_bridge.sql preserves `id` across the two
// planes, so the mirror row's own id names it. No new column, no migration.
//
// A scalar subquery rather than a JOIN: a contest created straight into
// connect_contests has no legacy row at all, and must read as "no prize" instead
// of disappearing (INNER) or duplicating if contests ever gained two rows on id.
//
// Detail read only — GetContest adds it to its own SELECT. The list keeps
// contestColumns exactly as it had it.
const prizeTextColumn = `COALESCE((SELECT c.prize_pool FROM contests c
	WHERE c.id = connect_contests.id), '') AS prize_text`

// ── THE TALLY SOURCE ───────────────────────────────────────────────────────────
//
// Every vote COUNT this repository reports is read from public.contest_vote_tally
// (migration 20273100000000), never summed off connect_votes alone.
//
// connect_votes is the append-only log of votes cast THROUGH THE APP. A paid
// purchase reaches it only when trg_connect_tally_follows_credit projected the
// credit (ADR-PR-connect-tally-mirror), and that trigger deliberately refuses
// some of them — an anonymous buyer has no connect voter id, and a contestant not
// linked to the contest is not in the connect plane — recording
// 'votes.paid.tally_skipped' in bridge_outbox instead of raising. Free votes cast
// on the website (20260730120000_vote_bridge_free_vote.sql), bonus and admin-
// adjusted votes, and sponsor bundles are written to the universal engine
// (public.votes) and never appear here at all. So "SUM(quantity) over
// connect_votes" is a complete sum over an incomplete log: a contestant with one
// web free vote and one card-bought vote showed "1" while the admin console — which
// reads vote_totals — showed "2".
//
// The view derives the answer from BOTH logs for the (contest, option) asked about,
// and subtracts nothing twice: a projected purchase is recognised by the trigger's
// own key, idempotency_key = 'connect-tally:' || payment_reference, so the engine
// row behind it is skipped. Being derived, it needs no backfill — the votes already
// cast before this migration were wrong on the phone and are right after it, for
// every contest, with no writer having to remember to project anything.
//
// Reads that list VOTES rather than count them (MyVotes, Supporters, Notifications)
// stay on connect_votes: they need per-row voter identity, amounts and timestamps
// that a tally view does not carry.
//
// Note the join key every site below uses: (contest_id, option_ref). The view is
// per-contest, so an option that collected votes under two contests gets two rows.
// GetRosterEntry used to aggregate connect_votes by option_ref with NO contest
// filter at all, which is the same defect in the other direction — it reported a
// contestant's votes from every contest they ever appeared in.

// ListContests returns open/closed contests, newest first.
func (r *Repository) ListContests(ctx context.Context, limit int) ([]Contest, error) {
	return r.ListContestsByStatus(ctx, limit, []string{"open", "closed"})
}

// A caller that names no limit gets contestListDefaultLimit; contestListMaxLimit
// is a ceiling the request is CLAMPED to, not a tripwire back to the default.
// Sending 500 used to silently return 50, which reads as "these are all the
// contests" to an admin console with no pager.
const (
	contestListDefaultLimit = 50
	contestListMaxLimit     = 500
)

// contestListLimit resolves a requested page size to what the query will use.
func contestListLimit(limit int) int {
	if limit <= 0 {
		return contestListDefaultLimit
	}
	if limit > contestListMaxLimit {
		return contestListMaxLimit
	}
	return limit
}

// ListContestsByStatus is ListContests narrowed to the given stored statuses.
// statuses must come from contestStatusFilter (an allowlist); it is bound as a
// parameter, never concatenated.
func (r *Repository) ListContestsByStatus(ctx context.Context, limit int, statuses []string) ([]Contest, error) {
	limit = contestListLimit(limit)
	// total_votes comes from the unified view, so a contest card on the phone adds
	// up to the same number its own roster rows do (see THE TALLY SOURCE above).
	const q = `SELECT ` + contestColumns + `,
			(SELECT COUNT(*) FROM contestants ct
			  WHERE ct.connect_contest_id = connect_contests.id AND ct.is_active) AS contestant_count,
			(SELECT COALESCE(SUM(t.total_votes), 0) FROM public.contest_vote_tally t
			  WHERE t.contest_id = connect_contests.id) AS total_votes
		FROM connect_contests
		WHERE status = ANY($2) ORDER BY created_at DESC LIMIT $1`
	rows, err := r.db.Query(ctx, q, limit, statuses)
	if err != nil {
		return nil, fmt.Errorf("voting: list contests: %w", err)
	}
	defer rows.Close()
	out := []Contest{}
	for rows.Next() {
		c, err := scanContestWithCounts(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

// GetContest fetches a single contest by id, plus its prize headline. See
// prizeTextColumn for why that one value is read off the legacy row.
func (r *Repository) GetContest(ctx context.Context, id string) (*Contest, error) {
	const q = `SELECT ` + contestColumns + `, ` + prizeTextColumn + ` FROM connect_contests WHERE id = $1`
	return scanContestDetail(r.db.QueryRow(ctx, q, id))
}

// ListContestPrizes returns a contest's prize ladder, lowest position first.
//
// The ORDER BY is load-bearing, not cosmetic: mobile's contest-details.tsx gives
// the FIRST row it receives the gold dot and the winner's framing, so an unordered
// read hands the runner-up the top spot and every layer below reports success.
//
// Detail read only (see Service.GetContest) — the list endpoint would need one
// query per card to fill this, and a card does not show the ladder.
func (r *Repository) ListContestPrizes(ctx context.Context, contestID string) ([]ContestPrize, error) {
	const q = `SELECT position, prize_description, prize_value_kobo
		FROM voting_contest_prizes
		WHERE connect_contest_id = $1
		ORDER BY position ASC`
	rows, err := r.db.Query(ctx, q, contestID)
	if err != nil {
		return nil, fmt.Errorf("voting: list contest prizes: %w", err)
	}
	defer rows.Close()
	out := []ContestPrize{}
	for rows.Next() {
		var p ContestPrize
		if err := rows.Scan(&p.Position, &p.Description, &p.ValueKobo); err != nil {
			return nil, fmt.Errorf("voting: scan contest prize: %w", err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// rowScanner abstracts pgx.Row / pgx.Rows for the shared contest scan.
type rowScanner interface {
	Scan(dest ...any) error
}

// scanContestDetail scans the detail row: contestColumns plus prize_text. The
// house keeps one scanner per column shape because pgx needs a destination for
// every selected column.
func scanContestDetail(s rowScanner) (*Contest, error) {
	c := &Contest{}
	if err := s.Scan(
		&c.ID, &c.Title, &c.Description, &c.Status, &c.PaidVoteKobo,
		&c.FreeVotesPerUser, &c.VelocityPerMinute, &c.OpensAt, &c.ClosesAt, &c.CreatedAt,
		&c.RulesText, &c.BannerImageURL, &c.LogoURL,
		&c.LocalityState, &c.LocalityLGA, &c.LocalityVillage,
		&c.Slug, &c.PrizeText,
	); err != nil {
		return nil, err
	}
	return c, nil
}

// scanContestWithCounts scans a contest row that carries the roster/tally
// summary columns appended by ListContests. No prize_text: the list reads
// contestColumns alone, so the two stay in step column for column.
func scanContestWithCounts(s rowScanner) (*Contest, error) {
	c := &Contest{}
	if err := s.Scan(
		&c.ID, &c.Title, &c.Description, &c.Status, &c.PaidVoteKobo,
		&c.FreeVotesPerUser, &c.VelocityPerMinute, &c.OpensAt, &c.ClosesAt, &c.CreatedAt,
		&c.RulesText, &c.BannerImageURL, &c.LogoURL,
		&c.LocalityState, &c.LocalityLGA, &c.LocalityVillage,
		&c.Slug, &c.ContestantCount, &c.TotalVotes,
	); err != nil {
		return nil, err
	}
	return c, nil
}

// CountFreeVotes returns how many free votes the user has cast in a contest.
func (r *Repository) CountFreeVotes(ctx context.Context, contestID, voterID string) (int, error) {
	const q = `SELECT COUNT(*) FROM connect_votes
		WHERE contest_id = $1 AND voter_id = $2 AND paid = false`
	var n int
	err := r.db.QueryRow(ctx, q, contestID, voterID).Scan(&n)
	return n, err
}

// ClaimFreeVote atomically enforces the free-vote allowance and records the
// vote (D-010 fix): a plain "count then insert" — two separate statements,
// each in its own implicit transaction — let two concurrent requests from the
// same voter both read a count below the cap before either had inserted, so
// both inserts succeeded and the cap was bypassed. Every step here runs
// inside ONE transaction, and pg_advisory_xact_lock serializes concurrent
// claims for the SAME (contest, voter) pair before either can read the count
// — the second claim can only see the first's insert once it commits, so the
// count it reads is never stale.
// An advisory lock, not a `SELECT ... FOR UPDATE` on an existing row: unlike
// the per-contestant daily-cap row the universal TS engine's claim_free_vote
// locks (voter_contestant_daily_limits, upserted first so a row always exists
// to lock), there is no per-(contest,voter) tracking row here to lock ahead of
// a voter's first vote — connect_votes is an append-only log with no such row.
// Returns (vote, true, nil) on success, (nil, false, nil) when the cap is
// already reached (not an error — the caller maps this to ErrFreeVoteUsed).
func (r *Repository) ClaimFreeVote(ctx context.Context, v *Vote, allowance int) (*Vote, bool, error) {
	tx, err := r.db.Begin(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("voting: claim free vote: begin: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op once committed

	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
		v.ContestID, v.VoterID,
	); err != nil {
		return nil, false, fmt.Errorf("voting: claim free vote: lock: %w", err)
	}

	var used int
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM connect_votes WHERE contest_id = $1 AND voter_id = $2 AND paid = false`,
		v.ContestID, v.VoterID,
	).Scan(&used); err != nil {
		return nil, false, fmt.Errorf("voting: claim free vote: count: %w", err)
	}
	if used >= allowance {
		return nil, false, nil
	}

	const ins = `INSERT INTO connect_votes
		(contest_id, voter_id, option_ref, paid, quantity, amount_kobo, idempotency_key, ledger_ref)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		RETURNING id, contest_id, voter_id, option_ref, paid, quantity, amount_kobo, ledger_ref, created_at`
	out := &Vote{}
	if err := tx.QueryRow(ctx, ins,
		v.ContestID, v.VoterID, v.OptionRef, v.Paid, v.Quantity, v.AmountKobo, v.IdempotencyKey, v.LedgerRef,
	).Scan(
		&out.ID, &out.ContestID, &out.VoterID, &out.OptionRef, &out.Paid,
		&out.Quantity, &out.AmountKobo, &out.LedgerRef, &out.CreatedAt,
	); err != nil {
		return nil, false, fmt.Errorf("voting: claim free vote: insert: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, false, fmt.Errorf("voting: claim free vote: commit: %w", err)
	}
	return out, true, nil
}

// CountRecentVotes returns how many votes (any kind) the user cast in a contest
// since `since` — used for the per-window velocity guard.
func (r *Repository) CountRecentVotes(ctx context.Context, contestID, voterID string, since time.Time) (int, error) {
	const q = `SELECT COUNT(*) FROM connect_votes
		WHERE contest_id = $1 AND voter_id = $2 AND created_at >= $3`
	var n int
	err := r.db.QueryRow(ctx, q, contestID, voterID, since).Scan(&n)
	return n, err
}

// InsertVote records an immutable vote row (free or paid).
func (r *Repository) InsertVote(ctx context.Context, v *Vote) (*Vote, error) {
	const ins = `INSERT INTO connect_votes
		(contest_id, voter_id, option_ref, paid, quantity, amount_kobo, idempotency_key, ledger_ref)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		RETURNING id, contest_id, voter_id, option_ref, paid, quantity, amount_kobo, ledger_ref, created_at`
	out := &Vote{}
	if err := r.db.QueryRow(ctx, ins,
		v.ContestID, v.VoterID, v.OptionRef, v.Paid, v.Quantity, v.AmountKobo, v.IdempotencyKey, v.LedgerRef,
	).Scan(
		&out.ID, &out.ContestID, &out.VoterID, &out.OptionRef, &out.Paid,
		&out.Quantity, &out.AmountKobo, &out.LedgerRef, &out.CreatedAt,
	); err != nil {
		return nil, fmt.Errorf("voting: insert vote: %w", err)
	}
	return out, nil
}

// Results tallies free vs paid vote units per option for a contest.
//
// Read off the unified view rather than SUM(quantity) over connect_votes, so the
// published table matches what each roster row and the admin console count (see THE
// TALLY SOURCE). The view already holds total_votes, so the ordering is the
// ranking: no re-deriving free+paid in SQL and again in Go.
func (r *Repository) Results(ctx context.Context, contestID string) ([]ResultRow, error) {
	const q = `SELECT option_ref, free_votes, paid_votes
		FROM public.contest_vote_tally
		WHERE contest_id = $1
		ORDER BY total_votes DESC, option_ref ASC`
	rows, err := r.db.Query(ctx, q, contestID)
	if err != nil {
		return nil, fmt.Errorf("voting: results: %w", err)
	}
	defer rows.Close()
	var out []ResultRow
	for rows.Next() {
		var rr ResultRow
		if err := rows.Scan(&rr.OptionRef, &rr.FreeVotes, &rr.PaidVotes); err != nil {
			return nil, err
		}
		rr.TotalVotes = rr.FreeVotes + rr.PaidVotes
		out = append(out, rr)
	}
	return out, rows.Err()
}

// ContestStage represents a single contest stage with eviction config.
type ContestStage struct {
	ID                    string     `json:"id"`
	ContestID             string     `json:"contest_id"`
	StageNumber           int        `json:"stage_number"`
	StageName             string     `json:"stage_name"`
	StageDescription      *string    `json:"stage_description,omitempty"`
	EvictionPercentage    int        `json:"eviction_percentage"`
	MinContestantsToEvict int        `json:"min_contestants_to_evict"`
	VotingStartsAt        *time.Time `json:"voting_starts_at,omitempty"`
	VotingEndsAt          *time.Time `json:"voting_ends_at,omitempty"`
	IsActive              bool       `json:"is_active"`
	CreatedAt             time.Time  `json:"created_at"`
	UpdatedAt             time.Time  `json:"updated_at"`
}

// GetStages retrieves all stages for a contest, ordered by stage number.
func (r *Repository) GetStages(ctx context.Context, contestID string) ([]ContestStage, error) {
	const q = `SELECT id, contest_id, stage_number, stage_name, stage_description,
		eviction_percentage, min_contestants_to_evict, voting_starts_at, voting_ends_at,
		is_active, created_at, updated_at
	FROM public.contest_stages
	WHERE contest_id = $1
	ORDER BY stage_number ASC`
	rows, err := r.db.Query(ctx, q, contestID)
	if err != nil {
		return nil, fmt.Errorf("get stages: %w", err)
	}
	defer rows.Close()

	var stages []ContestStage
	for rows.Next() {
		var stage ContestStage
		if err := rows.Scan(
			&stage.ID, &stage.ContestID, &stage.StageNumber, &stage.StageName,
			&stage.StageDescription, &stage.EvictionPercentage, &stage.MinContestantsToEvict,
			&stage.VotingStartsAt, &stage.VotingEndsAt, &stage.IsActive,
			&stage.CreatedAt, &stage.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan stage: %w", err)
		}
		stages = append(stages, stage)
	}
	return stages, rows.Err()
}

// RosterEntry is one contestant on a contest's voting roster, with the live
// tally for that contestant. Votes reference a contestant by its id in
// connect_votes.option_ref, which is what lets the roster and the tally join
// without a schema change to the immutable vote log.
type RosterEntry struct {
	ContestantID string `json:"contestant_id"`
	Name         string `json:"name"`
	StageName    string `json:"stage_name"`
	Category     string `json:"category"`
	State        string `json:"state"`
	// Locality, from the state-of-origin cascade the applicant answered
	// (20272000000000). Unlike the contest's locality these keys are always
	// present — the roster's locality filter compares them on every row, and a
	// key that disappears when empty makes "no village" indistinguishable from
	// "no such field" in a shipped phone build.
	LGA        string `json:"lga"`
	Village    string `json:"village"`
	Bio        string `json:"bio"`
	PhotoURL   string `json:"photo_url"`
	// VideoURL is the contestant's optional uploaded video profile, resolved at
	// the service read boundary (Service.withVideo) into frontend-web's reader URL.
	// Empty means the applicant skipped the upload, so the client shows no player.
	VideoURL string `json:"video_url"`
	MediaURL string `json:"media_url"`
	Status     string `json:"status"`
	IsActive   bool   `json:"is_active"`
	ContestID  string `json:"contest_id,omitempty"`
	FreeVotes  int64  `json:"free_votes"`
	PaidVotes  int64  `json:"paid_votes"`
	TotalVotes int64  `json:"total_votes"`
	Rank       int    `json:"rank"`
	LikeCount  int64  `json:"like_count"`
	ShareCount int64  `json:"share_count"`
	LikedByMe  bool   `json:"liked_by_me"`
	// The contestant's Open Mic song, when they have handed one in. The roster
	// query finds the submission, the read boundary (Service.withSong) turns its
	// id into this deployment's reader URL — so SongURL is empty on any entry
	// that did not pass through a service read, which is correct: only the
	// service decides what a caller may load.
	SongSubmissionID string `json:"song_submission_id,omitempty"`
	SongStatus       string `json:"song_status,omitempty"`
	SongURL          string `json:"song_url,omitempty"`
}

// publiclyPlayableSongStatuses is the roster-side copy of
// PUBLICLY_PLAYABLE_SONG_STATUSES in
// frontend-web/src/features/openmic/song-storage.ts. It is a security rule, not
// a display preference: `draft` (uploaded, not yet submitted) and every
// moderation state stay out of the public roster. TestSongStatusParityWithWeb
// fails if the two lists drift, because the web reader refuses these rows
// anyway and a roster that advertises a song the reader will not serve is a
// broken player on every phone.
var publiclyPlayableSongStatuses = []string{
	"submitted",
	"published_for_voting",
	"finalist",
	"winner",
	"live_for_voting",
}

// rosterSongJoin finds the one song a roster row may play. It is a single
// function because ListRoster and GetRosterEntry must agree — the profile
// screen and the list screen showing different players for the same artist is
// the bug this prevents.
//
// Keyed on the ARTIST, not on the contestant row: competition_entries has no
// contestant_id, and the promotion seam (registration_contestant_seam) copies
// user_id onto contestants while the song row already carries it. The contest
// side matches on id because contests and connect_contests are mirrored twins
// that keep the SAME id (connect_contests_bridge inserts NEW.id, and
// mirror_connect_contest_to_legacy inserts v_cc.id back), so no lookup is
// needed.
//
// The bytes test is a text match on the JSON summary column rather than a
// cast: lyrical_concept_summary is TEXT and holds free-form lyrics for older
// rows, so `::jsonb` would abort the whole roster query on the first row that
// is not JSON. A key name is what the web writer stores (songObjectKey, or the
// earlier r2ObjectKey), and a row that passes this test but names no real
// object only produces a reader 404 — the reader, not this query, is the
// authority on who may hear what.
//
// Newest first, created_at DESC, which is the same order the web chooser uses
// so both surfaces pick the same submission.
//
// statusParam is the placeholder name of the status-array parameter, which
// differs between the two queries ("$4" in ListRoster, "$3" in
// GetRosterEntry). It is a function argument rather than a format verb because
// the LIKE patterns below carry literal % signs, which fmt.Sprintf would read
// as verbs.
//
// The `song (id, status)` column list is load-bearing, not style: lower() is an
// unnamed expression, so Postgres would name that output column `lower` and
// every `song.status` reference above it fails with 42703 — a wrong-query error
// the live-DB test catches, and the reason this join is not inlined twice.
func rosterSongJoin(statusParam string) string {
	return `
		LEFT JOIN LATERAL (
			SELECT ce.id::text, lower(ce.status)
			FROM competition_entries ce
			WHERE ce.competition_id = c.connect_contest_id
			  AND ce.user_id = c.user_id
			  AND lower(ce.status) = ANY(` + statusParam + `::text[])
			  AND (ce.lyrical_concept_summary LIKE '%"songObjectKey"%'
			       OR ce.lyrical_concept_summary LIKE '%"r2ObjectKey"%')
			ORDER BY ce.created_at DESC
			LIMIT 1
		) song (id, status) ON TRUE`
}

// ListRoster returns the active contestants for a contest ordered by total
// votes, highest first. Only contestants promoted from an approved registration
// (or otherwise linked to this contest) appear.
// includeInactive surfaces evicted/rejected contestants too, which the admin
// views need; the member-facing list passes false.
// viewerID sets LikedByMe per row (pass "" when the caller has no need for
// it, e.g. the internal roster-membership check in checkRosterTarget — an
// empty user_id never matches a real contestant_likes row, so it degrades
// to false rather than erroring).
func (r *Repository) ListRoster(ctx context.Context, contestID string, includeInactive bool, viewerID string) ([]RosterEntry, error) {
	q := `
		SELECT c.id::text, c.name, c.stage_name, c.category, c.state, c.lga, c.village, c.bio,
		       c.photo_url, c.video_url, c.media_url, c.status::text, c.is_active,
		       COALESCE(v.free_votes, 0), COALESCE(v.paid_votes, 0),
		       COALESCE(cl.like_count, 0), COALESCE(cs.share_count, 0),
		       EXISTS (SELECT 1 FROM contestant_likes WHERE contestant_id = c.id AND user_id::text = $3),
		       COALESCE(song.id, ''), COALESCE(song.status, '')
		FROM contestants c
		-- Scoped on (contest, option): the view is per-contest, so this contestant's
		-- votes HERE are this contest's votes only. See THE TALLY SOURCE.
		LEFT JOIN public.contest_vote_tally v
		       ON v.contest_id = $1 AND v.option_ref = c.id::text
		LEFT JOIN (
			SELECT contestant_id, COUNT(*) AS like_count FROM contestant_likes GROUP BY contestant_id
		) cl ON cl.contestant_id = c.id
		LEFT JOIN (
			SELECT contestant_id, COUNT(*) AS share_count FROM contestant_shares GROUP BY contestant_id
		) cs ON cs.contestant_id = c.id` +
		// The status array is $4, after the three scalar params this query
		// already binds.
		rosterSongJoin("$4") + `
		WHERE c.connect_contest_id = $1
		  AND ($2 OR c.is_active = true)
		ORDER BY COALESCE(v.total_votes, 0) DESC, c.name ASC`

	rows, err := r.db.Query(ctx, q, contestID, includeInactive, viewerID, publiclyPlayableSongStatuses)
	if err != nil {
		return nil, fmt.Errorf("voting: list roster: %w", err)
	}
	defer rows.Close()

	out := []RosterEntry{}
	for rows.Next() {
		var e RosterEntry
		if err := rows.Scan(&e.ContestantID, &e.Name, &e.StageName, &e.Category, &e.State,
			&e.LGA, &e.Village,
			&e.Bio, &e.PhotoURL, &e.VideoURL, &e.MediaURL,
			&e.Status, &e.IsActive, &e.FreeVotes, &e.PaidVotes,
			&e.LikeCount, &e.ShareCount, &e.LikedByMe,
			&e.SongSubmissionID, &e.SongStatus); err != nil {
			return nil, fmt.Errorf("voting: scan roster entry: %w", err)
		}
		e.TotalVotes = e.FreeVotes + e.PaidVotes
		e.Rank = len(out) + 1
		out = append(out, e)
	}
	return out, rows.Err()
}

// IsOnRoster reports whether optionRef identifies an active contestant of the
// contest. Votes must land on a real, active contestant — without this an
// arbitrary option_ref string creates a phantom tally row that no roster entry
// can ever account for.
func (r *Repository) IsOnRoster(ctx context.Context, contestID, optionRef string) (bool, error) {
	var ok bool
	err := r.db.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM contestants
			WHERE connect_contest_id = $1 AND id::text = $2 AND is_active = true
		)`, contestID, optionRef).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("voting: check roster membership: %w", err)
	}
	return ok, nil
}

// GetRosterEntry returns one contestant by id, with its live tally. Keyed on the
// contestant id alone (a UUID primary key), so the caller does not need to know
// which contest it belongs to. Only returns active contestants — rejected,
// disqualified, or withdrawn contestants return (nil, nil).
// Returns (nil, nil) when no such contestant exists.
// viewerID sets LikedByMe (pass "" if the caller has no viewer, e.g. an
// unauthenticated resolve path — it degrades to false, never errors).
func (r *Repository) GetRosterEntry(ctx context.Context, contestantID, viewerID string) (*RosterEntry, error) {
	q := `
		SELECT c.id::text, c.name, c.stage_name, c.category, c.state, c.lga, c.village, c.bio,
		       c.photo_url, c.video_url, c.media_url, c.status::text, c.is_active,
		       COALESCE(v.free_votes, 0), COALESCE(v.paid_votes, 0),
		       COALESCE(c.connect_contest_id::text, ''),
		       COALESCE(cl.like_count, 0), COALESCE(cs.share_count, 0),
		       EXISTS (SELECT 1 FROM contestant_likes WHERE contestant_id = c.id AND user_id::text = $2),
		       COALESCE(song.id, ''), COALESCE(song.status, '')
		FROM contestants c
		-- The join carries the CONTEST as well as the option. Keying only on
		-- option_ref (as this query used to, over raw connect_votes) reported a
		-- contestant's whole career instead of their standing in one contest: an
		-- applicant evicted from one show and re-entered another had both tallies
		-- summed on the campaign tile. c.connect_contest_id is the same value this
		-- query selects two columns later, so the scope cannot drift from the
		-- contest the caller is told about.
		LEFT JOIN public.contest_vote_tally v
		       ON v.contest_id = c.connect_contest_id AND v.option_ref = c.id::text
		LEFT JOIN (
			SELECT contestant_id, COUNT(*) AS like_count FROM contestant_likes GROUP BY contestant_id
		) cl ON cl.contestant_id = c.id
		LEFT JOIN (
			SELECT contestant_id, COUNT(*) AS share_count FROM contestant_shares GROUP BY contestant_id
		) cs ON cs.contestant_id = c.id` +
		// $3 here, not $4: this query binds the contestant id and the viewer
		// before the status array.
		rosterSongJoin("$3") + `
		WHERE c.id::text = $1 AND c.is_active = true`

	var e RosterEntry
	var contestID string
	err := r.db.QueryRow(ctx, q, contestantID, viewerID, publiclyPlayableSongStatuses).Scan(
		&e.ContestantID, &e.Name, &e.StageName, &e.Category, &e.State, &e.LGA, &e.Village, &e.Bio,
		&e.PhotoURL, &e.VideoURL, &e.MediaURL, &e.Status, &e.IsActive,
		&e.FreeVotes, &e.PaidVotes, &contestID,
		&e.LikeCount, &e.ShareCount, &e.LikedByMe,
		&e.SongSubmissionID, &e.SongStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("voting: get roster entry: %w", err)
	}
	e.TotalVotes = e.FreeVotes + e.PaidVotes
	e.ContestID = contestID

	// Rank is a property of the whole roster, so derive it from the contestant's
	// own contest rather than reporting a meaningless 0. Same view as the entry
	// above: a rank computed off connect_votes alone would place a contestant
	// against an ordering nobody can see, because the tally it compares to is the
	// one the tile shows.
	if contestID != "" {
		if err := r.db.QueryRow(ctx, `
			SELECT COUNT(*) + 1
			FROM contestants c2
			LEFT JOIN public.contest_vote_tally v2
			       ON v2.contest_id = $1 AND v2.option_ref = c2.id::text
			WHERE c2.connect_contest_id = $1 AND c2.is_active
			  AND COALESCE(v2.total_votes, 0) > $2`, contestID, e.TotalVotes).Scan(&e.Rank); err != nil {
			return nil, fmt.Errorf("voting: rank roster entry: %w", err)
		}
	}
	return &e, nil
}

// MyVote is one vote the caller cast, resolved to the contest and contestant it
// was for. connect_votes stores option_ref as the contestant id, so the name and
// photo come from a join rather than being duplicated onto the immutable log.
type MyVote struct {
	ID             string    `json:"id"`
	ContestID      string    `json:"contest_id"`
	ContestTitle   string    `json:"contest_title"`
	ContestantID   string    `json:"contestant_id"`
	ContestantName string    `json:"contestant_name"`
	PhotoURL       string    `json:"photo_url"`
	Paid           bool      `json:"paid"`
	Quantity       int       `json:"quantity"`
	AmountKobo     int64     `json:"amount_kobo"`
	CreatedAt      time.Time `json:"created_at"`
}

// MyVotes returns the caller's own votes, newest first.
// Scoped on voter_id and nothing else: this is the one read where a user is
// entitled to the identities involved, because every row is their own action.
// The (contest_id, voter_id, created_at DESC) index does not cover a voter-only
// scan, so the contest filter is worth passing when the caller has one.
func (r *Repository) MyVotes(ctx context.Context, voterID, contestID string, paidOnly, freeOnly bool) ([]MyVote, error) {
	q := `
		SELECT v.id::text, v.contest_id::text, COALESCE(ct.title, ''),
		       v.option_ref, COALESCE(NULLIF(c.name, ''), NULLIF(c.stage_name, ''), 'Contestant'),
		       COALESCE(c.photo_url, ''),
		       v.paid, v.quantity, v.amount_kobo, v.created_at
		FROM connect_votes v
		LEFT JOIN connect_contests ct ON ct.id = v.contest_id
		LEFT JOIN contestants c ON c.id::text = v.option_ref
		WHERE v.voter_id = $1`
	args := []any{voterID}
	if contestID != "" {
		args = append(args, contestID)
		q += fmt.Sprintf(" AND v.contest_id = $%d", len(args))
	}
	// paidOnly and freeOnly are mutually exclusive by construction in the
	// handler; both false means no filter.
	if paidOnly {
		q += " AND v.paid = true"
	} else if freeOnly {
		q += " AND v.paid = false"
	}
	q += " ORDER BY v.created_at DESC LIMIT 200"

	rows, err := r.db.Query(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("voting: my votes: %w", err)
	}
	defer rows.Close()

	out := []MyVote{}
	for rows.Next() {
		var m MyVote
		if err := rows.Scan(&m.ID, &m.ContestID, &m.ContestTitle, &m.ContestantID,
			&m.ContestantName, &m.PhotoURL, &m.Paid, &m.Quantity, &m.AmountKobo, &m.CreatedAt); err != nil {
			return nil, fmt.Errorf("voting: scan my vote: %w", err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// Supporter is one person who voted for a contestant.
type Supporter struct {
	VoterName  string    `json:"voter_name"`
	Anonymous  bool      `json:"anonymous"`
	Paid       bool      `json:"paid"`
	Quantity   int       `json:"quantity"`
	AmountKobo int64     `json:"amount_kobo"`
	CreatedAt  time.Time `json:"created_at"`
}

// ContestantOwner returns the user id that owns a contestant, and the contest it
// belongs to. Used to decide whether the caller may see that contestant's
// supporters — the answer is "only if it is them".
func (r *Repository) ContestantOwner(ctx context.Context, contestantID string) (userID, contestID string, err error) {
	var uid, cid *string
	if err := r.db.QueryRow(ctx,
		`SELECT user_id::text, connect_contest_id::text FROM contestants WHERE id::text = $1`,
		contestantID).Scan(&uid, &cid); err != nil {
		return "", "", err
	}
	if uid != nil {
		userID = *uid
	}
	if cid != nil {
		contestID = *cid
	}
	return userID, contestID, nil
}

// Supporters lists who voted for one contestant, newest first.
// ANONYMITY IS RESOLVED HERE, NOT IN THE CLIENT. When the contest sets
// allow_anonymous_free_vote, a FREE vote was cast under a promise of anonymity
// and its voter must never be named — so the name is dropped at the query and
// the row comes back flagged instead. Returning the id and letting the client
// decide would ship the identity to a device and rely on it to look away.
// Paid votes are always attributed: they are a transaction with a receipt, and
// the anonymity setting covers free voting only.
// IF PAID SUPPORTERS ARE MISSING, LOOK IN bridge_outbox BEFORE SUSPECTING THIS
// QUERY. Paid votes reach connect_votes through
// trg_connect_tally_follows_credit on vote_transactions, and that trigger
// refuses to project a vote whose contestant does not resolve on
// ct.connect_contest_id = NEW.contest_id — it emits a
// 'votes.paid.tally_skipped' row to bridge_outbox and inserts nothing. Such a
// vote is invisible here and to the roster tally alike, because neither has a
// connect_votes row to read. That is upstream of this function.
func (r *Repository) Supporters(ctx context.Context, contestantID, contestID string) ([]Supporter, error) {
	const q = `
		WITH anon AS (
			-- "on" is a reserved word: aliasing to it parses inside the CTE and
			-- then fails at the first reference. Named explicitly instead.
			SELECT COALESCE(BOOL_OR(allow_anonymous_free_vote), false) AS anon_enabled
			FROM voting_settings WHERE contest_id = $2
		)
		SELECT
			CASE WHEN (SELECT anon_enabled FROM anon) AND v.paid = false THEN ''
			     ELSE COALESCE(NULLIF(btrim(u.first_name || ' ' || u.last_name), ''), u.email, 'A voter')
			END,
			((SELECT anon_enabled FROM anon) AND v.paid = false),
			v.paid, v.quantity, v.amount_kobo, v.created_at
		FROM connect_votes v
		LEFT JOIN public.platform_users u ON u.id = v.voter_id
		WHERE v.option_ref = $1 AND v.contest_id = $2
		ORDER BY v.created_at DESC
		LIMIT 500`
	rows, err := r.db.Query(ctx, q, contestantID, contestID)
	if err != nil {
		return nil, fmt.Errorf("voting: supporters: %w", err)
	}
	defer rows.Close()

	out := []Supporter{}
	for rows.Next() {
		var s Supporter
		if err := rows.Scan(&s.VoterName, &s.Anonymous, &s.Paid, &s.Quantity, &s.AmountKobo, &s.CreatedAt); err != nil {
			return nil, fmt.Errorf("voting: scan supporter: %w", err)
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// MyVote returns one of the caller's own votes, or pgx.ErrNoRows.
// Scoped on voter_id as well as id: a vote id is a bare uuid, and a receipt is
// the voter's own record. Someone else's vote answers the same as a vote that
// does not exist, so the endpoint never confirms an id it will not serve.
func (r *Repository) MyVote(ctx context.Context, voterID, voteID string) (*MyVote, error) {
	const q = `
		SELECT v.id::text, v.contest_id::text, COALESCE(ct.title, ''),
		       v.option_ref, COALESCE(NULLIF(c.name, ''), NULLIF(c.stage_name, ''), 'Contestant'),
		       COALESCE(c.photo_url, ''),
		       v.paid, v.quantity, v.amount_kobo, v.created_at
		FROM connect_votes v
		LEFT JOIN connect_contests ct ON ct.id = v.contest_id
		LEFT JOIN contestants c ON c.id::text = v.option_ref
		WHERE v.id::text = $1 AND v.voter_id = $2`
	var m MyVote
	if err := r.db.QueryRow(ctx, q, voteID, voterID).Scan(&m.ID, &m.ContestID, &m.ContestTitle,
		&m.ContestantID, &m.ContestantName, &m.PhotoURL, &m.Paid, &m.Quantity,
		&m.AmountKobo, &m.CreatedAt); err != nil {
		return nil, err
	}
	return &m, nil
}

// Notification is one entry in the voting activity feed.
type Notification struct {
	ID           string    `json:"id"`
	Type         string    `json:"type"`
	Title        string    `json:"title"`
	Message      string    `json:"message"`
	ContestID    string    `json:"contest_id,omitempty"`
	ContestantID string    `json:"contestant_id,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	Read         bool      `json:"read"`
}

// Notifications derives the caller's voting activity feed.
// THERE IS NO NOTIFICATIONS STORE. Nothing in this module has ever written a
// voting notification anywhere, so this feed is COMPUTED from the two things the
// database actually records: the caller's votes, and the deadline of contests
// they voted in.
// The client's VotingNotification union names seven kinds. Two are derivable and
// are produced here. The other five are not, and it is worth being exact about
// why, because "not implemented" and "impossible from this data" are different
// problems:
//
//	VOTE_SUCCESS      ✔ every row of connect_votes is a vote that succeeded
//	CONTEST_ENDING    ✔ connect_contests.closes_at
//	PAYMENT_FAILED    ✘ connect_votes records successes only; a failed payment
//	                    leaves no row, so there is nothing to report
//	RANK_CHANGED      ✘ needs a history of past standings; only the current
//	                    tally is stored
//	RESULTS_PUBLISHED ✘ no publication event is recorded
//	FREE_VOTES_RESET  ✘ the reset is a time-of-day rule, not an event
//	VOTING_LIVE       ✘ would need a follow/subscribe relationship to know
//	                    which contests a user wants to hear about
//
// Emitting those five needs an events table written at the moment each happens,
// which is a different change from this one.
// `read` is always true. Read state is per-user, per-notification durable state,
// and a derived feed has nowhere to keep it — returning false would give every
// row a permanent unread dot that no amount of reading could clear.
func (r *Repository) Notifications(ctx context.Context, userID string) ([]Notification, error) {
	const q = `
		-- Each of the caller's votes, as a "your vote counted" entry.
		SELECT 'vote:' || v.id::text,
		       'VOTE_SUCCESS',
		       'Vote confirmed',
		       -- The VERB has to agree as well as the noun: branching only on
		       -- 'vote'/'votes' produced "Your 50 votes ... was counted".
		       'Your ' || v.quantity
		         || CASE WHEN v.quantity = 1 THEN ' vote for ' ELSE ' votes for ' END
		         || COALESCE(NULLIF(c.name, ''), 'a contestant')
		         || COALESCE(' in ' || NULLIF(ct.title, ''), '')
		         || CASE WHEN v.quantity = 1 THEN ' was counted.' ELSE ' were counted.' END,
		       v.contest_id::text,
		       v.option_ref,
		       v.created_at
		FROM connect_votes v
		LEFT JOIN contestants c ON c.id::text = v.option_ref
		LEFT JOIN connect_contests ct ON ct.id = v.contest_id
		WHERE v.voter_id = $1

		UNION ALL

		-- Contests the caller has voted in that are closing soon and still open.
		-- DISTINCT because they may have voted many times in the same contest,
		-- and one deadline is one notification.
		SELECT DISTINCT ON (ct.id)
		       'closing:' || ct.id::text,
		       'CONTEST_ENDING',
		       'Voting closes soon',
		       COALESCE(NULLIF(ct.title, ''), 'A contest') || ' closes on '
		         || to_char(ct.closes_at, 'DD Mon'),
		       ct.id::text,
		       '',
		       ct.closes_at
		FROM connect_contests ct
		WHERE ct.closes_at IS NOT NULL
		  AND ct.closes_at > now()
		  AND ct.closes_at < now() + interval '7 days'
		  AND EXISTS (SELECT 1 FROM connect_votes v2
		              WHERE v2.contest_id = ct.id AND v2.voter_id = $1)

		ORDER BY 7 DESC
		LIMIT 50`
	rows, err := r.db.Query(ctx, q, userID)
	if err != nil {
		return nil, fmt.Errorf("voting: notifications: %w", err)
	}
	defer rows.Close()

	out := []Notification{}
	for rows.Next() {
		var n Notification
		if err := rows.Scan(&n.ID, &n.Type, &n.Title, &n.Message,
			&n.ContestID, &n.ContestantID, &n.CreatedAt); err != nil {
			return nil, fmt.Errorf("voting: scan notification: %w", err)
		}
		n.Read = true
		out = append(out, n)
	}
	return out, rows.Err()
}

// LikeContestant records userID's like of contestantID. Idempotent: a second
// like from the same user is a no-op (ON CONFLICT DO NOTHING against the
// (user_id, contestant_id) unique index), never an error — the client cannot
// distinguish "already liked" from "just liked" and does not need to.
func (r *Repository) LikeContestant(ctx context.Context, contestantID, userID string) error {
	_, err := r.db.Exec(ctx, `
		INSERT INTO contestant_likes (contestant_id, user_id)
		VALUES ($1, $2)
		ON CONFLICT (user_id, contestant_id) DO NOTHING`, contestantID, userID)
	if err != nil {
		return fmt.Errorf("voting: like contestant: %w", err)
	}
	return nil
}

// UnlikeContestant removes userID's like, if any. Idempotent for the same
// reason as LikeContestant.
func (r *Repository) UnlikeContestant(ctx context.Context, contestantID, userID string) error {
	_, err := r.db.Exec(ctx, `
		DELETE FROM contestant_likes WHERE contestant_id = $1 AND user_id = $2`,
		contestantID, userID)
	if err != nil {
		return fmt.Errorf("voting: unlike contestant: %w", err)
	}
	return nil
}

// newShareToken returns a 32-hex-character token from 16 bytes of
// crypto/rand — the same shape as internal/restaurant/staff_invite.go's
// invite tokens. It is not a secret (it identifies a public share link, not
// a credential), so unlike an invite token it is stored in the clear, not
// hashed. 128 bits of entropy makes a collision with an existing row
// astronomically unlikely, so unlike a human-typed referral code (27^5
// space, requires a retry-on-conflict loop) this generates once and inserts.
// CreateShare records a share action and returns its token, the piece of
// the record the caller needs to build the shareable link. sharerID is the
// authenticated user who tapped "share" — kept for later attribution, not
// read by anything yet.
func (r *Repository) CreateShare(ctx context.Context, contestantID, sharerID string) (string, error) {
	token := cryptox.Token()
	_, err := r.db.Exec(ctx, `
		INSERT INTO contestant_shares (contestant_id, sharer_user_id, share_token)
		VALUES ($1, $2, $3)`, contestantID, sharerID, token)
	if err != nil {
		return "", fmt.Errorf("voting: create share: %w", err)
	}
	return token, nil
}

// ResolveShareToken returns the contestant a share token points to, or
// ("", nil) if the token does not exist. This backs the PUBLIC, unauthenticated
// landing-page resolve — a stranger who has never signed in follows the link
// before they have any session, so this must not require auth.
func (r *Repository) ResolveShareToken(ctx context.Context, token string) (contestantID string, err error) {
	err = r.db.QueryRow(ctx, `
		SELECT contestant_id FROM contestant_shares WHERE share_token = $1`, token).Scan(&contestantID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("voting: resolve share token: %w", err)
	}
	return contestantID, nil
}
