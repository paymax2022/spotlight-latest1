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
 */
import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { colors, tint } from '@/components/ui/vuexy';
import { reduceEditor } from '@/lib/template-layout/editor';
import { projectToScreen } from '@/lib/template-layout/vendor/layout-core';
import type { EditorState, HandleId } from '@/lib/template-layout/types';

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
}

export default function SlotCanvas(props: SlotCanvasProps) {
  const { state, onState, templateName, templateUrl, backdropUrl, refreshing, onGestureEnd } = props;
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
    if (action === 'move' && !state.selection.includes(key)) {
      apply(reduceEditor(state, { type: 'select', key, additive: ev.shiftKey }));
    }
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

  return (
    <div
      ref={frame}
      data-testid="slot-canvas"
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
    </div>
  );
}
