// @vitest-environment node
/**
 * The text-layer canvas, asserted without a DOM.
 *
 * The same constraint that puts `editor.test.ts` in Node (`vitest.config.ts` defaults to
 * jsdom, and jsdom cannot start a worker on this repo's Node) is why every behaviour the
 * overlay editor promises is a function call here rather than a pointer event: the
 * component in `OverlayLayer.tsx` converts events into actions and draws
 * `reduceOverlayEditor` output, so it holds no logic to be wrong about.
 *
 * Overlays have *their own* reducer, not extra cases in `reduceEditor`. A slot is moved and
 * resized; an overlay is moved and typed, and its box is derived from `font_size`, so resize
 * handles would either fake a size or fight it. Two small states over one canvas beats one
 * state with a discriminated union threaded through every action B1 already gated.
 */
import { describe, expect, it } from 'vitest';
import {
  commitOverlayEditor,
  initialOverlayEditor,
  mergeOverlayCanvas,
  overlayEmBox,
  overlayPaintOrder,
  reduceOverlayEditor,
} from '@/lib/template-layout/overlay-editor';
import type { EditorOverlay } from '@/lib/template-layout/overlay-editor';
import { overlaysJsonForPreview } from '@/services/contestTemplatesService';
import type { TemplateTextOverlayInput } from '@/services/contestTemplatesService';
import { OVERLAY_LIMITS } from '@/lib/template-layout/vendor/overlay-core';

const canvas = { width: 1080, height: 1350 };

/**
 * `x`/`y` are the DDL's meaning, which is SVG's: `y` is the **baseline**, not the top of a
 * box (`imageCompositor.ts` emits `<text x y>` with no `dominant-baseline`). The fixture
 * therefore reads as "48 px tall, sitting on y = 200", i.e. its em box spans 152-200.
 */
function overlay(over: Partial<EditorOverlay> = {}): EditorOverlay {
  return {
    _key: 'a', id: '11111111-1111-4111-8111-111111111111',
    label: 'Title', fieldType: 'contest_title', content: 'Big Brother',
    x: 100, y: 200, fontSize: 48, fontWeight: 'bold', color: '#ffffff', zIndex: 10,
    locked: false,
    ...over,
  };
}

