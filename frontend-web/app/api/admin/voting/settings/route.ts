import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { appendAuditLog } from '@/src/server/voting/audit.service';
import {
  IMPLEMENTABLE_PAYMENT_PROVIDERS as SHARED_IMPLEMENTABLE_PAYMENT_PROVIDERS,
} from '@/src/features/voting/payment-provider';

/**
 * D8's write-side residual, found while censusing the Monnify removal on 2026-12-04.
 *
 * `voting_settings.payment_provider` is constrained by a checksum-guarded migration
 * (20260602100000_universal_voting_engine.sql:39-40) to
 * `IN ('paystack','flutterwave','monnify','squad')`, and this route passed
 * `body.paymentProvider` straight into the upsert. So a caller holding `votes:manage`
 * could persist a rail that has no adapter — and `paid-vote.service.ts:122` charges
 * through Paystack regardless, then copies that label onto every
 * `vote_transactions.payment_provider` row it creates. The money is real; the recorded
 * rail is fictional. That is exactly the defect class D8 reported for transfers (a row
 * naming an unregistered provider), reachable here through the voting table.
 *
 * `SettingsPaymentProvider` in `src/features/voting/payment-provider.ts` cannot prevent
 * this: a TS type is erased at runtime and `request.json()` is unvalidated. So the
 * allowlist is enforced here, at the boundary — but the set itself is not duplicated: it
 * is imported from that module, so the compile-time union and the runtime refusal cannot
 * drift apart. Nothing in the admin UI submits this field today (it is API-only), which is
 * why the 400 names the accepted set rather than redirecting to a picker.
 */
const IMPLEMENTABLE_PAYMENT_PROVIDERS =
  SHARED_IMPLEMENTABLE_PAYMENT_PROVIDERS as readonly string[];

/** An omitted field keeps the column default; anything not implemented is refused. */
function resolvePaymentProvider(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return 'paystack';
  return typeof value === 'string' && IMPLEMENTABLE_PAYMENT_PROVIDERS.includes(value)
    ? value
    : null;
}

/**
 * A datetime-local input submits '' when left blank, and `?? null` catches only
 * null/undefined — never an empty string. Passing '' into a timestamptz column
 * makes Postgres reject the whole upsert, so saving settings without filling in
 * the optional voting window failed with:
 *   invalid input syntax for type timestamp with time zone: ""
 * Same trap as the vote-packages route.
 */
function optionalTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The admin's paid-voting toggle lives in `voting_settings`, but the mobile app
 * never reads that table: it gates on `connect_contests.paid_vote_kobo`, which a
 * trigger mirrors from `contests.vote_price_ngn * 100`. Saving the toggle alone
 * therefore changed nothing on the phone — the console said paid voting was on
 * while every device said it was unavailable.
 *
 * This carries the decision across to the fields that are actually read. Turning
 * paid voting OFF zeroes the price, so the two can never disagree in the other
 * direction either.
 *
 * `voting_enabled` had the same split — GET reports the contest row while POST
 * only ever wrote the settings row — so it is synced here as well, and the form
 * loads both from the contest row so the value round-trips instead of drifting.
 *
 * Failures are reported, not swallowed: a save that half-applied is exactly the
 * silent divergence this exists to end.
 */
