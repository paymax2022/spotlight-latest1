/**
 * POST /api/admin/voting/contest-templates/[templateId]/preview
 *
 * The transport for `buildPreview` (spec §5, D3, D4). Everything that can go wrong
 * with *pixels* is decided in `src/server/template-studio/preview.ts`; this file
 * owns only the three things a route owns:
 *
 * - **auth before anything else** — `votes:manage`, asserted before a client is
 *   created, so an unauthorised caller cannot make this endpoint read a row, fetch
 *   a template object, or burn CPU on a sample upload.
 * - **multipart parsing** — a preview is a file upload, so it gets the same
 *   boundary/truncation classification as the template create route
 *   (`classifyFormDataParseFailure`): a dropped connection answers 413 with the
 *   ceiling, not 500 with a parser stack.
 * - **the refusal → response mapping** — a refusal is JSON with `code` and a human
 *   sentence; a success is the image itself, with the blend outcome in two headers
 *   so the console can say "the light match did not run" without parsing pixels.
 * - **an optional draft** — a `slotsJson` part answers about geometry nobody has saved
 *   and skips the `template_slots` read. It goes through `draftSlotRows`, which is the
 *   PUT route's own validator moved to `template-studio/slots.ts`, so a preview can
 *   never show a layout that Save would refuse.
 * - **an optional caption draft** — `overlaysJson` is the same bargain for
 *   `template_text_overlays`, through `draftOverlayRows`, and it **replaces** the stored
 *   rows rather than adding to them. Three states, and two of them are not the same:
 *   absent means "preview what is stored", `[]` means "preview none" — because an empty
 *   replacement list is a legal Save payload, so a layer the operator cleared must
 *   preview cleared.
 *
 * It never writes: no asset row, no stored object, no job (D3). The response *is*
 * the product, which is also why `Cache-Control: no-store` — a studio that shows a
 * stale composite is showing an answer to a question nobody asked.
 */
import { NextResponse } from 'next/server';
import { errorResponse, handleApiError } from '@/src/lib/api/responses';
import { classifyFormDataParseFailure } from '@/src/lib/api/multipart-request';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { OVERLAY_COLUMNS, SLOT_COLUMNS, TEMPLATE_COLUMNS } from '@/src/server/registration/template-resolver';
import { draftOverlayRows } from '@/src/server/template-studio/overlays';
import { draftSlotRows } from '@/src/server/template-studio/slots';
import {
  MAX_SAMPLE_BYTES,
  buildPreview,
  type PreviewOverrides,
  type PreviewTemplateRow,
} from '@/src/server/template-studio/preview';

type RouteContext = { params: Promise<{ templateId: string }> };

/** Sharp needs the Node runtime, and a preview must never be a cached route. */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Empty text and an absent field mean the same thing to the preview: "row decides". */
function text(form: FormData, name: string): string | null {
  const raw = form.get(name);
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
}

/**
 * A nudge becomes a number or `NaN` — and `NaN` is deliberately *not* filtered out
 * here, because `buildPreview` refuses it as `override_not_a_number`. Treating a
 * typo as "no nudge" would silently move the portrait back to the template's own
 * placement, which is the kind of disagreement between form and render that D5
 * exists to prevent.
 */
function number(form: FormData, name: string): number | undefined {
  const raw = text(form, name);
  return raw === null ? undefined : Number(raw);
}

