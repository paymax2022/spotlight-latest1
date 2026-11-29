// @vitest-environment node
/**
 * Which key means which editor action.
 *
 * The mapping is tested as a pure function because the component cannot be
 * interacted with here: frontend-admin's jsdom corpus cannot start a forks worker on
 * this machine's Node (`editor.test.ts`'s header, and `template-studio-request.test.ts`
 * for the 71 files that die before a test runs), so `slot-canvas.test.tsx` can only
 * render markup. A key map
 * behind a `onKeyDown` that no test can fire is a key map nobody has checked.
 *
 * The `null` answers are the point of this file as much as the actions are. The
 * canvas lives on the same page as the numeric slot fields and the template name
 * input; a handler that mapped a bare letter, or that treated Cmd+ArrowLeft as a
 * nudge, would eat typing and eat the browser's own back gesture the moment the
 * canvas had focus. So every branch here is paired with the modifier shape it refuses.
 */
import { describe, expect, it } from 'vitest';

import { editorKeyAction, NUDGE_BIG_PX, NUDGE_PX } from '@/lib/template-layout/keys';
import { initialEditor, reduceEditor } from '@/lib/template-layout/editor';
import type { EditorSlot } from '@/lib/template-layout/types';

const canvas = { width: 1080, height: 1350 };
const slot = (over: Partial<EditorSlot> = {}): EditorSlot => ({
  _key: 'a', id: '11111111-1111-4111-8111-111111111111', slotName: 'Contestant', slotType: 'contestant',
  slotOrder: 0, x: 300, y: 400, width: 200, height: 300, rotation: 0, zIndex: 0, scale: 1,
  cropMode: 'cover', borderRadius: 0, opacity: 1, imageUrl: null, anchor: 'auto', bleed: false,
  faceProtect: true, snapToGrid: false, gridSize: 10, locked: false, ...over,
});

const plain = { shift: false, meta: false, ctrl: false, alt: false };

describe('editorKeyAction maps the canvas keys', () => {
  it('nudges one template pixel per arrow, and ten with shift', () => {
    expect(editorKeyAction('ArrowLeft', plain)).toEqual({ type: 'nudge', dx: -NUDGE_PX, dy: 0 });
    expect(editorKeyAction('ArrowRight', plain)).toEqual({ type: 'nudge', dx: NUDGE_PX, dy: 0 });
    expect(editorKeyAction('ArrowUp', plain)).toEqual({ type: 'nudge', dx: 0, dy: -NUDGE_PX });
    expect(editorKeyAction('ArrowDown', plain)).toEqual({ type: 'nudge', dx: 0, dy: NUDGE_PX });
    expect(editorKeyAction('ArrowDown', { ...plain, shift: true })).toEqual({ type: 'nudge', dx: 0, dy: NUDGE_BIG_PX });
    // Pinned as numbers, not derived: if the constant moved, an assertion written as
    // `dx: NUDGE_BIG_PX` would move with it and the test would still pass.
    expect([NUDGE_PX, NUDGE_BIG_PX]).toEqual([1, 10]);
  });

  it('leaves arrows to the browser when a command key is held', () => {
    // Cmd+ArrowLeft is "back" and Ctrl+ArrowLeft is a word jump in some layouts. The
    // canvas is focusable, so swallowing either would be a regression the admin feels
    // as the page refusing to behave.
    expect(editorKeyAction('ArrowLeft', { ...plain, meta: true })).toBeNull();
    expect(editorKeyAction('ArrowLeft', { ...plain, ctrl: true })).toBeNull();
    expect(editorKeyAction('ArrowUp', { ...plain, alt: true })).toBeNull();
  });

  it('undoes with the platform chord and redoes with its shifted form', () => {
    expect(editorKeyAction('z', { ...plain, meta: true })).toEqual({ type: 'undo' });
    expect(editorKeyAction('z', { ...plain, ctrl: true })).toEqual({ type: 'undo' });
    expect(editorKeyAction('Z', { ...plain, meta: true, shift: true })).toEqual({ type: 'redo' });
    expect(editorKeyAction('z', { ...plain, meta: true, shift: true })).toEqual({ type: 'redo' });
    expect(editorKeyAction('y', { ...plain, ctrl: true })).toEqual({ type: 'redo' });
  });

  it('refuses the letter z on its own, and the chord with Option in it', () => {
    expect(editorKeyAction('z', plain)).toBeNull();
    expect(editorKeyAction('z', { ...plain, meta: true, alt: true })).toBeNull();
    // Cmd+Y is not an undo/redo chord in this app, and mapping it would shadow whatever
    // the browser or an IME wants it for.
    expect(editorKeyAction('y', { ...plain, meta: true })).toBeNull();
    expect(editorKeyAction('y', plain)).toBeNull();
  });

  it('deletes the selection and escapes it', () => {
    expect(editorKeyAction('Delete', plain)).toEqual({ type: 'deleteSelected' });
    expect(editorKeyAction('Backspace', plain)).toEqual({ type: 'deleteSelected' });
    expect(editorKeyAction('Escape', plain)).toEqual({ type: 'select', key: null });
  });

  it('names nothing else: letters, digits and space are not canvas commands', () => {
    for (const key of ['a', 'A', 'f', 'g', 'r', ' ', '1', 'Enter', 'Tab', 'Shift']) {
      expect(editorKeyAction(key, plain), key).toBeNull();
    }
  });
});

describe('the keys the map produces are the keys the reducer obeys', () => {
  /**
   * The seam between the two files, and the reason the map returns an `EditorAction`
   * rather than a verb: a chord that names an action the reducer ignores would be a
   * dead button no unit test of either side could see.
   */
  it('nudges, deletes and undoes through reduceEditor', () => {
    let state = reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' });
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown']) {
      state = reduceEditor(state, editorKeyAction(key, plain)!);
    }
    expect(state.slots[0]).toMatchObject({ x: 302, y: 401 });
    expect(state.past.length).toBe(3);

    state = reduceEditor(state, editorKeyAction('z', { ...plain, meta: true })!);
    expect(state.slots[0]).toMatchObject({ x: 302, y: 400 });

    state = reduceEditor(state, editorKeyAction('Delete', plain)!);
    expect(state.refusal?.reason).toMatch(/at least one contestant slot/);
    expect(state.slots).toHaveLength(1);

    const second = reduceEditor(state, { type: 'addSlot' });
    expect(reduceEditor(reduceEditor(second, { type: 'select', key: second.slots[1]._key }), editorKeyAction('Delete', plain)!).slots).toHaveLength(1);
  });

  it('escapes a selection without moving geometry', () => {
    const state = reduceEditor(reduceEditor(initialEditor([slot()], canvas), { type: 'select', key: 'a' }), editorKeyAction('Escape', plain)!);
    expect(state.selection).toEqual([]);
    expect(state.slots[0].x).toBe(300);
  });
});
