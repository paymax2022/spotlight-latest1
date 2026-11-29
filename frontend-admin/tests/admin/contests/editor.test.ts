// @vitest-environment node
/**
 * The canvas's interactions, asserted without a DOM.
 *
 * `frontend-admin/vitest.config.ts` defaults to jsdom, and jsdom cannot start a
 * worker on this repo's Node (undici 8.12.3 binds zlib.createZstdDecompress at
 * module load; Node 22.14.0 has no such function) — 10 of 14 files in tests/admin
 * die for that reason. So the interaction logic lives here as a reducer and the
 * component is a listener that calls it. Every behaviour the "full editor"
 * promises is a function call in this file.
 */
import { describe, expect, it } from 'vitest';
import { commitEditor, initialEditor, mergeCanvas, reduceEditor, selectOnGrab, selectedKeys } from '@/lib/template-layout/editor';
import { MIN_SLOT_PX, SCALE_BOUNDS } from '@/lib/template-layout/types';
import type { EditorSlot } from '@/lib/template-layout/types';

const canvas = { width: 1080, height: 1350 };

function slot(over: Partial<EditorSlot> = {}): EditorSlot {
  return {
    _key: 'a', id: '11111111-1111-4111-8111-111111111111', slotName: 'Contestant',
    slotType: 'contestant', slotOrder: 0,
    x: 100, y: 200, width: 300, height: 400,
    rotation: 0, zIndex: 0, scale: 1, cropMode: 'cover', borderRadius: 0, opacity: 1,
    imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
    snapToGrid: false, gridSize: 10, locked: false,
    ...over,
  };
}

const start = () => initialEditor([slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })], canvas);

describe('selection', () => {
  it('starts with nothing selected', () => {
    expect(selectedKeys(start())).toEqual([]);
  });

  it('select replaces the set', () => {
    expect(selectedKeys(reduceEditor(start(), { type: 'select', key: 'b' }))).toEqual(['b']);
  });

  it('select with additive true unions', () => {
    const two = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true });
    expect(selectedKeys(two)).toEqual(['a', 'b']);
  });

  it('refuses to select a key that is not on the canvas', () => {
    expect(selectedKeys(reduceEditor(start(), { type: 'select', key: 'nope' }))).toEqual([]);
  });
});

describe('drag-move', () => {
  it('moves only the selection, in template pixels', () => {
    const s = reduceEditor(
      reduceEditor(start(), { type: 'select', key: 'a' }),
      { type: 'drag', delta: { left: 27, top: -40 } },
    );
    expect([s.slots[0].x, s.slots[0].y]).toEqual([127, 160]);
    expect([s.slots[1].x, s.slots[1].y]).toEqual([600, 600]);
  });

  it('clamps to the canvas: a slot cannot leave the template it will be rendered onto', () => {
    const s = reduceEditor(
      reduceEditor(start(), { type: 'select', key: 'a' }),
      { type: 'drag', delta: { left: 5000, top: 5000 } },
    );
    expect(s.slots[0].x).toBe(canvas.width - s.slots[0].width);
    expect(s.slots[0].y).toBe(canvas.height - s.slots[0].height);
  });

  it('moves every selected slot by the same delta', () => {
    const s = reduceEditor(
      reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true }),
      { type: 'drag', delta: { left: -50, top: 10 } },
    );
    expect([s.slots[0].x, s.slots[1].x]).toEqual([50, 550]);
  });

  it('refuses a locked slot and says which rule stopped it', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 30, top: 30 } });
    expect([s.slots[0].x, s.slots[0].y]).toEqual([100, 200]);
    expect(s.refusal).toEqual({ key: 'a', reason: expect.stringContaining('read-only') });
  });

  it('ignores a drag with nothing selected', () => {
    const s = reduceEditor(start(), { type: 'drag', delta: { left: 30, top: 30 } });
    expect(s.slots).toEqual(start().slots);
    expect(s.refusal).toBeNull();
  });
});

