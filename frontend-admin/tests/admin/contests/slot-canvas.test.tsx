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
import SlotCanvas from '../../../app/admin/voting/templates/SlotCanvas';
import { initialEditor, reduceEditor } from '@/lib/template-layout/editor';
import type { EditorSlot } from '@/lib/template-layout/types';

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
});