const start = () => initialOverlayEditor([
  overlay(),
  overlay({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', label: 'Name', x: 300, y: 900, zIndex: 20 }),
], canvas);

/** Select then act, because every geometry and field gesture obeys the selection. */
const grab = (state: ReturnType<typeof start>, ...keys: string[]) =>
  keys.reduce((s, key) => reduceOverlayEditor(s, { type: 'select', key, additive: s.selection.length > 0 }), state);

describe('initialOverlayEditor', () => {
  it('starts with nothing selected, nothing on the stack and no refusal', () => {
    const s = start();
    expect(s.overlays.map((o) => o._key)).toEqual(['a', 'b']);
    expect([s.selection, s.past, s.future, s.refusal, s.revision]).toEqual([[], [], [], null, 0]);
    expect(s.canvas).toEqual(canvas);
  });

  it('keeps the stored order, which is the order the writer replaces rows in', () => {
    const s = initialOverlayEditor([overlay({ _key: 'z', zIndex: 1 }), overlay({ _key: 'y', zIndex: 0 })], canvas);
    expect(s.overlays.map((o) => o._key)).toEqual(['z', 'y']);
  });
});

describe('selection', () => {
  it('replaces the set, and unions when additive', () => {
    expect(reduceOverlayEditor(start(), { type: 'select', key: 'b' }).selection).toEqual(['b']);
    const two = reduceOverlayEditor(
      reduceOverlayEditor(start(), { type: 'select', key: 'a' }),
      { type: 'select', key: 'b', additive: true },
    );
    expect(two.selection).toEqual(['a', 'b']);
  });

  it('toggles a repeat shift-click back out, and clears on the empty background', () => {
    const two = grab(start(), 'a', 'b');
    const dropped = reduceOverlayEditor(two, { type: 'select', key: 'a', additive: true });
    expect(dropped.selection).toEqual(['b']);
    expect(dropped.refusal).toBeNull();   // deselecting is not a refused gesture
    expect(reduceOverlayEditor(two, { type: 'select', key: null }).selection).toEqual([]);
  });

  it('refuses to select a key that is not on the canvas', () => {
    expect(reduceOverlayEditor(start(), { type: 'select', key: 'nope' }).selection).toEqual([]);
  });
});

/**
 * Clamping, and why it is a clamp here but a refusal in `setField`.
 *
 * A pointer cannot be told "no": the canvas edge is the boundary of the artwork, not a
 * mistake the admin made, so the gesture lands as close to where it was dragged as the canvas
 * allows — which is exactly what `clampBox` does for a slot, with the same em box instead of
 * the slot's own rectangle. A typed value is different: an `800` in the size field is a
 * request the writer refuses, so silently rewriting it to 240 would store a number nobody
 * asked for. Hence `clampBox` for `drag`, refusal for `setField`.
 */
describe('drag-move', () => {
  it('moves only the selection, and moves the baseline with it', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: 27, top: -40 } });
    expect([s.overlays[0].x, s.overlays[0].y]).toEqual([127, 160]);
    expect([s.overlays[1].x, s.overlays[1].y]).toEqual([300, 900]);
  });

  it('moves the whole selection together', () => {
    const s = reduceOverlayEditor(grab(start(), 'a', 'b'), { type: 'drag', delta: { left: 10, top: 10 } });
    expect(s.overlays.map((o) => [o.x, o.y])).toEqual([[110, 210], [310, 910]]);
  });

  it('does nothing, and reports nothing, without a selection', () => {
    const s = start();
    expect(reduceOverlayEditor(s, { type: 'drag', delta: { left: 50, top: 50 } })).toBe(s);
  });

  /** The em box, not the baseline, is what stays inside: the descender is allowed to hang. */
  it('clamps the right edge to one em short of the canvas', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: 5000, top: 0 } });
    expect(s.overlays[0].x).toBe(canvas.width - 48);
    expect(s.overlays[0].y).toBe(200);
  });

  it('clamps the bottom so the baseline lands on the canvas floor', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: 0, top: 5000 } });
    expect(s.overlays[0].y).toBe(canvas.height);
  });

  /**
   * The top edge is where `y` meaning "baseline" becomes visible: a caption pushed above the
   * canvas stops at y = font-size, not y = 0, because at y = 0 the glyphs are entirely clipped
   * (the DDL's `DEFAULT 0` is a legal row that draws nothing, which is the bug this editor
   * exists to make impossible to leave).
   */
  it('clamps the top to one em below the edge', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: -5000, top: -5000 } });
    expect([s.overlays[0].x, s.overlays[0].y]).toEqual([0, 48]);
  });

  /** The same never-shrink rule `clampBox` documents for an oversized slot. */
  it('keeps the size of a caption bigger than the canvas and lands it at the top', () => {
    const big = initialOverlayEditor([overlay({ fontSize: 1500 })], canvas);
    const s = reduceOverlayEditor(grab(big, 'a'), { type: 'drag', delta: { left: 4000, top: 4000 } });
    expect([s.overlays[0].x, s.overlays[0].y]).toEqual([0, 1500]);
    expect(s.overlays[0].fontSize).toBe(1500);
  });

  it('refuses a locked overlay, changes nothing, and appends no history', () => {
    const base = initialOverlayEditor([overlay({ locked: true })], canvas);
    const refused = reduceOverlayEditor(grab(base, 'a'), { type: 'drag', delta: { left: 30, top: 30 } });
    expect([refused.overlays[0].x, refused.overlays[0].y]).toEqual([100, 200]);
    expect(refused.refusal).toEqual({ key: 'a', reason: 'a published template is read-only until a new version is drafted' });
    expect(refused.past).toEqual([]);
    expect(reduceOverlayEditor(refused, { type: 'undo' })).toBe(refused);
  });
});

