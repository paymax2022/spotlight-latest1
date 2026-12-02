import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { mapSlotRow } from '../../_shared';
import { isEditableStatus, uuidOr } from '@/src/server/template-studio/authoring';
import { toSlotRows, validateSlots } from '@/src/server/template-studio/slots';

type RouteContext = { params: Promise<{ templateId: string }> };

/**
 * PUT /api/admin/voting/contest-templates/[templateId]/slots
 *
 * Replaces the full slot list in one call: delete every row for the template, then
 * insert the new set (two calls, not a money path, so no DB transaction is held —
 * and an insert that fails after the delete is recoverable by PUTting the same body
 * again, which is why the refusal checks below all run before the delete).
 *
 * The new set must include at least one 'contestant' slot when the template is
 * active — replacing slots on a live template must not be able to silently strip its
 * last contestant slot.
 *
 * Because rows are rewritten rather than merged, **an omitted art field is a deleted
 * art field**. Slot art is what `contest_photo_assets` rows were composited from, so
 * this route protects it two ways:
 *
 * - `ownsArt` — a payload states `image_url` for every slot, or it is treated as a
 *   client that does not know art exists and cannot delete any (400
 *   `slot_art_would_be_dropped`, naming each URL at risk). The shipped console's
 *   geometry-only PUT therefore keeps working on templates without art and refuses on
 *   templates with it, which is the honest answer: the request would destroy something
 *   the caller cannot see. `null` on every slot is how the studio clears art, and it
 *   satisfies `ownsArt` exactly as a URL does.
 * - `setsArtField` — a payload that names any of the four fields is the studio's own,
 *   so D6 applies to it: writing art onto a published row is 409
 *   `template_is_published`, and duplicating is the way round.
 */
export async function PUT(request: Request, ctx: RouteContext) {
  try {
    await assertAdminPermission(request, 'votes:manage');
    const { templateId } = await ctx.params;
    // Same gate the publish route has: PostgREST answers 22P02 for `.eq('id', …)`
    // on a non-UUID, which this route used to surface as a 500 instead of the
    // sibling 400 `template_id_invalid`. Before the body is parsed, for the same
    // reason the item PATCH puts its gate there.
    const templateUuid = uuidOr(templateId);
    if (!templateUuid) {
      return errorResponse('templateId must be the UUID of a contest template.', 400, 'template_id_invalid');
    }
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);

    const validated = validateSlots((body as any)?.slots);
    if (!validated.ok) return errorResponse(validated.error, 400, validated.code);
    const { slots } = validated;

    const supabase = createAdminClient();
    const { data: template, error: fetchError } = await supabase
      .from('contest_templates')
      .select('id, status')
      .eq('id', templateUuid)
      .maybeSingle();

    if (fetchError) {
      console.error('[admin/voting/contest-templates/slots PUT]', fetchError.message);
      return errorResponse('Failed to load template', 500);
    }
    if (!template) return errorResponse('Template not found', 404);

    const hasContestantSlotInPayload = slots.some((s) => s.slotType === 'contestant');
    if ((template as any).status === 'active' && !hasContestantSlotInPayload) {
      return errorResponse(
        "Cannot replace slots: template is active and the new slot list has no 'contestant' slot. Archive the template first if you need to remove it.",
        400,
      );
    }

    // Read what is stored *before* clearing it — the drop guard has nothing to
    // compare against otherwise, and the comparison is the whole point of the check.
    const { data: storedRows, error: storedError } = await supabase
      .from('template_slots')
      .select('id, slot_name, image_url')
      .eq('template_id', templateUuid);
    if (storedError) {
      console.error('[admin/voting/contest-templates/slots PUT] stored art:', storedError.message);
      return errorResponse('Failed to load stored slots', 500);
    }
    const storedArt = (storedRows ?? []).filter(
      (r: any) => typeof r.image_url === 'string' && r.image_url.trim() !== '',
    );
    const ownsArt = slots.length > 0 && slots.every((s) => s.artColumns.image_url !== undefined);
    const setsArtField = slots.some((s) => Object.keys(s.artColumns).length > 0);

    if (setsArtField && !isEditableStatus((template as any).status)) {
      return errorResponse(
        `A ${String((template as any).status)} template's slots are the ones past renders were produced from, so ` +
          'their art, anchor and bleed settings are read-only. Duplicate the template to edit: the copy comes back as ' +
          'a new draft with the same slots and their art.',
        409,
        'template_is_published',
      );
    }

    if (storedArt.length > 0 && !ownsArt) {
      const atRisk = storedArt
        .map((r: any) => `${r.slot_name ?? 'a slot'} → ${r.image_url}`)
        .join('; ');
      return errorResponse(
        `This replace would delete slot art the new list does not place: ${atRisk}. Slot rows are rewritten, not ` +
          'merged, so a slot that says nothing about its image loses it. Send each stored URL back on the slot that ' +
          'keeps it, or send imageUrl: null on every slot to remove the art on purpose.',
        400,
        'slot_art_would_be_dropped',
      );
    }

    const { error: deleteError } = await supabase.from('template_slots').delete().eq('template_id', templateUuid);
    if (deleteError) {
      console.error('[admin/voting/contest-templates/slots PUT] clear:', deleteError.message);
      return errorResponse('Failed to clear existing slots', 500);
    }

    if (slots.length === 0) {
      return successResponse({ success: true, slots: [] });
    }

    // Same rows the module has always produced; `toSlotRows` takes the template id so
    // the draft preview (Task 11) can ask for the identical shape with `null` instead.
    const rows = toSlotRows(slots, templateUuid);

    const { data: inserted, error: insertError } = await supabase.from('template_slots').insert(rows).select('*');
    if (insertError) {
      console.error('[admin/voting/contest-templates/slots PUT] insert:', insertError.message);
      return errorResponse('Failed to insert slots', 500);
    }

    return successResponse({ success: true, slots: (inserted ?? []).map(mapSlotRow) });
  } catch (error) {
    return handleApiError(error, 'Failed to replace template slots');
  }
}