async function syncContestVotingState(
  supabase: ReturnType<typeof createAdminClient>,
  body: Record<string, unknown>,
): Promise<boolean> {
  const paidVotingEnabled = Boolean(body.paidVotingEnabled ?? false);
  const parsed = Number(body.pricePerVoteNgn);
  const price = paidVotingEnabled && Number.isFinite(parsed) && parsed > 0 ? parsed : 0;

  // Free allowance has to be written to contests.max_votes_per_user, because the
  // connect mirror derives connect_contests.free_votes_per_user from THAT column
  // (GREATEST(COALESCE(NEW.max_votes_per_user,0),0)) and the voting paths gate on
  // the mirrored value. Writing the allowance only to voting_settings meant every
  // save re-fired the mirror, which read an untouched max_votes_per_user and reset
  // the allowance to 0 — so saving any voting setting silently made a
  // free-voting contest unvotable. Verified: a contest on 1 free vote dropped to 0.
  const freeEnabled = Boolean(body.freeVotingEnabled ?? true);
  const freeParsed = Number(body.freeVotesPerDay);
  const freeVotes = freeEnabled && Number.isFinite(freeParsed) && freeParsed > 0 ? Math.trunc(freeParsed) : 0;

  const { error } = await supabase
    .from('contests')
    .update({
      voting_enabled: Boolean(body.votingEnabled ?? false),
      voting_type: (body.votingType as string) ?? (price > 0 ? 'paid' : 'free'),
      vote_price_ngn: price,
      vote_price: price,
      max_votes_per_user: freeVotes,
    })
    .eq('id', body.contestId as string);

  // Never hand the PostgREST message to the client — it carries schema and
  // SQLSTATE text. Log it server-side; the caller only needs to know the
  // contest update failed.
  if (error) console.error('[admin/voting/settings] contest sync failed:', error.message);
  return Boolean(error);
}

export async function GET(request: Request) {
  try {
    const identity = await assertAdminPermission(request, 'votes:manage');
    const { searchParams } = new URL(request.url);
    const contestId = searchParams.get('contestId');

    const supabase = createAdminClient();
    let query = supabase.from('voting_settings').select('*').order('created_at', { ascending: false });
    if (contestId) query = query.eq('contest_id', contestId);

    const { data, error } = await query;
    if (error) return errorResponse('Failed to load settings', 500);

    // Every contest is listed, not only those that already have a settings row.
    // Listing only configured contests was a chicken-and-egg: voting_settings is
    // written BY the settings page, which is reachable only from this list — so a
    // contest with no row could never be configured, and with the table empty the
    // dashboard showed "No voting settings configured yet" and no way forward.
    const { data: allContests, error: contestsErr } = await supabase
      .from('contests')
      .select('id, name, slug, status, voting_enabled, voting_type, vote_price_ngn')
      .order('created_at', { ascending: false });
    if (contestsErr) {
      console.error('[admin/voting/settings] contest list failed', contestsErr);
      return errorResponse('Failed to load contests', 500);
    }

    // voting_settings stores snake_case and carries no contest name. The admin
    // dashboard reads camelCase (contestId, contestName, …), so every field came
    // back undefined and its links rendered as /admin/voting/undefined/settings.
    // Map here, and join public.contests for the name/slug/status it needs.
    const rows = data ?? [];
    const contestIds = rows.map((r) => r.contest_id).filter(Boolean);
    const namesById = new Map<string, { name: string; slug: string | null; status: string }>();
    if (contestIds.length > 0) {
      const { data: contests } = await supabase
        .from('contests')
        .select('id, name, slug, status')
        .in('id', contestIds);
      for (const c of contests ?? []) {
        namesById.set(c.id as string, {
          name: (c.name as string) ?? '',
          slug: (c.slug as string) ?? null,
          status: (c.status as string) ?? 'draft',
        });
      }
    }

    const settingsByContest = new Map(rows.map((r) => [r.contest_id as string, r]));

    // A contest with no settings row is reported as unconfigured rather than
    // omitted, so it can be opened and configured. `configured` lets the
    // dashboard say which is which instead of implying every contest is set up.
    const source = contestId
      ? (allContests ?? []).filter((c) => c.id === contestId)
      : (allContests ?? []);

    const settings = source.map((c) => {
      const r = settingsByContest.get(c.id as string) ?? {};
      return {
        ...r,
        configured: settingsByContest.has(c.id as string),
        contestId: c.id,
        contestName: (c.name as string) ?? '',
        contestSlug: (c.slug as string) ?? '',
        status: (c.status as string) ?? 'draft',
        // The contest row is the authority for whether voting is on and what a
        // vote costs; voting_settings carries the rest of the configuration.
        votingEnabled: Boolean(c.voting_enabled),
        votingType: (c.voting_type as string) ?? 'free',
        votePriceNgn: Number(c.vote_price_ngn ?? 0),
        votingEndsAt: (r as Record<string, unknown>).voting_ends_at ?? null,
      };
    });

    return successResponse({ success: true, settings });
  } catch (error) {
    return handleApiError(error, 'Failed to load voting settings');
  }
}

