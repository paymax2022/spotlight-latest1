/**
 * Contestant photo pipeline — moderation + background removal + optional
 * template compositing, orchestrated from Cloudinary (src/lib/media/cloudinary.ts)
 * and the existing Sharp compositor (src/lib/rendering/imageCompositor.ts).
 *
 * Test-plan: G-IMG / TS-3 (docs/qa/voting-contest-test-plan.md).
 *
 * ── Where this pipeline is called from now ────────────────────────────────
 * Template compositing *is* reachable. The link this paragraph used to record
 * as missing exists: `contest_templates.connect_contest_id`, added by
 * supabase/migrations/20270212000000_contest_templates_connect_bridge.sql, and
 * `template-resolver.ts` reads it (highest active version + first `contestant`
 * slot). The claim that "no admin UI can create one" is also out of date —
 * `resolveActiveTemplateForContest` is what the photo registry asks when it
 * queues a job, and a contest with no active template is a normal, expected
 * answer rather than an error.
 *
 * What changed in this release is *who* calls it. The registration review
 * request no longer runs a synchronous vendor pipeline at all: the job runner
 * (`src/server/photo-jobs/runner.ts`) performs moderation, extraction and
 * `compositeImage` on the queue, with the retry ladder, idempotency key and
 * pause-on-exhaust that a request cannot afford to host. `presentation.ts` is
 * what the reviewer's approval consults, and it reports the job's outcome
 * instead of waiting for it.
 *
 * `processContestantPhoto` (full pipeline: moderation + bg-removal +
 * compositing) and `processContestantPhotoNoTemplate` (moderation + cutout)
 * therefore keep their behaviour and their tests as the *synchronous* path. To
 * be plain about their status today: after this change nothing in `src/` calls
 * either one — the only callers left are `tests/unit/registration/
 * photo-pipeline.test.ts`, which is what keeps the composition and fail-closed
 * moderation semantics honest. The planned caller is the admin template studio
 * (P3), where previewing one photograph against a draft template is exactly the
 * thing that should block rather than queue. They are not deleted, because the
 * runner composes with the same `compositeImage` and the same moderation
 * helper; only the invocation moved. If you are about to call one of these from
 * a request handler, prefer the queue: an approval that 500s because a vendor
 * timed out loses a decision the admin already made.
 */

import { moderatePhoto, removeBackground } from '@/src/lib/media/cloudinary';
import { compositeImage, type SlotConfig } from '@/src/lib/rendering/imageCompositor';
import { getR2PublicUrl } from '@/src/lib/storage/r2';
import { storePhoto } from '@/src/server/photo-jobs/persist';

export type PhotoPipelineResult =
  | { status: 'ready'; photoUrl: string }
  | { status: 'rejected'; reason: string }
  | { status: 'fallback'; photoUrl: string; reason: string };

export interface ProcessContestantPhotoInput {
  rawPhotoUrl: string;
  templateUrl: string;
  templateWidth: number;
  templateHeight: number;
  slot: SlotConfig;
}

/**
 * Upload a composited/cutout buffer to R2 and return a stable public URL.
 * Throws if R2 isn't configured or the upload fails — callers decide what
 * that means for their status (ready vs. fallback).
 *
 * The write itself lives in `photo-jobs/persist.ts` so the synchronous review
 * path and the queued runner cannot disagree about key layout or about which
 * errors are fatal; this wrapper adds the one thing only a response needs — the
 * public URL — and keeps the legacy contract that a stored object without a
 * public base URL is an error rather than a silently unresolvable reference.
 */
async function persistToR2(buffer: Buffer, mimeType: string, prefix: string): Promise<string> {
  const key = await storePhoto(buffer, mimeType, prefix);
  const publicUrl = getR2PublicUrl(key);
  if (!publicUrl) {
    throw new Error('R2 upload succeeded but no public base URL is configured (R2_PUBLIC_BASE_URL)');
  }
  return publicUrl;
}

/**
 * Run moderation on a raw photo URL. Returns null if approved (or dev-mode
 * skip), or a rejected PhotoPipelineResult to return immediately.
 *
 * IMPORTANT: the `notConfigured` skip below is a DEV-ONLY relaxation. It must
 * NEVER trigger when Cloudinary creds ARE configured — it only fires when
 * `moderatePhoto` explicitly reports `notConfigured: true` (i.e. env vars are
 * literally absent), never as a default-open fallback for an ambiguous or
 * malformed moderation response. Every other non-approved outcome
 * (including HTTP/parse errors, which `moderatePhoto` itself fails closed on)
 * rejects here.
 */
