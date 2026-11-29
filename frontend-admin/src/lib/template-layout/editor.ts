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
import type { EditorAction, EditorSlot, EditorState } from './types';

export function initialEditor(slots: EditorSlot[], canvas: CanvasSize): EditorState {
  return { slots, canvas, selection: [], refusal: null, revision: 0 };
}

export function selectedKeys(state: EditorState): string[] {
  return state.selection;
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
      const blocked = state.slots.find((s) => state.selection.includes(s._key) && s.locked);
      if (blocked) {
        return { ...state, refusal: { key: blocked._key, reason: 'a published template is read-only until a new version is drafted' } };
      }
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
  }
}
