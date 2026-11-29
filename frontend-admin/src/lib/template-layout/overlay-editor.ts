/**
 * The text-layer canvas, as a function — the overlay sibling of `editor.ts`.
 *
 * Overlays get their own reducer rather than new cases in `reduceEditor` because the two
 * objects are edited differently: a slot is moved and resized, and its rectangle is the thing
 * being authored; an overlay is moved and *typed*, and its rectangle is derived from
 * `font_size`, so resize handles would either fake a size or fight it. Two small states over
 * one canvas also keeps every gesture B1 already gated untouched.
 *
 * The one thing this adds over the slot editor is `setField`: the layer panel's inputs write
 * through here, so the rules the writer enforces (`frontend-web/src/server/template-studio/
 * overlays.ts`, `validateOverlays`) are applied by the same code path that produces the draft,
 * which is what lets Task 12's colour guard exist without a DOM.
 *
 * `x`/`y` are the DDL's meaning, which is SVG's: `y` is the baseline, not the top of the box
 * (`imageCompositor.ts:424-432` emits `<text x y>` with no `dominant-baseline`). Everything
 * below follows from that, including why a caption's box is one em *above* its `y`.
 *
 * Units: template pixels, as in `editor.ts`. The pointer-to-template conversion lives in the
 * canvas, so resizing the preview column changes nothing here.
 */
import { clampBox } from './vendor/layout-core';
import type { CanvasSize, TemplateBox } from './vendor/layout-core';
import { HEX_COLOR, OVERLAY_FIELD_TYPES, OVERLAY_FONT_WEIGHTS, OVERLAY_LIMITS } from './vendor/overlay-core';
import type { OverlayFieldType, OverlayFontWeight } from './vendor/overlay-core';
import type { SelectAction } from './types';
import type { TemplateTextOverlayInput } from '@/services/contestTemplatesService';

/** Same depth as `HISTORY_LIMIT` in `editor.ts` for the same reason: one gesture per entry,
 *  an array of a dozen short rows each, so fifty is kilobytes and a stray click must not
 *  cost the admin an hour of captioning. The two stacks are deliberately separate — undoing a
 *  caption drag must not undo a slot move the admin made before it. */
const HISTORY_LIMIT = 50;

/**
 * `TemplateTextOverlayInput` plus the two fields the canvas needs and the table does not have:
 * a React key, and the fact that says a row may not be edited (studio rule D6). `id` is
 * optional because a row the admin just added has no server row to point at. Mirrors
 * `EditorSlot` (`types.ts:15-24`).
 */
export type EditorOverlay = TemplateTextOverlayInput & {
  id?: string;
  _key: string;
  locked: boolean;
};

/**
 * What the page stores after a gesture: an `EditorOverlay` minus the field the canvas invented.
 * Structurally a `TemplateTextOverlayInput` with two extras, so it is assignable to the arrays
 * `replaceTemplateOverlays` and `overlaysJsonForPreview` take — and `toWireOverlay`
 * (`contestTemplatesService.ts:401`) lists the nine columns literally, which is what stops
 * `_key` reaching a replace-all body. `_key` stays because the layer list keys its rows by it,
 * exactly as `CommittedSlot` keeps it for slots.
 */
export type CommittedOverlay = Omit<EditorOverlay, 'locked'>;

export interface OverlayEditorState {
  overlays: EditorOverlay[];
  canvas: CanvasSize;
  /** Selection order is the order it was made; the last entry is the anchor. */
  selection: string[];
  /**
   * The rule that stopped the last gesture, for the console to show verbatim. `key` is the row
   * the banner should point at, or `null` for a refusal about the set rather than a row —
   * the layer cap has no row to highlight, because the row it would have created does not exist.
   */
  refusal: { key: string | null; reason: string } | null;
  /** Counts committed gestures; drives the debounced composite preview. */
  revision: number;
  past: EditorOverlay[][];
  future: EditorOverlay[][];
}

/** The panel's editable columns. `x`/`y` are absent on purpose: a caption moves by being dragged. */
export type OverlayField = 'label' | 'fieldType' | 'content' | 'fontSize' | 'fontWeight' | 'color' | 'zIndex';

