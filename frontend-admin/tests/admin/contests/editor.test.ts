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
import { initialEditor, reduceEditor, selectedKeys } from '@/lib/template-layout/editor';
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
