/**
 * `template_text_overlays` rules: what a row must contain, and how a validated overlay
 * becomes a storage row.
 *
 * The sibling of `slots.ts`, and deliberately the same *shape* rather than a shared
 * generic: a slot is a rectangle a photograph is fitted into, an overlay is a string with a
 * font, and the two only look alike until you ask what "valid" means. `image_url`'s
 * host-trust test has no analogue here; `content`'s length cap and `color`'s shape have no
 * analogue there.
 *
 * The numeric and text limits come from `rendering/overlay-core.ts`, the one file both this
 * route and the admin console read, so an input field cannot state a range the writer
 * refuses.
 *
 * ## Why the colour check lives here and not only at the database
 *
 * `buildTextOverlaySVG` writes `fill="${overlay.color}"` into an SVG document that sharp
 * then rasterises. `content` is escaped; the colour is interpolated as an attribute value.
 * A stored colour of `#000" onload="alert(1)` therefore closes the attribute and opens a
 * new one — the only place in this pipeline where operator JSON becomes markup instead of
 * pixels. Three layers close it: this validator refuses the write, Task 7's CHECK constrains
 * the column, and the compositor substitutes `#FFFFFF` for anything that is not `#rrggbb`
 * before it interpolates. Defence in depth, because the row can also arrive from a
 * duplicate of a template authored before the constraint, or from a hand-run SQL seed.
 */
import {
  HEX_COLOR,
  OVERLAY_FIELD_TYPES,
  OVERLAY_FONT_WEIGHTS,
  OVERLAY_LIMITS,
  type OverlayFieldType,
  type OverlayFontWeight,
} from '@/src/lib/rendering/overlay-core';

export const MAX_OVERLAY_ROWS = OVERLAY_LIMITS.maxRows;

/**
 * The label cap, the editor's half of the `label` column. The DDL has no length limit, and
 * the database CHECK (Task 7) allows 120 characters so a hand-authored row still copies;
 * 60 is what the studio's list row can display without truncation.
 */
const LABEL_MAX_CHARS = 60;

/**
 * Column defaults, restated here because the route *replaces* rows: a payload that omits
 * `z_index` has to produce the same row one that sends `10` does, and the values are the
 * DDL's own (`20260405700000_contest_image_templates.sql`, `template_text_overlays`).
 */
export const OVERLAY_DEFAULTS = {
  label: 'Text',
  field_type: 'custom',
  content: '',
  x: 0,
  y: 0,
  font_size: 24,
  font_weight: 'bold',
  color: '#FFFFFF',
  z_index: 10,
} as const;

export interface OverlayInput {
  label: string;
  fieldType: OverlayFieldType;
  content: string;
  x: number;
  y: number;
  fontSize: number;
  fontWeight: OverlayFontWeight;
  /** Normalised to lower-case `#rrggbb` — the only form the renderer may interpolate. */
  color: string;
  zIndex: number;
}

export type OverlaysVerdict =
  | { ok: true; overlays: OverlayInput[] }
  | { ok: false; code: string; error: string };

const fail = (code: string, error: string): OverlaysVerdict => ({ ok: false, code, error });

/**
 * Validate a whole replacement list.
 *
 * Every required column is required *in the payload* rather than defaulted from absent
 * fields, unlike `validateSlots` — the slot route has thirteen years of geometry-only
 * clients to keep working, and this endpoint is new, so an omitted field is a bug in the
 * caller and not a request for a default. That is also what makes the PUT safe to call a
 * replacement: a client cannot accidentally blank a colour by forgetting it.
 */
