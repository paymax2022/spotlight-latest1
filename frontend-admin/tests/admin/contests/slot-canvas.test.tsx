// @vitest-environment node
/**
 * What the canvas renders for a given state — the projection, not the maths.
 *
 * `renderToStaticMarkup` because frontend-admin has no DOM in tests here (see
 * editor.test.ts's header). The drag behaviour lives in the reducer and is
 * gated there; what is at risk in this file is that a slot is drawn where
 * `projectToScreen` says, that handles belong only to a selection the reducer
 * accepted, and that the backdrop's staleness is visible rather than implied.
 *
 * Two of these assertions are deliberately about what is *absent*. Every draw
 * decision here is a state the reducer already validated, so a handle on a
 * locked or unselected box would mean the component has its own idea of the
 * selection — which is the disagreement the reducer exists to prevent.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import SlotCanvas, { CANVAS_TOOLS } from '../../../app/admin/voting/templates/SlotCanvas';
import { initialEditor, reduceEditor } from '@/lib/template-layout/editor';
import type { EditorSlot, EditorState } from '@/lib/template-layout/types';

/**
 * The gesture arithmetic is pinned on source, in the same way the mount is
 * (slot-canvas-mount.test.ts) and for the same reason: dispatching a pointer
 * sequence needs a DOM, and frontend-admin has none here.
 */
const SOURCE = readFileSync(resolve(__dirname, '../../../app/admin/voting/templates/SlotCanvas.tsx'), 'utf8');

const canvas = { width: 1080, height: 1350 };
const slot = (over: Partial<EditorSlot> = {}): EditorSlot => ({
  _key: 'a', id: '11111111-1111-4111-8111-111111111111', slotName: 'Contestant', slotType: 'contestant',
  slotOrder: 0, x: 540, y: 675, width: 270, height: 405, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1, imageUrl: null, anchor: 'auto', bleed: false,
  faceProtect: true, snapToGrid: false, gridSize: 10, locked: false, ...over,
});

const render = (state = initialEditor([slot()], canvas)) => renderToStaticMarkup(
  <SlotCanvas state={state} onState={() => {}} templateName="Winter" templateUrl="https://cdn/t.png" backdropUrl={null} refreshing={false} onGestureEnd={() => {}} />,
);

describe('SlotCanvas', () => {
  it('draws the box at the projected percentage, not at the raw pixel value', () => {
    const html = render();
    expect(html).toContain('left:50%');
    expect(html).toContain('top:50%');
    expect(html).toContain('width:25%');
    expect(html).toContain('height:30%');
  });

  it('names the slot in the box so an overlapping layout is still readable', () => {
    expect(render()).toContain('Contestant');
  });

  it('marks a locked slot as locked and gives it no handles once selected', () => {
    const locked = reduceEditor(initialEditor([slot({ locked: true })], canvas), { type: 'select', key: 'a' });
    const html = render(locked);
    expect(html).toContain('data-locked="true"');
    expect(html).not.toContain('data-handle');
  });

  /** The reducer refuses to move an unselected box, so drawing grab affordances on one would promise a gesture that cannot happen. */
  it('gives handles to the selection only', () => {
    const base = initialEditor([slot(), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 600, y: 600 })], canvas);
    expect(render(base)).not.toContain('data-handle');
    expect(render(reduceEditor(base, { type: 'select', key: 'b' }))).toContain('data-slot="b"');
  });

  it('labels itself when there is no composite behind it yet, over the template frame', () => {
    const html = render();
    expect(html).toContain('Choose a sample image');
    expect(html).toContain('src="https://cdn/t.png"');
  });

  it('says the backdrop is from an earlier render while a refresh is in flight', () => {
    const state = reduceEditor(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }), { type: 'nudge', dx: 5, dy: 0 });
    const html = renderToStaticMarkup(
      <SlotCanvas state={state} onState={() => {}} templateName="Winter" templateUrl="https://cdn/t.png" backdropUrl="https://x/y.png" refreshing onGestureEnd={() => {}} />,
    );
    expect(html).toContain('previous render');
    expect(html).toContain('src="https://x/y.png"');
  });

  it('draws every handle for a selected, editable slot', () => {
    const html = render(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }));
    for (const h of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) expect(html).toContain(`data-handle="${h}"`);
    expect(html).toContain('data-handle="rotate"');
  });

  /**
   * A guide is the only feedback an admin gets that the drag landed on a line, so
   * it has to be drawn from the state the reducer produced it in — the same object
   * the boxes come from, which is what keeps a stale line from outliving its drag.
   */
  it('draws the alignment line the last gesture reported', () => {
    const base = initialEditor(
      [slot({ x: 200, y: 100, width: 300, height: 400 }), slot({ _key: 'b', id: '22222222-2222-4222-8222-222222222222', x: 400, y: 100, width: 100, height: 100 })],
      canvas,
    );
    const dragged = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'drag', delta: { left: 202, top: 0 } });
    expect(dragged.guides.length).toBeGreaterThan(0);          // not vacuous: a guide really fired
    expect(render(dragged)).toContain('data-guide="x"');
    expect(render(base)).not.toContain('data-guide');           // and it belongs to the gesture, not the layout
  });
});