/**
 * The rectangle the guide is drawn from, exported because the canvas must draw the same box
 * the reducer clamps against. `OverlayLayer.tsx` is a listener with no logic of its own (the
 * rule B1 set for `SlotCanvas`), so `y - fontSize` cannot live in its style attribute: a guide
 * computed there and a clamp computed here are two answers to "where does this caption end",
 * which is the disagreement this whole arc exists to kill.
 */
describe('overlayEmBox', () => {
  it('spans one em above the baseline and one em of advance', () => {
    expect(overlayEmBox(overlay())).toEqual({ left: 100, top: 152, width: 48, height: 48 });
  });

  it('is the box the bottom clamp stops, so the guide touching the floor is the baseline touching it', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: 0, top: 5000 } });
    const box = overlayEmBox(s.overlays[0]);
    expect(box.top + box.height).toBe(canvas.height);
    expect(s.overlays[0].y).toBe(canvas.height);
  });
});

/**
 * The painter's view of the same rows. `imageCompositor.ts:528` sorts a *copy* by `z_index`
 * ascending before it builds the text layer, and the copy is the part that matters here: the
 * canvas renders on every pointer sample, so an in-place sort would reorder `state.overlays` —
 * an array some `past` entry still points at — and quietly rewrite undo history.
 */
describe('overlayPaintOrder', () => {
  it('sorts ascending, whatever order the rows arrived in', () => {
    const rows = [overlay({ _key: 'mid', zIndex: 5 }), overlay({ _key: 'back', zIndex: -3 }), overlay({ _key: 'front', zIndex: 9 })];
    expect(overlayPaintOrder(rows).map((o) => o._key)).toEqual(['back', 'mid', 'front']);
  });

  it('keeps a z tie in the order the server returned it', () => {
    const rows = [overlay({ _key: 'first', zIndex: 7 }), overlay({ _key: 'second', zIndex: 7 })];
    expect(overlayPaintOrder(rows).map((o) => o._key)).toEqual(['first', 'second']);
  });

  it('leaves the caller array alone, because the rows double as undo history', () => {
    const rows = [overlay({ _key: 'front', zIndex: 9 }), overlay({ _key: 'back', zIndex: 1 })];
    const before = rows.map((o) => o._key);
    overlayPaintOrder(rows);
    expect(rows.map((o) => o._key)).toEqual(before);
  });
});

