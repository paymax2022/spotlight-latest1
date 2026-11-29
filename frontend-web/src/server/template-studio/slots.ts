/**
 * `template_slots` rules: what a slot row must contain, and how a validated slot
 * becomes a storage row.
 *
 * These rules lived inside the PUT route (its lines 58-121 before 6f231cf80), which was
 * fine while saving was the only thing that needed them. The studio's preview now answers
 * questions about **unsaved** geometry, and it must apply the same rules: a preview
 * that accepts a shape the writer would refuse shows the operator a composite they
 * cannot create. So the validator moved here rather than being copied, and the PUT
 * route imports it. Nothing below changes a sentence, a status, or a row.
 *
 * `authoring.ts` is not a substitute and is not the owner: `parseStudioSlotFields`
 * validates the four art columns and nothing else, because the art URL has to pass
 * the same host-trust test the compositing reader applies. Geometry is this file's.
 */
import { parseStudioSlotFields } from './authoring';

// ---- moved verbatim from app/api/admin/voting/contest-templates/[templateId]/slots/route.ts
// ---- (lines 13-121 at 6f231cf80^); the route now imports this module
const VALID_SLOT_TYPES = new Set(['contestant', 'runner_up', 'badge', 'logo', 'custom']);
const VALID_CROP_MODES = new Set(['cover', 'contain', 'fill', 'none']);

/**
 * The stored defaults for the four P2 art columns (`20272200000000_contest_photo_blend.sql`),
 * written here rather than left to the DDL because the slot route *replaces* rows: a
 * payload that omits `anchor` has to produce the same row as one that sends
 * `'auto'`, and the response the admin reads back has to describe the row that
 * actually exists.
 */
const SLOT_ART_DEFAULTS = {
  image_url: null,
  anchor: 'auto',
  bleed: false,
  face_protect: true,
} as const;

export interface SlotInput {
  slotName: string;
  slotType: string;
  slotOrder: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  scale: number;
  cropMode: string;
  borderRadius: number;
  opacity: number;
  snapToGrid?: boolean;
  gridSize?: number;
  /**
   * The slot's own art (spec §4): an overlay cut-out placed in the frame, plus how
   * it is fitted. Validated by `parseStudioSlotFields`, which also applies the same
   * host-trust rule the compositing reader enforces — an art URL the renderer will
   * refuse to fetch is a 400 at save time, not a template that silently composites
   * without its art.
   */
  artColumns: Record<string, unknown>;
}

export type SlotsVerdict = { ok: true; slots: SlotInput[] } | { ok: false; error: string; code?: string };

export function validateSlots(raw: unknown): SlotsVerdict {
  if (!Array.isArray(raw)) return { ok: false, error: 'slots must be an array' };

  const slots: SlotInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!s || typeof s !== 'object') return { ok: false, error: `slots[${i}] must be an object` };

    const required: (keyof SlotInput)[] = [
      'slotName', 'slotType', 'slotOrder', 'x', 'y', 'width', 'height',
      'rotation', 'zIndex', 'scale', 'cropMode', 'borderRadius', 'opacity',
    ];
    for (const field of required) {
      if (s[field] === undefined) return { ok: false, error: `slots[${i}].${field} is required` };
    }
    if (typeof s.slotName !== 'string' || !s.slotName.trim()) {
      return { ok: false, error: `slots[${i}].slotName must be a non-empty string` };
    }
    if (!VALID_SLOT_TYPES.has(s.slotType)) {
      return { ok: false, error: `slots[${i}].slotType must be one of ${[...VALID_SLOT_TYPES].join(', ')}` };
    }
    if (!VALID_CROP_MODES.has(s.cropMode)) {
      return { ok: false, error: `slots[${i}].cropMode must be one of ${[...VALID_CROP_MODES].join(', ')}` };
    }
    const numericFields: (keyof SlotInput)[] = [
      'slotOrder', 'x', 'y', 'width', 'height', 'rotation', 'zIndex', 'scale', 'borderRadius', 'opacity',
    ];
    for (const field of numericFields) {
      if (typeof s[field] !== 'number' || !Number.isFinite(s[field] as number)) {
        return { ok: false, error: `slots[${i}].${field} must be a number` };
      }
    }

    // One validator for both request shapes, and the reason lives here rather than
    // in the create route: `imageUrl` has to pass the same trust test the renderer
    // applies, so a client that can PUT a slot can never store art that will not
    // composite.
    const art = parseStudioSlotFields(s);
    if (!art.ok) {
      return { ok: false, code: art.code, error: `slots[${i}]: ${art.error}` };
    }

    slots.push({
      slotName: s.slotName,
      slotType: s.slotType,
      slotOrder: s.slotOrder,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      rotation: s.rotation,
      zIndex: s.zIndex,
      scale: s.scale,
      cropMode: s.cropMode,
      borderRadius: s.borderRadius,
      opacity: s.opacity,
      snapToGrid: typeof s.snapToGrid === 'boolean' ? s.snapToGrid : undefined,
      gridSize: typeof s.gridSize === 'number' ? s.gridSize : undefined,
      artColumns: art.row,
    });
  }

  return { ok: true, slots };
}
// ---- end moved block

