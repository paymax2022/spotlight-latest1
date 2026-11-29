import { NextResponse } from 'next/server';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';
import { createAdminClient } from '@/lib/supabase/server';
import { getEffectiveVisibility } from '@/src/server/voting/visibility.service';
import { resolveContestantVideoUrl } from '@/src/lib/storage/contestant-video';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id: contestantId } = await context.params;
    // contestants.id is uuid — reject a malformed value before the query so it
    // doesn't surface as a Postgres 22P02 → 500.
    if (!UUID_RE.test(contestantId)) {
      return errorResponse('Invalid contestant ID', 400);
    }
    const supabase = createAdminClient();

    // Read the contestant from the `contestants` roster — the table
    // votes.contestant_id / vote_totals.contestant_id reference
    // (competition_enrollments is a separate, empty enrollment table).
    const { data: enrollment, error } = await supabase
      .from('contestants')
      .select(`
        id,
        contest_id,
        name,
        stage_name,
        bio,
        photo_url,
        video_url,
        category,
        state,
        media_url,
        status,
        voting_link_slug,
        total_votes,
        ranking
      `)
      .eq('id', contestantId)
      // Same visibility gate the public list applies: only approved/active
      // contestants are public — a pending/rejected contestant resolvable by
      // id is "not found" (404, not 403, so existence isn't leaked either).
      .in('status', ['approved', 'active'])
      .maybeSingle();

    if (error) throw error;
    if (!enrollment) return errorResponse('Contestant not found', 404);

    const contestId = (enrollment as any).contest_id;

    const [{ data: totals }, { data: contestTotals }, visibility] = await Promise.all([
      supabase
        .from('vote_totals')
        .select('total_confirmed_votes, free_votes, paid_votes, rank')
        .eq('contestant_id', contestantId)
        .eq('contest_id', contestId)
        .maybeSingle(),
      supabase
        .from('vote_totals')
        .select('total_confirmed_votes')
        .eq('contest_id', contestId),
      // Phase-aware effective visibility (D-004 convention): a phase can hide
      // counts/rank even when the contest-level flags are permissive.
      getEffectiveVisibility(contestId),
    ]);

    const grandTotal = (contestTotals ?? []).reduce(
      (sum: number, t: any) => sum + (t.total_confirmed_votes ?? 0),
      0,
    );
    const voteCount = (totals as any)?.total_confirmed_votes ?? 0;
    const rank = (totals as any)?.rank ?? null;

    // Never leak hidden vote counts / rank through this public endpoint —
    // the same redaction /api/leaderboard/[contestId] (VV-007) and
    // /api/vote-page (D-004) apply. Fields are omitted, not nulled, so a
    // caller can't distinguish "hidden" from "zero".
    const votePageOrigin = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.spotlightng.com';
    const videoUrl = resolveContestantVideoUrl(
      (enrollment as any).video_url,
      `${votePageOrigin}/api/v1/contestants/${(enrollment as any).id}/video`,
    );

    return NextResponse.json({
      id: enrollment.id,
      contestId,
      name: (enrollment as any).name ?? (enrollment as any).stage_name ?? 'Contestant',
      stageName: (enrollment as any).stage_name || null,
      category: (enrollment as any).category || null,
      state: (enrollment as any).state || null,
      photoUrl: (enrollment as any).photo_url || null,
      // Resolved, not raw: what the row holds is an upload key or blob that only
      // this app's reader (`/api/v1/contestants/<id>/video`) can turn into a
      // playable address. Omitted when the contestant never uploaded one.
      ...(videoUrl ? { videoUrl } : {}),
      bio: (enrollment as any).bio || null,
      socialLinks: {},
      highlights: [],
      ...(visibility.showRank
        ? { rank, isTopContestant: rank !== null && rank <= 3 }
        : {}),
      ...(visibility.showVoteCount
        ? {
            voteCount,
            votePercent: grandTotal > 0 ? Math.round((voteCount / grandTotal) * 1000) / 10 : 0,
            recentVotes: (totals as any)?.free_votes ?? 0,
          }
        : {}),
    });
  } catch (error) {
    return handleApiError(error, 'Failed to load contestant');
  }
}