export async function POST(request: Request) {
  try {
    const identity = await assertAdminPermission(request, 'votes:manage');
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);

    if (!body.contestId) return errorResponse('contestId is required', 400);

    // Resolved before the client exists so a refusal cannot half-apply: the upsert
    // below writes the settings row and syncContestVotingState writes the contest row.
    const paymentProvider = resolvePaymentProvider(body.paymentProvider);
    if (paymentProvider === null) {
      return errorResponse(
        `paymentProvider must be one of: ${IMPLEMENTABLE_PAYMENT_PROVIDERS.join(', ')}`,
        400,
      );
    }

    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from('voting_settings')
      .upsert(
        {
          contest_id: body.contestId,
          voting_enabled: body.votingEnabled ?? false,
          voting_type: body.votingType ?? 'free',
          free_voting_enabled: body.freeVotingEnabled ?? true,
          free_votes_per_day: body.freeVotesPerDay ?? 3,
          daily_free_vote_cap_enabled: body.dailyFreeVoteCapEnabled ?? false,
          daily_free_vote_cap: body.dailyFreeVoteCap ?? null,
          free_vote_limit_scope: body.freeVoteLimitScope ?? 'user',
          require_login_for_free_vote: body.requireLoginForFreeVote ?? true,
          require_captcha: body.requireCaptcha ?? false,
          vote_cooldown_seconds: body.voteCooldownSeconds ?? 0,
          paid_voting_enabled: body.paidVotingEnabled ?? false,
          currency: body.currency ?? 'NGN',
          payment_provider: paymentProvider,
          payment_ref_prefix: body.paymentRefPrefix ?? 'SPT-VOTE',
          show_public_vote_count: body.showPublicVoteCount ?? true,
          show_public_leaderboard: body.showPublicLeaderboard ?? true,
          show_public_rank: body.showPublicRank ?? true,
          active_phase_key: body.activePhaseKey ?? null,
          allow_vote_sharing: body.allowVoteSharing ?? true,
          voting_starts_at: optionalTimestamp(body.votingStartsAt),
          voting_ends_at: optionalTimestamp(body.votingEndsAt),
          timezone: body.timezone ?? 'Africa/Lagos',
          leaderboard_freeze_enabled: body.leaderboardFreezeEnabled ?? false,
          leaderboard_freeze_at: optionalTimestamp(body.leaderboardFreezeAt),
          fraud_detection_enabled: body.fraudDetectionEnabled ?? true,
          status: body.status ?? 'draft',
        },
        { onConflict: 'contest_id' },
      )
      .select('*')
      .single();

    if (error) {
      console.error('[admin/voting/settings POST]', error.message);
      return errorResponse('Failed to save voting settings', 500);
    }

    const syncFailed = await syncContestVotingState(supabase, body);
    if (syncFailed) {
      return errorResponse('Settings saved, but the contest could not be updated', 500);
    }

    await appendAuditLog({
      actorId: identity.actorId,
      actorRole: identity.role,
      action: 'voting_settings_updated',
      entityType: 'voting_settings',
      entityId: (data as any).id,
      contestId: body.contestId,
      newValue: body,
    });

    return successResponse({ success: true, settings: data });
  } catch (error) {
    return handleApiError(error, 'Failed to save voting settings');
  }
}
