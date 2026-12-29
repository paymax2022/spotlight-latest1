-- ── Invite link alias requests (INVITE-001) ──────────────────────────────────
-- Additive-only — no DROP, no RENAME, no type narrowing.
--
-- A member may REQUEST a custom invite alias (`/j/chidi-lagos` instead of
-- `/j/MKP9V`); nothing takes effect until an admin approves it. This table is the
-- request log AND the live-alias record: `status='approved'` is the only state the
-- web resolver (`frontend-web/app/j/[slug]/route.ts`) reads, so an unapproved
-- request cannot resolve a URL — the approval gate is the storage state, not a
-- client-side check.
--
-- Why a new table instead of reusing `referral_vanity_links` (M-INV-05): that one
-- is per-user (`UNIQUE (user_id, alias)`), so two people may hold the same alias
-- and nothing in it was ever resolvable — the app printed `spot.ng/r/<alias>` on a
-- host with no DNS record. Those rows are not a namespace and are not migrated.
-- The alias lives on its own because it needs a global uniqueness rule and a
-- review state machine, neither of which the vanity table has or should acquire.
--
-- Money posture: NON-money. No ledger, no wallet, no reward accrual. An alias is a
-- second name for the SAME person — attribution, per-code caps and the grace/late-
-- claim window all keep keying on the owner's canonical CODE (the resolver reads
-- the code fresh at redirect time, so an admin renaming a code cannot leave a stale
-- alias behind). `clicks` is a reviewer signal, not a payout input.

CREATE TABLE IF NOT EXISTS public.referral_alias_requests (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid        NOT NULL,
  -- Normalised at the service boundary; both CHECKs below make a forgotten
  -- lower-casing a hard insert failure rather than a silently unreachable alias.
  alias        text        NOT NULL,
  -- pending → approved | rejected;   approved → revoked.
  -- `revoked` exists because approving a person's SECOND alias has to retire the
  -- first one somewhere, and rewriting the earlier decision as 'rejected' would
  -- misreport a decision the reviewer actually made. Only 'approved' resolves.
  status       text        NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','approved','rejected','revoked')),
  -- Reviewer context, shown verbatim and never parsed on the money path:
  -- { platforms: [{ platform, handle, followers? }], note? } — Instagram /
  -- Facebook / X / YouTube / Snapchat, at least one, per the request contract.
  payload      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  -- Machine-readable decision reason (already the shape used by
  -- mkt_verification_requests and by POST /referral/claim-code failures).
  reason_code  text,
  reviewed_by  uuid,
  reviewed_at  timestamptz,
  clicks       int         NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- 3–30 characters, letters/digits/inner hyphen, no framing hyphen. Kept in step
  -- with ALIAS_SHAPE in frontend-web/src/server/referrals/inviteLink.ts and with
  -- the validator in backend/internal/referral/invite.
  CONSTRAINT referral_alias_requests_alias_shape CHECK (
    alias ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$' AND alias NOT LIKE '%--%'
  ),
  CONSTRAINT referral_alias_requests_alias_lowercase CHECK (alias = lower(alias))
);

-- One live owner per alias. Partial, so a rejected or revoked history for the same
-- string stays recordable. This is the rule the mobile screen used to guess at by
-- reading its own list: two people could request `tunde`, and only the table can
-- decide who got it.
CREATE UNIQUE INDEX IF NOT EXISTS referral_alias_requests_alias_live
  ON public.referral_alias_requests (alias) WHERE status = 'approved';

-- One live alias per person ("single alias" decision). Without this, a second
-- approval would silently split one supporter's traffic across two doors.
CREATE UNIQUE INDEX IF NOT EXISTS referral_alias_requests_one_live
  ON public.referral_alias_requests (user_id) WHERE status = 'approved';

-- One OPEN request per person: resubmitting while a request is pending is a queue
-- flood, and the app shows the pending state instead. Mirrors
-- mkt_verification_requests_one_pending.
CREATE UNIQUE INDEX IF NOT EXISTS referral_alias_requests_one_pending
  ON public.referral_alias_requests (user_id) WHERE status = 'pending';

-- Review queue read order: oldest first, pending only.
CREATE INDEX IF NOT EXISTS referral_alias_requests_queue_idx
  ON public.referral_alias_requests (created_at) WHERE status = 'pending';

-- "What is my alias status?" per member, and the per-user history the admin detail
-- view shows after a decision.
CREATE INDEX IF NOT EXISTS referral_alias_requests_user_status_idx
  ON public.referral_alias_requests (user_id, status);

-- ─── RLS / grants — backend-only table ──────────────────────────────────────
-- Same posture as mkt_verification_requests (20271006100000): row security enabled,
-- direct PostgREST access revoked. All reads and writes flow through the Go
-- backend's service-role pgx pool, or through a Next.js route using the service
-- role. `authenticated` must not be able to approve its own alias by PATCHing a row.
ALTER TABLE public.referral_alias_requests ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.referral_alias_requests FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.referral_alias_requests FROM authenticated';
  END IF;
END $$;

-- ─── click counter ───────────────────────────────────────────────────────────
-- The web resolver counts an alias hit after it has answered the redirect, so the
-- write has to be one statement: PostgREST has no atomic increment, and a
-- read-then-write drops one of two people who open a posted link in the same second.
-- Approved rows only — counting a pending or revoked alias would inflate a number
-- reviewers act on.
--
-- The parameter is named `alias` because that is the RPC body key PostgREST matches
-- (`{ alias: "chidi-lagos" }`); the column is reached through the table alias so the
-- two never collide.
CREATE OR REPLACE FUNCTION public.record_invite_alias_click(alias TEXT)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.referral_alias_requests AS r
     SET clicks = r.clicks + 1
   WHERE r.status = 'approved'
     AND r.alias = record_invite_alias_click.alias;
$$;

-- Supabase's default privileges grant EXECUTE in `public` to anon/authenticated by
-- NAME, so REVOKE ... FROM PUBLIC alone would leave an unauthenticated caller able
-- to inflate the counter.
REVOKE ALL ON FUNCTION public.record_invite_alias_click(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_invite_alias_click(TEXT) TO service_role;
