/**
 * The canvas's keyboard, as data rather than as an event handler.
 *
 * `SlotCanvas` is the plumbing: it focuses, it reads the chord, it hands the result to
 * `reduceEditor`. This file is the rule, and it is separate because the rule is the part
 * that can be wrong quietly. frontend-admin's jsdom corpus cannot start a forks worker on
 * this machine's Node (measured in `editor.test.ts`'s header and
 * `template-studio-request.test.ts`), so no test here can
 * dispatch a key at a rendered component — a key map that only exists inside `onKeyDown`
 * would therefore never be executed by anything except a human.
 *
 * `null` is a real answer, not a fallthrough. Every key this file does not claim reaches
 * the browser: the numeric slot fields and the name input share the page, Cmd+ArrowLeft is
 * "back", and Option+Z on macOS types `œ`. A handler that swallowed those would turn a
 * placement tool into a page that fights the admin using it.
 */
import type { EditorAction } from './types';

/** One template pixel: the distance that separates "aligned" from "not". */
export const NUDGE_PX = 1;
/** Ten, for closing a gap without sixteen keystrokes. Shift is the browser's own idiom. */
export const NUDGE_BIG_PX = 10;

export interface KeyMods {
  shift: boolean;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
}

/**
 * `key` is `KeyboardEvent.key`, so letters arrive in whatever case Shift produced — both
 * `z` and `Z` are matched, because requiring the caller to lowercase first is a rule split
 * across two files.
 */
export function editorKeyAction(key: string, mods: KeyMods): EditorAction | null {
  const bare = !mods.meta && !mods.ctrl && !mods.alt;
  switch (key) {
    case 'ArrowLeft':
      return bare ? { type: 'nudge', dx: -(mods.shift ? NUDGE_BIG_PX : NUDGE_PX), dy: 0 } : null;
    case 'ArrowRight':
      return bare ? { type: 'nudge', dx: mods.shift ? NUDGE_BIG_PX : NUDGE_PX, dy: 0 } : null;
    case 'ArrowUp':
      return bare ? { type: 'nudge', dx: 0, dy: -(mods.shift ? NUDGE_BIG_PX : NUDGE_PX) } : null;
    case 'ArrowDown':
      return bare ? { type: 'nudge', dx: 0, dy: mods.shift ? NUDGE_BIG_PX : NUDGE_PX } : null;
    case 'Delete':
    case 'Backspace':
      // `deleteSelected` is the reducer's own guard rail: the last contestant slot refuses
      // and reports why, so the keyboard does not need to know that rule to be safe.
      return bare ? { type: 'deleteSelected' } : null;
    case 'Escape':
      return { type: 'select', key: null };
    case 'z':
    case 'Z':
      // Cmd/Ctrl+Z undoes; the shifted form redoes, which is what both platforms print in
      // their own menus. Option is excluded so the macOS `œ` chord stays a typing chord.
      if (mods.alt) return null;
      if (mods.meta || mods.ctrl) return mods.shift ? { type: 'redo' } : { type: 'undo' };
      return null;
    case 'y':
    case 'Y':
      // Windows/Linux spell redo Ctrl+Y. Cmd+Y is deliberately unclaimed.
      return mods.ctrl && !mods.meta && !mods.alt ? { type: 'redo' } : null;
    default:
      return null;
  }
}
