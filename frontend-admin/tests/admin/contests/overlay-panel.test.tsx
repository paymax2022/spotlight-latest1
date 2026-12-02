// @vitest-environment node
/**
 * The caption list an operator edits, and the face the console draws it in.
 *
 * Same runner constraint as the two canvas files: frontend-admin has no DOM in these tests
 * (see `editor.test.ts`'s header), so what a row *shows* is checked with `renderToStaticMarkup`
 * and what the page *wires* is pinned on source. That split is not a convenience here — the
 * claims most at risk in Task 12 are exactly the two kinds:
 *
 * - **one writer.** The panel edits the same rows the canvas drags. If it kept its own array,
 *   or built its own payload, the console would have two answers to "what are this template's
 *   captions" — the bug this whole arc has been removing, and `saveOverlays` replaces every
 *   row, so the second answer silently deletes the first;
 * - **one validator.** A typed value either lands in the row or the reducer refuses it and the
 *   panel keeps holding the characters. `fieldRefusal` (`overlay-editor.ts`) is the only place
 *   those rules live, which is what makes "the colour input's own guard rejects non-hex before
 *   the request goes out" true without the panel re-implementing the hex test;
 * - **one font.** The DOM draws the caption in the file the renderer rasterises, and a family
 *   declared twice — `next/font/google` and a local `@font-face` — is a family whose metrics
 *   depend on stylesheet order, so the console would be back to guessing.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import OverlayPanel, {
  OverlayRow,
  writeOverlayField,
  type OverlayPanelProps,
  type OverlayRowProps,
} from '../../../app/admin/voting/templates/OverlayPanel';
import {
  READ_ONLY_REASON,
  commitOverlayEditor,
  initialOverlayEditor,
  reduceOverlayEditor,
} from '@/lib/template-layout/overlay-editor';
import type { EditorOverlay, OverlayEditorState } from '@/lib/template-layout/overlay-editor';
import { OVERLAY_FONT_FAMILY, OVERLAY_LIMITS, overlayLabelFor } from '@/lib/template-layout/vendor/overlay-core';

const ADMIN = resolve(__dirname, '../../..');
const ROOT = resolve(ADMIN, '..');
const PANEL_SOURCE = readFileSync(resolve(ADMIN, 'app/admin/voting/templates/OverlayPanel.tsx'), 'utf8');
const PAGE = readFileSync(resolve(ADMIN, 'app/admin/voting/templates/page.tsx'), 'utf8');
const GLOBALS = readFileSync(resolve(ADMIN, 'app/globals.css'), 'utf8');
const LAYOUT = readFileSync(resolve(ADMIN, 'app/layout.tsx'), 'utf8');
const SYNC = readFileSync(resolve(ROOT, 'scripts/sync-template-layout.sh'), 'utf8');

const canvas = { width: 1080, height: 1350 };
const noop = () => {};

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

function panel(props: Partial<OverlayPanelProps> = {}) {
  return renderToStaticMarkup(
    <OverlayPanel state={state([overlay()])} onState={noop} onSave={noop} busy={false} {...props} />,
  );
}

function row(over: Partial<EditorOverlay> = {}, held: OverlayRowProps['held'] = {}) {
  return renderToStaticMarkup(
    <OverlayRow overlay={overlay(over)} held={held} onField={noop} onRemove={noop} />,
  );
}

/** The button element whose label is `text`, or '' when the panel renders no such button. */
function button(html: string, text: string): string {
  return html.split('</button>').find((chunk) => chunk.includes(text)) ?? '';
}

/** `slot-canvas-mount.test.ts:100`'s extractor, reused: the claim lives inside one function. */
function body(fn: string): string {
  const at = PAGE.indexOf(`function ${fn}(`);
  expect(at, `page.tsx has no function ${fn}`).toBeGreaterThan(-1);
  return PAGE.slice(at, PAGE.indexOf('\n  }', at));
}