export type OverlayAction =
  /** The one action shared with the slot canvas, and the reason `selectOnGrab` is typed apart. */
  | SelectAction
  | { type: 'drag'; delta: { left: number; top: number } }
  | { type: 'setField'; key: string; field: OverlayField; value: string | number }
  | { type: 'add' }
  | { type: 'deleteSelected' }
  | { type: 'undo' }
  | { type: 'redo' };

export function initialOverlayEditor(overlays: EditorOverlay[], canvas: CanvasSize): OverlayEditorState {
  return { overlays, canvas, selection: [], refusal: null, revision: 0, past: [], future: [] };
}

/**
 * `editor.ts`'s D6 sentence, verbatim, so a published template refuses in one voice. Exported
 * because the canvas has to say it too: a published caption is drawn with a `cursor:move` it
 * cannot obey is a control that lies, and the reason belongs next to the row, not only in the
 * banner a previous gesture may not have filled.
 */
export const READ_ONLY_REASON = 'a published template is read-only until a new version is drafted';

/** One sentence for one rule, reused by every gesture that touches a row. */
function refusalFor(state: OverlayEditorState, keys: readonly string[]): OverlayEditorState | null {
  const blocked = state.overlays.find((o) => keys.includes(o._key) && o.locked);
  return blocked ? { ...state, refusal: { key: blocked._key, reason: READ_ONLY_REASON } } : null;
}

/**
 * The rectangle a caption occupies, as the clamp and the guide both see it: one em above the
 * baseline, one em of advance. It is an approximation on purpose — real metrics are the font's,
 * and the console has no text measurer here — but it is the *same* approximation on the canvas
 * and in the reducer, which is what makes the drawn guide a statement about the clamp rather
 * than a decoration. The descender hanging below `y` is the honest part of that.
 */
export function overlayEmBox(o: { x: number; y: number; fontSize: number }): TemplateBox {
  const size = Math.max(1, Math.round(o.fontSize));
  return { left: o.x, top: o.y - size, width: size, height: size };
}

/**
 * The order the layer must be painted in, which is the order the renderer paints it:
 * `compositeWithSharp` copies the overlay list and sorts it by `z_index` ascending before it
 * builds the text layer (`imageCompositor.ts:528`), so the canvas has to do the same or a
 * template whose rows arrive in save order shows the admin the opposite stacking to the portrait.
 *
 * A copy, not an in-place sort: `state.overlays` is the array a `past` entry points at, so
 * sorting it would silently rewrite undo history. Within a tie the sort is stable, which is the
 * same tie-break the route gets from Postgres for equal `z_index` rows.
 */
export function overlayPaintOrder<T extends { zIndex: number }>(overlays: readonly T[]): T[] {
  return [...overlays].sort((a, b) => a.zIndex - b.zIndex);
}

/** A gesture the admin can undo. Rows only: selection and refusal are view state. */
function withHistory(state: OverlayEditorState, overlays: EditorOverlay[]): OverlayEditorState {
  return {
    ...state,
    overlays,
    refusal: null,
    revision: state.revision + 1,
    past: [...state.past, state.overlays].slice(-HISTORY_LIMIT),
    future: [],
  };
}

/**
 * The writer's rules, said once. `OVERLAY_LIMITS` and `HEX_COLOR` are the vendored numbers the
 * route validates against, so a field the admin can set is by construction a field that saves —
 * and the refusal text can quote the real bound instead of a copy of it.
 *
 * `label` is checked for blankness but not for length: `LABEL_MAX_CHARS` (60) lives in the web
 * app's non-exported module scope, and restating it here would be the second hand-written number
 * this file exists to avoid. The server's `overlay_label_too_long` is the authority for length,
 * and Task 12 surfaces that sentence verbatim.
 */