async function runModerationGate(rawPhotoUrl: string): Promise<PhotoPipelineResult | null> {
  const moderation = await moderatePhoto(rawPhotoUrl);

  if (moderation.approved) return null;

  if (moderation.notConfigured) {
    // eslint-disable-next-line no-console
    console.warn(
      '[photo-pipeline] Cloudinary is not configured — skipping content moderation for this photo. ' +
        'This path must only ever be reached in local/dev environments with no CLOUDINARY_* env vars set. ' +
        'It must never be treated as a default-open fallback for a configured-but-ambiguous moderation result.'
    );
    return null;
  }

  return { status: 'rejected', reason: moderation.reason || 'Photo failed content moderation' };
}

/**
 * Full pipeline: moderate -> background-remove -> composite onto template ->
 * upload to R2. See module doc for why this is not currently reachable from
 * the real registration-review flow (no contest_templates<->connect_contests
 * link), but it is fully implemented + tested for when that link exists.
 */
export async function processContestantPhoto(
  input: ProcessContestantPhotoInput
): Promise<PhotoPipelineResult> {
  const { rawPhotoUrl, templateUrl, templateWidth, templateHeight, slot } = input;

  const gated = await runModerationGate(rawPhotoUrl);
  if (gated) return gated;

  const bgResult = await removeBackground(rawPhotoUrl);

  // Fallback preference: if background removal fails, prefer compositing the
  // RAW photo onto the template over skipping compositing entirely — the
  // template framing/branding is more valuable to preserve than a clean
  // cutout, and the compositor handles a non-transparent source photo fine
  // (it just won't look "cut out"). Only fall back further, to the
  // fully-uncomposited raw URL, if compositing itself also fails (e.g. the
  // template asset is unreachable) — at that point there's nothing left to
  // safely combine, so return the one URL guaranteed to be a real image.
  const photoUrlForSlot = bgResult.ok ? bgResult.resultUrl : rawPhotoUrl;
  const usedCutout = bgResult.ok;

  try {
    const composited = await compositeImage({
      templateUrl,
      templateWidth,
      templateHeight,
      slots: [{ ...slot, photo_url: photoUrlForSlot }],
      // No overlays, and no way to have any: this is the legacy no-template path,
      // which draws a plain photograph onto a bare frame it was handed. The overlay
      // list belongs to a template row, and this call has no template row — which is
      // why the empty array is the permanent answer here rather than a Task 6 hand-off.
      textOverlays: [],
    });
    const uploadedUrl = await persistToR2(composited.buffer, composited.mimeType, 'composited');

    if (usedCutout) {
      return { status: 'ready', photoUrl: uploadedUrl };
    }
    return {
      status: 'fallback',
      photoUrl: uploadedUrl,
      reason: `Background removal failed (${!bgResult.ok ? bgResult.reason : 'unknown'}); composited with raw photo instead`,
    };
  } catch (compositeErr) {
    const compositeReason = compositeErr instanceof Error ? compositeErr.message : 'Unknown compositing error';
    // Compositing itself failed — fall all the way back to the raw photo URL,
    // which is at least a real, viewable image.
    return {
      status: 'fallback',
      photoUrl: rawPhotoUrl,
      reason: `Compositing failed (${compositeReason}); using raw photo with no template`,
    };
  }
}

/**
 * No-template pipeline: moderate, then (best-effort) background-remove,
 * returning the Cloudinary cutout URL directly with no compositing. This is
 * the function actually wired into registration approval today — see module
 * doc for why full template compositing isn't reachable from real data yet.
 */
export async function processContestantPhotoNoTemplate(rawPhotoUrl: string): Promise<PhotoPipelineResult> {
  const gated = await runModerationGate(rawPhotoUrl);
  if (gated) return gated;

  const bgResult = await removeBackground(rawPhotoUrl);
  if (bgResult.ok) {
    return { status: 'ready', photoUrl: bgResult.resultUrl };
  }

  // No template to fall back to compositing onto here — the only fallback
  // available is the original, unprocessed photo URL.
  return {
    status: 'fallback',
    photoUrl: rawPhotoUrl,
    reason: `Background removal failed (${bgResult.reason}); using raw photo`,
  };
}