describe('what the panel draws', () => {
  it('names the section by the rows it holds and offers the two writes', () => {
    const html = panel({ state: state([overlay(), overlay({ _key: 'b', label: 'Footer' })]) });
    expect(html).toContain('Text (2)');
    expect(html).toContain('Add text layer');
    expect(html).toContain('Save text layers');
  });

  it('shows an empty list as a choice, not a fault', () => {
    const html = panel({ state: state([]) });
    expect(html).toContain('Text (0)');
    // Unlike a slot template, a caption-less template is publishable: the compositor draws the
    // portrait from the frame and the slots alone. Warning about it would train admins to
    // "fix" a layout that is correct.
    expect(html).toMatch(/No text layers yet/i);
    expect(html).toMatch(/without captions/i);
  });

  /**
   * Not "the page mentions the columns" — the claim is that an admin can *see and edit* each
   * stored value, one labelled control per column, and that the bounds come from the vendored
   * numbers rather than from a copy that could drift.
   */
  it('gives every editable column its own control, bounded by the shared numbers', () => {
    const html = row();
    expect(html).toContain('data-overlay-row="a"');
    expect(html).toContain('placeholder="Layer name"');
    expect(html).toContain('value="Title"');
    expect(html).toContain('value="Big Brother"');
    expect(html).toContain('value="48"');
    expect(html).toContain('value="#ffffff"');
    expect(html).toContain('value="10"');
    expect(html).toContain(`min="${OVERLAY_LIMITS.fontSizeMin}"`);
    expect(html).toContain(`max="${OVERLAY_LIMITS.fontSizeMax}"`);
    expect(html).toContain(`min="${OVERLAY_LIMITS.zIndexMin}"`);
    expect(html).toContain(`max="${OVERLAY_LIMITS.zIndexMax}"`);
    // A controlled select renders its choice as `selected` on the option in static markup, which
    // is the only way to see here that the row, not a default, decides what is shown.
    expect(html).toMatch(/<option value="contest_title" selected="">/);
    expect(html).toMatch(/<option value="bold" selected="">/);
  });

  it('positions x and y on the canvas, and says so where the numbers would otherwise be', () => {
    const html = row();
    // An editable x/y pair beside a draggable box is the second source of geometry this arc
    // keeps deleting; the sentence is what stops the omission reading as an oversight.
    expect(html).not.toMatch(/placeholder="x"|placeholder="y"/);
    expect(html).toMatch(/[Dd]rag/);
  });

  it('says what each field type will pull in at render time, in the vendored words', () => {
    expect(row({ fieldType: 'vote_count' })).toContain(overlayLabelFor('vote_count'));
    expect(panel()).toContain(overlayLabelFor('contest_title'));
  });

  it('greys a published row and says why, in the studio’s own sentence', () => {
    const html = row({ locked: true });
    expect(html).toContain('data-locked="true"');
    expect(html).toContain(READ_ONLY_REASON);
    expect(html).toContain('disabled=""');
  });

  it('shows the refusal the reducer produced, verbatim, and nothing in its place otherwise', () => {
    const refusal = {
      key: 'a',
      reason: 'a colour must be a #rrggbb value — the renderer refuses anything else and draws white',
    };
    expect(panel({ state: state([overlay()], { refusal }) })).toContain(refusal.reason);
    expect(panel()).not.toContain(refusal.reason);
  });

  it('disables Save only while a write is in flight', () => {
    expect(button(panel({ busy: true }), 'Save text layers')).toContain('disabled=""');
    expect(button(panel({ busy: false }), 'Save text layers')).not.toContain('disabled=""');
  });

  it('offers Undo and Redo when the caption stack has steps, and neither when it is empty', () => {
    const typed = reduceOverlayEditor(state([overlay()]), { type: 'setField', key: 'a', field: 'fontSize', value: 60 });
    expect(button(panel({ state: typed }), 'Undo')).not.toContain('disabled=""');
    expect(button(panel({ state: typed }), 'Redo')).toContain('disabled=""');
    const undone = reduceOverlayEditor(typed, { type: 'undo' });
    expect(button(panel({ state: undone }), 'Undo')).toContain('disabled=""');
    expect(button(panel({ state: undone }), 'Redo')).not.toContain('disabled=""');
  });

  it('keeps Add live at the cap so the reducer can say the sentence it owns', () => {
    // Twelve rows is the writer's own ceiling. Disabling the button would swallow the refusal
    // the reducer produces for a 13th, and an admin who cannot ask cannot read why.
    const twelve = Array.from({ length: OVERLAY_LIMITS.maxRows }, (_, i) => overlay({ _key: `k${i}` }));
    expect(button(panel({ state: state(twelve) }), 'Add text layer')).not.toContain('disabled=""');
    expect(reduceOverlayEditor(state(twelve), { type: 'add' }).refusal?.reason)
      .toContain(String(OVERLAY_LIMITS.maxRows));
  });
});