export async function POST(request: Request, ctx: RouteContext) {
  try {
    await assertAdminPermission(request, 'votes:manage');
    const { templateId } = await ctx.params;

    let form: FormData;
    try {
      form = await request.formData();
    } catch (error) {
      const verdict = classifyFormDataParseFailure(request.headers.get('content-type'), error, MAX_SAMPLE_BYTES);
      return errorResponse(verdict.message, verdict.status);
    }

    const sample = form.get('sample');
    const sampleBytes = sample instanceof Blob ? Buffer.from(await sample.arrayBuffer()) : null;

    const overrides: PreviewOverrides = {
      photoMode: text(form, 'photoMode'),
      blendPreset: text(form, 'blendPreset'),
      blendSettings: text(form, 'blendSettings'),
      xOffset: number(form, 'xOffset'),
      yOffset: number(form, 'yOffset'),
      scale: number(form, 'scale'),
    };

    // Draft geometry wins over the stored rows and skips their read: the caller is
    // asking what *these* boxes render, and mixing a saved row into the answer is
    // how a backdrop starts disagreeing with the editor. Nothing here writes — D3
    // still holds, and `draftSlotRows` returns rows with no `template_id` so they
    // could not be inserted even if this file grew a write path by mistake.
    let draftRows: Record<string, unknown>[] | null = null;
    const slotsJson = text(form, 'slotsJson');
    if (slotsJson !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(slotsJson);
      } catch {
        return errorResponse('slotsJson is not valid JSON', 400, 'draft_slots_invalid');
      }
      const verdict = draftSlotRows(parsed);
      // Refused before `createAdminClient()`, so a canvas that refreshes on every
      // gesture-end cannot be turned into a query-load tool by sending it junk, and
      // no fallback to the stored layout happens: answering a draft question with the
      // saved rows is the disagreement this part exists to remove.
      if (!verdict.ok) return errorResponse(verdict.error, 400, verdict.code);
      draftRows = verdict.rows;
    }

    // The caption draft, under the same rules: refused before `createAdminClient()` for
    // the same cost reason, and never answered by falling back to the stored rows. An
    // empty array is *not* a refusal here — unlike slots, where a layout with no
    // contestant window cannot render, "no captions" is a template an operator is allowed
    // to save, so `[]` means "preview this frame with no text on it" and reaches
    // `buildPreview` as an empty list.
    let draftOverlays: Record<string, unknown>[] | null = null;
    const overlaysJson = text(form, 'overlaysJson');
    if (overlaysJson !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(overlaysJson);
      } catch {
        return errorResponse('overlaysJson is not valid JSON', 400, 'draft_overlays_invalid');
      }
      const verdict = draftOverlayRows(parsed);
      if (!verdict.ok) return errorResponse(verdict.error, 400, verdict.code);
      draftOverlays = verdict.rows;
    }

    const supabase = createAdminClient();
    const { data: template, error: templateError } = await supabase
      .from('contest_templates')
      .select(TEMPLATE_COLUMNS)
      .eq('id', templateId)
      .maybeSingle();

    if (templateError) {
      console.error('[admin/voting/contest-templates/preview POST] template:', templateError.message);
      return errorResponse('Failed to load template', 500);
    }

    // A missing row still goes through `buildPreview`, which owns the sentence and
    // the code; only the child reads are skipped, because there is no template id to
    // read slots or captions for — and they are skipped a second way, when the caller
    // supplied its own draft, because then the table has nothing to contribute to the answer.
    let slotRows: Record<string, unknown>[] = [];
    if (template && draftRows === null) {
      const { data: rows, error: slotsError } = await supabase
        .from('template_slots')
        .select(SLOT_COLUMNS)
        .eq('template_id', templateId)
        .order('slot_order', { ascending: true });

      if (slotsError) {
        console.error('[admin/voting/contest-templates/preview POST] slots:', slotsError.message);
        return errorResponse('Failed to load template slots', 500);
      }
      slotRows = rows ?? [];
    }
    slotRows = draftRows ?? slotRows;

    // The captions, read the same way and skipped for the same two reasons — no row to
    // scope the query to, or a draft that leaves the table nothing to contribute. A failure
    // here is a 500 rather than a caption-less preview, because the question this surface
    // answers is about the text: rendering the frame without its captions because a query
    // timed out is the silent disagreement the draft rules above exist to remove. And the
    // table is not new — `template_text_overlays` arrived in 20260405700000, so a refusal
    // means the database is unreachable, not that a migration is pending somewhere.
    let overlayRows: Record<string, unknown>[] = [];
    if (template && draftOverlays === null) {
      const { data: rows, error: overlaysError } = await supabase
        .from('template_text_overlays')
        .select(OVERLAY_COLUMNS)
        .eq('template_id', templateId)
        .order('z_index', { ascending: true });

      if (overlaysError) {
        console.error('[admin/voting/contest-templates/preview POST] overlays:', overlaysError.message);
        return errorResponse('Failed to load template overlays', 500);
      }
      overlayRows = rows ?? [];
    }
    overlayRows = draftOverlays ?? overlayRows;

    const result = await buildPreview({
      template: (template ?? null) as PreviewTemplateRow | null,
      slotRows,
      overlayRows,
      sampleBytes,
      overrides,
    });

    if (!result.ok) return errorResponse(result.error, result.status, result.code);

    return new NextResponse(Buffer.from(result.buffer) as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': result.mimeType,
        'Cache-Control': 'no-store',
        'X-Blend-Applied': String(result.decisions.applied === true),
        // Percent-encoded so the header stays ASCII-safe: the record carries reason
        // strings an operator reads verbatim.
        'X-Render-Decisions': encodeURIComponent(JSON.stringify(result.decisions)),
      },
    });
  } catch (error) {
    return handleApiError(error, 'Failed to render template preview');
  }
}