function fieldRefusal(field: OverlayField, value: string | number): string | null {
  const text = String(value ?? '');
  switch (field) {
    case 'label':
      return text.trim() === ''
        ? 'a text layer needs a name — the layer list and every refusal message point at a row by its label'
        : null;
    case 'content':
      return text.length > OVERLAY_LIMITS.contentMaxChars
        ? `a caption is at most ${OVERLAY_LIMITS.contentMaxChars} characters, and empty content draws nothing`
        : null;
    case 'fieldType':
      return (OVERLAY_FIELD_TYPES as readonly string[]).includes(text)
        ? null
        : `field type must be one of ${OVERLAY_FIELD_TYPES.join(', ')} — anything else renders as custom text`;
    case 'fontWeight':
      return (OVERLAY_FONT_WEIGHTS as readonly string[]).includes(text)
        ? null
        : 'a caption is normal or bold; the renderer has no other face to draw';
    case 'color':
      return HEX_COLOR.test(text)
        ? null
        : 'a colour must be a #rrggbb value — the renderer refuses anything else and draws white';
    case 'fontSize':
      return numberRefusal(value, OVERLAY_LIMITS.fontSizeMin, OVERLAY_LIMITS.fontSizeMax, 'a caption is between');
    case 'zIndex':
      return numberRefusal(value, OVERLAY_LIMITS.zIndexMin, OVERLAY_LIMITS.zIndexMax, 'the layer order is between');
  }
}

/** A non-number is named as such: an empty numeric input arrives here as `NaN`, not as 0. */
function numberRefusal(value: string | number, min: number, max: number, phrase: string): string | null {
  const n = Number(value);
  if (!Number.isFinite(n)) return `${value} is not a number`;
  return n >= min && n <= max ? null : `${phrase} ${min} and ${max}`;
}

