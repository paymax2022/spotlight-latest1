'use client';

/**
 * The text-layer canvas: an SVG drawn over the slot canvas, in the frame's own coordinates.
 *
 * Two facts shape everything below.
 *
 * **One coordinate system.** The svg carries `viewBox="0 0 w h"` for the template's pixel size,
 * so a caption's `x`, `y` and `font-size` are the numbers `template_text_overlays` stores and the
 * numbers `buildTextOverlaySVG` writes into the renderer's document (`imageCompositor.ts:424-432`).
 * The frame's CSS size is then the only scale factor, which is what makes the drawn caption the
 * real one at any column width — the same argument B1 makes for `projectToScreen`, in the one
 * medium where SVG can state it directly. `preserveAspectRatio="none"` keeps the guide, the rule
 * and the glyphs on that single mapping even when the frame is a rounding hair off the aspect.
 *
 * **`y` is the baseline.** The renderer emits `<text x y>` with no `dominant-baseline`, so the
 * stored row describes where the letters *sit*, not where they start. The guide is therefore one
 * em above `y` (`overlayEmBox`), and the hairline rule is drawn on `y` itself: the console shows
 * the author which of the two numbers they are dragging.
 *
 * The layer owns its gesture pipeline, but no decisions, and a published row gets no handler at
 * all rather than one that returns early, so its `cursor: not-allowed` is the truth and not a hint. Which grab reselects is `selectOnGrab`
 * (shared with slots, because the rule is the same), and what a drag does is
 * `reduceOverlayEditor` — a *separate* reducer from the slot canvas, so undoing a caption cannot
 * undo a slot move the admin made before it. `pointerEvents: 'none'` on the svg, with each row
 * opting back in, is what keeps a full-canvas layer from sitting on top of B1's slots: an
 * overlay only steals a pointer when the pointer is actually on it.
 */
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { colors, tint } from '@/components/ui/vuexy';
import { selectOnGrab } from '@/lib/template-layout/editor';
import {
  READ_ONLY_REASON,
  overlayEmBox,
  overlayPaintOrder,
  reduceOverlayEditor,
} from '@/lib/template-layout/overlay-editor';
import type { OverlayEditorState } from '@/lib/template-layout/overlay-editor';
import { HEX_COLOR, OVERLAY_FONT_FAMILY, resolveOverlayText } from '@/lib/template-layout/vendor/overlay-core';

/**
 * The colour `buildTextOverlaySVG` falls back to when a stored row fails `HEX_COLOR`
 * (`imageCompositor.ts:411-422`). Naming it here is not a second rule: the renderer has to keep
 * its own copy because it cannot import from the console, and the value is pinned by the
 * compositor's tests. What this file must not do is draw the author's raw string, because a row
 * written by hand — `field_type` and `color` are plain TEXT columns — would otherwise be
 * interpolated into `fill="…"` and could close the attribute.
 */
const RENDERER_FALLBACK_FILL = '#FFFFFF';

const GUIDE_STROKE = 1;
const SELECTED_STROKE = 2;

export interface OverlayLayerProps {
  state: OverlayEditorState;
  /**
   * Maps a pointer sample onto template pixels. Handed down from `SlotCanvas`, which measures the
   * frame's padding box in `toTemplatePx`: a second measurement of a second rect would put the
   * caption a border-width away from the slot it was dropped on.
   */
  project: (ev: ReactPointerEvent) => { left: number; top: number };
  onState: (next: OverlayEditorState) => void;
  /** Fires on release, so the page queues exactly one debounced composite per gesture. */
  onGestureEnd: (state: OverlayEditorState) => void;
}

