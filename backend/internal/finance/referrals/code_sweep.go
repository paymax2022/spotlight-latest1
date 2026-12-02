package referrals

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// CodeSweepOpts bounds one pass of EnsureMissingCodes.
type CodeSweepOpts struct {
	// MinAge leaves accounts younger than this alone: signup files their code
	// itself, and a sweep racing a registration still being written would mint a
	// code for an account that may not exist by the end of it. Zero means no floor.
	MinAge time.Duration
	// Limit caps one pass. A real deployment's backlog is every account created
	// before this feature existed, so the ticker works through it in bounded passes
	// instead of one statement that holds the code tables for minutes.
	Limit int
	// OnlyUserIDs restricts the pass to these accounts (tests, targeted repair). Nil
	// means the whole roster — which on a shared development database means other
	// people's data, so a test must always set it.
	OnlyUserIDs []string
}

// EnsureMissingCodes files a referral code for every registered account that has
// none in any of the three code namespaces, and reports how many it issued.
//
// Why this exists: a code is the key attribution resolves on, and the surfaces that
// display one — the owner's referral screen and the admin user record — have to
// agree. Codes used to appear only when an owner first opened their own referral
// screen, so an account that never did had nothing to report and the console said
// "No referral code yet" for a user the product considers fully registered. Signup
// now mints at registration (see app.NewSignupAttributor); this closes the backlog
// and covers any signup path that did not run it.
//
// It reuses GetOrCreateLink rather than a bulk INSERT…SELECT because minting has to
// draw a code and retry one that is already spoken for, and that is this function's
// only job. An account that already has a code anywhere is skipped: re-minting for
// it would move a code a user may already be sharing.
//
// The roster is every account row the application itself can read — platform_users
// (minus rows an account was deleted through) UNION user_profiles — not just
// user_profiles. That is deliberate and it is the whole reason an admin could still
// see "No referral code yet": user_profiles is written by the signup handlers, so an
// account created another way (an import, a seeded fixture, a signup whose profile
// insert failed while its platform_users row stayed) is invisible to a
// user_profiles-only roster and never gets a code, while the admin console lists it
// under "All users" and offers to edit its code. A UNION, not platform_users alone,
// because the two tables are not exact mirrors — a profile row whose account row is
// missing still has to be minted. The earlier roster was user_profiles alone on the
// grounds that it is what every environment's pool can read; platform_users is readable
// too — ADR-052 restricts the auth schema, which this function never queries, because
// MintCodeFor learns an account has no auth identity from its write's own FK rejection.
// What widening adds is the seed fixtures platform_users carries with no signup behind
// them: those rows now get codes, which is the point, since the console lists them as
// users. They cannot refer anyone, because attribution resolves only the two FK'd
// namespaces.
//
// Minting then asks the database which namespace can hold the result, rather than
// assuming it. referral_links.referrer_id and finance_referral_codes.user_id are both
// FKs to auth.users, so an account with no auth identity cannot have a canonical
// code; for those, assignPlatformCode files it in platform_users.referral_code, the
// column LookupCode already reports as source "platform_users" and the admin record
// already displays. Attribution does not resolve from that column — correct, because
// an account with no auth row has no login and cannot refer anyone — so widening the
// roster changes what an admin can SEE, never who gets PAID.
//
// The error it returns, when non-nil, is the first account that could not be
// minted; the pass continues past it, because one unwriteable row must not stop the
// rest of the backlog.
func (s *RewardService) EnsureMissingCodes(ctx context.Context, o CodeSweepOpts) (int, error) {
	if o.Limit <= 0 {
		o.Limit = 500
	}
	// Collapsed to one row PER ACCOUNT, not one row per table hit. An account
	// normally has a row in both tables, and their created_at columns are written
	// independently — platform_users is filed by the auth trigger at signup time,
	// user_profiles by the signup handler — so a plain UNION over (id, created_at)
	// is NOT a set of accounts: two different timestamps are two distinct rows and
	// the same id comes back twice. EnsureMissingCodes counts what it was handed, so
	// that duplicate inflates the reported mint count (this is what
	// TestLiveDB_EnsureMissingCodes_MintsOnlyForAccountsWithoutACode pins: 5 ids in,
	// 2 mints out). GROUP BY id with MIN(created_at) both dedupes and picks the
	// earlier of the two, which is the honest account age for the MinAge floor.
	const roster = `
		WITH both_arms AS (
			SELECT id, COALESCE(created_at, 'epoch'::timestamptz) AS created_at
			FROM public.platform_users
			WHERE status <> 'deleted'
			UNION ALL
			SELECT id, COALESCE(created_at, 'epoch'::timestamptz)
			FROM public.user_profiles
		), r AS (
			SELECT id, min(created_at) AS created_at FROM both_arms GROUP BY id
		)
		SELECT r.id::text
		FROM r
		WHERE r.created_at < now() - make_interval(secs => $1)
		  AND ($2::uuid[] IS NULL OR r.id = ANY($2::uuid[]))
		  AND NOT EXISTS (SELECT 1 FROM public.referral_links l WHERE l.referrer_id = r.id)
		  AND NOT EXISTS (SELECT 1 FROM public.finance_referral_codes f WHERE f.user_id = r.id)
		  AND NOT EXISTS (
				SELECT 1 FROM public.platform_users p
				WHERE p.id = r.id AND COALESCE(p.referral_code, '') <> ''
			  )
		ORDER BY r.created_at, r.id
		LIMIT $3`
	var only any // nil -> SQL NULL
	if o.OnlyUserIDs != nil {
		only = o.OnlyUserIDs
	}
	rows, err := s.db.Query(ctx, roster, o.MinAge.Seconds(), only, o.Limit)
	if err != nil {
		return 0, fmt.Errorf("referrals: code sweep: roster: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("referrals: code sweep: scan: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("referrals: code sweep: iterate: %w", err)
	}
	rows.Close()

	minted, failed := 0, 0
	var firstErr error
	for _, id := range ids {
		if ctx.Err() != nil {
			break // shutdown: report what was done, leave the rest for the next tick
		}
		if err := s.MintCodeFor(ctx, id); err != nil {
			failed++
			if firstErr == nil {
				firstErr = fmt.Errorf("account %s: %w", id, err)
			}
			continue
		}
		minted++
	}
	if failed > 0 {
		return minted, fmt.Errorf("referrals: code sweep: %d of %d accounts not minted, first failure: %w",
			failed, len(ids), firstErr)
	}
	return minted, nil
}

// MintCodeFor files a referral code for one account that has none, in the namespace
// that account can actually hold, and is idempotent: an account that already has a
// code anywhere is left exactly as it is.
//
// It tries referral_links first because that is the canonical table — the one
// attribution resolves against — and an account created through signup always has
// the auth.users row its FK needs. The fallback is keyed on the FK violation itself
// rather than on a pre-read of auth.users, for two reasons: the auth schema is not
// readable from every environment's pool (ADR-052), and a pre-read would be a second
// answer to a question the write already answers authoritatively. Any other error is
// returned unchanged, so a pool or permissions problem cannot be mistaken for
// "this account is only a roster row".
func (s *RewardService) MintCodeFor(ctx context.Context, userID string) error {
	_, err := s.GetOrCreateLink(ctx, userID)
	switch {
	case err == nil:
		return nil
	case isForeignKeyViolation(err):
		return s.assignPlatformCode(ctx, userID)
	default:
		return err
	}
}

// assignPlatformCode writes a generated code into platform_users.referral_code for an
// account that cannot hold a canonical row.
//
// The write is conditional on the column still being empty, so this can never move a
// code somebody is already sharing — the sweep and a concurrent signup can both land
// on the same account and the first one wins. Uniqueness is checked across all three
// namespaces before the write (see codeOwnerIn) because that column has no unique
// index to catch a clash: it is the one namespace where the read, not the schema, is
// the guarantee. A code that turns out to be taken is simply redrawn.
func (s *RewardService) assignPlatformCode(ctx context.Context, userID string) error {
	for range codeIssueAttempts {
		code, err := GenerateCode()
		if err != nil {
			return err
		}
		owner, err := codeOwnerIn(ctx, s.db, code)
		if err != nil {
			return err
		}
		if owner != "" {
			continue // spoken for; draw another
		}
		tag, err := s.db.Exec(ctx, `
			UPDATE public.platform_users SET referral_code = $2, updated_at = now()
			WHERE id = $1 AND COALESCE(referral_code, '') = ''`,
			userID, code)
		if err != nil {
			return fmt.Errorf("referrals: assign account-record code: %w", err)
		}
		if tag.RowsAffected() == 1 {
			return nil
		}
		// Zero rows is one of two things, and the difference decides whether to
		// retry: a concurrent path just filed a code (wanted outcome, stop), or the
		// account row is not there at all (nothing to mint into).
		var now string
		if e := s.db.QueryRow(ctx,
			`SELECT COALESCE(referral_code, '') FROM public.platform_users WHERE id = $1`,
			userID).Scan(&now); e != nil {
			return fmt.Errorf("referrals: assign account-record code: re-read: %w", e)
		}
		if now != "" {
			return nil
		}
	}
	return fmt.Errorf("referrals: no free referral code for %s in %d attempts", userID, codeIssueAttempts)
}

// isForeignKeyViolation reports the one database rejection that means "this account
// cannot hold a canonical row" rather than "the write failed".
func isForeignKeyViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23503"
}
