// @vitest-environment node
/**
 * What the overlay layer draws, and where the pointer goes when it lands on a caption.
 *
 * The same runner constraint as `slot-canvas.test.tsx`: frontend-admin has no DOM in these
 * tests (see `editor.test.ts`'s header), so the component is rendered with
 * `renderToStaticMarkup` and the gesture plumbing is pinned on source. B1 set that split —
 * drawn output is behaviour, pointer arithmetic is a call-site claim — and the plan's
 * "(jsdom)" for this file is not available here, so the file follows the idiom that runs
 * rather than the one that would read better.
 *
 * What is genuinely at risk, and what each case is therefore about:
 *
 * - the caption is drawn in *template* units inside a viewBox sized to the canvas, which is
 *   what makes it scale with the preview column instead of lying about its size;
 * - the guide shows the **baseline**, because that is what `y` means — a box around the glyphs
 *   would be wrong by a descender, and a guide that disagrees with the reducer's clamp is a
 *   second answer to "where does this caption end";
 * - only the truth is drawn: an empty caption has no glyphs (the renderer drops the row) but
 *   still has a box to grab, and a legacy row with an unusable colour is drawn in the
 *   substitution the renderer uses, not in the author's string;
 * - paint order matches the render, so a layer the admin sees on top is a layer that renders
 *   on top;
 * - the layer never steals a pointer from the slot under it, and never reaches into the slot
 *   reducer — two states, one canvas, one gesture each.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import SlotCanvas from '../../../app/admin/voting/templates/SlotCanvas';
import OverlayLayer, { type OverlayLayerProps } from '../../../app/admin/voting/templates/OverlayLayer';
import {
  READ_ONLY_REASON,
  initialOverlayEditor,
  overlayEmBox,
  overlayPaintOrder,
  reduceOverlayEditor,
} from '@/lib/template-layout/overlay-editor';
import type { EditorOverlay, OverlayEditorState } from '@/lib/template-layout/overlay-editor';
import { initialEditor } from '@/lib/template-layout/editor';
import { OVERLAY_FONT_FAMILY } from '@/lib/template-layout/vendor/overlay-core';

const OVERLAY_SOURCE = readFileSync(resolve(__dirname, '../../../app/admin/voting/templates/OverlayLayer.tsx'), 'utf8');
const SLOT_SOURCE = readFileSync(resolve(__dirname, '../../../app/admin/voting/templates/SlotCanvas.tsx'), 'utf8');

const canvas = { width: 1080, height: 1350 };

function overlay(over: Partial<EditorOverlay> = {}): EditorOverlay {
  return {
    _key: 'a', id: '11111111-1111-4111-8111-111111111111',
    label: 'Title', fieldType: 'contest_title', content: 'Big Brother',
    x: 100, y: 200, fontSize: 48, fontWeight: 'bold', color: '#ffffff', zIndex: 10,
    locked: false,
    ...over,
  };
}

const state = (overlays: EditorOverlay[], over: Partial<OverlayEditorState> = {}): OverlayEditorState => ({
  ...initialOverlayEditor(overlays, canvas),
  ...over,
});

/** The canvas hands down its own mapping, so one rect is measured for slots and captions. */
const project = () => ({ left: 0, top: 0 });

const noop = () => {};

function layer(props: Partial<OverlayLayerProps> = {}) {
  return renderToStaticMarkup(
    <OverlayLayer state={state([overlay()])} project={project} onState={noop} onGestureEnd={noop} {...props} />,
  );
}

/** Attribute values come back from React with `&quot;`, which is the browser's problem to undo. */
const unescaped = (html: string) => html.replace(/&quot;/g, '"');

/** The integration claim: the layer is mounted by the canvas, in the canvas's own frame. */
function canvasWith(overlays: OverlayEditorState | null) {
  return renderToStaticMarkup(
    <SlotCanvas
      state={initialEditor([], canvas)}
      onState={noop}
      templateName="Winter"
      templateUrl="https://cdn/t.png"
      backdropUrl={null}
      refreshing={false}
      onGestureEnd={noop}
      overlays={overlays}
      onOverlays={noop}
      onOverlayGestureEnd={noop}
    />,
  );
}

