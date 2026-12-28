-- One contest tally, every rail, computed rather than cached.
--
-- ── THE DEFECT THIS CLOSES ──────────────────────────────────────────────────────
-- A contestant in "Nollywood Rising Star" had 2 votes cast for it and the
-- campaign stats tile read 1. Nothing had gone wrong with either number: they are
-- two different questions, and the app shows both.
--
-- The platform runs two voting engines (docs/adr/ADR-PR-connect-tally-mirror.md,
-- "The two engines remain two engines"):
--
--   * the universal engine — public.votes (log) + public.vote_totals
--     (materialised), which frontend-web and the admin console tally with
--     (src/server/voting/totals.service.ts getLeaderboard reads
--     vote_totals.total_confirmed_votes);
--   * the connect plane — public.connect_votes, which Go's ListRoster, Results and
--     GetRosterEntry sum for the mobile roster, leaderboard and campaign stats
--     (backend/internal/connect/voting/repo.go).
--
-- ADR-PR mirrored ONE event between them: a credited paid purchase
-- (tg_connect_tally_follows_credit, 20270140000000). Everything else the web
-- engine records has never reached connect_votes:
--
--   * free votes cast on the web (20260730120000_vote_bridge_free_vote.sql writes
--     votes + vote_totals and no connect row — grep connect_votes in that file:
--     no hits);
--   * bonus, admin-adjusted and sponsor-bundle votes booked straight to the
--     engine;
--   * paid votes whose projection was skipped, which the trigger records as
--     'votes.paid.tally_skipped' in bridge_outbox rather than raising
--     (missing_voter for an anonymous buyer, invalid_amount,
--     contest_not_in_connect_plane, contestant_not_in_contest).
--
-- So the tile was not wrong arithmetic — it was a complete sum over an incomplete
-- log. Adding a mirror for each remaining writer means touching brownfield-
-- protected money code and re-running the ADR's whole audit for every new rail,
-- and it cannot fix the rows already cast. This view fixes the read instead: it
-- derives the tally from BOTH logs for the contest you ask about, so every
-- surface that uses it agrees, for every contest, with no backfill and no writer
-- needing to remember to project anything.
--
-- ── WHY A VIEW AND NOT ANOTHER COUNTER ──────────────────────────────────────────
-- vote_totals is the cautionary example: a per-(contest, contestant, round) cache
-- that has to be kept in step by every writer, and drifted badly enough to need
-- its own repair migration (20261003125654_fix_vote_totals_null_round_fragments
-- .sql, "ON CONFLICT (…, round_id) never matches a NULL round and inserts
-- duplicate totals rows"). A derived answer cannot drift. These tables are
-- append-only logs of votes that happened, so the sum IS the truth.
--
-- ── NO DOUBLE COUNTING ─────────────────────────────────────────────────────────
-- A credited purchase is in BOTH planes: the engine writes a votes row
-- (vote_type 'paid', payment_reference = the transaction's) and the trigger writes
-- a connect_votes row keyed 'connect-tally:' || payment_reference with
-- ledger_ref = the same reference. The engine side therefore excludes any
-- confirmed row whose projection is actually present, matched on that idempotency
-- key — which is exactly the trigger's own key, and is served by
-- uq_connect_votes_idem, so the anti-join costs an index probe per row.
--
-- The match is on PRESENCE, not on the payment having succeeded: a projection the
-- trigger skipped (bridge_outbox) leaves no row, so its engine votes still count
-- here. That is the point — an app that cannot show a vote nobody mirrored is the
-- bug being fixed, and the two planes then agree on the number the buyer paid for.
--
-- Reversal needs no special case. An admin reversal flips the engine row's
-- vote_status to 'reversed' (src/server/voting/sensitive-actions.service.ts) AND
-- deletes the projected connect row (the trigger's 'reversed' branch), so both
-- sides stop counting it. vote_status = 'confirmed' is the only status admitted
-- here, matching the mapper's rule that connect_votes holds votes that HAPPENED.
--
-- public.contestant_votes is deliberately NOT included: it belongs to the
-- competitions module (frontend-web/src/server/services/competition), a different
-- product surface with its own contestants.total_votes cache, not a contest vote.
--
-- ── BUCKETS ────────────────────────────────────────────────────────────────────
-- connect_votes only distinguishes paid from free, so the engine's money-backed
-- types fold into paid and its granted types into free. The split is presentational:
-- every consumer computes total = free + paid, and that sum is unaffected by which
-- bucket a row lands in. A negative quantity (the CHECK allows vote_quantity != 0)
-- stays signed, so a booked correction subtracts where it belongs.

CREATE OR REPLACE VIEW public.contest_vote_tally AS
WITH connect_side AS (
    SELECT cv.contest_id,
           cv.option_ref,
           COALESCE(SUM(cv.quantity) FILTER (WHERE NOT cv.paid), 0)::bigint AS free_votes,
           COALESCE(SUM(cv.quantity) FILTER (WHERE cv.paid),     0)::bigint AS paid_votes
    FROM public.connect_votes cv
    GROUP BY cv.contest_id, cv.option_ref
),
engine_side AS (
    SELECT v.contest_id,
           v.contestant_id::text AS option_ref,
           COALESCE(SUM(v.vote_quantity) FILTER (
               WHERE v.vote_type IN ('free', 'admin_adjustment')
           ), 0)::bigint AS free_votes,
           COALESCE(SUM(v.vote_quantity) FILTER (
               WHERE v.vote_type IN ('paid', 'bonus', 'sponsor_bundle',
                                     'refund_reversal', 'fraud_reversal')
           ), 0)::bigint AS paid_votes
    FROM public.votes v
    WHERE v.vote_status = 'confirmed'
      AND NOT (
          v.payment_reference IS NOT NULL
          AND EXISTS (
              SELECT 1 FROM public.connect_votes cv
              WHERE cv.contest_id = v.contest_id
                AND cv.option_ref = v.contestant_id::text
                AND cv.idempotency_key = 'connect-tally:' || v.payment_reference
          )
      )
    GROUP BY v.contest_id, v.contestant_id
)
SELECT COALESCE(c.contest_id, e.contest_id) AS contest_id,
       COALESCE(c.option_ref, e.option_ref) AS option_ref,
       COALESCE(c.free_votes, 0) + COALESCE(e.free_votes, 0) AS free_votes,
       COALESCE(c.paid_votes, 0) + COALESCE(e.paid_votes, 0) AS paid_votes,
       COALESCE(c.free_votes, 0) + COALESCE(c.paid_votes, 0)
         + COALESCE(e.free_votes, 0) + COALESCE(e.paid_votes, 0) AS total_votes
FROM connect_side c
FULL JOIN engine_side e
  ON  e.contest_id = c.contest_id
  AND e.option_ref = c.option_ref;

COMMENT ON VIEW public.contest_vote_tally IS
  'Per-(contest, option) vote tally across both voting engines: connect_votes plus '
  'the universal engine''s confirmed votes, minus paid purchases already projected '
  'into connect_votes (matched on the tally trigger''s own idempotency key). The '
  'single definition of "how many votes" — Go reads it for the roster, the detail '
  'tile, the results table and the contest totals so no surface can disagree.';

-- Read the same way the plane it joins to is read: the backend role already has
-- SELECT on connect_votes and votes, and views evaluate as the owner by default,
-- so this grants the shape rather than widening any row policy.
GRANT SELECT ON public.contest_vote_tally TO service_role, authenticated, anon;
