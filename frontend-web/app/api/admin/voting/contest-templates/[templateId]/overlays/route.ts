import { errorResponse, handleApiError, successResponse } from '@/src/lib/api/responses';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { mapOverlayRow } from '../../_shared';
import { isEditableStatus, uuidOr } from '@/src/server/template-studio/authoring';
import { toOverlayRows, validateOverlays } from '@/src/server/template-studio/overlays';

type RouteContext = { params: Promise<{ templateId: string }> };

/**
 * PUT /api/admin/voting/contest-templates/[templateId]/overlays
 *
 * Replaces the overlay list in one call, the same way the slots route replaces slots.
 * Two calls, no transaction: an insert that fails after the delete is recoverable by
 * PUTting the same body again, which is why every refusal below runs before the delete.
 *
 * The gate order is the slots route's, copied deliberately so one reviewer's questions
 * answer both routes: permission → uuid shape → body → validator → row exists → editable
 * status → clear → insert. `template_is_published` is studio rule D6: a published row's
 * overlays are the ones past composites were drawn from, so duplicating is the way round.
 *
 * The asymmetry with slots, stated because it is a decision: slots refuse an *active*
 * template losing its last contestant slot, because a template with no window cannot
 * render. Overlays may go to zero on an active template — "take the caption off the live
 * template" is a legitimate editorial act, and the GETs already answer `textOverlays: []`
 * as a normal shape. So the publish gate is `overlays.length > 0`, not `length >= 0`.
 */
export async function PUT(request: Request, ctx: RouteContext) {
  try {
    await assertAdminPermission(request, 'votes:manage');
    const { templateId } = await ctx.params;
    const templateUuid = uuidOr(templateId);
    if (!templateUuid) {
      return errorResponse('templateId must be the UUID of a contest template.', 400, 'template_id_invalid');
    }
    const body = await request.json().catch(() => null);
    if (!body) return errorResponse('Invalid JSON body', 400);

    const validated = validateOverlays((body as any)?.overlays);
    if (!validated.ok) return errorResponse(validated.error, 400, validated.code);
    const { overlays } = validated;

    const supabase = createAdminClient();
    const { data: template, error: fetchError } = await supabase
      .from('contest_templates')
      .select('id, status')
      .eq('id', templateUuid)
      .maybeSingle();
    if (fetchError) {
      console.error('[admin/voting/contest-templates/overlays PUT]', fetchError.message);
      return errorResponse('Failed to load template', 500);
    }
    if (!template) return errorResponse('Template not found', 404);

    if (overlays.length > 0 && !isEditableStatus((template as any).status)) {
      return errorResponse(
        `A ${String((template as any).status)} template's overlays are the ones past portraits were drawn with, so they are ` +
          'read-only. Duplicate the template to edit: the copy comes back as a new draft with the same slots and the same text.',
        409,
        'template_is_published',
      );
    }

    const { error: deleteError } = await supabase.from('template_text_overlays').delete().eq('template_id', templateUuid);
    if (deleteError) {
      console.error('[admin/voting/contest-templates/overlays PUT] clear:', deleteError.message);
      return errorResponse('Failed to clear existing overlays', 500);
    }
    if (overlays.length === 0) return successResponse({ success: true, overlays: [] });

    const { data: inserted, error: insertError } = await supabase
      .from('template_text_overlays')
      .insert(toOverlayRows(overlays, templateUuid))
      .select('*');
    if (insertError) {
      console.error('[admin/voting/contest-templates/overlays PUT] insert:', insertError.message);
      return errorResponse('Failed to insert overlays', 500);
    }
    return successResponse({ success: true, overlays: (inserted ?? []).map(mapOverlayRow) });
  } catch (error) {
    return handleApiError(error, 'Failed to replace template overlays');
  }
}
