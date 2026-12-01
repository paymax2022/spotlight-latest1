/**
 * The slot canvas, as a function.
 *
 * Every interaction the editor promises is a case here, which is what makes it
 * testable: frontend-admin has no DOM in tests here (see editor.test.ts's header),
 * so an implementation that lived in pointer handlers could not be gated by
 * anything. The component in app/admin/voting/templates/SlotCanvas.tsx converts
 * events into actions and draws `projectToScreen` output; it holds no logic.
 *
 * Units: slots are template pixels (what `template_slots` stores), deltas are
 * already converted from the pointer by projectToTemplate, so a resize of the
 * preview column changes nothing here.
 */
import { clampBox } from './vendor/layout-core';
import type { CanvasSize, TemplateBox } from './vendor/layout-core';
import { alignmentGuides, snapBoxToGrid } from './snapping';
import type { Guide } from './snapping';
import { MIN_SLOT_PX, SCALE_BOUNDS } from './types';
import type { CommittedSlot, EditorAction, EditorSlot, EditorState, SelectAction, ZMode } from './types';

/**
 * Undo depth, in gestures. Fifty is the "an hour of dragging must not grow the tab's
 * memory without bound" number: one entry is a slot array, and a template holds a
 * handful of slots, so fifty is kilobytes — while anything under a dozen would have
 * the admin lose work to a stray click.
 */
const HISTORY_LIMIT = 50;

export function initialEditor(slots: EditorSlot[], canvas: CanvasSize): EditorState {
  return { slots, canvas, selection: [], refusal: null, revision: 0, guides: [], past: [], future: [] };
}

export function selectedKeys(state: EditorState): string[] {
  return state.selection;
}

/**
 * Which pointer-downs change the selection, and which must not.
 *
 * Shift is the toggle the `select` case already implements, so it always dispatches.
 * A plain click on a box that is already in the group dispatches nothing: the group is
 * what the drag has to move, and collapsing it to the grabbed box would turn every
 * multi-slot drag into a single-slot drag. `null` means "no state to publish" — the
 * canvas must not report a gesture that changed nothing, because a reported state is
 * what queues a preview.
 *
 * Typed as `SelectAction`, not `EditorAction`, so the caption canvas can ask this question
 * without importing the slot actions — resize and rotate have no meaning for a box whose
 * height is derived from `font_size`.
 */
export function selectOnGrab(selection: string[], key: string, additive: boolean): SelectAction | null {
  if (!additive && selection.includes(key)) return null;
  return { type: 'select', key, additive };
}

/** One sentence for one rule, reused by every geometry action. */
function refusalFor(state: EditorState): EditorState | null {
  const blocked = state.slots.find((s) => state.selection.includes(s._key) && s.locked);
  return blocked
    ? { ...state, refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } }
    : null;
}

/**
 * Lines the gesture just landed on, measured against the boxes as they will be
 * stored. The moved slots are the candidates and everything else is a reference,
 * so a two-slot selection dragged together reports where the pair met the third
 * one, not the trivial self-alignment the pair always has.
 */
function guidesFor(state: EditorState, moved: Map<string, TemplateBox>): Guide[] {
  if (moved.size === 0) return [];
  const others = state.slots
    .filter((s) => !moved.has(s._key))
    .map((s) => ({ key: s._key, left: s.x, top: s.y, width: s.width, height: s.height }));
  return alignmentGuides([...moved.values()], others, state.canvas);
}

/**
 * A gesture the admin can undo. Slots only: selection, refusal and guides are view
 * state, so restoring geometry must not change what is selected. Every accepting
 * geometry case goes through here, which is what makes "a refused gesture is not on
 * the stack" structural — the refusal paths return before reaching it.
 */
function withHistory(state: EditorState, slots: EditorSlot[], guides: Guide[] = []): EditorState {
  return {
    ...state,
    slots,
    guides,
    refusal: null,
    revision: state.revision + 1,
    past: [...state.past, state.slots].slice(-HISTORY_LIMIT),
    future: [],
  };
}