export default function OverlayLayer({ state, project, onState, onGestureEnd }: OverlayLayerProps) {
  const last = useRef<{ left: number; top: number } | null>(null);
  const start = useRef<{ left: number; top: number }>({ left: 0, top: 0 });
  const origin = useRef<OverlayEditorState>(state);
  const latest = useRef<OverlayEditorState>(state);

  /** The one exit for a dispatch: the ref and the parent receive the same object. */
  function apply(next: OverlayEditorState) {
    latest.current = next;
    onState(next);
  }

  /**
   * Mirrors `SlotCanvas.begin`, including the two rules that are easy to get wrong. The sample is
   * measured from the gesture's origin rather than from the previous event, because the reducer
   * clamps and a clamped increment quantises its error at every sample. And the reselect happens
   * *before* `origin.current` is taken, so a drag started by the click that made the selection
   * moves the row it just selected.
   */
  function begin(ev: ReactPointerEvent, key: string) {
    ev.stopPropagation();
    // Capture on the row's own group so the frame keeps receiving move/end as they bubble, and a
    // pointer that leaves the glyph mid-drag still finishes the gesture.
    (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
    latest.current = state;
    const at = project(ev);
    last.current = at;
    start.current = at;
    const grab = selectOnGrab(state.selection, key, ev.shiftKey);
    if (grab) apply(reduceOverlayEditor(state, grab));
    origin.current = latest.current;
  }

  function move(ev: ReactPointerEvent) {
    if (!last.current) return;
    const at = project(ev);
    last.current = at;
    const delta = { left: at.left - start.current.left, top: at.top - start.current.top };
    if (delta.left === 0 && delta.top === 0) return;
    apply(reduceOverlayEditor(origin.current, { type: 'drag', delta }));
  }

  function end() {
    if (!last.current) return;
    last.current = null;
    onGestureEnd(latest.current);
  }

  const { width, height } = state.canvas;

  return (
    <svg
      data-overlay-layer="true"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    >
      {overlayPaintOrder(state.overlays).map((o) => {
        const em = overlayEmBox(o);
        const selected = state.selection.includes(o._key);
        const editable = !o.locked;
        // No live context: the console has no contest attached, and every field falls back to the
        // authored text (`resolveOverlayText`), which is the string the preview route composites.
        const text = resolveOverlayText({ field_type: o.fieldType, content: o.content }, {});
        const fill = HEX_COLOR.test(o.color) ? o.color : RENDERER_FALLBACK_FILL;
        const title = !editable
          ? `${o.label} — ${READ_ONLY_REASON}`
          : text === '' ? `${o.label} — nothing to draw until the caption has text` : o.label;
        return (
          <g
            key={o._key}
            data-overlay={o._key}
            data-selected={selected ? 'true' : 'false'}
            data-locked={o.locked ? 'true' : 'false'}
            onPointerDown={editable ? (ev) => begin(ev, o._key) : undefined}
            style={{ pointerEvents: 'auto', cursor: editable ? 'move' : 'not-allowed' }}
          >
            <title>{title}</title>
            {/*
              The grab target is the em box, not the glyph run: a caption's advance width belongs
              to the font and the console has no text measurer, so the rectangle the reducer clamps
              is the only honest box to draw, and an empty caption still needs one to be findable.
              The descender hanging below the baseline is the approximation stated out loud.
            */}
            <rect
              data-overlay-guide={o._key}
              x={em.left}
              y={em.top}
              width={em.width}
              height={em.height}
              fill={selected && editable ? tint(colors.primary, 0.18) : 'transparent'}
              stroke={o.locked ? colors.muted : selected ? colors.primary : colors.info}
              strokeWidth={selected ? SELECTED_STROKE : GUIDE_STROKE}
              strokeDasharray={text === '' ? '4 3' : undefined}
              pointerEvents="all"
            />
            <line
              data-baseline={o._key}
              x1={0}
              y1={o.y}
              x2={width}
              y2={o.y}
              stroke={selected ? colors.warning : colors.muted}
              strokeOpacity={selected ? 0.9 : 0.35}
              strokeWidth={1}
              strokeDasharray="6 4"
              pointerEvents="none"
            />
            {text !== '' && (
              <text
                data-overlay-text={o._key}
                x={o.x}
                y={o.y}
                fill={fill}
                fontSize={Math.max(1, Math.round(o.fontSize))}
                fontWeight={o.fontWeight}
                fontFamily={OVERLAY_FONT_FAMILY}
              >
                {text}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