/**
 * Measured live before these pins existed: on a `gridSize: 20` slot, a pointer walk
 * of 127.8 template px split into eight events landed the box at `x: 300`, because
 * every event snapped the *already snapped* box. A gesture is therefore measured
 * from where it started, so the reducer snaps once — at the position the pointer is
 * really at. These four assertions are what keep the incremental version from
 * returning as an "optimisation".
 */
describe('a gesture is measured from its origin', () => {
  it('records the pointer and the slots when the gesture begins', () => {
    expect(SOURCE).toMatch(/start\.current = at/);
    expect(SOURCE).toMatch(/origin\.current = latest\.current/);
  });

  it('hands the reducer the distance from gesture-start, not from the last sample', () => {
    expect(SOURCE).toMatch(/at\.left - start\.current\.left/);
    expect(SOURCE).toMatch(/at\.top - start\.current\.top/);
  });

  it('applies drag, resize and rotate to the origin state', () => {
    expect(SOURCE).toMatch(/reduceEditor\(origin\.current, \{ type: 'drag'/);
    expect(SOURCE).toMatch(/reduceEditor\(origin\.current, \{ type: 'resize'/);
    expect(SOURCE).toMatch(/reduceEditor\(origin\.current, \{ type: 'setRotation'/);
  });

  /** The whole point: `latest` is what `end` reports, never what a mid-gesture delta is built on. */
  it('never accumulates on the last emitted state', () => {
    expect(SOURCE).not.toMatch(/reduceEditor\(latest\.current/);
  });

  /** 1 px of border is 3 template px here, against a 4 px guide tolerance. */
  it('maps the pointer onto the padding box the boxes are laid out in', () => {
    expect(SOURCE).toMatch(/clientLeft/);
    expect(SOURCE).toMatch(/clientTop/);
  });

  /**
   * Which grabs change the selection is `selectOnGrab`'s rule, in the module, with its
   * cases in editor.test.ts — the component may not own it, because this file cannot
   * mount a component to click on. Pinned here as the call site, and the old inline
   * condition is pinned away: it skipped the dispatch for any box already in the group,
   * which made Shift-click on a selected box a no-op and left the reducer's toggle branch
   * with no caller.
   */
  it('asks the module which grab changes the selection', () => {
    expect(SOURCE).toMatch(/selectOnGrab\(state\.selection, key, ev\.shiftKey\)/);
    expect(SOURCE).toMatch(/if \(grab\) apply\(reduceEditor\(state, grab\)\);/);
    expect(SOURCE).not.toMatch(/&& !state\.selection\.includes\(key\)\)/);
  });
});

/**
 * Task 9b: the reducer arms no pointer gesture reaches.
 *
 * `undo`, `redo`, `setZ`, `setAspectLock`, `addSlot`, `deleteSelected` and `nudge` were
 * correct in `editor.test.ts` and had no caller — the canvas dispatched `select`, `drag`,
 * `resize` and `setRotation` only, so eight of the twelve arms in `EditorAction` were dead
 * code with a passing suite. This table gives seven of them a caller.
 * (`setScale`, the eighth, still has none: the `scale` input in the slot's numeric field
 * grid writes the draft through `updateSlot`, which bypasses the reducer, so nothing
 * dispatches that arm and `SCALE_BOUNDS` protects only the paths the reducer sees. Wiring
 * the field through it is what would make a scale edit both bounded and undoable; it is
 * named in the plan's Deferred list rather than claimed here.) The table is
 * imported and called rather than pinned as text because these are
 * ordinary `EditorState -> boolean` decisions: a `toContain` on a source file passes for a
 * `disabled` predicate that never reads `past`, and the whole point of greying a button is
 * that the predicate and the reducer agree.
 */
describe('the toolbar exposes what a drag cannot', () => {
  const tool = (id: string) => {
    const found = CANVAS_TOOLS.find((t) => t.id === id);
    if (!found) throw new Error(`no canvas tool named ${id}`);
    return found;
  };
  /** A second, deletable box: the only layout where `delete` is allowed to work. */
  const other = { _key: 'b', id: '22222222-2222-4222-8222-222222222222', slotType: 'custom' as const, slotName: 'Badge', x: 200, y: 200, zIndex: 1 };
  const ids = ['front', 'back', 'raise', 'lower', 'delete'];

  it('offers one button per arm a drag cannot reach, in the order the bar draws them', () => {
    expect(CANVAS_TOOLS.map((t) => t.id)).toEqual(['undo', 'redo', 'front', 'back', 'raise', 'lower', 'aspect', 'add', 'delete']);
    // The tooltip is the only place the chord is stated, so the buttons that have one must
    // name it, and the one that does not must not imply one.
    expect(tool('undo').title).toContain('⌘Z');
    expect(tool('delete').title).toMatch(/Delete|⌫/);
    expect(tool('add').title).not.toMatch(/⌘|Ctrl|Delete|⌫/);
  });

  it('greys undo and redo by the history they read', () => {
    const base = initialEditor([slot()], canvas);
    expect([tool('undo').disabled(base), tool('redo').disabled(base)]).toEqual([true, true]);
    const moved = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'nudge', dx: 6, dy: 0 });
    expect([tool('undo').disabled(moved), tool('redo').disabled(moved)]).toEqual([false, true]);
    const undone = reduceEditor(moved, { type: 'undo' });
    expect([tool('undo').disabled(undone), tool('redo').disabled(undone)]).toEqual([true, false]);
  });

  it('greys the paint-order and delete buttons until an editable box is selected', () => {
    const base = initialEditor([slot(), slot(other)], canvas);
    for (const id of ids) expect(tool(id).disabled(base), id).toBe(true);
    const picked = reduceEditor(base, { type: 'select', key: 'b' });
    for (const id of ids) expect(tool(id).disabled(picked), id).toBe(false);

    // Studio rule D6 again. Selecting a published row is allowed — the panel has to show it —
    // so greying by `selection.length` alone would offer a button the reducer refuses.
    const published = reduceEditor(initialEditor([slot({ locked: true })], canvas), { type: 'select', key: 'a' });
    for (const id of ids) expect(tool(id).disabled(published), id).toBe(true);

    // Half a bad selection is a bad selection: `refusalFor` blocks the whole gesture.
    const mixed = reduceEditor(
      reduceEditor(initialEditor([slot(), slot({ ...other, locked: true })], canvas), { type: 'select', key: 'a' }),
      { type: 'select', key: 'b', additive: true },
    );
    expect(mixed.selection).toEqual(['a', 'b']);
    for (const id of ids) expect(tool(id).disabled(mixed), id).toBe(true);
  });

  it('needs exactly one editable box to set a ratio, and toggles rather than sets', () => {
    const base = initialEditor([slot(), slot(other)], canvas);
    expect(tool('aspect').disabled(base)).toBe(true);
    const one = reduceEditor(base, { type: 'select', key: 'a' });
    expect(tool('aspect').disabled(one)).toBe(false);
    expect(tool('aspect').action(one)).toEqual({ type: 'setAspectLock', key: 'a', locked: true });
    const ratioOn = reduceEditor(one, { type: 'setAspectLock', key: 'a', locked: true });
    expect(tool('aspect').action(ratioOn)).toEqual({ type: 'setAspectLock', key: 'a', locked: false });

    const both = reduceEditor(reduceEditor(base, { type: 'select', key: 'a' }), { type: 'select', key: 'b', additive: true });
    expect(tool('aspect').disabled(both)).toBe(true);
    expect(tool('aspect').action(both)).toBeNull();

    // The invariant the preview queue leans on: `commitEditor` strips `aspectLock`, so a
    // ratio toggle changes no stored geometry and must not re-render a composite.
    expect(ratioOn.revision).toBe(one.revision);
    expect(ratioOn.slots[0].aspectLock).toBe(true);
  });

  it('adds a slot to a draft row and refuses a published one', () => {
    expect(tool('add').disabled(initialEditor([], canvas))).toBe(false);
    expect(tool('add').disabled(initialEditor([slot()], canvas))).toBe(false);
    expect(tool('add').disabled(initialEditor([slot({ locked: true }), slot({ ...other, locked: true })], canvas))).toBe(true);
    expect(tool('add').action(initialEditor([slot()], canvas))).toEqual({ type: 'addSlot' });
  });

  it('each button changes the thing its label promises', () => {
    const stack = initialEditor([slot(), slot(other)], canvas);
    const picked = reduceEditor(stack, { type: 'select', key: 'a' });
    const z = (s: EditorState) => s.slots.map((x) => `${x._key}${x.zIndex}`).join(' ');
    expect(z(picked)).toBe('a0 b1');
    const front = reduceEditor(picked, tool('front').action(picked)!);
    expect(z(front)).toBe('a1 b0');
    expect(z(reduceEditor(front, tool('back').action(front)!))).toBe('a0 b1');

    const added = reduceEditor(picked, tool('add').action(picked)!);
    expect(added.slots).toHaveLength(3);
    expect(added.selection).toEqual([added.slots[2]._key]);   // the box you just made is the one you can move

    const dropB = reduceEditor(stack, { type: 'select', key: 'b' });
    const gone = reduceEditor(dropB, tool('delete').action(dropB)!);
    expect(gone.slots.map((s) => s._key)).toEqual(['a']);
    expect(gone.past).toHaveLength(1);
    expect(gone.selection).toEqual([]);

    // And the case it must not perform: the reducer's sentence, unchanged geometry.
    const lastContestant = reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' });
    const refused = reduceEditor(lastContestant, tool('delete').action(lastContestant)!);
    expect(z(refused)).toBe('a0');
    expect(refused.refusal?.reason).toContain('at least one contestant slot');
  });
});

/**
 * The affordances around the frame: focus, the bar, and the refusal sentence.
 *
 * The bar is checked in markup and the predicates in logic, because the failure this task
 * could ship is the two disagreeing — a table that greys correctly and a `.map` that forgets
 * to pass `disabled`. The chord itself is pinned on source for the reason `editor.test.ts`
 * gives for the whole file: no DOM here means no `fireEvent`, so the seam between a keydown
 * and `editorKeyAction` is the one part of the keyboard path that cannot be executed.
 */
describe('the canvas takes focus, draws its tools, and says why it refused', () => {
  /** The opening tag of one toolbar button, so `disabled` can be read off the right element. */
  const tag = (html: string, id: string) => {
    const at = html.indexOf(`data-canvas-action="${id}"`);
    expect(at, id).toBeGreaterThan(-1);
    return html.slice(html.lastIndexOf('<button', at), html.indexOf('>', at));
  };

  it('is focusable, which is the precondition for any chord reaching it', () => {
    const html = render();
    expect(html).toContain('data-testid="slot-canvas"');
    expect(html).toContain('tabindex="0"');
  });

  it('draws one button per tool, outside the clipped frame', () => {
    const html = render();
    for (const t of CANVAS_TOOLS) expect(html, t.id).toContain(`data-canvas-action="${t.id}"`);
    expect(html).toContain('role="toolbar"');
    // The frame is `overflow: hidden` and sized by the template's own aspect ratio, so a bar
    // inside it would be cropped on a tall canvas and would sit over the boxes it arranges.
    expect(html.indexOf('data-canvas-action=')).toBeLessThan(html.indexOf('data-testid="slot-canvas"'));
  });

  it('greys in markup what the table greys in logic', () => {
    const empty = render();                        // no selection, no history
    for (const id of ['undo', 'redo', 'front', 'back', 'raise', 'lower', 'aspect', 'delete']) {
      expect(tag(empty, id), id).toContain('disabled');
    }
    expect(tag(empty, 'add')).not.toContain('disabled');

    const moved = reduceEditor(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }), { type: 'nudge', dx: 6, dy: 0 });
    const live = render(moved);
    for (const id of ['undo', 'front', 'back', 'raise', 'lower', 'aspect', 'delete']) {
      expect(tag(live, id), id).not.toContain('disabled');
    }
  });

  it('renders the reducer’s refusal sentence, and drops it with the refusal', () => {
    const refused = reduceEditor(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }), { type: 'deleteSelected' });
    expect(refused.refusal?.reason).toBe('a template needs at least one contestant slot to be activated');
    const html = render(refused);
    expect(html).toContain('a template needs at least one contestant slot to be activated');
    expect(html).toContain('role="status"');        // the reason must be announced, not just painted
    // Same rule as the guides (types.ts:44): a message that outlives the gesture that caused
    // it reads as a permanent property of the layout.
    expect(render(reduceEditor(refused, { type: 'select', key: null }))).not.toContain('at least one contestant slot');
  });

  it('routes keys through the exported map and claims only the chords it maps', () => {
    expect(SOURCE).toMatch(/onKeyDown=\{key\}/);
    expect(SOURCE).toMatch(/tabIndex=\{0\}/);
    expect(SOURCE).toContain('editorKeyAction(ev.key, { shift: ev.shiftKey, meta: ev.metaKey, ctrl: ev.ctrlKey, alt: ev.altKey })');
    // `preventDefault` lives after the guard: Tab must still leave the canvas, and an arrow
    // with Command in it is the browser's gesture, not ours.
    expect(SOURCE).toMatch(/if \(!action\) return;\n\s*ev\.preventDefault\(\);/);
    // The base is the prop, not the ref: the canvas mount in `page.tsx` re-derives `state`
    // from `slotDrafts` through `mergeCanvas` on every render, so the ref is the one thing
    // that can be behind the form after a row switch.
    expect(SOURCE).toMatch(/commit\(reduceEditor\(state, action\)\)/);
    // A click leaves focus on the button and the handler is on the frame, so the bar has to
    // hand focus back or it breaks its own keyboard on the first press.
    expect(SOURCE).toMatch(/frame\.current\?\.focus\(\);/);
  });

  it('queues a re-preview for a committed gesture and not for a message', () => {
    expect(SOURCE).toMatch(/if \(next\.revision !== state\.revision\) onGestureEnd\(next\)/);
    expect(SOURCE).toMatch(/const action = tool\.action\(state\);\n\s*if \(!action\) return;/);
  });
});