describe('typing a value the rules refuse', () => {
  /**
   * The whole reason the panel holds a buffer: `setField` refuses rather than clamps, and a
   * controlled input driven straight from the row snaps back on every keystroke. No prefix of
   * `#ffd166` is a legal colour until the last character arrives, so without this the colour
   * could not be typed at all.
   */
  it('holds a half-typed colour and leaves the row on the value the writer would accept', () => {
    const start = state([overlay()]);
    const { next, held } = writeOverlayField(start, 'a', 'color', '#ff');
    expect(held).toBe('#ff');
    expect(next.overlays[0].color).toBe('#ffffff');
    expect(next.refusal?.key).toBe('a');
    expect(next.revision).toBe(start.revision);
    expect(next.past.length).toBe(0);
    expect(row({}, { color: '#ff' })).toContain('value="#ff"');
  });

  it('accepts the colour when the last character arrives, and stops holding it', () => {
    const { next, held } = writeOverlayField(state([overlay()]), 'a', 'color', '#FFD166');
    // Lower-cased because that is what `validateOverlays` stores and `toWireOverlay` sends: a
    // draft that kept the capitals would look dirty against its own saved row forever after.
    expect(next.overlays[0].color).toBe('#ffd166');
    expect(held).toBeNull();
    expect(next.refusal).toBeNull();
    expect(next.revision).toBe(1);
  });

  it('holds an over-long caption instead of truncating what the admin typed', () => {
    const long = 'x'.repeat(OVERLAY_LIMITS.contentMaxChars + 1);
    const { next, held } = writeOverlayField(state([overlay()]), 'a', 'content', long);
    expect(held).toBe(long);
    expect(next.overlays[0].content).toBe('Big Brother');
    expect(next.refusal?.reason).toContain(String(OVERLAY_LIMITS.contentMaxChars));
  });

  /**
   * The absence claim carries its write proof in the same case, or it would pass on a row that
   * rendered nothing at all: `value="Big Brother"` is that proof.
   */
  it('puts no maxLength on the caption, because silent truncation is what the refuse rule exists to avoid', () => {
    const html = row();
    expect(html).toContain('value="Big Brother"');
    expect(html).not.toMatch(/maxlength/i);
  });

  it('takes a size the moment it is legal again, and holds the one that is not', () => {
    const tooBig = writeOverlayField(state([overlay()]), 'a', 'fontSize', '800');
    expect(tooBig.held).toBe('800');
    expect(tooBig.next.overlays[0].fontSize).toBe(48);
    const legal = writeOverlayField(state([overlay()]), 'a', 'fontSize', '80');
    expect(legal.held).toBeNull();
    expect(legal.next.overlays[0].fontSize).toBe(80);
    expect(row({ fontSize: 48 }, { fontSize: '800' })).toContain('value="800"');
  });

  it('refuses a blank name, and holds it, so the row is never left unaddressable', () => {
    const { next, held } = writeOverlayField(state([overlay()]), 'a', 'label', '');
    expect(next.overlays[0].label).toBe('Title');
    expect(held).toBe('');
    expect(next.refusal?.reason).toContain('needs a name');
  });

  it('refuses a typed change on a published row before it looks at the value', () => {
    const { next, held } = writeOverlayField(state([overlay({ locked: true })]), 'a', 'color', '#00ff00');
    expect(next.refusal?.reason).toBe(READ_ONLY_REASON);
    expect(next.overlays[0].color).toBe('#ffffff');
    expect(held).toBe('#00ff00');
  });

  /**
   * The "one validator" claim, pinned as an absence: if the panel grew its own hex or length
   * test, the field's guard and the reducer's sentence could disagree — and the disagreement
   * would stay invisible until a save answered 400.
   */
  it('asks the reducer, never its own copy of the rules', () => {
    expect(PANEL_SOURCE).toMatch(/reduceOverlayEditor\(state, \{ type: 'setField', key, field, value \}\)/);
    expect(PANEL_SOURCE).toMatch(/next\.refusal\?\.key === key/);
    expect(PANEL_SOURCE).not.toMatch(/HEX_COLOR/);
    expect(PANEL_SOURCE).not.toMatch(/\.length > OVERLAY_LIMITS/);
    // `OVERLAY_LIMITS` may still appear — as the inputs' own min/max, which is a display bound,
    // not a decision. That is why the pin above is about comparing a length.
    expect(PANEL_SOURCE).toMatch(/OVERLAY_LIMITS\.fontSizeMin/);
  });

  it('adds and removes through the reducer, so the cap and the published-row lock apply', () => {
    expect(PANEL_SOURCE).toMatch(/reduceOverlayEditor\(state, \{ type: 'add' \}\)/);
    expect(PANEL_SOURCE).toMatch(/\{ type: 'select', key \}/);
    expect(PANEL_SOURCE).toMatch(/type: 'deleteSelected'/);
    // A row literal here would be a second set of DDL defaults to keep in sync, and a local
    // filter would delete a published caption the reducer would have refused to touch.
    expect(PANEL_SOURCE).not.toMatch(/_key: `ov-/);
    expect(PANEL_SOURCE).not.toMatch(/overlays\.filter\(\(o\) => o\._key !== key\)/);
  });

  it('publishes an accepted write to the preview queue and stays quiet about a refused one', () => {
    expect(PANEL_SOURCE).toMatch(/if \(next\.revision !== state\.revision\) onGestureEnd\?\.\(next\)/);
    expect(PANEL_SOURCE).toMatch(/onState\(next\)/);
  });
});

describe('the canvas and the panel edit the same drafts', () => {
  /** `slot-canvas-mount.test.ts` pins the same coupling for slots; this is its caption twin. */
  it('mounts the panel and writes through one handler', () => {
    expect(PAGE).toMatch(/import OverlayPanel/);
    expect(PAGE).toContain('<OverlayPanel');
    expect(PAGE).toMatch(/const writeOverlays = \(next: OverlayEditorState\) =>/);
    // Once, not twice: the canvas and the panel both get `writeOverlays`, so a drag and a
    // keystroke cannot drift into two different payload shapes.
    expect((PAGE.match(/setOverlayDrafts\(commitOverlayEditor\(/g) ?? []).length).toBe(1);
    expect(PAGE).toMatch(/setOverlayDrafts\(commitOverlayEditor\(next\)\)/);
    // Both surfaces get *that* handler, by name. Without these two lines the claim "one writer"
    // would be satisfied by a page that mounted the panel with its own setter and never called
    // the shared one — which is the bug in the shape it actually arrives at.
    expect((PAGE.match(/onState=\{writeOverlays\}/g) ?? []).length).toBe(1);
    expect((PAGE.match(/onOverlays=\{writeOverlays\}/g) ?? []).length).toBe(1);
    // A caption is a position in pixels, so a row with no size yet gets the sentence rather than
    // a silently missing section.
    expect(PAGE).toMatch(/before adding text layers/);
  });

  it('hands both surfaces the same merged state, assembled in the module its tests gate', () => {
    expect(PAGE).toMatch(/import \{ commitOverlayEditor, mergeOverlayCanvas \} from '@\/lib\/template-layout\/overlay-editor'/);
    expect(PAGE).not.toMatch(/function mergeOverlayCanvas/);
    expect(PAGE).toMatch(/const overlayViewState = \(t: ContestTemplate\)/);
    // Twice: the canvas and the panel. A third call site would be a third consumer of the same
    // view state, which is exactly the shape this arc keeps collapsing.
    expect((PAGE.match(/overlayViewState\(t\)/g) ?? []).length).toBe(2);
    expect(PAGE).toMatch(/overlays=\{overlayViewState\(t\)\}/);
    expect(PAGE).toMatch(/state=\{overlayViewState\(t\)\}/);
  });

  it('seeds the caption drafts from the row, and drops the view state with the row', () => {
    const opened = body('openTemplate');
    expect(opened).toContain('setOverlayDrafts(t.textOverlays.map(toOverlayDraft))');
    expect(opened).toContain('setOverlayEditor(null)');
  });

  /**
   * The reason this is a test and not a detail: `duplicate_contest_template` copies the caption
   * rows, but the duplicate response nests only the slots, so `copy.textOverlays` is empty for a
   * copy that is not. Seeding from it would show an empty list over real rows — and Save replaces
   * all of them, so the admin's first save would delete the captions they had just copied.
   *
   * The read also has to land *before* the page moves to the copy. A caption read that throws
   * while `expandedId` already names the new row leaves the previous template's drafts on screen
   * pointed at the copy, which is the same bug in the other direction.
   */
  it('re-reads the captions a duplicate copied before it moves to the copy', () => {
    const dup = body('runDuplicate');
    const fetched = dup.indexOf('getContestTemplate(copy.id)');
    const expanded = dup.indexOf('setExpandedId(copy.id)');
    expect(fetched, 'the duplicate must read the captions it copied').toBeGreaterThan(-1);
    expect(expanded).toBeGreaterThan(-1);
    expect(fetched, 'read the captions before the page moves to the copy').toBeLessThan(expanded);
    expect(dup).toContain('setOverlayDrafts(fresh.textOverlays.map(toOverlayDraft))');
    expect(dup).toContain('setSlotDrafts(slots.map(toDraft))');
    expect(dup).toMatch(/setOverlayEditor\(null\)/);
  });

  it('refreshes the captions after a studio write, the way it refreshes the slots', () => {
    const refresh = body('refreshStudioRow');
    expect(refresh).toContain('setSlotDrafts(fresh.slots.map(toDraft))');
    expect(refresh).toContain('setOverlayDrafts(fresh.textOverlays.map(toOverlayDraft))');
  });

  it('sends the whole list through the replace-all call and answers with the server’s sentence', () => {
    const saved = body('saveOverlays');
    expect(saved).toContain('replaceTemplateOverlays(t.id, overlayDrafts)');
    expect(saved).toContain('setBusy(true)');
    expect(saved).toContain('e instanceof Error ? e.message');
    expect(saved).toContain('await loadTemplates()');
    // No third mapper: `toWireOverlay` is the boundary that owns the nine columns, and a second
    // `({ _key, id, ...rest })` trim in this page is a second shape to keep in sync. B1 pinned
    // the count at 2 (`slot-canvas-mount.test.ts:120`) and the caption path must not raise it.
    expect((PAGE.match(/_key, id, \.\.\.rest/g) ?? []).length).toBe(2);
  });

  /**
   * `commitOverlayEditor` drops `locked`, which `toEditorOverlay` re-derives from the template row
   * on every render — the same round-trip `mergeCanvas` documents for a slot. The drafts keep
   * `_key` and `id` because the list keys rows by the first and `toWireOverlay` ignores both.
   */
  it('strips the canvas-only field before the drafts become a payload', () => {
    const drafts = commitOverlayEditor(state([overlay(), overlay({ _key: 'b', locked: true })]));
    expect(Object.keys(drafts[0]).sort()).toEqual([
      '_key', 'color', 'content', 'fieldType', 'fontSize', 'fontWeight', 'id', 'label', 'x', 'y', 'zIndex',
    ]);
    expect(drafts.every((d) => !('locked' in d))).toBe(true);
  });

  it('locks the caption rows by the rule the panel and the studio panel already use', () => {
    expect((PAGE.match(/locked:\s*t\.status !== 'draft'/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('carries the unsaved captions into the preview, from both gesture paths', () => {
    const queued = body('queueOverlayPreview');
    expect(queued).toMatch(/if \(!file\) return/);
    expect(queued).toContain('overlaysJsonForPreview(commitOverlayEditor(next))');
    expect(queued).toMatch(/clearTimeout\(previewTimer\.current\)[\s\S]*setTimeout\(/);
    // A slot drag re-previews with the captions as they now stand: sending only `slotsJson` would
    // make the route read the *stored* rows, so moving a face box would appear to erase the
    // caption the admin is typing.
    expect(body('queueCanvasPreview')).toContain('overlaysJsonForPreview(overlayDrafts)');
    const run = body('runPreview');
    expect(run).toContain('overlaysJson?: string');
    expect(run).toMatch(/previewContestTemplate\(t\.id, \{[\s\S]*?overlaysJson,/);
    expect(PAGE).toMatch(/onOverlayGestureEnd=\{\(next\) => queueOverlayPreview\(t, next\)\}/);
    // Three arms, two queue functions, and no two pointing at the same one by accident: the note
    // above is that `onGestureEnd=` is also a suffix of `onOverlayGestureEnd=`, so the slot arm is
    // pinned by its own queue function rather than by the shape of the assignment.
    expect(PAGE).toMatch(/onGestureEnd=\{\(next\) => queueOverlayPreview\(t, next\)\}/);
    expect(PAGE).toMatch(/onGestureEnd=\{\(next\) => queueCanvasPreview\(t, next\)\}/);
  });
});

describe('the console draws the font the renderer ships', () => {
  /**
   * Spec D6's last sentence: the admin loads the same file via `@font-face` so the DOM metrics
   * match the raster. The range is the variable axis of the shipped file (`fvar` and `gvar` are
   * both in its table directory), and Task 4's probe inside the built image is what makes the
   * range meaningful rather than decorative: `fc-match "Kumbh Sans:bold"` answered
   * `KumbhSans.ttf: "Kumbh Sans" "Bold"` and the ink came out 10,487 normal against 16,057
   * bold, so the console must be able to draw the weight the portrait will get.
   */
  it('declares the shipped file as the family the overlay asks for', () => {
    const face = faces().find((f) => f.includes('KumbhSans.ttf')) ?? '';
    expect(face).toContain("font-family: 'Kumbh Sans'");
    expect(face).toContain("url('/assets/fonts/KumbhSans.ttf')");
    expect(face).toContain('font-weight: 100 900');
    expect(face).toContain('font-display: swap');
    // The name is what couples the two sides. Reading the declared name back, rather than
    // retyping it, proves the SVG's family stack resolves to this face.
    const declared = face.match(/font-family:\s*'([^']+)'/)?.[1] ?? '';
    expect(OVERLAY_FONT_FAMILY).toContain(`"${declared}"`);
  });

  /**
   * One family, one face. `next/font/google` emits its own `@font-face` for the same family name;
   * with both in the document, which glyphs a caption gets depends on stylesheet order, and "the
   * DOM metrics match the render" stops being a claim anyone can check.
   */
  it('does not declare the family twice', () => {
    expect(LAYOUT).not.toContain('next/font/google');
    expect(faces().filter((f) => /font-family:\s*'Kumbh Sans'/.test(f)).length).toBe(1);
    // The name the console applies to its own UI has to survive that removal, or every page
    // quietly falls back to system-ui while only the canvas keeps the authored face.
    expect(GLOBALS).toMatch(/body\s*\{[^}]*font-family: 'Kumbh Sans'/);
  });

  /**
   * Byte identity, not a matching file name: the point of copying rather than re-downloading is
   * that the two services draw the same outlines, and the licence has to travel with the copy.
   */
  it('ships the renderer’s own bytes, licence and all', () => {
    const pairs = [['KumbhSans.ttf', 'font'], ['OFL.txt', 'licence']] as const;
    for (const [name, what] of pairs) {
      const admin = resolve(ADMIN, 'public/assets/fonts', name);
      const web = resolve(ROOT, 'frontend-web/public/assets/fonts', name);
      expect(existsSync(web), `frontend-web is missing its ${what}`).toBe(true);
      expect(existsSync(admin), `frontend-admin is missing its ${what}`).toBe(true);
      const a = readFileSync(admin);
      const w = readFileSync(web);
      expect(a.length, `${what} is empty`).toBeGreaterThan(0);
      expect(createHash('sha256').update(a).digest('hex'), `${what} drift`)
        .toBe(createHash('sha256').update(w).digest('hex'));
    }
  });

  it('copies the font in the script that copies the rules, so neither side drifts quietly', () => {
    expect(SYNC).toContain('KumbhSans.ttf');
    expect(SYNC).toContain('OFL.txt');
    expect(SYNC).toContain('frontend-admin/public/assets/fonts');
    expect(SYNC).toMatch(/cmp/);
  });
});

function faces(): string[] {
  return GLOBALS.match(/@font-face\s*\{[^}]*\}/g) ?? [];
}
