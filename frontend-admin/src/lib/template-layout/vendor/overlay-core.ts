/**
 * The rules a text overlay obeys, in one file with no imports.
 *
 * It is split out for the same reason `layout-core.ts` is: the admin console cannot
 * import from `frontend-web`, so it *vendors* this file and a drift test pins the two
 * copies byte-identical. Had these numbers lived in `template-studio/overlays.ts`, the
 * studio's numeric inputs and the server's validator would have been two hand-written
 * lists that disagree the first time somebody widens `font_size`.
 *
 * Nothing here reads a row, a database, or `process`. Field names are the DDL's
 * snake_case (`field_type`), because the rows arrive from Postgres already shaped that
 * way and a mapping layer would hide which column a refusal is about.
 */

/** The four `template_text_overlays.field_type` values the DDL comment documents. */
export const OVERLAY_FIELD_TYPES = ['contest_title', 'contestant_name', 'vote_count', 'custom'] as const;
export type OverlayFieldType = (typeof OVERLAY_FIELD_TYPES)[number];

/** The two `font_weight` values, spelled as the DDL defaults them. */
export const OVERLAY_FONT_WEIGHTS = ['normal', 'bold'] as const;
export type OverlayFontWeight = (typeof OVERLAY_FONT_WEIGHTS)[number];

/**
 * `#rrggbb` and nothing else. This is not cosmetic: `buildTextOverlaySVG` interpolates
 * the colour into `fill="…"`, so a value carrying a quote closes the attribute and adds
 * one. The compositor tests this same expression before it interpolates and draws
 * `#FFFFFF` when a row fails it; the shape rule here is what lets a *stored* row be
 * trusted by every reader, including the studio preview, without each of them re-deciding
 * what a colour is. Escape at render, shape at write — the two are not interchangeable,
 * and the render-time half is why a hand-written row cannot reintroduce the defect.
 */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The family the SVG asks for. `Kumbh Sans` is the face shipped in
 * `public/assets/fonts/` and registered with fontconfig by the runtime image; the two
 * fallbacks are what a container *without* that step actually renders (DejaVu is the
 * fontconfig default), so the string is honest about the degrade rather than naming one
 * family that silently becomes another.
 */
export const OVERLAY_FONT_FAMILY = '"Kumbh Sans", "DejaVu Sans", sans-serif';

/** Editorial limits, enforced by the writer. The database CHECKs are looser on purpose. */
export const OVERLAY_LIMITS = {
  maxRows: 12,
  contentMaxChars: 120,
  fontSizeMin: 8,
  fontSizeMax: 240,
  zIndexMin: -1000,
  zIndexMax: 1000,
} as const;

/** What a field means, in the operator's own language, for the editor's hint line. */
const LABELS: Record<string, string> = {
  contest_title:
    'Uses the contest’s title at render time. The text below is what shows before a contest is attached.',
  contestant_name:
    'Uses the contestant’s stage name, or their real name when there is no stage name.',
  vote_count:
    'Reserved: a published portrait is cached per template version, so a live tally cannot be burned into it. Renders the text below.',
  custom: 'Always renders the text below, exactly as typed.',
};

export function overlayLabelFor(fieldType: string): string {
  return LABELS[fieldType] ?? LABELS.custom;
}

/** The live values a render can substitute for authored text. */
export interface OverlayFieldContext {
  contestTitle?: string | null;
  contestantName?: string | null;
  voteCount?: number | null;
}

/** The minimum `resolveOverlayText` needs to decide a string. */
export interface OverlayTextSource {
  field_type: string;
  content: string;
}

/**
 * Resolve one overlay to the string it draws.
 *
 * Every field falls back to `content`, and never to the empty string: an overlay whose
 * data is missing should show the placeholder the author typed, because that is the shape
 * the template was composed around. An unknown `field_type` is treated as `custom` rather
 * than throwing — `field_type` is a plain TEXT column whose CHECK arrives in this same
 * release, so a row written by hand or by an older build must not fail a paid render.
 */
export function resolveOverlayText(source: OverlayTextSource, ctx: OverlayFieldContext): string {
  const authored = String(source.content ?? '');
  const pick = (value: string | null | undefined): string | null => {
    const trimmed = String(value ?? '').trim();
    return trimmed === '' ? null : trimmed;
  };
  switch (source.field_type) {
    case 'contest_title':
      return pick(ctx.contestTitle) ?? authored;
    case 'contestant_name':
      return pick(ctx.contestantName) ?? authored;
    case 'vote_count':
      return typeof ctx.voteCount === 'number' && Number.isFinite(ctx.voteCount)
        ? String(ctx.voteCount)
        : authored;
    default:
      return authored;
  }
}