describe('OverlayLayer draws a caption the way the renderer will', () => {
  it('draws in template units inside a viewBox sized to the canvas', () => {
    const html = layer();
    expect(html).toContain('viewBox="0 0 1080 1350"');
    expect(html).toContain('x="100"');
    expect(html).toContain('y="200"');
    expect(html).toContain('font-size="48"');
    expect(html).toContain('>Big Brother<');
  });

  /**
   * The scale claim, tested rather than asserted in prose: the numbers written into the
   * document are the column's, so a template px is one user unit and the frame's CSS size is
   * the only scale factor. `preserveAspectRatio="none"` is what makes the guide and the glyphs
   * share one mapping even when the frame is a rounding hair off the aspect.
   */
  it('keeps the viewBox equal to the canvas when the canvas changes', () => {
    const tall = initialOverlayEditor([overlay()], { width: 720, height: 1280 });
    const html = renderToStaticMarkup(<OverlayLayer state={tall} project={project} onState={noop} onGestureEnd={noop} />);
    expect(html).toContain('viewBox="0 0 720 1280"');
    expect(html).toContain('font-size="48"');
    expect(html).toContain('preserveAspectRatio="none"');
  });

  /** The same constant the compositor interpolates, not a second list of family names. */
  it('asks for the family the compositor asks for, so the preview is the same shape', () => {
    expect(unescaped(layer())).toContain(`font-family="${OVERLAY_FONT_FAMILY}"`);
  });

  /**
   * The whole point of the guide: `y` is the baseline, so the box the admin grabs sits one em
   * *above* it, and the rule is drawn on it. Pinned against `overlayEmBox` so the guide cannot
   * drift from the rectangle `drag` clamps.
   */
  it('draws the em-box guide above the baseline and the rule on it', () => {
    const html = layer();
    const em = overlayEmBox(overlay());
    expect(em).toEqual({ left: 100, top: 152, width: 48, height: 48 });
    expect(html).toMatch(new RegExp(`data-overlay-guide="a"[^>]*y="${em.top}"`));
    expect(html).toMatch(new RegExp(`data-overlay-guide="a"[^>]*height="${em.height}"`));
    expect(html).toMatch(/data-baseline="a"[^>]*y1="200"[^>]*y2="200"/);
  });

  it('marks the selection, and gives an unselected row no highlight', () => {
    expect(layer({ state: state([overlay()], { selection: ['a'] }) })).toContain('data-selected="true"');
    expect(layer()).not.toContain('data-selected="true"');
  });

  /**
   * A row whose content is blank draws no glyphs — the renderer drops it, and Task 8 proved the
   * preview draws nothing for it. The console must show the same nothing, over a box that is
   * still grabbable, or `+ Layer` creates a layer the admin cannot find.
   */
  it('keeps the guide for an empty caption but draws no glyphs for it', () => {
    const html = layer({ state: state([overlay({ content: '' })]) });
    expect(html).not.toContain('data-overlay-text');
    expect(html).toContain('data-overlay-guide="a"');
    expect(html).toContain('nothing to draw');
  });

  /** The renderer substitutes `#FFFFFF` for a fill it does not trust; the canvas shows that. */
  it('draws the colour the renderer would, not the string a legacy row holds', () => {
    expect(layer({ state: state([overlay({ color: '#ffd166' })]) })).toContain('fill="#ffd166"');
    expect(layer({ state: state([overlay({ color: '#f00' })]) })).toContain('fill="#FFFFFF"');
    // The same claim as a source pin, because the guard is the security property: an untrusted
    // string must never reach an attribute, and `#f00` above is only proof for one bad value.
    expect(OVERLAY_SOURCE).toMatch(/HEX_COLOR\.test/);
  });

  /**
   * The preview route sorts rows by `z_index` before compositing them, and so does the
   * compositor (`imageCompositor.ts:528`), so a canvas that painted in array order would show
   * the opposite stacking to the portrait. The fixture is deliberately out of order.
   */
  it('paints in z order, whatever order the rows arrived in', () => {
    const rows = [overlay({ _key: 'top', zIndex: 40, label: 'Later' }), overlay({ _key: 'under', zIndex: 5, label: 'First' })];
    expect(overlayPaintOrder(rows).map((o) => o._key)).toEqual(['under', 'top']);
    const html = layer({ state: state(rows) });
    expect(html.indexOf('data-overlay="under"')).toBeLessThan(html.indexOf('data-overlay="top"'));
  });

  /** Studio rule D6: a published caption is shown, not grabbed, and the reason is on screen. */
  it('renders a published caption non-draggable and says why', () => {
    const html = layer({ state: state([overlay({ locked: true })]) });
    expect(html).toContain('data-locked="true"');
    expect(html).toContain('cursor:not-allowed');
    expect(html).toContain(READ_ONLY_REASON);
    expect(html).not.toContain('cursor:move');
  });
});

describe('SlotCanvas carries the overlay layer', () => {
  it('draws nothing for overlays when the caller has no overlay state', () => {
    expect(canvasWith(null)).not.toContain('data-overlay-layer');
  });

  it('draws the caption inside the same frame the slots live in', () => {
    const html = canvasWith(state([overlay()]));
    expect(html).toContain('data-testid="slot-canvas"');
    expect(html).toContain('data-overlay-layer');
    expect(html).toContain('>Big Brother<');
    expect(html.indexOf('data-testid="slot-canvas"')).toBeLessThan(html.indexOf('data-overlay-layer'));
  });

  /** B1's mount passes no overlay props at all; the defaults have to be inert, not undefined-crashing. */
  it('is optional, so the existing call sites render unchanged', () => {
    const html = renderToStaticMarkup(
      <SlotCanvas state={initialEditor([], canvas)} onState={noop} templateName="Winter" templateUrl="https://cdn/t.png" backdropUrl={null} refreshing={false} onGestureEnd={noop} />,
    );
    expect(html).toContain('data-testid="slot-canvas"');
    expect(html).not.toContain('data-overlay-layer');
  });

  /**
   * The overlay refusal is the banner the admin needs when a panel field is rejected, and it is
   * the second state's sentence — a canvas that only ever printed the slot editor's refusal would
   * make a caption guard silently unreportable.
   */
  it('surfaces the overlay refusal sentence verbatim', () => {
    const html = canvasWith(state([overlay()], { refusal: { key: 'a', reason: 'a colour must be a #rrggbb value' } }));
    expect(html).toContain('data-testid="overlay-refusal"');
    expect(html).toContain('a colour must be a #rrggbb value');
  });
});

