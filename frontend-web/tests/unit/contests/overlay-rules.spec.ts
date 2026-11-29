// @vitest-environment node
/**
 * What a stored overlay is allowed to say.
 *
 * The rules live here rather than in the route so the studio's preview can apply the same
 * ones to an unsaved draft: a preview that accepts a colour the writer would refuse shows
 * the operator pixels they cannot publish. Same argument B1 made for `slots.ts`, and the
 * module is its sibling.
 *
 * The colour and content cases are the security ones. `buildTextOverlaySVG` interpolates
 * `color` into `fill="…"` — an attribute, not text — so a value carrying a quote is markup
 * injection rather than a colour, and this validator is the layer that keeps it out of the
 * table. The render-time refusal (Task 5) is the second layer.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_OVERLAY_ROWS,
  draftOverlayRows,
  toOverlayRow,
  toOverlayRows,
  validateOverlays,
} from '@/src/server/template-studio/overlays';

/** The shape the console sends: camelCase, every column stated. */
const camel = (over: Record<string, unknown> = {}) => ({
  label: 'Vote count', fieldType: 'vote_count', content: 'VOTE NOW',
  x: 540, y: 1180, fontSize: 72, fontWeight: 'bold', color: '#FFD166', zIndex: 10, ...over,
});

const codes = (raw: unknown) => {
  const out = validateOverlays(raw);
  if (out.ok) throw new Error('expected a refusal');
  return out.code;
};

describe('validateOverlays', () => {
  it('accepts a well-formed list and normalises it', () => {
    const out = validateOverlays([camel(), camel({ label: 'Title', fieldType: 'contest_title' })]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.overlays).toHaveLength(2);
    expect(out.overlays[0]).toEqual({
      label: 'Vote count', fieldType: 'vote_count', content: 'VOTE NOW',
      x: 540, y: 1180, fontSize: 72, fontWeight: 'bold', color: '#ffd166', zIndex: 10,
    });
  });

  it('accepts an empty list — a template with no text is a normal state', () => {
    expect(validateOverlays([])).toEqual({ ok: true, overlays: [] });
  });

  it('refuses a payload that is not an array', () => {
    expect(codes({ overlays: [] })).toBe('overlays_not_an_array');
    expect(codes(undefined)).toBe('overlays_not_an_array');
  });

  it('names the row that is not an object', () => {
    const out = validateOverlays([camel(), 'nope']);
    expect(!out.ok && out.code).toBe('overlay_row_invalid');
    if (out.ok) return;
    expect(out.error).toContain('overlays[1]');
  });

  it('requires every column, because there is no merge to fall back on', () => {
    for (const field of ['label', 'fieldType', 'content', 'x', 'y', 'fontSize', 'fontWeight', 'color', 'zIndex']) {
      const row = camel();
      delete (row as Record<string, unknown>)[field];
      expect(codes([row])).toBe('overlay_field_missing');
    }
  });

  it('refuses a blank or over-long label', () => {
    expect(codes([camel({ label: '   ' })])).toBe('overlay_label_blank');
    expect(codes([camel({ label: 'x'.repeat(61) })])).toBe('overlay_label_too_long');
  });

  it('keeps field_type inside the four the DDL documents', () => {
    for (const good of ['contest_title', 'contestant_name', 'vote_count', 'custom']) {
      expect(validateOverlays([camel({ fieldType: good })]).ok).toBe(true);
    }
    const out = validateOverlays([camel({ fieldType: 'sponsor_logo' })]);
    expect(!out.ok && out.code).toBe('overlay_field_type_invalid');
    if (out.ok) return;
    expect(out.error).toContain('contest_title, contestant_name, vote_count, custom');
  });

  it('keeps font_weight two-valued, because the renderer maps it onto an axis', () => {
    expect(codes([camel({ fontWeight: '700' })])).toBe('overlay_font_weight_invalid');
    expect(validateOverlays([camel({ fontWeight: 'normal' })]).ok).toBe(true);
  });

  it('refuses any colour that is not #rrggbb, and says why in the sentence', () => {
    for (const bad of ['white', '#FFF', '#GGGGGG', 'rgb(1,2,3)', '']) {
      expect(codes([camel({ color: bad })])).toBe('overlay_color_invalid');
    }
  });

  it('refuses the injection shape, not just a malformed colour', () => {
    const out = validateOverlays([camel({ color: '#000" onload="alert(1)' })]);
    expect(!out.ok && out.code).toBe('overlay_color_invalid');
    if (out.ok) return;
    expect(out.error).toMatch(/written into an SVG attribute/);
  });

  it('requires finite numbers on the geometry', () => {
    expect(codes([camel({ x: 'wide' })])).toBe('overlay_not_a_number');
    expect(codes([camel({ y: Number.NaN })])).toBe('overlay_not_a_number');
    expect(codes([camel({ zIndex: Number.POSITIVE_INFINITY })])).toBe('overlay_not_a_number');
  });

  it('clamps nothing and refuses out-of-range sizes instead', () => {
    expect(codes([camel({ fontSize: 7 })])).toBe('overlay_font_size_out_of_range');
    expect(codes([camel({ fontSize: 241 })])).toBe('overlay_font_size_out_of_range');
    const out = validateOverlays([camel({ fontSize: 300 })]);
    expect(!out.ok && out.error).toContain('300');
    expect(codes([camel({ zIndex: 1001 })])).toBe('overlay_z_index_out_of_range');
  });

  it('caps content, quoting both the length seen and the cap', () => {
    const long = 'A'.repeat(121);
    const out = validateOverlays([camel({ content: long })]);
    expect(!out.ok && out.code).toBe('overlay_content_too_long');
    if (out.ok) return;
    expect(out.error).toContain('121 characters');
    expect(out.error).toContain('cap is 120');
    expect(validateOverlays([camel({ content: 'A'.repeat(120) })]).ok).toBe(true);
  });

  it('caps the list, and the cap is the one overlay-core states', () => {
    const many = Array.from({ length: MAX_OVERLAY_ROWS + 1 }, () => camel());
    const out = validateOverlays(many);
    expect(!out.ok && out.code).toBe('overlay_rows_too_many');
    if (out.ok) return;
    expect(out.error).toContain(`${MAX_OVERLAY_ROWS + 1} rows`);
    expect(out.error).toContain('caps at 12');
  });

  it('accepts an empty content on a field that will be filled at render time', () => {
    // `contest_title` with no placeholder is legal: the DDL defaults content to '', and a
    // render with a title substitutes it. Only the compositor skips a blank string.
    expect(validateOverlays([camel({ fieldType: 'contest_title', content: '' })]).ok).toBe(true);
  });
});