describe('resize', () => {
  const sel = () => reduceEditor(start(), { type: 'select', key: 'a' });

  it('grows width and height from the bottom-right handle', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'se', delta: { left: 40, top: 50 } });
    expect([s.slots[0].width, s.slots[0].height]).toEqual([340, 450]);
    expect([s.slots[0].x, s.slots[0].y]).toEqual([100, 200]);
  });

  it('moves the origin when resizing from the left or top edge', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'nw', delta: { left: 30, top: 20 } });
    expect([s.slots[0].x, s.slots[0].y]).toEqual([130, 220]);
    expect([s.slots[0].width, s.slots[0].height]).toEqual([270, 380]);
  });

  it('never inverts: a handle dragged past the opposite edge stops at the minimum', () => {
    const s = reduceEditor(sel(), { type: 'resize', handle: 'se', delta: { left: -1000, top: -1000 } });
    expect(s.slots[0].width).toBe(MIN_SLOT_PX);
    expect(s.slots[0].height).toBe(MIN_SLOT_PX);
  });

  it('keeps the aspect ratio when aspectLock is on', () => {
    const withLock = reduceEditor(sel(), { type: 'setAspectLock', key: 'a', locked: true });
    const s = reduceEditor(withLock, { type: 'resize', handle: 'se', delta: { left: 100, top: 0 } });
    // 300x400 at 100 px more width → 400 x 533.33 rounded, because height follows width.
    expect(s.slots[0].width).toBe(400);
    expect(s.slots[0].height).toBe(533);
  });

  it('refuses to resize a locked slot', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'resize', handle: 'se', delta: { left: 10, top: 10 } });
    expect([s.slots[0].width, s.slots[0].height]).toEqual([300, 400]);
    expect(s.refusal?.reason).toContain('read-only');
  });
});

describe('snapping wiring', () => {
  /** Slot `a` snaps to a 10 px grid; `start()`'s slot is the unsnapped control. */
  const grid = () => initialEditor(
    [slot({ snapToGrid: true }), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })],
    canvas,
  );
  const sel = (s: ReturnType<typeof initialEditor>, key = 'a') => reduceEditor(s, { type: 'select', key });

  /**
   * The `snap_to_grid` / `grid_size` columns have been written and read back since
   * P1 with nothing setting either of them. A helper nobody calls is not a feature,
   * so these assertions go through the reducer, not the module.
   */
  it('snaps a drag to the slot grid, and only for the slot that asked for it', () => {
    const s = reduceEditor(sel(grid()), { type: 'drag', delta: { left: 7, top: 3 } });
    expect([s.slots[0].x, s.slots[0].y]).toEqual([110, 200]);
    const off = reduceEditor(sel(start()), { type: 'drag', delta: { left: 7, top: 3 } });
    expect([off.slots[0].x, off.slots[0].y]).toEqual([107, 203]);
  });

  it('snaps the size too on a handle drag', () => {
    const s = reduceEditor(sel(grid()), { type: 'resize', handle: 'se', delta: { left: 33, top: 44 } });
    expect([s.slots[0].width, s.slots[0].height]).toEqual([330, 440]);
  });

  /**
   * A coarse grid rounds a minimum-sized slot down to nothing. The editor's own
   * floor wins over the grid: a 0-width slot is broken geometry, an off-grid one is
   * merely imprecise.
   */
  it('keeps the minimum size when a coarse grid would snap it away', () => {
    const base = initialEditor([slot({ snapToGrid: true, gridSize: 25 })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'resize', handle: 'se', delta: { left: -290, top: -380 } });
    expect(s.slots[0].width).toBe(MIN_SLOT_PX);
    expect(s.slots[0].height).toBe(25);
  });

  it('reports the alignment line a drag landed on, naming the slot it matched', () => {
    const base = initialEditor(
      [slot({ x: 200, y: 100 }), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 400, y: 100, width: 100, height: 100 })],
      canvas,
    );
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 202, top: 0 } });
    expect(s.guides.find((g) => g.axis === 'x')?.matchedKey).toBe('b');
  });

  it('clears the guides as soon as the gesture that made them ends', () => {
    const base = initialEditor(
      [slot({ x: 200, y: 100 }), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 400, y: 100, width: 100, height: 100 })],
      canvas,
    );
    const dragged = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 202, top: 0 } });
    expect(dragged.guides.length).toBeGreaterThan(0);       // not vacuous: a guide really fired
    expect(reduceEditor(dragged, { type: 'select', key: 'a' }).guides).toEqual([]);
  });
});