/** Current paint order, ties broken by `slot_order` so the list is deterministic. */
function paintOrder(slots: EditorSlot[]): EditorSlot[] {
  return [...slots].sort((a, b) => a.zIndex - b.zIndex || a.slotOrder - b.slotOrder);
}

/**
 * Rewrite the stack as 0..n-1 in the order the editor now believes in.
 *
 * `z_index` is a plain integer with no unique constraint (the column reads
 * `z_index INTEGER NOT NULL DEFAULT 1` in `20260405700000_contest_image_templates.sql`) and the
 * renderer sorts by it, so two slots at the same value have a winner only the database
 * knows. A "raise" that landed on a tie would read as a dead button. Re-numbering
 * preserves the relative order of everything the admin did not touch and retires any
 * legacy gaps or ties on the way through.
 */
function restack(order: EditorSlot[]): EditorSlot[] {
  return order.map((s, i) => (s.zIndex === i ? s : { ...s, zIndex: i }));
}

/**
 * Shift the selected block one place up (dir 1) or down (dir -1). Iterating from the
 * far end is what lets a two-slot selection move as a unit instead of the first slot
 * walking past the second.
 */
function shift(rank: EditorSlot[], isSelected: (s: EditorSlot) => boolean, dir: 1 | -1): EditorSlot[] {
  const out = [...rank];
  if (dir === 1) {
    for (let i = out.length - 2; i >= 0; i--) {
      if (isSelected(out[i]) && !isSelected(out[i + 1])) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  } else {
    for (let i = 1; i < out.length; i++) {
      if (isSelected(out[i]) && !isSelected(out[i - 1])) [out[i], out[i - 1]] = [out[i - 1], out[i]];
    }
  }
  return out;
}

export function reduceEditor(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'select': {
      if (action.key === null) return { ...state, selection: [], refusal: null, guides: [] };
      if (!state.slots.some((s) => s._key === action.key)) return { ...state, selection: [], guides: [] };
      const next = action.additive
        ? (state.selection.includes(action.key)
          ? state.selection.filter((k) => k !== action.key)
          : [...state.selection, action.key])
        : [action.key];
      return { ...state, selection: next, refusal: null, guides: [] };
    }

    case 'drag': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      const moved = new Map<string, TemplateBox>();
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        // Snap first, then clamp: clamping a pre-snap box can leave the edge on an
        // odd pixel, which is the exact thing the column exists to prevent.
        const snapped = snapBoxToGrid(
          { left: s.x + action.delta.left, top: s.y + action.delta.top, width: s.width, height: s.height },
          s, state.canvas, 'position',
        );
        const c = clampBox(snapped, state.canvas);
        moved.set(s._key, { left: c.x, top: c.y, width: c.width, height: c.height });
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return withHistory(state, slots, guidesFor(state, moved));
    }

    case 'setAspectLock':
      return {
        ...state,
        slots: state.slots.map((s) => (s._key === action.key ? { ...s, aspectLock: action.locked } : s)),
        guides: [],
      };

    case 'resize': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      const moved = new Map<string, TemplateBox>();
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        let left = s.x, top = s.y, width = s.width, height = s.height;
        if (action.handle.includes('e')) width += action.delta.left;
        if (action.handle.includes('s')) height += action.delta.top;
        if (action.handle.includes('w')) { left += action.delta.left; width -= action.delta.left; }
        if (action.handle.includes('n')) { top += action.delta.top; height -= action.delta.top; }
        // A handle dragged past the opposite edge would invert the box; the
        // minimum is a size a grab is still possible at, not a design value.
        width = Math.max(MIN_SLOT_PX, width);
        height = Math.max(MIN_SLOT_PX, height);
        if (s.aspectLock && s.width > 0 && s.height > 0) {
          const ratio = s.width / s.height;
          // Whichever axis moved more decides the other, so a horizontal drag
          // never leaves a box that only grew vertically.
          if (Math.abs(action.delta.left) >= Math.abs(action.delta.top)) height = Math.round(width / ratio);
          else width = Math.round(height * ratio);
        }
        // Snap second, then restore the floor: a coarse grid rounds a slot of
        // 12 px down to 0, and `snapBoxToGrid` can only protect a minimum of 1
        // because the grid is the slot's own. Broken geometry outranks an
        // off-grid edge.
        const snapped = snapBoxToGrid({ left, top, width, height }, s, state.canvas, 'both');
        const c = clampBox(
          { ...snapped, width: Math.max(MIN_SLOT_PX, snapped.width), height: Math.max(MIN_SLOT_PX, snapped.height) },
          state.canvas,
        );
        moved.set(s._key, { left: c.x, top: c.y, width: c.width, height: c.height });
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return withHistory(state, slots, guidesFor(state, moved));
    }

    case 'setRotation': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      let degrees = action.degrees;
      if (action.snap && action.snap > 0) degrees = Math.round(degrees / action.snap) * action.snap;
      degrees = ((Math.round(degrees) % 360) + 360) % 360;
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, rotation: degrees } : s));
      return withHistory(state, slots);
    }

    case 'setScale': {
      // No caller yet: the canvas has no scale gesture, and the form's numeric `scale`
      // field writes the draft through `updateSlot` instead of dispatching here. That is
      // why the bounds below are not the whole story — see `SCALE_BOUNDS` in types.ts.
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      const scale = Math.min(SCALE_BOUNDS.max, Math.max(SCALE_BOUNDS.min, action.scale));
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, scale } : s));
      return withHistory(state, slots);
    }

    case 'setZ': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      const hit = (s: EditorSlot) => state.selection.includes(s._key);
      const rank = paintOrder(state.slots);
      const moving = rank.filter(hit);
      const still = rank.filter((s) => !hit(s));
      const order: Record<ZMode, EditorSlot[]> = {
        front: [...still, ...moving],
        back: [...moving, ...still],
        raise: shift(rank, hit, 1),
        lower: shift(rank, hit, -1),
      };
      // Write the new numbers back onto the slots in their original array order: the
      // page renders `slotDrafts` in array order, so returning the paint order here
      // would make the list below the canvas reshuffle every time a button was clicked.
      const z = new Map(restack(order[action.mode]).map((s) => [s._key, s.zIndex]));
      const slots = state.slots.map((s) => (s.zIndex === z.get(s._key) ? s : { ...s, zIndex: z.get(s._key) as number }));
      return withHistory(state, slots);
    }

    /** Arrow keys. A nudge is a drag, so it inherits the clamping and the grid. */
    case 'nudge':
      return reduceEditor(state, { type: 'drag', delta: { left: action.dx, top: action.dy } });

    case 'addSlot': {
      /*
       * Every column is stated because the slot writer replaces rows rather than
       * merging them (`saveSlots` in page.tsx says the same of newDraft), and an unstated one
       * silently reverts. Two deliberate differences from newDraft: the slot is named
       * and sized against the canvas, so the box the admin just dropped is visible and
       * survives `saveSlots`'s "Every slot needs a name" check; and there is no `id`,
       * because that field belongs to the server — `toDraft` derives `_key` from a real
       * row and the save strips it — `slotDrafts.map(({ _key, id, ...rest })` inside
       * `saveSlots` in page.tsx — and `crypto.randomUUID` is not available
       * outside a secure context anyway.
       */
      const key = `new-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created: EditorSlot = {
        _key: key,
        slotName: `Slot ${state.slots.length + 1}`,
        slotType: 'custom',
        slotOrder: state.slots.length,
        x: 0, y: 0,
        width: Math.round(state.canvas.width * 0.2), height: Math.round(state.canvas.height * 0.2),
        rotation: 0,
        zIndex: Math.max(-1, ...state.slots.map((s) => s.zIndex)) + 1,
        scale: 1, cropMode: 'cover', borderRadius: 0, opacity: 1,
        imageUrl: null, anchor: 'auto', bleed: false, faceProtect: true,
        snapToGrid: false, gridSize: 10, locked: false,
      };
      return { ...withHistory(state, [...state.slots, created]), selection: [key] };
    }

    case 'deleteSelected': {
      const victims = state.slots.filter((s) => state.selection.includes(s._key));
      if (victims.length === 0) return state;
      // Activation is the reason this is the editor's rule and not the route's: the
      // console can save a template the backend will never turn on (contests require a
      // contestant slot to render a ballot), and nothing else warns about it.
      const keepsContestant = state.slots.some((s) => s.slotType === 'contestant' && !state.selection.includes(s._key));
      if (!keepsContestant && victims.some((s) => s.slotType === 'contestant')) {
        return { ...state, guides: [], refusal: { key: victims[0]._key, reason: 'a template needs at least one contestant slot to be activated' } };
      }
      const blocked = victims.find((s) => s.locked);
      if (blocked) return { ...state, guides: [], refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } };
      return {
        ...withHistory(state, state.slots.filter((s) => !state.selection.includes(s._key))),
        selection: [],
      };
    }

    case 'undo': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        ...state,
        slots: previous,
        past: state.past.slice(0, -1),
        future: [state.slots, ...state.future],
        // A slot the redo later brings back is unselected by the filter above and
        // reselected by nothing: geometry returns, the selection does not chase it.
        selection: state.selection.filter((k) => previous.some((s) => s._key === k)),
        guides: [],
        refusal: null,
        // `revision` drives the debounced backdrop (spec D1). Undoing without it would
        // leave the composite preview showing the geometry that no longer exists.
        revision: state.revision + 1,
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        ...state,
        slots: next,
        past: [...state.past, state.slots].slice(-HISTORY_LIMIT),
        future: rest,
        selection: state.selection.filter((k) => next.some((s) => s._key === k)),
        guides: [],
        refusal: null,
        revision: state.revision + 1,
      };
    }
  }
}

/**
 * The state the canvas renders, assembled by the page on every pass.
 *
 * Geometry comes from `slotDrafts` — the array `saveSlots` sends — while selection, guides,
 * refusal, revision and the undo history come from the canvas's own state. Without this,
 * editing `x` in the numeric field updates the drafts and leaves the drawn box where the last
 * drag put it: two answers to "where is this slot", which is the disagreement this arc exists
 * to kill. `onState` writes both sides, so the merge is idempotent for a gesture.
 *
 * `aspectLock` is the reason this is a function and not a `{ ...base, slots }`. It is view
 * state (the `aspectLock` field of `EditorSlot`, types.ts) and `commitEditor` strips it,
 * correctly, because it is not a column —
 * so a plain merge would drop the flag the moment the admin clicked the ratio button and the
 * next resize would read nothing. `locked` needs no such carrying: `toEditorSlot` re-derives it
 * from the template row on every render, which is exactly why dropping it is safe.
 */
export function mergeCanvas(view: EditorState | null, slots: EditorSlot[], canvas: CanvasSize): EditorState {
  const base = view ?? initialEditor(slots, canvas);
  const ratio = new Set(base.slots.filter((s) => s.aspectLock).map((s) => s._key));
  return {
    ...base,
    slots: ratio.size === 0 ? slots : slots.map((s) => (ratio.has(s._key) ? { ...s, aspectLock: true } : s)),
    canvas,
  };
}

/**
 * The draft shape `replaceTemplateSlots` wants: every column stated, no view fields.
 * `_key` and `id` stay because the page keys its drafts by the first (`SlotDraft`,
 * page.tsx) and `saveSlots` strips the second — dropping either here would be
 * a second translation to keep in sync. `locked` goes for the opposite reason: it is
 * derived from the template row on every render, so a copy in the drafts could
 * outlive the state it came from.
 */
export function commitEditor(state: EditorState): CommittedSlot[] {
  return state.slots.map(({ aspectLock, locked, ...rest }) => rest);
}
