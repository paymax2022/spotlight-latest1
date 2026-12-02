'use client';

/**
 * The slot canvas: geometry in, pointer events out.
 *
 * It owns no decisions. A gesture becomes an action for the reducer
 * (src/lib/template-layout/editor.ts), and every box is `projectToScreen` from
 * the vendored layout core, so what an admin sees is the arithmetic the sharp
 * compositor will run (spec D1). The backdrop is the server's own composite,
 * requested on gesture-end by the page — never re-implemented here in CSS,
 * because `mix-blend-mode` is not sharp's integer maths.
 *
 * Pointer events, not a library: neither frontend has a drag/canvas dependency,
 * `touch-action: none` covers the tablet an operator may use, and the geometry
 * is simple enough that a library would be a second coordinate system to audit.
 *
 * The component is also stateless by design, like TemplateStudio.tsx: the
 * selection lives in `EditorState`, so a local copy would be a second answer to
 * "what is selected" and only one of them is gated by the reducer's tests.
 *
 * The toolbar and the arrow keys are dispatchers of the same kind, and they live
 * here for one reason: `undo`, `setZ`, `setAspectLock`, `addSlot` and
 * `deleteSelected` are correct in the reducer and had no way to be reached from
 * the screen. What the component is allowed to decide is *when a button is
 * available* (`CANVAS_TOOLS`, whose predicates mirror the reducer's own guards)
 * and nothing else — the effect of a click is exactly the effect of the chord,
 * because both are one `reduceEditor` call.
 *
 * The caption layer is mounted *inside* this frame rather than beside it, so the projection
 * measured here is the projection a caption drag uses, and the paint order matches the renderer:
 * slots, then text. Its state belongs to a different reducer, which is why the frame carries a
 * second refusal banner and why nothing in this file dispatches an overlay action.
 */
import { useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { colors, tint } from '@/components/ui/vuexy';
import { editorKeyAction } from '@/lib/template-layout/keys';
import { reduceEditor, selectOnGrab } from '@/lib/template-layout/editor';
import { projectToScreen } from '@/lib/template-layout/vendor/layout-core';
import type { EditorAction, EditorSlot, EditorState, HandleId } from '@/lib/template-layout/types';
import type { OverlayEditorState } from '@/lib/template-layout/overlay-editor';
import OverlayLayer from './OverlayLayer';

/** What the in-flight gesture is: a body drag, a corner/edge handle, or the rotate knob. */
type Gesture = 'move' | 'rotate' | HandleId;

const HANDLES: HandleId[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const HANDLE_STYLE: Record<HandleId, CSSProperties> = {
  n: { left: '50%', top: -5, transform: 'translateX(-50%)' },
  s: { left: '50%', bottom: -5, transform: 'translateX(-50%)' },
  e: { top: '50%', right: -5, transform: 'translateY(-50%)' },
  w: { top: '50%', left: -5, transform: 'translateY(-50%)' },
  ne: { top: -5, right: -5 }, nw: { top: -5, left: -5 },
  se: { bottom: -5, right: -5 }, sw: { bottom: -5, left: -5 },
};

const TAG: CSSProperties = {
  position: 'absolute', left: 2, top: 2, fontSize: 10, lineHeight: '14px', padding: '0 4px',
  borderRadius: 3, background: 'rgba(0,0,0,0.55)', color: '#fff',
};
const NOTE: CSSProperties = {
  position: 'absolute', margin: 0, padding: '4px 8px', fontSize: 11, borderRadius: 4,
  background: 'rgba(0,0,0,0.55)', color: '#fff',
};

const BAR: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', marginBottom: 6 };
const TOOL: CSSProperties = {
  fontSize: 11, lineHeight: '20px', padding: '0 8px', borderRadius: 4, cursor: 'pointer',
  border: `1px solid ${colors.inputBorder}`, background: colors.card, color: colors.text,
};

/** The buttons the bar draws, in the order it draws them. */
export type CanvasToolId = 'undo' | 'redo' | 'front' | 'back' | 'raise' | 'lower' | 'aspect' | 'add' | 'delete';

export interface CanvasTool {
  id: CanvasToolId;
  label: string;
  /** The tooltip is where the chord is stated, so a button without one must not claim one. */
  title: string;
  /** `null` for a state the button cannot act on — the same guard `disabled` reads. */
  action: (state: EditorState) => EditorAction | null;
  disabled: (state: EditorState) => boolean;
}

/**
 * The boxes a gesture may legally act on: a non-empty selection with nothing published in
 * it. The reducer's `refusalFor` blocks the whole gesture on one locked member, so the
 * bar must grey on `every`, not on `some` — otherwise it offers a button that only ever
 * prints a sentence.
 */
function movable(state: EditorState): boolean {
  const hit = state.slots.filter((s) => state.selection.includes(s._key));
  return hit.length > 0 && hit.every((s) => !s.locked);
}

/** One editable box, and only one: a ratio is a property of a single slot, not of a pair. */
function sole(state: EditorState): EditorSlot | null {
  const hit = state.slots.filter((s) => state.selection.includes(s._key));
  return hit.length === 1 && !hit[0].locked ? hit[0] : null;
}

/** A row whose every slot is published has nothing draftable in it, so not even `+ Slot` applies. */
function publishedOnly(state: EditorState): boolean {
  return state.slots.length > 0 && state.slots.every((s) => s.locked);
}

/**
 * Written as data, not as nine JSX blocks, so the availability rules are functions a test
 * can call. `initialEditor([])` is a real state here — the page mounts the canvas for a
 * template whose slot list failed to load — and `addSlot` is then the only way out.
 */
export const CANVAS_TOOLS: CanvasTool[] = [
  { id: 'undo', label: '↶', title: 'Undo the last gesture (⌘Z / Ctrl+Z)', action: () => ({ type: 'undo' }), disabled: (s) => s.past.length === 0 },
  { id: 'redo', label: '↷', title: 'Redo (⇧⌘Z / Ctrl+Y)', action: () => ({ type: 'redo' }), disabled: (s) => s.future.length === 0 },
  { id: 'front', label: 'Front', title: 'Bring the selection to the front', action: () => ({ type: 'setZ', mode: 'front' }), disabled: (s) => !movable(s) },
  { id: 'back', label: 'Back', title: 'Send the selection to the back', action: () => ({ type: 'setZ', mode: 'back' }), disabled: (s) => !movable(s) },
  { id: 'raise', label: 'Raise', title: 'Bring the selection forward one place', action: () => ({ type: 'setZ', mode: 'raise' }), disabled: (s) => !movable(s) },
  { id: 'lower', label: 'Lower', title: 'Send the selection back one place', action: () => ({ type: 'setZ', mode: 'lower' }), disabled: (s) => !movable(s) },
  {
    id: 'aspect', label: '1:1', title: 'Lock the width-to-height ratio for the next resize',
    action: (s) => { const one = sole(s); return one ? { type: 'setAspectLock', key: one._key, locked: !one.aspectLock } : null; },
    disabled: (s) => sole(s) === null,
  },
  { id: 'add', label: '+ Slot', title: 'Add a slot at the top of the stack', action: () => ({ type: 'addSlot' }), disabled: publishedOnly },
  { id: 'delete', label: 'Delete', title: 'Delete the selection (Delete or ⌫)', action: () => ({ type: 'deleteSelected' }), disabled: (s) => !movable(s) },
];

export interface SlotCanvasProps {
  state: EditorState;
  onState: (next: EditorState) => void;
  templateName: string;
  /** The uploaded template image — the frame the boxes are drawn over. Not editor state: it is a fact about the row, and `initialEditor` takes two arguments. */
  templateUrl: string;
  /** The server's composite for the current draft, or null before one exists. */
  backdropUrl: string | null;
  /** True between gesture-end and the response: the image below is then stale. */
  refreshing: boolean;
  onGestureEnd: (state: EditorState) => void;

  /**
   * The caption layer, in its own editor state. Optional because B1's mount predates it and a
   * canvas with no overlay state is a correct canvas: the slots are the artwork, the text is an
   * authoring layer on top. When present it is drawn *inside* the frame, so `toTemplatePx`
   * measures one rect for both — two measurements would put a caption a border-width away from
   * the slot it was dropped on.
   */
  overlays?: OverlayEditorState | null;
  onOverlays?: (next: OverlayEditorState) => void;
  /** Overlay gestures re-preview the composite on their own release, exactly as slot gestures do. */
  onOverlayGestureEnd?: (state: OverlayEditorState) => void;
}

/** A mount that passes overlay state but no handlers is legal; one that hands the layer `undefined` is not. */
const ignoreState = () => {};

export default function SlotCanvas(props: SlotCanvasProps) {
  const { state, onState, templateName, templateUrl, backdropUrl, refreshing, onGestureEnd, overlays, onOverlays, onOverlayGestureEnd } = props;
  const frame = useRef<HTMLDivElement | null>(null);
  /** Last pointer sample, in template px. Null doubles as "no gesture in flight". */
  const last = useRef<{ left: number; top: number } | null>(null);
  /**
   * Which arm of `move` is running. It cannot be read off `ev.currentTarget` at
   * pointer-move time: that handler lives on the frame, so `currentTarget` is the
   * frame and the handle that started the gesture is invisible — every resize
   * would then be a drag. `begin` records it, `move` obeys it.
   */
  const gesture = useRef<Gesture>('move');
  /** The slot the gesture is acting on, so the rotate arm knows which centre to pivot around. */
  const anchor = useRef<string | null>(null);
  /**
   * Where the pointer was when this gesture began, and the slots as they were, both
   * in template px. A gesture is measured from its origin, never from the previous
   * event: the reducer snaps, and snapping an already-snapped increment quantises
   * the error at every sample. Measured in the browser on a `gridSize: 20` slot —
   * eight synthetic moves of 5 screen px (127.8 template px of pointer travel) put
   * the box at `x: 300`, and a move smaller than half a grid never reached the
   * rounding boundary at all, so a slow drag sticks. Origin-relative deltas snap
   * once, at the end of the gesture, which is the position the pointer is at.
   */
  const origin = useRef<EditorState>(state);
  const start = useRef<{ left: number; top: number }>({ left: 0, top: 0 });
  /**
   * The state this component last emitted, in a ref, so `end` can hand the parent the
   * result of the gesture even though no React render is guaranteed to have landed
   * between two pointer events.
   */
  const latest = useRef<EditorState>(state);

  /**
   * Maps a pointer sample onto the template's own pixel space.
   *
   * Measured against the frame's padding box, not its client rect: the frame has a
   * 1 px border, absolutely positioned children are laid out from the padding edge,
   * and the difference is 3 template px on a 1080-wide canvas shown 338 px wide —
   * most of the 4 px tolerance an alignment guide snaps on.
   */
  function toTemplatePx(ev: ReactPointerEvent) {
    const el = frame.current;
    if (!el) return { left: 0, top: 0 };
    const rect = el.getBoundingClientRect();
    const bx = el.clientLeft || 0;
    const by = el.clientTop || 0;
    const width = rect.width - bx * 2;
    const height = rect.height - by * 2;
    if (width <= 0 || height <= 0) return { left: 0, top: 0 };
    return {
      left: ((ev.clientX - rect.left - bx) / width) * state.canvas.width,
      top: ((ev.clientY - rect.top - by) / height) * state.canvas.height,
    };
  }

  /** The one exit for a dispatch: the ref and the parent receive the same object. */
  function apply(next: EditorState) {
    latest.current = next;
    onState(next);
  }

  /**
   * The one exit for a gesture that is not a pointer drag — a chord or a button.
   *
   * Two rules live here. The state is published whether or not geometry moved, because the
   * refusal sentence and the ratio toggle are both answers the admin has to see. The re-
   * preview is not: `revision` counts committed gestures (types.ts:42), so a refused delete
   * or a ratio toggle cannot queue a render of a layout that did not change.
   */
  function commit(next: EditorState) {
    apply(next);
    if (next.revision !== state.revision) onGestureEnd(next);
  }

  function begin(ev: ReactPointerEvent, action: Gesture, key: string) {
    ev.stopPropagation();
    // Capture on the element the handler is attached to, so the frame's move/end
    // still receive the events as they bubble while the pointer is over a handle.
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    // Adopt the parent's state at gesture start — add/remove slot, undo or a draft
    // reload all happen between gestures, never during one.
    latest.current = state;
    gesture.current = action;
    anchor.current = key;
    const at = toTemplatePx(ev);
    last.current = at;
    start.current = at;
    // Which grabs reselect is the module's rule, not the component's: Shift toggles, and
    // a plain click inside the group must leave the group intact so the drag moves all of
    // it. See `selectOnGrab` and its cases in editor.test.ts.
    const grab = action === 'move' ? selectOnGrab(state.selection, key, ev.shiftKey) : null;
    if (grab) apply(reduceEditor(state, grab));
    // After the select: `drag` and `resize` act on the selection, and a gesture that
    // has to include the click that made it must measure from the state that has it.
    origin.current = latest.current;
  }

  function move(ev: ReactPointerEvent) {
    if (!last.current) return;
    const at = toTemplatePx(ev);
    // The sample is stored only as the "gesture in flight" flag `end` reads; the
    // distance handed to the reducer is measured from `start`, once per event,
    // against `origin` — see `origin`'s comment for why incremental breaks snapping.
    last.current = at;
    const delta = { left: at.left - start.current.left, top: at.top - start.current.top };
    if (gesture.current === 'rotate') {
      const rect = frame.current?.getBoundingClientRect();
      const s = origin.current.slots.find((x) => x._key === anchor.current);
      if (!rect || !s) return;
      const cx = rect.left + ((s.x + s.width / 2) / state.canvas.width) * rect.width;
      const cy = rect.top + ((s.y + s.height / 2) / state.canvas.height) * rect.height;
      // Absolute angle, not a delta, so a rotating gesture cannot drift. The +90
      // makes "straight up from the centre" 0°, which is what the field means.
      const degrees = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      apply(reduceEditor(origin.current, { type: 'setRotation', degrees, snap: ev.shiftKey ? 15 : undefined }));
      return;
    }
    if (delta.left === 0 && delta.top === 0) return;
    if (gesture.current === 'move') apply(reduceEditor(origin.current, { type: 'drag', delta }));
    else apply(reduceEditor(origin.current, { type: 'resize', handle: gesture.current, delta }));
  }

  function end() {
    if (!last.current) return;
    last.current = null;
    onGestureEnd(latest.current);
  }

  /**
   * Arrow keys, Delete and the undo chords. The map lives in `keys.ts` as a pure function
   * because nothing in this package can fire a keyboard event in a test; the two lines below
   * are the only thing between a chord and the reducer.
   *
   * The base is the `state` prop, not `latest.current`: the canvas mount in `page.tsx`
   * re-derives the prop from `slotDrafts` through `mergeCanvas` on every render, and discrete
   * events flush before the next one arrives, so the prop is the freshest answer and the ref
   * is the one that can be behind a row switch.
   */
  function key(ev: ReactKeyboardEvent<HTMLDivElement>) {
    const action = editorKeyAction(ev.key, { shift: ev.shiftKey, meta: ev.metaKey, ctrl: ev.ctrlKey, alt: ev.altKey });
    if (!action) return;
    ev.preventDefault();
    commit(reduceEditor(state, action));
  }

  /** A button and its chord dispatch the same action, so they share the guard and the exit. */
  function runTool(tool: CanvasTool) {
    const action = tool.action(state);
    if (!action) return;
    commit(reduceEditor(state, action));
    // Focus stays on the button after a click, and the handler is on the frame: without this
    // the bar would advertise a keyboard and then break it on the first click.
    frame.current?.focus();
  }

  return (
    <>
      <div role="toolbar" aria-label="Slot canvas tools" style={BAR}>
        {CANVAS_TOOLS.map((tool) => {
          const off = tool.disabled(state);
          return (
            <button
              key={tool.id}
              type="button"
              data-canvas-action={tool.id}
              title={tool.title}
              disabled={off}
              onClick={() => runTool(tool)}
              style={{ ...TOOL, cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.45 : 1 }}
            >
              {tool.label}
            </button>
          );
        })}
      </div>
      <div
        ref={frame}
        data-testid="slot-canvas"
        tabIndex={0}
        aria-label={`${templateName} slot canvas — arrow keys nudge, Shift+arrows nudge by 10, Delete removes the selection`}
        onKeyDown={key}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        style={{ position: 'relative', width: '100%', aspectRatio: `${state.canvas.width} / ${state.canvas.height}`, touchAction: 'none', border: `1px solid ${colors.border}`, borderRadius: 6, overflow: 'hidden', background: colors.bg }}
      >
        {/* The composite when there is one, the raw template when there is not: a box
            dragged over the template is placement, and the note below says so. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={backdropUrl ?? templateUrl}
          alt={backdropUrl ? `The rendered composite for ${templateName}` : templateName}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'fill', opacity: refreshing ? 0.45 : 1 }}
        />
        {backdropUrl === null && (
          <p style={{ ...NOTE, left: 8, bottom: 8 }}>
            Choose a sample image to see the real composite — boxes below are placement only.
          </p>
        )}
        {refreshing && (
          <p data-testid="stale-flag" style={{ ...NOTE, right: 8, top: 8 }}>previous render</p>
        )}
        {/*
          The reducer's own sentence, verbatim (types.ts:40). Without this, pressing Delete on
          the only contestant slot does nothing at all: the box stays, the selection stays, and
          the admin has no way to tell a refused gesture from a dead button. `role="status"` so
          the reason is announced, and it clears with the refusal because a message that outlives
          the gesture that caused it reads as a property of the layout.
        */}
        {state.refusal && (
          <p data-testid="canvas-refusal" role="status" style={{ ...NOTE, right: 8, bottom: 8, background: tint(colors.danger, 0.9) }}>
            {state.refusal.reason}
          </p>
        )}
        {/*
          The caption editor's refusal is a different state's sentence, so it needs its own banner:
          a panel field rejected for shape (`a colour must be a #rrggbb value…`) would otherwise be
          unreportable, and the two are allowed to be on screen at once because they are about
          different rows. Cornered away from the slot banner so neither covers the other.
        */}
        {overlays?.refusal && (
          <p data-testid="overlay-refusal" role="status" style={{ ...NOTE, left: 8, top: 8, background: tint(colors.danger, 0.9) }}>
            {overlays.refusal.reason}
          </p>
        )}

        {state.guides.map((g) => (
          <div
            /* `axis`+`matchedKey` alone can repeat: snapping.ts:66 dedupes a pair only
               when the positions are within 0.5 % of each other, so a slot that meets
               one reference on both its left and its right edge legitimately reports
               two lines. The triple cannot repeat — an exact repeat is what :66 drops. */
            key={`${g.axis}-${g.matchedKey}-${g.position}`}
            data-guide={g.axis}
            style={{ position: 'absolute', background: colors.warning, ...(g.axis === 'x' ? { left: `${g.position}%`, top: 0, width: 1, height: '100%' } : { top: `${g.position}%`, left: 0, height: 1, width: '100%' }) }}
          />
        ))}

        {state.slots.map((s) => {
          const box = projectToScreen({ left: s.x, top: s.y, width: s.width, height: s.height }, state.canvas);
          const selected = state.selection.includes(s._key);
          const editable = !s.locked;
          return (
            <div
              key={s._key}
              data-slot={s._key}
              data-locked={s.locked ? 'true' : 'false'}
              onPointerDown={(ev) => { if (editable) begin(ev, 'move', s._key); }}
              style={{
                position: 'absolute', left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%`,
                boxSizing: 'border-box', cursor: editable ? 'move' : 'not-allowed',
                border: `2px solid ${s.locked ? colors.muted : selected ? colors.primary : colors.info}`,
                background: selected && editable ? tint(colors.primary, 0.18) : 'transparent',
                transform: s.rotation ? `rotate(${s.rotation}deg)` : undefined,
              }}
            >
              <span style={TAG}>{s.slotName || s.slotType}</span>
              {selected && editable && (
                <>
                  {HANDLES.map((h) => (
                    <span
                      key={h}
                      data-handle={h}
                      data-slot={s._key}
                      onPointerDown={(ev) => begin(ev, h, s._key)}
                      style={{ position: 'absolute', width: 10, height: 10, background: '#fff', border: `1px solid ${colors.primary}`, borderRadius: 2, cursor: `${h}-resize`, ...HANDLE_STYLE[h] }}
                    />
                  ))}
                  <span data-handle="rotate" data-slot={s._key} onPointerDown={(ev) => begin(ev, 'rotate', s._key)} style={{ position: 'absolute', left: '50%', top: -22, transform: 'translateX(-50%)', width: 12, height: 12, borderRadius: '50%', background: colors.warning, cursor: 'grab' }} />
                </>
              )}
            </div>
          );
        })}

        {/* Painted last, because the renderer paints it last: `compositeWithSharp` lays text over
            every slot, so a caption DOM-ordered before the boxes would look wrong in exactly the
            way the portrait does not. */}
        {overlays && (
          <OverlayLayer
            state={overlays}
            project={toTemplatePx}
            onState={onOverlays ?? ignoreState}
            onGestureEnd={onOverlayGestureEnd ?? ignoreState}
          />
        )}
      </div>
    </>
  );
}