describe('rotate and scale', () => {
  it('stores degrees as given', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 12 });
    expect(s.slots[0].rotation).toBe(12);
  });

  it('snaps to the nearest 15° when asked, which is what Shift does', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 22, snap: 15 });
    expect(s.slots[0].rotation).toBe(15);
    const up = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 23, snap: 15 });
    expect(up.slots[0].rotation).toBe(30);
  });

  it('keeps rotation inside 0-359 so the numeric field and the row agree', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setRotation', degrees: 370 });
    expect(s.slots[0].rotation).toBe(10);
  });

  it('clamps scale to the editor bounds, since the column and the writer impose none', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setScale', scale: 9 });
    expect(s.slots[0].scale).toBe(SCALE_BOUNDS.max);
    const small = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setScale', scale: 0.1 });
    expect(small.slots[0].scale).toBe(SCALE_BOUNDS.min);
  });

  it('refuses both on a locked slot', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'setScale', scale: 1.5 });
    expect(s.slots[0].scale).toBe(1);
    expect(s.refusal?.key).toBe('a');
  });
});

describe('z-order', () => {
  it('front raises above every other slot', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setZ', mode: 'front' });
    expect(s.slots[0].zIndex).toBeGreaterThan(s.slots[1].zIndex);
  });

  it('back goes below', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'b' }), { type: 'setZ', mode: 'back' });
    expect(s.slots[1].zIndex).toBeLessThan(s.slots[0].zIndex);
  });

  /**
   * `raise` is one step in the paint order, not `+1` on the column: two slots at the
   * same `z_index` (and the fixture starts both at 0) have no defined winner, so a
   * step that landed on a tie would look to the admin like nothing happened. The
   * whole stack is re-numbered 0..n-1 instead, which is order-preserving for the
   * slots nobody touched and makes a tie impossible to store.
   */
  it('raise swaps with the neighbour above, even when the two were tied', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setZ', mode: 'raise' });
    expect(s.slots[0].zIndex).toBe(1);
    expect(s.slots[1].zIndex).toBe(0);
  });

  it('lower is the mirror, and leaves a slot already at the back alone', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'b' }), { type: 'setZ', mode: 'lower' });
    expect(s.slots[1].zIndex).toBe(0);
    expect(s.slots[0].zIndex).toBe(1);
    const bottom = reduceEditor(s, { type: 'setZ', mode: 'lower' });
    expect(bottom.slots[1].zIndex).toBe(0);
  });

  /** Found by running it: re-stacking by paint order also *reordered the array*, which is the list the admin reads. */
  it('changes the numbers, never the draft order', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'setZ', mode: 'front' });
    expect(s.slots.map((x) => x._key)).toEqual(['a', 'b']);
  });
});

describe('nudge, add, delete', () => {
  it('moves 1px, and 10 with the coarse step', () => {
    const one = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'nudge', dx: 1, dy: 0 });
    expect(one.slots[0].x).toBe(101);
    const ten = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'nudge', dx: 10, dy: 0 });
    expect(ten.slots[0].x).toBe(110);
  });

  /**
   * The defaults follow `newDraft` in page.tsx where the columns are concerned —
   * every one stated, because the writer replaces rows — but not where it is merely a
   * placeholder: a new slot is named and sized against the canvas so the admin can see
   * and save the box they just dropped, and it gets no `id` because `id` is the server's
   * (`toDraft` derives `_key` from a real row, and saveSlots strips the field at :388).
   */
  it('adds a slot after the last, states every column, and selects it', () => {
    const s = reduceEditor(start(), { type: 'addSlot' });
    expect(s.slots).toHaveLength(3);
    expect(selectedKeys(s)).toEqual([s.slots[2]._key]);
    expect(s.slots[2].slotType).toBe('custom');
    expect(s.slots[2].slotName).toBe('Slot 3');
    expect(s.slots[2].snapToGrid).toBe(false);
    expect(s.slots[2].gridSize).toBe(10);
    expect(s.slots[2].imageUrl).toBeNull();
    expect(s.slots[2].id).toBeUndefined();
    expect([s.slots[2].width, s.slots[2].height]).toEqual([216, 270]);
    expect(s.slots[2].slotOrder).toBe(2);
    expect(s.slots[2].zIndex).toBeGreaterThan(s.slots[0].zIndex);
  });

  it('deletes exactly the selection', () => {
    const s = reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'deleteSelected' });
    expect(s.slots.map((x) => x._key)).toEqual(['b']);
    expect(selectedKeys(s)).toEqual([]);
  });

  it('refuses to delete the last contestant slot, because activation needs one', () => {
    const base = initialEditor([slot({ slotType: 'contestant' })], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'deleteSelected' });
    expect(s.slots).toHaveLength(1);
    expect(s.refusal?.reason).toContain('contestant');
  });

  /** The activation rule is checked first, so a locked non-contestant is the way to see this one. */
  it('refuses to delete a locked slot', () => {
    const base = initialEditor([
      slot({ slotType: 'contestant' }),
      slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', slotType: 'custom', locked: true }),
    ], canvas);
    const s = reduceEditor(reduceEditor(base, { type: 'select', key: 'b' }), { type: 'deleteSelected' });
    expect(s.slots).toHaveLength(2);
    expect(s.refusal).toEqual({ key: 'b', reason: expect.stringContaining('read-only') });
  });
});

