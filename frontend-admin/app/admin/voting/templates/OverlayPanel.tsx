'use client';

/**
 * The caption list, next to the canvas that draws it.
 *
 * Task 11 put the text layers on the frame; this is where an admin *writes* them. The component
 * exists as a file rather than as forty lines in `page.tsx` for the same reason `SlotCanvas` does
 * (B1): the interesting claims here are testable only if the props are the interface — that a
 * typed value either lands in the row or stays in this component's buffer, and that the panel has
 * no validator of its own.
 *
 * Three rules shape everything below.
 *
 * **One writer.** The rows come in through `state` and go out through `onState`, and both this
 * panel and the canvas are handed the *same* merged state by the page. A draft list kept here
 * would be a second answer to "what are this template's captions", and since the route replaces
 * every row, the second answer would delete the first.
 *
 * **One validator.** `reduceOverlayEditor`'s `setField` case refuses rather than clamps, so a
 * field that is mid-typing has no home in the row. That is what `held` is for: the panel keeps the
 * characters, and derives "is this value refused?" from the refusal the reducer already produced
 * (`writeOverlayField`) instead of re-testing hex or length here. Two validators disagreeing is
 * how a console ends up accepting a colour the writer answers with 400.
 *
 * **One font.** The inputs draw in the family the shipped `@font-face` declares, which is the
 * file the renderer installs (`globals.css`, `scripts/sync-template-layout.sh`), so a 48 px
 * caption is 48 px here and in the portrait.
 */
import { useState, type CSSProperties } from 'react';
import { Button, Input, colors, tint } from '@/components/ui/vuexy';
import { READ_ONLY_REASON, reduceOverlayEditor } from '@/lib/template-layout/overlay-editor';
import type { EditorOverlay, OverlayEditorState, OverlayField } from '@/lib/template-layout/overlay-editor';
import { OVERLAY_FIELD_TYPES, OVERLAY_FONT_WEIGHTS, OVERLAY_LIMITS, overlayLabelFor } from '@/lib/template-layout/vendor/overlay-core';

/**
 * What a row's inputs are showing but the row is not: the field the admin is typing in, and the
 * exact characters they typed. Values are strings because that is what a refused keystroke is —
 * `''`, `'#ff'`, `'800'` — and a number cannot hold the empty state of a cleared input.
 */
export type HeldFields = Partial<Record<OverlayField, string>>;

export interface OverlayPanelProps {
  /** The merged view state: rows, selection, refusal, undo stack. Owned by the page. */
  state: OverlayEditorState;
  onState: (next: OverlayEditorState) => void;
  /** Fires only when a gesture actually changed rows, so a refused keystroke re-renders nothing upstream. */
  onGestureEnd?: (next: OverlayEditorState) => void;
  busy: boolean;
  onSave: () => void;
}

export interface OverlayRowProps {
  overlay: EditorOverlay;
  held: HeldFields;
  onField: (key: string, field: OverlayField, value: string) => void;
  onRemove: (key: string) => void;
}

/**
 * One write, and the answer to "may I stop holding these characters?".
 *
 * The refusal is read back off the reducer's own output rather than re-derived, so a row that is
 * published (refused before the value is even looked at) and a row with an illegal colour (refused
 * by the field rule) behave the same way here: the input keeps showing what was typed and the
 * banner keeps showing the reason the reducer gave. Clearing the buffer happens when the reducer
 * accepted, which is the only moment the row and the input agree.
 */
export function writeOverlayField(
  state: OverlayEditorState,
  key: string,
  field: OverlayField,
  value: string,
): { next: OverlayEditorState; held: string | null } {
  const next = reduceOverlayEditor(state, { type: 'setField', key, field, value });
  return { next, held: next.refusal?.key === key ? value : null };
}

const FIELD_LABEL: Record<OverlayField, string> = {
  label: 'Name',
  fieldType: 'Field',
  content: 'Caption',
  fontSize: 'Size',
  fontWeight: 'Weight',
  color: 'Colour',
  zIndex: 'Layer',
};