describe('toOverlayRow', () => {
  const [first] = (() => {
    const out = validateOverlays([camel()]);
    if (!out.ok) throw new Error(out.error);
    return out.overlays;
  })();

  it('writes snake_case with the template id, because that is what the reader selects', () => {
    expect(toOverlayRow(first, 'tpl-1', 1)).toEqual({
      template_id: 'tpl-1', label: 'Vote count', field_type: 'vote_count', content: 'VOTE NOW',
      x: 540, y: 1180, font_size: 72, font_weight: 'bold', color: '#ffd166', z_index: 10,
    });
  });

  it('mints a synthetic id and omits template_id for a draft row, so an insert cannot be accidental', () => {
    const row = toOverlayRow(first, null, 3);
    expect(row.id).toBe('draft-overlay-3');
    expect(row).not.toHaveProperty('template_id');
  });

  it('maps a whole list in order', () => {
    const out = validateOverlays([camel({ label: 'A' }), camel({ label: 'B' })]);
    if (!out.ok) throw new Error(out.error);
    const rows = toOverlayRows(out.overlays, 'tpl-1');
    expect(rows.map((r) => r.label)).toEqual(['A', 'B']);
    expect(rows.every((r) => r.template_id === 'tpl-1')).toBe(true);
  });
});

describe('draftOverlayRows', () => {
  it('accepts an empty array, unlike the slots draft', () => {
    expect(draftOverlayRows([])).toEqual({ ok: true, rows: [] });
  });

  it('keeps the writer\'s sentence and prefixes where it came from', () => {
    const out = draftOverlayRows([camel({ color: 'cyan' })]);
    expect(!out.ok && out.code).toBe('overlay_color_invalid');
    if (out.ok) return;
    expect(out.error.startsWith('overlaysJson: ')).toBe(true);
    expect(out.error).toContain('6-digit hex');
  });

  it('produces storage-shaped rows the preview reader can map', () => {
    const out = draftOverlayRows([camel(), camel({ label: 'B', zIndex: 11 })]);
    if (!out.ok) throw new Error(out.error);
    expect(out.rows[0]).toMatchObject({ id: 'draft-overlay-1', field_type: 'vote_count', z_index: 10 });
    expect(out.rows[1]).toMatchObject({ id: 'draft-overlay-2', z_index: 11 });
  });
});