describe('undo and redo', () => {
  const moved = () => reduceEditor(reduceEditor(start(), { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 40, top: 40 } });

  it('returns the geometry to the previous gesture', () => {
    expect(reduceEditor(moved(), { type: 'undo' }).slots[0].x).toBe(100);
  });

  it('reapplies it', () => {
    const back = reduceEditor(moved(), { type: 'undo' });
    expect(reduceEditor(back, { type: 'redo' }).slots[0].x).toBe(140);
  });

  it('does nothing at the ends of the stack', () => {
    expect(reduceEditor(start(), { type: 'undo' }).slots).toEqual(start().slots);
    const s = moved();
    expect(reduceEditor(s, { type: 'redo' })).toBe(s);
  });

  /** `revision` drives the debounced backdrop (spec D1); an undo that left it alone would show the pre-undo composite. */
  it('bumps the revision so the composite preview refreshes', () => {
    const s = moved();
    const back = reduceEditor(s, { type: 'undo' });
    expect(back.revision).toBe(s.revision + 1);
    expect(reduceEditor(back, { type: 'redo' }).revision).toBe(back.revision + 1);
  });

  /** The guard is the point of `withHistory`: a gesture that did nothing must not be a step. */
  it('never puts a refused gesture on the stack', () => {
    const base = initialEditor([slot({ locked: true })], canvas);
    const refused = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 30, top: 30 } });
    expect(refused.past).toEqual([]);
    expect(reduceEditor(refused, { type: 'undo' })).toBe(refused);
  });

  it('keeps at most 50 steps so an hour of dragging cannot grow without bound', () => {
    let s = reduceEditor(start(), { type: 'select', key: 'a' });
    for (let i = 0; i < 60; i++) s = reduceEditor(s, { type: 'nudge', dx: 1, dy: 0 });
    expect(s.past.length).toBeLessThanOrEqual(50);
    for (let i = 0; i < 60; i++) s = reduceEditor(s, { type: 'undo' });
    expect(s.slots[0].x).toBe(110);
  });
});

describe('commit', () => {
  it('drops view-only fields so the PUT payload keeps the exact column set', () => {
    const committed = reduceEditor(start(), { type: 'addSlot' });
    const out = commitEditor(committed)[0];
    expect(out).not.toHaveProperty('locked');
    expect(out).not.toHaveProperty('aspectLock');
    expect(out).toHaveProperty('snapToGrid');
  });

  /** The output is `SlotDraft[]`, which page.tsx keys by `_key` and saves minus `id`. */
  it('keeps the fields the page needs to keep rendering the list', () => {
    const out = commitEditor(start());
    expect(out).toHaveLength(2);
    expect(out[0]._key).toBe('a');
    expect(out[0].id).toBe('11111111-1111-4111-8111-111111111111');
    expect(out[1].id).toBe('22222222-2222-4222-8222-222222222222');
  });
});

