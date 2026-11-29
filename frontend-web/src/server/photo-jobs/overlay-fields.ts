/**
 * The live strings an authored caption can borrow, and the rule that turns a caption
 * row into the text one render draws.
 *
 * This file exists because `template-resolver.ts` cannot answer the question. A
 * template is shared property of a contest's configuration; the *title* and the
 * *contestant* belong to the job. The resolver hands back rows with their placeholder
 * content intact so that the studio preview can resolve the same row against a draft
 * with no contest behind it, and the runner — which is the only caller that knows both
 * ids — resolves them here, once, before the compositor is asked for pixels.
 *
 * Two of the columns on `template_text_overlays.field_type` are deliberately absent
 * from `OverlayFields`, and one of them is the interesting omission:
 *
 * - **`vote_count` is not read, and cannot be added later.** A ready composite is
 *   cached per (registration, template version, params) and published once; the row is
 *   reused for every viewer forever after. A tally burned into pixels is therefore
 *   *always* stale, and on a contest page the stale number is the one people react to.
 *   `contestants.total_votes` is itself documented as a denormalised copy that drifts,
 *   so there are two independent reasons not to. The field type still exists — the DDL
 *   documents it, and an operator who picks it gets their own placeholder text drawn —
 *   and `overlay-core.ts`'s label says so in the studio instead of letting it surface
 *   as a surprise in a published portrait. If a live tally is ever wanted, it is an
 *   overlay the *browser* draws over the image, which is a different ticket, not a
 *   field on this interface.
 * - **no `voteCount` key at all** is the durable half of that decision. A comment can
 *   be deleted; an absent property makes the wrong call a type error.
 *
 * Every read here is failure-tolerant, returning nulls rather than throwing, for the
 * same reason the resolver's art read is: a caption is decoration on a portrait that is
 * otherwise finished. Failing a paid job because a name would not load would report
 * "the contest has no active template" for a string, which describes neither the fault
 * nor the fix. The authored placeholder draws instead. *Never throws* is therefore the
 * contract, not *answers an error field*: each helper catches both shapes, because the
 * client construction below throws and the row read does not.
 *
 * The client is lazy and memoized exactly as `job-store.ts` and
 * `template-resolver.ts` do it, because `createClient` throws at module scope when env
 * is unset — vitest collection and `next build`.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { resolveOverlayText } from '@/src/lib/rendering/overlay-core';
import type { TextOverlayConfig } from '@/src/lib/rendering/imageCompositor';

let supabaseClient: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (!supabaseClient) {
    supabaseClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || '',
      process.env.SUPABASE_SERVICE_ROLE_KEY || '',
      { auth: { persistSession: false } },
    );
  }
  return supabaseClient;
}

/** Same shape as `runner.ts` and `preview.ts`: a warn about an exception needs the message. */
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a render can substitute for authored text — see the header for the omission. */
export interface OverlayFields {
  contestTitle: string | null;
  contestantName: string | null;
}

export interface OverlayFieldInput {
  registrationId: string | null;
  /** `photo_jobs.contest_id`, which is a `connect_contests.id`. */
  contestId: string | null;
}

/**
 * `connect_contests.title` and the contestant's canonical name, one read each, in
 * parallel.
 *
 * The canonical name is `stage_name || name`, the same rule
 * `src/server/registration-v2/registration-voting.ts` uses when it builds the
 * leaderboard entry — the column list selects both because that rule needs both, and a
 * select that dropped `name` would silently caption every portrait with a blank instead
 * of failing.
 *
 * A null id means the job is not attached to that entity, which is a normal state for
 * these columns (`photo_jobs.contest_id` is nullable) rather than an error, so it
 * short-circuits before the network.
 */
export async function readOverlayFields(input: OverlayFieldInput): Promise<OverlayFields> {
  const [contestTitle, contestantName] = await Promise.all([
    readContestTitle(input.contestId),
    readContestantName(input.registrationId),
  ]);
  return { contestTitle, contestantName };
}

async function readContestTitle(contestId: string | null): Promise<string | null> {
  if (!contestId) return null;
  try {
    const { data, error } = await db()
      .from('connect_contests')
      .select('id, title')
      .eq('id', contestId)
      .maybeSingle();
    if (error) {
      console.warn(`[overlay-fields] contest title read failed for ${contestId}: ${error.message}`);
      return null;
    }
    return (data as { title?: string | null } | null)?.title || null;
  } catch (err) {
    // The `error` branch above is not the whole failure surface: `db()` reaches
    // `createClient`, which *throws* on an empty url instead of answering a client whose
    // queries fail. Nothing upstream catches this — `runPhotoJob` wraps only the
    // composite, and worker.ts:57 treats an escaping throw as a runner defect and lets
    // the row be reclaimed on all six attempts. A caption is not worth that.
    console.warn(`[overlay-fields] contest title read threw for ${contestId}: ${messageOf(err)}`);
    return null;
  }
}

async function readContestantName(registrationId: string | null): Promise<string | null> {
  if (!registrationId) return null;
  try {
    const { data, error } = await db()
      .from('contestants')
      .select('id, name, stage_name')
      .eq('registration_id', registrationId)
      .maybeSingle();
    if (error) {
      console.warn(`[overlay-fields] contestant name read failed for registration ${registrationId}: ${error.message}`);
      return null;
    }
    const row = data as { stage_name?: string | null; name?: string | null } | null;
    return row?.stage_name || row?.name || null;
  } catch (err) {
    console.warn(`[overlay-fields] contestant name read threw for registration ${registrationId}: ${messageOf(err)}`);
    return null;
  }
}

/**
 * Resolve every overlay row to the string it draws, dropping the rows with nothing to
 * draw.
 *
 * The drop matters more than it looks: `compositeImage` skips a blank `content`
 * already, but it skips it *after* building and rasterising an SVG document for that
 * row, so an overlay list of twelve placeholders would cost twelve renders of nothing.
 * Dropping here also means the compositor's input array is the list of captions this
 * portrait actually has, which is what a future debug view of a job needs.
 *
 * The rules themselves live in `overlay-core.ts` — vendored into the admin console and
 * pinned byte-identical by `template-layout-sync.test.ts` — so the studio's preview and
 * the queue's publish resolve a row the same way by construction rather than by
 * agreement.
 */
export function resolveOverlayConfigs(rows: TextOverlayConfig[], fields: OverlayFields): TextOverlayConfig[] {
  const resolved: TextOverlayConfig[] = [];
  for (const row of rows) {
    const content = resolveOverlayText(row, fields);
    if (content.trim() === '') continue;
    resolved.push({ ...row, content });
  }
  return resolved;
}