/**
 * The pointer plumbing, pinned as text.
 *
 * Not because the shape is clever — because firing a pointer sequence needs a DOM this runner
 * does not have, and the alternative is leaving the layer's only interaction ungated. The rules
 * themselves are the module's (`selectOnGrab` for which grab reselects, `reduceOverlayEditor` for
 * what a drag does), which is what makes the lines below the whole risk.
 */
describe('a caption grab drives the overlay reducer and nothing else', () => {
  it('takes the pointer, and does not let the slot underneath have the event', () => {
    expect(OVERLAY_SOURCE).toMatch(/ev\.stopPropagation\(\)/);
    expect(OVERLAY_SOURCE).toMatch(/setPointerCapture\?\.\(ev\.pointerId\)/);
    // The svg itself must be transparent to the pointer, or a full-canvas layer would sit over
    // every slot and B1's drag would stop working the moment a template had a caption.
    expect(OVERLAY_SOURCE).toMatch(/height: '100%', pointerEvents: 'none'/);
  });

  it('asks the module which grab changes the selection', () => {
    expect(OVERLAY_SOURCE).toMatch(/selectOnGrab\(state\.selection, key, ev\.shiftKey\)/);
    expect(OVERLAY_SOURCE).toMatch(/if \(grab\) apply\(reduceOverlayEditor\(state, grab\)\)/);
  });

  it('measures the drag from the gesture origin, never from the last sample', () => {
    expect(OVERLAY_SOURCE).toMatch(/start\.current = at/);
    expect(OVERLAY_SOURCE).toMatch(/origin\.current = latest\.current/);
    expect(OVERLAY_SOURCE).toMatch(/at\.left - start\.current\.left/);
    expect(OVERLAY_SOURCE).toMatch(/reduceOverlayEditor\(origin\.current, \{ type: 'drag'/);
    expect(OVERLAY_SOURCE).not.toMatch(/reduceOverlayEditor\(latest\.current/);
  });

  it('publishes the result on release so the composite preview refreshes', () => {
    expect(OVERLAY_SOURCE).toMatch(/onGestureEnd\(latest\.current\)/);
    expect(OVERLAY_SOURCE).toMatch(/last\.current = null/);
  });

  /** A published row has no gesture to begin, so it must not arm one either. */
  it('refuses to begin a gesture on a locked row', () => {
    expect(OVERLAY_SOURCE).toMatch(/onPointerDown=\{editable \? \(ev/);
    expect(OVERLAY_SOURCE).toMatch(/begin\(ev, o\._key\)/);
  });

  /** The empty state must not swallow the frame's own pointer handlers. */
  it('is inert with no rows, and stays out of the slot reducer', () => {
    expect(layer({ state: state([]) })).toContain('data-overlay-layer');
    expect(layer({ state: state([]) })).not.toContain('data-overlay=');
    expect(OVERLAY_SOURCE).not.toMatch(/reduceEditor\(/);
    // Pinned as a call and an import, not the word: the header explains the shared idea by naming
    // `projectToScreen`, and a prose match would make this case unfixable except by worse prose.
    expect(OVERLAY_SOURCE).not.toMatch(/projectToScreen\(/);
    expect(OVERLAY_SOURCE).not.toMatch(/template-layout\/vendor\/layout-core/);
    expect(SLOT_SOURCE).not.toMatch(/reduceOverlayEditor\(/);
  });

  /** The layer maps nothing: the frame's padding-box mapping is handed down, so one rect is measured for both. */
  it('reuses the canvas projection', () => {
    expect(OVERLAY_SOURCE).toMatch(/project\(ev\)/);
    expect(SLOT_SOURCE).toMatch(/project=\{toTemplatePx\}/);
    expect(SLOT_SOURCE).toMatch(/<OverlayLayer/);
  });
});

/** The panel's writes must be the thing that changes the drawing, with no page-level glue. */
describe('the panel path', () => {
  it('reduces a field edit through the module, so the guard runs before the request', () => {
    const s = reduceOverlayEditor(
      reduceOverlayEditor(state([overlay()]), { type: 'select', key: 'a' }),
      { type: 'setField', key: 'a', field: 'content', value: 'Renamed' },
    );
    expect(s.overlays[0].content).toBe('Renamed');
    expect(layer({ state: s })).toContain('>Renamed<');
  });
});
