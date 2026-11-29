/**
 * The canvas's data model.
 *
 * `EditorSlot` is `TemplateSlotInput` (services/contestTemplatesService.ts:57,
 * i.e. `Omit<TemplateSlot, 'id'>`) plus a stable React key, the server row id when
 * one exists, and the one fact the server knows and the client's draft does not:
 * whether the row is editable. `id` is optional because `newDraft` (page.tsx:47)
 * creates a slot with no row to point at; `SlotDraft` (page.tsx:41) already models
 * exactly this, so committing a drag is a field copy, not a translation.
 */
import type { TemplateSlotInput } from '@/services/contestTemplatesService';
import type { Guide } from './snapping';
import type { CanvasSize } from './vendor/layout-core';

export type EditorSlot = TemplateSlotInput & {
  /** Present on a saved row, absent on one the admin just added. */
  id?: string;
  /** `slotDrafts` already keys drafts this way (`page.tsx:41`); reused, not reinvented. */
  _key: string;
  /** A published row is read-only by studio rule D6 — the canvas must say so, not move it. */
  locked: boolean;
  /** Resize keeps width/height in ratio when set (Task 5). */
  aspectLock?: boolean;
};

/**
 * What the page stores after a gesture: an `EditorSlot` minus the two fields the
 * canvas invented. Structurally identical to `SlotDraft`
 * (`TemplateSlotInput & { id?: string; _key: string }`, page.tsx:41), so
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
}

export type HandleId = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * `template_slots` has no range on either number: `scale NUMERIC NOT NULL DEFAULT 1`
 * carries no CHECK (20260405700000:121) and `validateSlots` only requires a finite
 * number (slots/route.ts:82-91). So these are the editor's own guard rails, chosen
 * from what the renderer does with the value: a non-positive `scale` is silently
 * treated as 1 by `planPlacement` (layout-core.ts:98 requires `> 0`), and an unbounded
 * one lets `imageCompositor.ts:237` compute a box far larger than the canvas, which
 * then composites to a mostly-empty image. 12 px is the smallest box a handle grab
 * survives at.
 */
export const MIN_SLOT_PX = 12;
export const SCALE_BOUNDS = { min: 0.5, max: 2 } as const;

export type EditorAction =
  | { type: 'select'; key: string | null; additive?: boolean }
  | { type: 'drag'; delta: { left: number; top: number } }
  | { type: 'resize'; handle: HandleId; delta: { left: number; top: number } }
  | { type: 'setRotation'; degrees: number; snap?: number }
  | { type: 'setScale'; scale: number }
  | { type: 'setAspectLock'; key: string; locked: boolean };
