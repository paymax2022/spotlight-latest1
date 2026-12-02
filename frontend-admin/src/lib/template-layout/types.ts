/**
 * The canvas's data model.
 *
 * `EditorSlot` is `TemplateSlotInput` (services/contestTemplatesService.ts:57,
 * i.e. `Omit<TemplateSlot, 'id'>`) plus a stable React key, the server row id when
 * one exists, and the one fact the server knows and the client's draft does not:
 * whether the row is editable. `id` is optional because `newDraft` (page.tsx)
 * creates a slot with no row to point at; `SlotDraft` (page.tsx) already models
 * exactly this, so committing a drag is a field copy, not a translation.
 */
import type { TemplateSlotInput } from '@/services/contestTemplatesService';
import type { Guide } from './snapping';
import type { CanvasSize } from './vendor/layout-core';

export type EditorSlot = TemplateSlotInput & {
  /** Present on a saved row, absent on one the admin just added. */
  id?: string;
  /** `slotDrafts` already keys drafts this way (`SlotDraft`, page.tsx); reused, not reinvented. */
  _key: string;
  /** A published row is read-only by studio rule D6 — the canvas must say so, not move it. */
  locked: boolean;
  /** Resize keeps width/height in ratio when set (Task 5). */
  aspectLock?: boolean;
};

/**
 * What the page stores after a gesture: an `EditorSlot` minus the two fields the
 * canvas invented. Structurally identical to `SlotDraft`
 * (`TemplateSlotInput & { id?: string; _key: string }`, page.tsx), so
 * `setSlotDrafts(commitEditor(next))` type-checks without `editor.ts` importing a
 * type that lives inside a route component.
 */
export type CommittedSlot = Omit<EditorSlot, 'locked' | 'aspectLock'>;

export interface EditorState {
  slots: EditorSlot[];
  canvas: CanvasSize;
  /** Selection order is the order it was made; the last entry is the anchor. */
  selection: string[];
  /** The rule that stopped the last gesture, for the console to show verbatim. */
  refusal: { key: string; reason: string } | null;
  /** Counts committed gestures; drives the backdrop refresh. */
  revision: number;
  /**
   * Alignment lines the last gesture landed on, as percentages of the canvas, so
   * the component can draw them without a second conversion. Only a geometry
   * gesture sets these: `select` and a refusal clear them, because a guide that
   * outlives the drag it describes reads as a permanent rule.
   */
  guides: Guide[];
  /**
   * Undo stack: one entry per committed gesture, oldest first, capped by
   * `HISTORY_LIMIT` in the reducer. Only the slots travel — selection, guides and
   * refusal are view state, and restoring them would fight what the admin is
   * looking at. A refused gesture never appends, so "undo" always means "undo
   * something that happened".
   */
  past: EditorSlot[][];
  future: EditorSlot[][];
}

export type HandleId = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * The selection move, named so both canvases can dispatch it.
 *
 * `selectOnGrab` is its only producer and it is the one rule a caption grab shares with a slot
 * grab: Shift toggles, a plain click inside the group keeps the group. Declaring it apart from
 * `EditorAction` is what lets the overlay canvas ask that question without widening its own
 * action union to include resize, rotate and scale — actions that have no meaning for a box
 * derived from `font_size`.
 */
export type SelectAction = { type: 'select'; key: string | null; additive?: boolean };

/**
 * `template_slots` has no range on either number: `scale NUMERIC NOT NULL DEFAULT 1`
 * carries no CHECK (`20260405700000_contest_image_templates.sql`, the `-- Transform`
 * block) and the writer's `validateSlots`
 * (`src/server/template-studio/slots.ts`, the module Task 10 extracted) only requires a
 * finite number. So these are the editor's own guard rails, chosen
 * from what the renderer does with the value. Nothing downstream rescues the slot's own
 * number: `imageCompositor.ts` sizes the box as `slot.width * slot.scale` on its
 * no-placement path, so an unbounded value produces a box far larger than the canvas and
 * a mostly-empty composite, and zero or a negative produces a zero-area one. The only
 * positivity test in the pipeline belongs to a different value — `planPlacement` falls
 * back to 1 when the blend request's `overrides.scale` is not finite or not `> 0`. 12 px
 * is the smallest box a handle grab survives at.
 *
 * Where each bound actually bites today: `MIN_SLOT_PX` guards every resize, because the
 * canvas dispatches `resize` and the reducer owns that arithmetic. `SCALE_BOUNDS` guards
 * only a dispatched `setScale`, and nothing dispatches one yet — the `scale` input in the
 * slot's numeric field grid calls `updateSlot` in `app/admin/voting/templates/page.tsx`,
 * which writes the draft with no range check (see the `setScale` note in
 * `tests/admin/contests/slot-canvas.test.tsx`), so a value outside this range can still
 * reach the database through that field. Wiring the field through the reducer is the
 * follow-up that would make these bounds the whole story.
 */
export const MIN_SLOT_PX = 12;
export const SCALE_BOUNDS = { min: 0.5, max: 2 } as const;

/**
 * Paint order moves. `raise`/`lower` are one step in the order; `front`/`back` go to
 * an end. The reducer re-numbers the whole stack after any of them, so a step can
 * never land two slots on the same `z_index` — the column has no unique index and the
 * renderer sorts by it, so a tie is decided by the database and looks like a dead
 * button (the column reads `z_index INTEGER NOT NULL DEFAULT 1` in
 * `20260405700000_contest_image_templates.sql`).
 */
export type ZMode = 'front' | 'back' | 'raise' | 'lower';

export type EditorAction =
  | SelectAction
  | { type: 'drag'; delta: { left: number; top: number } }
  | { type: 'resize'; handle: HandleId; delta: { left: number; top: number } }
  | { type: 'setRotation'; degrees: number; snap?: number }
  | { type: 'setScale'; scale: number }
  | { type: 'setAspectLock'; key: string; locked: boolean }
  | { type: 'setZ'; mode: ZMode }
  /** Arrow keys. `nudge` is a 1-or-10 px `drag`, so it inherits its clamping and snap. */
  | { type: 'nudge'; dx: number; dy: number }
  | { type: 'addSlot' }
  | { type: 'deleteSelected' }
  | { type: 'undo' }
  | { type: 'redo' };