/**
 * One validated slot, in the shape `template_slots` stores: snake_case, because that
 * is what `toSlot` in `registration/template-resolver.ts:124` reads, and the preview
 * must hand `selectPreviewSlots` the same field names a real row has.
 *
 * `templateId === null` is the draft case (Task 11): the row gets a synthetic `id`,
 * which `toSlot` needs for its identity, and **no `template_id`**, so a draft row
 * cannot be inserted by accident — the column is `NOT NULL REFERENCES`, so a misuse
 * fails loudly at the database rather than writing a slot onto someone's template.
 */
export function toSlotRow(s: SlotInput, templateId: string | null, ordinal: number): Record<string, unknown> {
  return {
    ...(templateId === null ? { id: `draft-slot-${ordinal}` } : { template_id: templateId }),
    slot_name: s.slotName,
    slot_type: s.slotType,
    slot_order: s.slotOrder,
    x: s.x,
    y: s.y,
    width: s.width,
    height: s.height,
    rotation: s.rotation,
    z_index: s.zIndex,
    scale: s.scale,
    crop_mode: s.cropMode,
    border_radius: s.borderRadius,
    opacity: s.opacity,
    ...(s.snapToGrid !== undefined ? { snap_to_grid: s.snapToGrid } : {}),
    ...(s.gridSize !== undefined ? { grid_size: s.gridSize } : {}),
    // Defaults first, then whatever the payload stated: an omitted field stores the
    // column default, a stated field stores the value the validator accepted.
    ...SLOT_ART_DEFAULTS,
    ...s.artColumns,
  };
}

export function toSlotRows(slots: SlotInput[], templateId: string): Record<string, unknown>[] {
  return slots.map((s, i) => toSlotRow(s, templateId, i + 1));
}

/**
 * An editor's unsaved layout, capped.
 *
 * 24 is the console's own ceiling, not the database's: `template_slots` has no
 * row-count CHECK, and `publish_contest_template` (20272300000000:168-172) only
 * insists on at least one `contestant` slot. The cap exists because each row this
 * function accepts costs a crop in the composite, so an uncapped array is a
 * request-time CPU bill; a caller sending hundreds of rows is a bug or an attempt.
 */
export const MAX_DRAFT_SLOTS = 24;

export type DraftSlotsVerdict =
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; code: string; error: string };

/**
 * Validate an editor's **unsaved** layout into the rows the compositor reads.
 *
 * This is the preview's half of the shared rules: same validator, same refusal
 * sentences, with the position named (`slotsJson: …`) so the operator knows the
 * complaint came from the draft they pasted rather than from the stored template.
 * Two additions the PUT does not need — an empty array is a refusal here (previewing
 * nothing is not a render) and the list is capped (each row is a crop, and this
 * endpoint runs at request time).
 */
export function draftSlotRows(raw: unknown): DraftSlotsVerdict {
  if (Array.isArray(raw) && raw.length === 0) {
    return {
      ok: false,
      code: 'draft_slots_invalid',
      error: 'slotsJson was empty — omit it to preview what is stored, or send the layout you are looking at',
    };
  }
  if (Array.isArray(raw) && raw.length > MAX_DRAFT_SLOTS) {
    return {
      ok: false,
      code: 'draft_slots_invalid',
      error: `slotsJson holds ${raw.length} slots; the editor caps at ${MAX_DRAFT_SLOTS}`,
    };
  }
  const verdict = validateSlots(raw);
  if (!verdict.ok) {
    // Keep the writer's sentence and its code, prefixed with where it came from, so
    // the operator's fix is the same field they would fix before pressing Save.
    return { ok: false, code: verdict.code ?? 'draft_slots_invalid', error: `slotsJson: ${verdict.error}` };
  }
  return { ok: true, rows: verdict.slots.map((s, i) => toSlotRow(s, null, i + 1)) };
}

export { VALID_CROP_MODES, VALID_SLOT_TYPES, SLOT_ART_DEFAULTS };