const cell: CSSProperties = { minWidth: 0 };
const caption: CSSProperties = { display: 'block', fontSize: 11, color: colors.muted, marginBottom: 2 };
const control: CSSProperties = { width: '100%', padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` };

/**
 * A published row is rendered but inert: every control carries `disabled`, and the studio's own
 * sentence sits under it. Task 11 made the same choice on the canvas for the same reason — a
 * control that looks live and refuses is a control that lies, and the admin should read *why*
 * beside the row rather than only in the banner above it.
 */
export function OverlayRow({ overlay, held, onField, onRemove }: OverlayRowProps) {
  const show = (field: OverlayField, stored: string) => held[field] ?? stored;
  const write = (field: OverlayField) => (e: { target: { value: string } }) => onField(overlay._key, field, e.target.value);
  const off = overlay.locked;

  return (
    <div
      data-overlay-row={overlay._key}
      data-locked={off ? 'true' : 'false'}
      style={{
        border: `1px solid ${off ? colors.border : tint(colors.primary, 0.35)}`,
        borderRadius: 8,
        padding: 10,
        background: off ? colors.card : 'transparent',
        display: 'grid',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ ...cell, flex: 2 }}>
          <label style={caption} htmlFor={`${overlay._key}-label`}>{FIELD_LABEL.label}</label>
          <Input id={`${overlay._key}-label`} placeholder="Layer name" value={show('label', overlay.label)} onChange={write('label')} disabled={off} />
        </div>
        <div style={{ ...cell, flex: 2 }}>
          <label style={caption} htmlFor={`${overlay._key}-type`}>{FIELD_LABEL.fieldType}</label>
          <select id={`${overlay._key}-type`} value={overlay.fieldType} onChange={write('fieldType')} disabled={off} style={control}>
            {OVERLAY_FIELD_TYPES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <Button variant="danger" sm disabled={off} onClick={() => onRemove(overlay._key)}>Remove</Button>
      </div>

      <div style={{ ...cell }}>
        <label style={caption} htmlFor={`${overlay._key}-content`}>{FIELD_LABEL.content}</label>
        {/*
          No `maxLength`: the reducer refuses an over-long caption and the panel keeps holding it,
          which is the difference between telling the admin their line is 121 characters and
          silently saving 120 of them. A hard limit here would also be a second copy of the bound
          the vendored `OVERLAY_LIMITS` owns.
        */}
        <Input id={`${overlay._key}-content`} placeholder="What the caption says" value={show('content', overlay.content)} onChange={write('content')} disabled={off} />
      </div>

      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(88px, 1fr))' }}>
        <div style={cell}>
          <label style={caption} htmlFor={`${overlay._key}-size`}>{FIELD_LABEL.fontSize}</label>
          <Input
            id={`${overlay._key}-size`}
            type="number"
            min={OVERLAY_LIMITS.fontSizeMin}
            max={OVERLAY_LIMITS.fontSizeMax}
            value={show('fontSize', String(overlay.fontSize))}
            onChange={write('fontSize')}
            disabled={off}
          />
        </div>
        <div style={cell}>
          <label style={caption} htmlFor={`${overlay._key}-weight`}>{FIELD_LABEL.fontWeight}</label>
          <select id={`${overlay._key}-weight`} value={overlay.fontWeight} onChange={write('fontWeight')} disabled={off} style={control}>
            {OVERLAY_FONT_WEIGHTS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div style={cell}>
          <label style={caption} htmlFor={`${overlay._key}-color`}>{FIELD_LABEL.color}</label>
          {/*
            A text field, not `type="color"`: a swatch cannot express the value that is already
            stored (a hand-written row may hold anything), and it snaps to the nearest legal colour
            on every keystroke, which would make the refuse rule unobservable.
          */}
          <Input id={`${overlay._key}-color`} placeholder="#rrggbb" value={show('color', overlay.color)} onChange={write('color')} disabled={off} />
        </div>
        <div style={cell}>
          <label style={caption} htmlFor={`${overlay._key}-z`}>{FIELD_LABEL.zIndex}</label>
          <Input
            id={`${overlay._key}-z`}
            type="number"
            min={OVERLAY_LIMITS.zIndexMin}
            max={OVERLAY_LIMITS.zIndexMax}
            value={show('zIndex', String(overlay.zIndex))}
            onChange={write('zIndex')}
            disabled={off}
          />
        </div>
      </div>

      {/* The two things this panel deliberately has no input for, said where the input would be. */}
      <div style={{ fontSize: 11, color: colors.muted, display: 'grid', gap: 2 }}>
        <span>{overlayLabelFor(overlay.fieldType)}</span>
        <span>Position: drag the caption on the canvas. Its box is the font size, so there is nothing to resize.</span>
        {off && <span style={{ color: colors.warning }}>{READ_ONLY_REASON}</span>}
      </div>
    </div>
  );
}

export default function OverlayPanel({ state, onState, onGestureEnd, busy, onSave }: OverlayPanelProps) {
  /** Buffers are per row and per field; the row is the source of truth for everything else. */
  const [buffers, setBuffers] = useState<Record<string, HeldFields>>({});

  /**
   * A gesture the admin can undo, and therefore one the preview should follow. `revision` is the
   * reducer's own counter, so a refused write — which leaves the rows alone — cannot start a
   * composite job the canvas has no reason to show.
   */
  const apply = (next: OverlayEditorState) => {
    onState(next);
    if (next.revision !== state.revision) onGestureEnd?.(next);
  };

  const setField = (key: string, field: OverlayField, value: string) => {
    const { next, held } = writeOverlayField(state, key, field, value);
    apply(next);
    setBuffers((buffers) => {
      const row = { ...buffers[key] };
      if (held === null) delete row[field];
      else row[field] = held;
      return { ...buffers, [key]: row };
    });
  };

  const add = () => {
    apply(reduceOverlayEditor(state, { type: 'add' }));
  };

  /**
   * Selected, then deleted, through the reducer — so the cap, the published-row lock and the undo
   * entry all come from the code that owns them. Selecting first is how a click on one row's
   * Remove deletes that row and only that row, even when the canvas has a multi-select live.
   */
  const remove = (key: string) => {
    const selected = reduceOverlayEditor(state, { type: 'select', key });
    apply(reduceOverlayEditor(selected, { type: 'deleteSelected' }));
    setBuffers((buffers) => {
      const next = { ...buffers };
      delete next[key];
      return next;
    });
  };

  /** Undo and redo move the whole list, so no single field's held characters can still be true. */
  const step = (type: 'undo' | 'redo') => {
    apply(reduceOverlayEditor(state, { type }));
    setBuffers({});
  };

  return (
    <div style={{ display: 'grid', gap: 10, minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {/* One template literal so the count reads as one string in the DOM, not a split text node. */}
        <h4 style={{ margin: 0, fontSize: 13, color: colors.text }}>{`Text (${state.overlays.length})`}</h4>
        <div style={{ flex: 1 }} />
        <Button variant="outline" sm disabled={state.past.length === 0} onClick={() => step('undo')}>Undo</Button>
        <Button variant="outline" sm disabled={state.future.length === 0} onClick={() => step('redo')}>Redo</Button>
        <Button variant="secondary" sm onClick={add}>Add text layer</Button>
        <Button variant="primary" sm disabled={busy} onClick={onSave}>Save text layers</Button>
      </div>

      {state.refusal && (
        <div style={{ fontSize: 12, color: colors.danger, padding: '8px 10px', borderRadius: 6, background: tint(colors.danger, 0.08) }}>
          {state.refusal.reason}
        </div>
      )}

      {state.overlays.length === 0 && (
        <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>
          No text layers yet. Add one to write a title, a name or a vote count onto the artwork —
          or leave the list empty, which renders the portrait without captions.
        </p>
      )}

      {state.overlays.map((overlay) => (
        <OverlayRow key={overlay._key} overlay={overlay} held={buffers[overlay._key] ?? {}} onField={setField} onRemove={remove} />
      ))}
    </div>
  );
}
