import { errorResponse, handleApiError } from '@/src/lib/api/responses';
import { createAdminClient } from '@/lib/supabase/server';
import { serveContestantVideo } from '@/src/lib/storage/contestant-video';

/**
 * The contestant video profile, for everyone who is not the uploader.
 *
 * Mirrors `app/api/v1/contestants/[id]/photo/route.ts` exactly, and for the same
 * reason: `contestants.video_url` names bytes this app stored (R2 when it has
 * bucket credentials, its own disk otherwise), so only this plane can turn the key
 * into something a voter's player loads. Unlike the photo, a player seeks, so the
 * incoming `Range` header is passed through to the responder.
 *
 * Open by design — the video is product content on a public roster, and it is
 * already handed to every anonymous caller of that roster. What stays protected is
 * the key: it comes from the row this route reads, never from the request, so
 * nobody can aim this reader at the identity documents sharing the
 * `registration/<userId>/` prefix. A contestant that is not on a public roster
 * answers 404, not 403.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id: contestantId } = await context.params;
    // contestants.id is uuid: a malformed value reaches Postgres as 22P02 and
    // comes back a 500, so it is refused here (same guard as the photo route).
    if (!UUID_RE.test(contestantId)) {
      return errorResponse('Invalid contestant ID', 400);
    }

    const { data, error } = await createAdminClient()
      .from('contestants')
      .select('video_url, status')
      .eq('id', contestantId)
      // The same visibility gate the photo reader and the detail route apply.
      .in('status', ['approved', 'active'])
      .maybeSingle();
    if (error) throw error;
    if (!data) return errorResponse('Contestant not found', 404);

    return await serveContestantVideo(
      (data as { video_url?: string } | null)?.video_url,
      request.headers.get('range'),
    );
  } catch (error) {
    return handleApiError(error, 'Failed to load contestant video');
  }
}