describe('setField', () => {
  const set = (field: 'label' | 'fieldType' | 'content' | 'fontSize' | 'fontWeight' | 'color' | 'zIndex', value: string | number) =>
    reduceOverlayEditor(grab(start(), 'a'), { type: 'setField', key: 'a', field, value });

  it('writes one field on the named row and leaves its sibling alone', () => {
    const s = set('content', 'Live Finale');
    expect(s.overlays[0].content).toBe('Live Finale');
    expect(s.overlays[1].content).toBe('Big Brother');
    expect(s.revision).toBe(1);
    expect(s.past).toHaveLength(1);
  });

  it('accepts an empty content, because that is the column default and means "draw nothing"', () => {
    expect(set('content', '').overlays[0].content).toBe('');
    expect(set('content', '').refusal).toBeNull();
  });

  /** The server stores `color.toLowerCase()`; normalising here is what keeps an unchanged row unchanged. */
  it('lower-cases a colour the way the writer stores it', () => {
    const s = set('color', '#FF00AA');
    expect(s.overlays[0].color).toBe('#ff00aa');
    expect(s.refusal).toBeNull();
  });

  /**
   * The guard Task 12's colour input needs, living here so it is testable without a DOM and
   * shared by every caller. The shape is the vendored `HEX_COLOR`, the same expression the
   * validator refuses with `overlay_color_invalid` and the compositor substitutes for.
   */
  it.each(['#f00', 'red', '#gggggg', '#ffffff00', ''])('refuses %j instead of storing a fill the renderer cannot trust', (color) => {
    const s = set('color', color);
    expect(s.overlays[0].color).toBe('#ffffff');
    expect(s.refusal?.reason).toContain('#rrggbb');
    expect(s.past).toEqual([]);
  });

  it('refuses a blank label, because an unnamed row is a row the list cannot name', () => {
    const s = set('label', '   ');
    expect(s.overlays[0].label).toBe('Title');
    expect(s.refusal?.reason).toContain('name');
    expect(s.past).toEqual([]);
  });

  it('refuses content past the editorial cap rather than truncating what was typed', () => {
    const s = set('content', 'x'.repeat(OVERLAY_LIMITS.contentMaxChars + 1));
    expect(s.overlays[0].content).toBe('Big Brother');
    expect(s.refusal?.reason).toContain(String(OVERLAY_LIMITS.contentMaxChars));
  });

  it.each([7, 241])('refuses a size of %j, naming the range the writer enforces', (fontSize) => {
    const s = set('fontSize', fontSize);
    expect(s.overlays[0].fontSize).toBe(48);
    expect(s.refusal?.reason).toContain(`${OVERLAY_LIMITS.fontSizeMin}`);
    expect(s.refusal?.reason).toContain(`${OVERLAY_LIMITS.fontSizeMax}`);
    expect(s.past).toEqual([]);
  });

  it('accepts either end of the size range', () => {
    expect(set('fontSize', OVERLAY_LIMITS.fontSizeMin).overlays[0].fontSize).toBe(8);
    expect(set('fontSize', OVERLAY_LIMITS.fontSizeMax).overlays[0].fontSize).toBe(240);
  });

  it('refuses a layer order outside the range, and a value that is not a number at all', () => {
    const far = set('zIndex', OVERLAY_LIMITS.zIndexMax + 1);
    expect(far.overlays[0].zIndex).toBe(10);
    expect(far.refusal?.reason).toContain(String(OVERLAY_LIMITS.zIndexMax));
    const nan = set('fontSize', Number.NaN);
    expect(nan.overlays[0].fontSize).toBe(48);
    expect(nan.refusal?.reason).toContain('number');
  });

  it('refuses a field type or a weight outside the values the renderer knows', () => {
    expect(set('fieldType', 'contest_subtitle').refusal?.key).toBe('a');
    expect(set('fieldType', 'vote_count').overlays[0].fieldType).toBe('vote_count');
    expect(set('fontWeight', 700).refusal?.reason).toContain('normal');
    expect(set('fontWeight', 'normal').overlays[0].fontWeight).toBe('normal');
  });

  it('refuses a typed change on a published row before it validates the value', () => {
    const base = initialOverlayEditor([overlay({ locked: true })], canvas);
    const s = reduceOverlayEditor(grab(base, 'a'), { type: 'setField', key: 'a', field: 'content', value: 'Rewritten' });
    expect(s.overlays[0].content).toBe('Big Brother');
    expect(s.refusal?.reason).toContain('read-only');
    expect(s.past).toEqual([]);
  });

  it('ignores a key that is not on the canvas, rather than inventing a refusal for it', () => {
    const s = start();
    expect(reduceOverlayEditor(s, { type: 'setField', key: 'nope', field: 'content', value: 'x' })).toBe(s);
  });
});

