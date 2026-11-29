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
import type { CanvasSize } from './vendor/layout-core';
import { MIN_SLOT_PX, SCALE_BOUNDS } from './types';
import type { EditorAction, EditorSlot, EditorState } from './types';

export function initialEditor(slots: EditorSlot[], canvas: CanvasSize): EditorState {
  return { slots, canvas, selection: [], refusal: null, revision: 0 };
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

export function reduceEditor(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'select': {
      if (action.key === null) return { ...state, selection: [], refusal: null };
      if (!state.slots.some((s) => s._key === action.key)) return { ...state, selection: [] };
      const next = action.additive
        ? (state.selection.includes(action.key)
          ? state.selection.filter((k) => k !== action.key)
          : [...state.selection, action.key])
        : [action.key];
      return { ...state, selection: next, refusal: null };
    }

    case 'drag': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      const slots = state.slots.map((s) => {
        if (!state.selection.includes(s._key)) return s;
        const c = clampBox(
          { left: s.x + action.delta.left, top: s.y + action.delta.top, width: s.width, height: s.height },
          state.canvas,
        );
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }

    case 'setAspectLock':
      return {
        ...state,
        slots: state.slots.map((s) => (s._key === action.key ? { ...s, aspectLock: action.locked } : s)),
      };

    case 'resize': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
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
        const c = clampBox({ left, top, width, height }, state.canvas);
        return { ...s, x: c.x, y: c.y, width: c.width, height: c.height };
      });
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }

    case 'setRotation': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      let degrees = action.degrees;
      if (action.snap && action.snap > 0) degrees = Math.round(degrees / action.snap) * action.snap;
      degrees = ((Math.round(degrees) % 360) + 360) % 360;
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, rotation: degrees } : s));
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }

    case 'setScale': {
      if (state.selection.length === 0) return state;
      const guarded = refusalFor(state);
      if (guarded) return guarded;
      const scale = Math.min(SCALE_BOUNDS.max, Math.max(SCALE_BOUNDS.min, action.scale));
      const slots = state.slots.map((s) => (state.selection.includes(s._key) ? { ...s, scale } : s));
      return { ...state, slots, refusal: null, revision: state.revision + 1 };
    }
  }
}
