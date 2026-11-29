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
import type { EditorAction, EditorSlot, EditorState } from './types';

export function initialEditor(slots: EditorSlot[], canvas: CanvasSize): EditorState {
  return { slots, canvas, selection: [], refusal: null, revision: 0, guides: [] };
}

export function selectedKeys(state: EditorState): string[] {
  return state.selection;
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
      return { ...state, slots, guides: guidesFor(state, moved), refusal: null, revision: state.revision + 1 };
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
      return { ...state, slots, guides: guidesFor(state, moved), refusal: null, revision: state.revision + 1 };
    }

    case 'setRotation': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      let degrees = action.degrees;
      if (action.snap && action.snap > 0) degrees = Math.round(degrees / action.snap) * action.snap;
      degrees = ((Math.round(degrees) % 360) + 360) % 360;
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, rotation: degrees } : s));
      return { ...state, slots, guides: [], refusal: null, revision: state.revision + 1 };
    }

    case 'setScale': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return { ...guarded, guides: [] };
      const scale = Math.min(SCALE_BOUNDS.max, Math.max(SCALE_BOUNDS.min, action.scale));
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, scale } : s));
      return { ...state, slots, guides: [], refusal: null, revision: state.revision + 1 };
    }
  }
}