describe('add', () => {
  /**
   * Defaults are the DDL's own (`20260405700000_contest_image_templates.sql:138-146`) for
   * every column the admin has not decided yet, and the canvas's own for the two numbers the
   * DDL cannot know: a row at x = 0, y = 0 is storable and invisible, so a new layer is placed
   * where its baseline is on the canvas.
   */
  it('appends a custom row with the column defaults, on the canvas and selected', () => {
    const s = reduceOverlayEditor(start(), { type: 'add' });
    expect(s.overlays).toHaveLength(3);
    expect(s.selection).toEqual([s.overlays[2]._key]);
    const added = s.overlays[2];
    expect(added.label).toBe('Text 3');
    expect(added.fieldType).toBe('custom');
    expect(added.content).toBe('');
    expect(added.fontSize).toBe(24);
    expect(added.fontWeight).toBe('bold');
    expect(added.color).toBe('#ffffff');
    expect(added.id).toBeUndefined();
    expect(added.locked).toBe(false);
    expect(added.zIndex).toBeGreaterThan(20);
    expect(added.x).toBe(65);
    expect(added.y).toBe(1215);
    expect(added.y - added.fontSize).toBeGreaterThan(0);
    expect(added.x + added.fontSize).toBeLessThan(canvas.width);
    expect(s.past).toHaveLength(1);
  });

  it('numbers the label after the rows that exist, not after the selection', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'add' });
    expect(s.overlays[2].label).toBe('Text 3');
  });

  it('refuses the 13th row, because the writer refuses a payload of 13', () => {
    const many = initialOverlayEditor(
      Array.from({ length: OVERLAY_LIMITS.maxRows }, (_, i) => overlay({ _key: `k${i}`, id: undefined, zIndex: i })),
      canvas,
    );
    const s = reduceOverlayEditor(many, { type: 'add' });
    expect(s.overlays).toHaveLength(OVERLAY_LIMITS.maxRows);
    expect(s.refusal?.reason).toContain(String(OVERLAY_LIMITS.maxRows));
    expect(s.past).toEqual([]);
  });
});

describe('deleteSelected', () => {
  it('deletes one row of a multi-selection and leaves the rest', () => {
    const s = reduceOverlayEditor(grab(start(), 'a'), { type: 'deleteSelected' });
    expect(s.overlays.map((o) => o._key)).toEqual(['b']);
    expect(s.selection).toEqual([]);
    expect(s.past).toHaveLength(1);
  });

  it('refuses to delete a published row', () => {
    const base = initialOverlayEditor([overlay({ locked: true })], canvas);
    const refused = reduceOverlayEditor(grab(base, 'a'), { type: 'deleteSelected' });
    expect(refused.overlays).toHaveLength(1);
    expect(refused.refusal?.reason).toContain('read-only');
    expect(refused.past).toEqual([]);
  });

  it('is a no-op when nothing is selected', () => {
    const s = start();
    expect(reduceOverlayEditor(s, { type: 'deleteSelected' })).toBe(s);
  });
});

describe('undo and redo', () => {
  const moved = () => reduceOverlayEditor(grab(start(), 'a'), { type: 'drag', delta: { left: 40, top: 40 } });

  it('returns the geometry to the previous gesture and reapplies it', () => {
    expect(reduceOverlayEditor(moved(), { type: 'undo' }).overlays[0].x).toBe(100);
    const back = reduceOverlayEditor(moved(), { type: 'undo' });
    expect(reduceOverlayEditor(back, { type: 'redo' }).overlays[0].x).toBe(140);
  });

  it('does nothing at the ends of the stack', () => {
    const s = start();
    expect(reduceOverlayEditor(s, { type: 'undo' })).toBe(s);
    const gesture = moved();
    expect(reduceOverlayEditor(gesture, { type: 'redo' })).toBe(gesture);
  });

  it('bumps the revision so the composite preview refreshes', () => {
    const s = moved();
    const back = reduceOverlayEditor(s, { type: 'undo' });
    expect(back.revision).toBe(s.revision + 1);
    expect(reduceOverlayEditor(back, { type: 'redo' }).revision).toBe(back.revision + 1);
  });

  /** Undoing a delete brings the row back unselected, exactly as the slot canvas behaves. */
  it('does not chase the selection through a delete and an undo', () => {
    const deleted = reduceOverlayEditor(grab(start(), 'a'), { type: 'deleteSelected' });
    const back = reduceOverlayEditor(deleted, { type: 'undo' });
    expect(back.overlays.map((o) => o._key)).toEqual(['a', 'b']);
    expect(back.selection).toEqual([]);
  });

  it('keeps at most 50 steps so an hour of dragging cannot grow without bound', () => {
    let s = grab(start(), 'a');
    for (let i = 0; i < 60; i++) s = reduceOverlayEditor(s, { type: 'drag', delta: { left: 1, top: 0 } });
    expect(s.past.length).toBe(50);
    expect(s.overlays[0].x).toBe(160);
    for (let i = 0; i < 60; i++) s = reduceOverlayEditor(s, { type: 'undo' });
    expect(s.overlays[0].x).toBe(110);
  });
});