export function reduceOverlayEditor(state: OverlayEditorState, action: OverlayAction): OverlayEditorState {
  switch (action.type) {
    case 'select': {
      if (action.key === null) return { ...state, selection: [], refusal: null };
      if (!state.overlays.some((o) => o._key === action.key)) return { ...state, selection: [] };
      const next = action.additive
        ? (state.selection.includes(action.key)
          ? state.selection.filter((k) => k !== action.key)
          : [...state.selection, action.key])
        : [action.key];
      return { ...state, selection: next, refusal: null };
    }

    /**
     * Clamped, not refused: the canvas edge is the boundary of the artwork, and a pointer
     * gesture that dead-ends one pixel past it reads as a broken control. The box that is
     * clamped is the em box, so the baseline stops at the floor and the descender is allowed to
     * hang — the same rule `clampBox` states for a slot, including never shrinking a box that is
     * larger than the canvas.
     */
    case 'drag': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state, state.selection);
      if (guarded) return guarded;
      const overlays = state.overlays.map((o) => {
        if (!state.selection.includes(o._key)) return o;
        const box = overlayEmBox(o);
        const c = clampBox(
          { left: box.left + action.delta.left, top: box.top + action.delta.top, width: box.width, height: box.height },
          state.canvas,
        );
        return { ...o, x: c.x, y: c.y + c.height };
      });
      return withHistory(state, overlays);
    }

    /**
     * One panel field, one row. Refused rather than clamped: a typed `800` is a request the
     * writer rejects, so quietly storing 240 would save a size nobody asked for. Because the
     * refusal leaves the row alone, the panel keeps the typed characters in its own buffer and
     * shows the sentence — an input driven straight from the row would make a colour
     * untypeable, since no prefix of `#ffd166` is a valid hex until the last character.
     */
    case 'setField': {
      const hit = state.overlays.find((o) => o._key === action.key);
      if (!hit) return state;
      const guarded = refusalFor(state, [action.key]);
      if (guarded) return guarded;
      const reason = fieldRefusal(action.field, action.value);
      if (reason) return { ...state, refusal: { key: action.key, reason } };
      const overlays = state.overlays.map((o) => {
        if (o._key !== action.key) return o;
        switch (action.field) {
          // Lower-cased because that is what the server stores (`validateOverlays` normalises
          // `color.toLowerCase()`), and `toWireOverlay` does the same on the way out. Doing it in
          // the row too is what stops a saved layer looking dirty to its own editor.
          case 'color': return { ...o, color: String(action.value).toLowerCase() };
          case 'fontSize': return { ...o, fontSize: Number(action.value) };
          case 'zIndex': return { ...o, zIndex: Number(action.value) };
          case 'fieldType': return { ...o, fieldType: action.value as OverlayFieldType };
          case 'fontWeight': return { ...o, fontWeight: action.value as OverlayFontWeight };
          // `label` and `content` are stored as typed: trimming here would eat the space between
          // two words as the admin types them. `toWireOverlay` trims the label at the boundary.
          case 'label': return { ...o, label: String(action.value) };
          case 'content': return { ...o, content: String(action.value) };
        }
      });
      return withHistory(state, overlays);
    }

    /**
     * A new caption on the canvas, not in a corner of it. Every column is stated because the
     * writer replaces rows rather than merging them, and the values are the DDL's own
     * (`supabase/migrations/20260405700000_contest_image_templates.sql:138-146`) — except `x`/`y`:
     * the table's `DEFAULT 0` is a legal row that renders nothing, because a baseline at y = 0
     * puts the whole glyph above the canvas. The panel needs a row it can see and move.
     */
    case 'add': {
      if (state.overlays.length >= OVERLAY_LIMITS.maxRows) {
        return {
          ...state,
          refusal: { key: null, reason: `a template holds ${OVERLAY_LIMITS.maxRows} text layers, and the writer refuses a payload with more` },
        };
      }
      const key = `ov-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created: EditorOverlay = {
        _key: key,
        label: `Text ${state.overlays.length + 1}`,
        fieldType: 'custom',
        content: '',
        x: Math.round(state.canvas.width * 0.06),
        y: Math.round(state.canvas.height * 0.9),
        fontSize: 24,
        fontWeight: 'bold',
        color: '#ffffff',
        zIndex: Math.min(OVERLAY_LIMITS.zIndexMax, Math.max(0, ...state.overlays.map((o) => o.zIndex)) + 1),
        locked: false,
      };
      return { ...withHistory(state, [...state.overlays, created]), selection: [key] };
    }

    /**
     * No "keep at least one" rule, unlike a slot's contestant: the writer accepts an empty list
     * and the compositor draws the portrait with no captions, which is a legitimate template.
     */
    case 'deleteSelected': {
      const victims = state.overlays.filter((o) => state.selection.includes(o._key));
      if (victims.length === 0) return state;
      const blocked = victims.find((o) => o.locked);
      if (blocked) return { ...state, refusal: { key: blocked._key, reason: READ_ONLY_REASON } };
      return {
        ...withHistory(state, state.overlays.filter((o) => !state.selection.includes(o._key))),
        selection: [],
      };
    }

    case 'undo': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        ...state,
        overlays: previous,
        past: state.past.slice(0, -1),
        future: [state.overlays, ...state.future],
        selection: state.selection.filter((k) => previous.some((o) => o._key === k)),
        refusal: null,
        revision: state.revision + 1,
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        ...state,
        overlays: next,
        past: [...state.past, state.overlays].slice(-HISTORY_LIMIT),
        future: rest,
        selection: state.selection.filter((k) => next.some((o) => o._key === k)),
        refusal: null,
        revision: state.revision + 1,
      };
    }
  }
}

/** The drafts the page saves and previews: every column, no canvas-only field. */
export function commitOverlayEditor(state: OverlayEditorState): CommittedOverlay[] {
  return state.overlays.map(({ locked, ...rest }) => rest);
}

/**
 * Rows in, view preserved — the overlay sibling of `mergeCanvas` (`editor.ts:360`).
 *
 * The page keeps the caption drafts in its own state (`overlayDrafts`) because a save and the
 * preview payload both need them with no editor mounted, and it needs a reducer state to give
 * the canvas and the panel something to draw. This is the one place those two representations
 * meet: the argument decides *what the rows are*, the previous view decides *what the admin was
 * doing*, so a `refreshStudioRow` landing between two keystrokes cannot drop the selection, the
 * refusal banner or the undo stack.
 *
 * Thinner than `mergeCanvas` on purpose: that one carries an `aspectLock` across the merge
 * because a slot's lock is a property of the row the page's draft shape does not keep. A caption
 * has no such field — it is never resized, only moved and typed — so there is nothing to rescue.
 */
export function mergeOverlayCanvas(
  view: OverlayEditorState | null,
  overlays: EditorOverlay[],
  canvas: CanvasSize,
): OverlayEditorState {
  const base = view ?? initialOverlayEditor(overlays, canvas);
  return { ...base, overlays, canvas };
}