/**
 * Task 9b found the reason this is a function and not a `{ ...base, slots }`.
 *
 * The canvas mount in `page.tsx` rebuilds the canvas's slots from `slotDrafts` on every
 * render so the numeric
 * fields and the drag cannot disagree, and a draft row has no `aspectLock` — `commitEditor`
 * strips it, correctly, because it is not a column. So the merge is the only place that field
 * can survive a render, and until the toolbar gave `setAspectLock` a button nothing reached it:
 * the reducer's own tests passed while the screen had a control that forgot itself instantly.
 */
describe('mergeCanvas', () => {
  const drafts = () => [slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })];

  it('starts an editor when the expanded row has no view state yet', () => {
    const fresh = mergeCanvas(null, drafts(), canvas);
    expect(fresh.slots.map((s) => s._key)).toEqual(['a', 'b']);
    expect([fresh.selection, fresh.past, fresh.future, fresh.guides, fresh.refusal]).toEqual([[], [], [], [], null]);
  });

  it('takes geometry from the drafts and everything else from the view state', () => {
    const view = reduceEditor(reduceEditor(initialEditor(drafts(), canvas), { type: 'select', key: 'a' }), { type: 'nudge', dx: 50, dy: 0 });
    expect(view.slots[0].x).toBe(150);
    const typed = mergeCanvas(view, drafts().map((s, i) => (i === 0 ? { ...s, x: 400 } : s)), canvas);
    expect(typed.slots[0].x).toBe(400);        // the numeric field is the answer
    expect(typed.selection).toEqual(['a']);    // and the selection is not lost to it
    expect(typed.past).toHaveLength(1);        // and undo still reaches the gesture that moved the box
  });

  it('carries the ratio lock across the round trip the page performs', () => {
    const locked = reduceEditor(reduceEditor(initialEditor(drafts(), canvas), { type: 'select', key: 'a' }), { type: 'setAspectLock', key: 'a', locked: true });
    expect(locked.slots[0].aspectLock).toBe(true);
    const round = mergeCanvas(locked, commitEditor(locked), canvas);   // the mount's state + onState props
    expect(round.slots[0].aspectLock).toBe(true);
    expect(round.slots[1].aspectLock === undefined).toBe(true);        // and only for that slot

    // The point of carrying it: the resize reads the flag off the merged state, so a 100 px
    // pull on the east handle must grow the height by the slot's own 3:4 ratio, not keep it.
    const resized = reduceEditor(round, { type: 'resize', handle: 'e', delta: { left: 100, top: 0 } });
    expect(resized.slots[0].width).toBe(400);
    expect(resized.slots[0].height).toBe(533);
  });
});

/**
 * The rule a pointer-down applies to the selection before a `move` gesture.
 *
 * It lived inline in `SlotCanvas.begin` as `!state.selection.includes(key)`, which is
 * correct for a plain click and wrong for Shift: grabbing a box that is already part of
 * the selection dispatched nothing, so the only way to shrink a multi-selection was the
 * keyboard, while `select`'s toggle branch sat asserted in this file with no caller that
 * could reach it. Pulled here because the component cannot be mounted in this runner —
 * the same reason the reducer, the chord map and the tool table are tested as functions.
 */
describe('selectOnGrab — what a pointer-down does to the selection', () => {
  const two = () => initialEditor([slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222' })], canvas);
  const grouped = reduceEditor(reduceEditor(two(), { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true });

  it('leaves a plain click on a group member alone, so the drag moves the group', () => {
    expect(grouped.selection).toEqual(['a', 'b']);
    expect(selectOnGrab(grouped.selection, 'a', false)).toBeNull();
  });

  it('replaces the group when the plain click lands outside it', () => {
    expect(selectOnGrab(grouped.selection, 'c', false)).toEqual({ type: 'select', key: 'c', additive: false });
  });

  it('adds on shift-down, and takes the box back out on shift-down again', () => {
    expect(selectOnGrab(['a'], 'b', true)).toEqual({ type: 'select', key: 'b', additive: true });

    const drop = selectOnGrab(['a'], 'a', true);
    expect(drop).toEqual({ type: 'select', key: 'a', additive: true });
    const after = reduceEditor(reduceEditor(two(), { type: 'select', key: 'a' }), drop!);
    expect(after.selection).toEqual([]);          // the toggle the reducer offers now has a caller
    expect(after.refusal).toBeNull();             // and deselecting is not a refused gesture
  });
});