describe('commitOverlayEditor', () => {
  /**
   * The round trip the page performs: canvas state -> drafts -> the preview body and the PUT
   * payload. `_key` stays because the list keys rows by it (as `commitEditor` keeps it for
   * slots) and `locked` goes because it is derived from the template row on every render, so a
   * copy in the drafts could outlive the state it came from.
   */
  it('strips the canvas-only field and keeps the ones the page renders by', () => {
    const s = reduceOverlayEditor(start(), { type: 'add' });
    const out = commitOverlayEditor(s);
    expect(out).toHaveLength(3);
    expect(out[0]).not.toHaveProperty('locked');
    expect(out[0]._key).toBe('a');
    expect(out[0].id).toBe('11111111-1111-4111-8111-111111111111');
    expect(out[2].id).toBeUndefined();
  });

  /**
   * The cross-task pin. `toWireOverlay` (Task 9) lists the nine columns literally, so a canvas
   * field cannot ride into a replace-all body; this asserts that from the other side, with the
   * committed rows rather than a hand-built array. Typed as `TemplateTextOverlayInput[]` first
   * so the assignment itself is part of the check.
   */
  it('produces rows the preview transport takes as-is, and encodes only the nine columns', () => {
    const wire: TemplateTextOverlayInput[] = commitOverlayEditor(start());
    const body = JSON.parse(overlaysJsonForPreview(wire) ?? '[]');
    expect(body).toHaveLength(2);
    expect(Object.keys(body[0]).sort()).toEqual([
      'color', 'content', 'fieldType', 'fontSize', 'fontWeight', 'label', 'x', 'y', 'zIndex',
    ]);
    expect(body[0]).not.toHaveProperty('_key');
    expect(body[0]).not.toHaveProperty('locked');
  });
});

describe('mergeOverlayCanvas', () => {
  /**
   * The canvas and the panel (Task 12) are two surfaces over one list, and the page keeps the
   * rows outside the reducer so a save can read them without a view. `mergeCanvas` does this job
   * for slots; the rule it states — **rows are data, the rest is view** — is the reason a
   * re-read from the server cannot wipe a selection the admin is mid-gesture on.
   */
  it('takes its rows from the argument and keeps the selection, refusal, stack and history it had', () => {
    const viewed = reduceOverlayEditor(grab(start(), 'a'), { type: 'setField', key: 'a', field: 'color', value: '#ff' });
    expect(viewed.refusal?.key).toBe('a');
    const fresh = start().overlays.map((o) => ({ ...o, content: 'Reloaded' }));
    const merged = mergeOverlayCanvas(viewed, fresh, canvas);
    expect(merged.overlays.map((o) => o.content)).toEqual(['Reloaded', 'Reloaded']);
    expect(merged.selection).toEqual(['a']);
    expect(merged.refusal).toEqual(viewed.refusal);
    expect(merged.revision).toBe(viewed.revision);
    // The same arrays, not copies: a merge happens on every render, and rebuilding the undo
    // stack there would make HISTORY_LIMIT meaningless.
    expect(merged.past).toBe(viewed.past);
    expect(merged.future).toBe(viewed.future);
  });

  /**
   * `null` is the state before a template is opened and after it is closed, and a thinner body
   * than `mergeCanvas` is deliberate: a caption has no aspect lock to carry across, because its
   * box comes from `font_size` and is never resized.
   */
  it('builds a fresh view when there is none, and follows the canvas it is given', () => {
    const wide = { width: 1200, height: 675 };
    expect(mergeOverlayCanvas(null, [overlay()], wide)).toEqual(initialOverlayEditor([overlay()], wide));
    // The clamp and the em-box guide are both stated against this size, so a 16:9 template must
    // not have its captions clamped to the shape of the square one edited before it.
    expect(mergeOverlayCanvas(start(), [], wide).canvas).toEqual(wide);
  });
});
