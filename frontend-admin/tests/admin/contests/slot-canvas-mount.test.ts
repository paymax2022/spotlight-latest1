// @vitest-environment node
/**
 * The canvas must be the thing that edits the same drafts the form does.
 *
 * Two sources of slot geometry in one screen is exactly the bug this arc keeps
 * finding, and a reviewer cannot see the difference between `SlotCanvas` existing
 * and `SlotCanvas` being mounted. A static render cannot answer it either: the
 * page is 808 lines of effects and service calls, and jsdom cannot start here
 * (see editor.test.ts's header). So the mount is pinned on source, the way
 * `template-layout-sync.test.ts:16` pins the vendored module — reading the file
 * is the cheapest check that still sees intent.
 *
 * What each pin is really guarding:
 * - the canvas replaces the dead preview rather than sitting beside it, because a
 *   second box over the same template is the disagreement D1 exists to prevent;
 * - geometry leaves through `slotDrafts`, because that array is what `saveSlots`
 *   sends and a canvas with its own payload would be a second writer;
 * - the projection is guarded by the row's size, because `projectToScreen` raises
 *   where the old preview just drew nothing.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(resolve(__dirname, '../../../app/admin/voting/templates/page.tsx'), 'utf8');

describe('the canvas is mounted in place of the dead preview', () => {
  it('imports and renders SlotCanvas', () => {
    expect(PAGE).toMatch(/import\s+SlotCanvas/);
    expect(PAGE).toContain('<SlotCanvas');
  });

  it('no longer draws pointer-events:none boxes over the template', () => {
    expect(PAGE).not.toContain("pointerEvents: 'none'");
  });

  it('writes committed gestures back through slotDrafts', () => {
    expect(PAGE).toContain('commitEditor');
    // Not `toMatch(/setSlotDrafts\(/)`: the page already called it seven times at
    // HEAD, so the assertion would pass with the canvas wired to nothing. What has
    // to exist is the *coupling* — a gesture's output feeding the array `saveSlots`
    // sends.
    expect(PAGE).toMatch(/setSlotDrafts\(commitEditor\(/);
  });

  it('gives the grid columns an editor, which they never had', () => {
    expect(PAGE).toMatch(/'slotOrder',\s*'x',\s*'y',\s*'width',\s*'height',\s*'rotation',\s*'zIndex',\s*'scale',\s*'borderRadius',\s*'opacity',\s*'gridSize'/);
    // `snapToGrid` existed once at HEAD too, in `newDraft`, so "the page mentions
    // the column" was true before this task. The claim is that an admin can change
    // it, which is the handler.
    expect(PAGE).toMatch(/updateSlot\(s\._key, 'snapToGrid'/);
  });

  /**
   * Not "the page contains a width check" — the guard has to sit in front of the
   * mount, which is the only place the throw can happen.
   */
  it('refuses to mount over a row the projection cannot size', () => {
    const at = PAGE.indexOf('<SlotCanvas');
    expect(at).toBeGreaterThan(-1);
    const guard = PAGE.slice(Math.max(0, at - 320), at);
    expect(guard).toContain('t.width > 0');
    expect(guard).toContain('t.height > 0');
  });

  /** Studio rule D6, expressed once: the panel greyes a published row and the canvas must refuse to move it. */
  it('locks the canvas by the same rule the studio panel uses', () => {
    expect(PAGE).toMatch(/locked:\s*t\.status !== 'draft'/);
  });

  /** Selection and history are per-row view state; `mergeCanvas` cannot fix a selection that names keys from another template. */
  it('drops the canvas view state when the admin moves to another row', () => {
    expect((PAGE.match(/setCanvasEditor\(null\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  /**
   * Task 9b moved the assembly of the canvas's render state into the module, because the ratio
   * lock is view-only and `commitEditor` strips it from the drafts: a local `{ ...base, slots }`
   * silently forgot the flag, and only a function the suite can call could see that. This pin
   * keeps the page from growing a second, ungated copy back.
   */
  it('takes that merge from the module whose tests gate it', () => {
    expect(PAGE).toMatch(/import \{ commitEditor, mergeCanvas \} from '@\/lib\/template-layout\/editor'/);
    expect(PAGE).not.toMatch(/function mergeCanvas/);
  });
});

/**
 * Task 11: a gesture must re-render the composite.
 *
 * The reason this is pinned on source rather than by clicking a box is the same
 * reason the mount above is: the behaviour lives in which function the page calls,
 * and jsdom cannot start in this package. What is checked is not "the page mentions
 * a preview" — it mentioned one from the first commit — but that the canvas's own
 * settle handler reaches the request, that the request carries the draft, and that
 * the draft is built by the save payload's mapper instead of a second literal list
 * that could drift from it.
 */
describe('the canvas re-previews the unsaved layout when a gesture settles', () => {
  const body = (fn: string) => {
    const at = PAGE.indexOf(`function ${fn}(`);
    expect(at).toBeGreaterThan(-1);
    return PAGE.slice(at, PAGE.indexOf('\n  }', at));
  };

  it('wires onGestureEnd to the preview queue instead of a comment', () => {
    expect(PAGE).toMatch(/onGestureEnd=\{\(next\)\s*=>\s*queueCanvasPreview\(t, next\)\}/);
    expect(PAGE).not.toContain('Task 11 renders this draft here');
  });

  it('sends the draft through the save payload mapper, not a second one', () => {
    const queued = body('queueCanvasPreview');
    expect(queued).toContain('slotsJsonForPreview(commitEditor(next))');
    // The preview path builds no object literal of its own: no `_key` appears in the
    // function, because stripping it is `toWireSlot`'s job. Two `({ _key, id, ...rest
    // })` trims exist in the page (361, 458) and both were there before this task —
    // measured against `git show HEAD:…`, which also printed 2 — so the count pinning
    // here is that a third mapper did not arrive with the preview.
    expect(queued).not.toContain('_key');
    expect((PAGE.match(/_key, id, \.\.\.rest/g) ?? []).length).toBe(2);
  });

  it('coalesces a burst into the newest request and refuses to send one without a sample', () => {
    const queued = body('queueCanvasPreview');
    expect(queued).toMatch(/if \(!file\) return/);
    expect(queued).toMatch(/clearTimeout\(previewTimer\.current\)[\s\S]*setTimeout\(/);
    expect(PAGE).toMatch(/const CANVAS_PREVIEW_DEBOUNCE_MS = 600/);
  });

  it('holds the request with the studio token and drops the row state with the row', () => {
    expect(body('runPreview')).toContain('slotsJson?: string');
    expect(body('runPreview')).toContain('previewSample.current = file;');
    expect(body('runPreview')).toMatch(/previewContestTemplate\(t\.id, \{[\s\S]*?slotsJson,/);
    // Opening another row must not leave a pointer-up aimed at the row it closed,
    // and an unmount must not leave a timer behind that previews nothing.
    expect(body('openTemplate')).toContain('previewSample.current = null');
    expect(body('openTemplate')).toContain('clearTimeout(previewTimer.current)');
    expect(PAGE).toMatch(/useEffect\(\(\) => \(\) => \{\n\s*if \(previewTimer\.current\) clearTimeout\(previewTimer\.current\);/);
  });
});