export function validateOverlays(raw: unknown): OverlaysVerdict {
  if (!Array.isArray(raw)) return fail('overlays_not_an_array', 'overlays must be an array');
  if (raw.length > MAX_OVERLAY_ROWS) {
    return fail(
      'overlay_rows_too_many',
      `overlays holds ${raw.length} rows; a template caps at ${MAX_OVERLAY_ROWS}. Each row is a text layer the compositor ` +
        'rasterises, so the cap is the editor’s, not the database’s.',
    );
  }

  const overlays: OverlayInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i] as Record<string, unknown>;
    if (!o || typeof o !== 'object') return fail('overlay_row_invalid', `overlays[${i}] must be an object`);

    const required = ['label', 'fieldType', 'content', 'x', 'y', 'fontSize', 'fontWeight', 'color', 'zIndex'];
    for (const field of required) {
      if (o[field] === undefined) {
        return fail(
          'overlay_field_missing',
          `overlays[${i}].${field} is required. The list replaces the stored rows, so a field the payload omits is not ` +
            'kept from the row that was there — it is lost.',
        );
      }
    }

    const label = String(o.label);
    if (!label.trim()) return fail('overlay_label_blank', `overlays[${i}].label must be a non-empty string`);
    if (label.trim().length > LABEL_MAX_CHARS) {
      return fail(
        'overlay_label_too_long',
        `overlays[${i}].label is ${label.trim().length} characters; the editor caps at ${LABEL_MAX_CHARS}.`,
      );
    }

    const fieldType = String(o.fieldType);
    if (!(OVERLAY_FIELD_TYPES as readonly string[]).includes(fieldType)) {
      return fail(
        'overlay_field_type_invalid',
        `overlays[${i}].fieldType must be one of ${OVERLAY_FIELD_TYPES.join(', ')}`,
      );
    }

    const content = String(o.content);
    if (content.length > OVERLAY_LIMITS.contentMaxChars) {
      return fail(
        'overlay_content_too_long',
        `overlays[${i}].content is ${content.length} characters; the cap is ${OVERLAY_LIMITS.contentMaxChars}. ` +
          'A line longer than that does not fit the frame it was authored against.',
      );
    }

    const fontWeight = String(o.fontWeight);
    if (!(OVERLAY_FONT_WEIGHTS as readonly string[]).includes(fontWeight)) {
      return fail('overlay_font_weight_invalid', `overlays[${i}].fontWeight must be 'normal' or 'bold'`);
    }

    const color = String(o.color);
    if (!HEX_COLOR.test(color)) {
      return fail(
        'overlay_color_invalid',
        `overlays[${i}].color must be a 6-digit hex colour such as #FFD166 — got "${color}". ` +
          'The value is written into an SVG attribute, so a colour with quotes or markup is refused.',
      );
    }

    for (const field of ['x', 'y', 'fontSize', 'zIndex'] as const) {
      if (typeof o[field] !== 'number' || !Number.isFinite(o[field])) {
        return fail('overlay_not_a_number', `overlays[${i}].${field} must be a finite number`);
      }
    }
    const fontSize = Number(o.fontSize);
    if (fontSize < OVERLAY_LIMITS.fontSizeMin || fontSize > OVERLAY_LIMITS.fontSizeMax) {
      return fail(
        'overlay_font_size_out_of_range',
        `overlays[${i}].fontSize is ${fontSize}; the editor allows ${OVERLAY_LIMITS.fontSizeMin}–${OVERLAY_LIMITS.fontSizeMax}.`,
      );
    }
    const zIndex = Number(o.zIndex);
    if (zIndex < OVERLAY_LIMITS.zIndexMin || zIndex > OVERLAY_LIMITS.zIndexMax) {
      return fail(
        'overlay_z_index_out_of_range',
        `overlays[${i}].zIndex is ${zIndex}; the editor allows ${OVERLAY_LIMITS.zIndexMin}–${OVERLAY_LIMITS.zIndexMax}.`,
      );
    }

    overlays.push({
      label,
      fieldType: fieldType as OverlayFieldType,
      content,
      x: Number(o.x),
      y: Number(o.y),
      fontSize,
      fontWeight: fontWeight as OverlayFontWeight,
      // Lower-cased so the stored row, the response, and the canvas swatch are one string
      // rather than three that compare unequal.
      color: color.toLowerCase(),
      zIndex,
    });
  }
  return { ok: true, overlays };
}

/**
 * One validated overlay, in the shape `template_text_overlays` stores: snake_case, because
 * that is what `_shared.ts`'s `mapOverlayRow` reads back and what the renderer's row
 * mapping (Task 6) expects.
 *
 * `templateId === null` is the draft case, copied from `toSlotRow`: the row gets a synthetic
 * `id` and **no `template_id`**, so if a preview row ever reached an insert, the column's
 * `NOT NULL REFERENCES` fails loudly instead of writing text onto somebody's template.
 */
export function toOverlayRow(o: OverlayInput, templateId: string | null, ordinal: number): Record<string, unknown> {
  return {
    ...(templateId === null ? { id: `draft-overlay-${ordinal}` } : { template_id: templateId }),
    label: o.label,
    field_type: o.fieldType,
    content: o.content,
    x: o.x,
    y: o.y,
    font_size: o.fontSize,
    font_weight: o.fontWeight,
    color: o.color,
    z_index: o.zIndex,
  };
}

export function toOverlayRows(overlays: OverlayInput[], templateId: string): Record<string, unknown>[] {
  return overlays.map((o, i) => toOverlayRow(o, templateId, i + 1));
}

export type DraftOverlaysVerdict =
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; code: string; error: string };

/**
 * Validate an editor's **unsaved** overlay list into the rows the renderer reads.
 *
 * The difference from `draftSlotRows`, stated because it is the one place a preview could
 * silently disagree with a save: an empty slot draft is a refusal (a template with no
 * contestant window cannot render) while an empty overlay draft is a legitimate answer —
 * "preview this frame with no text on it". Both mean the same thing to the writer.
 */
export function draftOverlayRows(raw: unknown): DraftOverlaysVerdict {
  if (Array.isArray(raw) && raw.length === 0) return { ok: true, rows: [] };
  const verdict = validateOverlays(raw);
  if (!verdict.ok) return { ok: false, code: verdict.code, error: `overlaysJson: ${verdict.error}` };
  return { ok: true, rows: verdict.overlays.map((o, i) => toOverlayRow(o, null, i + 1)) };
}
