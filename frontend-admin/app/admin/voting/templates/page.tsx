'use client';

// Contest templates — admin UI to configure what the image-compositing
// pipeline actually composites onto.
// WHY THIS EXISTS
// The pipeline (template image + contestant cutout -> final image) exists and
// define where a contestant's photo lands on it. Without this screen the
// pipeline has no template to run against and is unreachable in practice.
// Slot placement is both: SlotCanvas drags the boxes, and the numeric fields
// under each box are the same rows. The canvas projects the template's own
// pixels through the vendored layout-core, so what an admin sees is the
// geometry the compositor will use — see template-layout-sync.test.ts.

import { useState, useEffect, useCallback, useMemo, useRef, Suspense, Fragment } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Page, PageHeader, Card, Button, Input, Badge, colors, tint, thCell, tdCell } from '@/components/ui/vuexy';
import { isCurrent } from './studio-sequence';
import { listVotingContests } from '@/services/competitionsService';
import {
  listContestTemplates, createContestTemplate, updateContestTemplate, getContestTemplate,
  deleteContestTemplate, replaceTemplateSlots,
  duplicateContestTemplate, publishContestTemplate, archiveContestTemplate,
  listContestTemplateVersions, uploadSlotArt, previewContestTemplate, getStudioConfig,
  slotsJsonForPreview, overlaysJsonForPreview, replaceTemplateOverlays,
  checkTemplateImage, TEMPLATE_IMAGE_ACCEPT, TEMPLATE_MAX_MB, TEMPLATE_FORMATS_LABEL,
  type ContestTemplate, type ContestTemplatePatch, type StudioConfig, type TemplateSlot,
  type TemplateSlotInput, type TemplateSlotType, type TemplateCropMode, type TemplateStatus,
  type TemplateSlotAnchor, type TemplateVersion, type TemplateTextOverlay, type TemplateTextOverlayInput,
} from '@/services/contestTemplatesService';
import TemplateStudio, { type SlotArtPatch, type StudioPatch } from './TemplateStudio';
import SlotCanvas from './SlotCanvas';
import OverlayPanel from './OverlayPanel';
import { commitEditor, mergeCanvas } from '@/lib/template-layout/editor';
import { commitOverlayEditor, mergeOverlayCanvas } from '@/lib/template-layout/overlay-editor';
import type { EditorOverlay, OverlayEditorState } from '@/lib/template-layout/overlay-editor';
import type { EditorSlot, EditorState } from '@/lib/template-layout/types';
import type { VotingContest } from '@/types/competitions';

const STATUS_COLOR: Record<TemplateStatus, string> = {
  draft: colors.muted,
  active: colors.success,
  archived: colors.warning,
};

const SLOT_TYPES: TemplateSlotType[] = ['contestant', 'runner_up', 'badge', 'logo', 'custom'];
const CROP_MODES: TemplateCropMode[] = ['cover', 'contain', 'fill', 'none'];

type SlotDraft = TemplateSlotInput & { id?: string; _key: string };

function toDraft(s: TemplateSlot): SlotDraft {
  return { ...s, _key: s.id };
}

function newDraft(order: number): SlotDraft {
  return {
    _key: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    slotName: '',
    slotType: 'contestant',
    slotOrder: order,
    x: 0, y: 0, width: 100, height: 100,
    rotation: 0, zIndex: 0, scale: 1,
    cropMode: 'cover', borderRadius: 0, opacity: 1,
    // The four P2 art columns, stated on a brand-new slot as their stored defaults.
    // A draft that omitted them would be the one payload shape the slot writer
    // refuses: rows are replaced, not merged, so a slot that says nothing about its
    // image loses it — and a new slot has no image to keep, so `null` is the truth.
    imageUrl: null,
    anchor: 'auto' as TemplateSlotAnchor,
    bleed: false,
    faceProtect: true,
    // Same rule for the grid columns (20260405700000:126-127 defaults): state
    // them, so a brand-new slot writes exactly what a stored slot round-trips.
    snapToGrid: false,
    gridSize: 10,
  };
}

/**
 * A draft row as the canvas sees it: the same fields, plus the one fact the row
 * knows and the draft does not — whether it may be moved. `locked` follows
 * `TemplateStudio.tsx:155` verbatim rather than inventing a second reading of D6,
 * so the panel greying a control and the canvas refusing a drag can never disagree.
 */
function toEditorSlot(d: SlotDraft, t: ContestTemplate): EditorSlot {
  return { ...d, locked: t.status !== 'draft' };
}

/**
 * The caption draft, shaped exactly as `SlotDraft` is: the columns the writer takes, plus the two
 * the page invents. `_key` is the row's id when it has one, so a stored row keeps its identity
 * across a re-read and a new row is still addressable by the canvas and the layer list alike.
 * `toWireOverlay` (service) is the only mapper that turns this into a body — the page never
 * strips fields by hand a second time.
 */
type OverlayDraft = TemplateTextOverlayInput & { id?: string; _key: string };

function toOverlayDraft(o: TemplateTextOverlay): OverlayDraft {
  return { ...o, _key: o.id };
}

/**
 * Same D6 reading as `toEditorSlot`, from the same sentence: a published template's rows are
 * shown but not editable, and the canvas, the panel and the reducer must agree on which rows those
 * are without either surface re-reading `status`.
 */
function toEditorOverlay(d: OverlayDraft, t: ContestTemplate): EditorOverlay {
  return { ...d, locked: t.status !== 'draft' };
}

/**
 * How long a settled gesture waits before it asks the renderer for that layout.
 *
 * Not a tick count: the route runs the whole sharp pipeline (fetch, composite,
 * encode), so one preview per pointer-up is the expensive reading of a burst —
 * nudge a handle and the request already in flight is obsolete. 600 ms is the
 * number the spec gives (§D1), and only one request is ever in flight because
 * `studioSeq` supersedes the older answer, as it does for every studio write.
 */
const CANVAS_PREVIEW_DEBOUNCE_MS = 600;

/*
 * The canvas's render state is assembled by `mergeCanvas` (editor.ts), next to the reducer it
 * has to agree with: geometry from `slotDrafts`, view state from `canvasEditor`, and the one
 * view-only slot field — `aspectLock` — carried across because `commitEditor` strips it and a
 * resize reads it from the merged state.
 */

function ContestTemplatesInner() {
  const params = useSearchParams();
  const initialContestId = params.get('contestId') ?? '';

  const [contests, setContests] = useState<VotingContest[]>([]);
  const [contestId, setContestId] = useState(initialContestId);
  const [templates, setTemplates] = useState<ContestTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [uploadName, setUploadName] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({ name: '', status: 'draft' as TemplateStatus, width: '', height: '', aspectRatio: '' });
  const [slotDrafts, setSlotDrafts] = useState<SlotDraft[]>([]);
  /**
   * The caption rows being authored, and the canvas's view of them.
   *
   * The same split as `slotDrafts`/`canvasEditor`, for the same reason: the payload and the
   * preview come from the drafts, which outlive any one gesture, while selection, refusal and the
   * undo stack belong to the surface being used. Two separate stacks is the point — `overlayEditor`
   * is not `canvasEditor`, so undoing a caption cannot undo a slot move the admin made before it.
   */
  const [overlayDrafts, setOverlayDrafts] = useState<OverlayDraft[]>([]);

  /**
   * The studio panel's state, all of it here rather than inside the panel.
   *
   * `studioConfig` is read once for the whole screen — the bound table is a
   * property of the renderer, not of a template, so refetching it per expansion
   * would only add a request that can disagree with the one already in hand.
   * `studioDraft` carries the three template-level fields while editing, because
   * the row in `templates` is the *saved* state and the sliders must move on the
   * unsaved one. Its own error/notice channels are separate from the page's so a
   * studio refusal cannot be mistaken for the upload form's, and the panel renders
   * whichever sentence the API answered with, verbatim.
   */
  const [studioConfig, setStudioConfig] = useState<StudioConfig | null>(null);
  const [studioDraft, setStudioDraft] = useState({
    photoMode: 'auto', blendPreset: 'natural', blendSettings: {} as Record<string, unknown>,
  });
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; applied: boolean; decisions?: string[] } | null>(null);
  /**
   * The canvas's view state, for whichever template is expanded.
   *
   * It never becomes the payload; `slotDrafts` does. It resets when the expansion
   * changes so a drag undone on one template is not resurrected on another, and a
   * selection naming keys from another row cannot drag nothing.
   */
  const [canvasEditor, setCanvasEditor] = useState<EditorState | null>(null);
  /** The caption layer's view state, reset with the row for exactly the reasons above. */
  const [overlayEditor, setOverlayEditor] = useState<OverlayEditorState | null>(null);
  const [versions, setVersions] = useState<TemplateVersion[] | null>(null);
  const previewRef = useRef<{ url: string } | null>(null);
  /**
   * Newest-wins token for every studio write. Issued when the admin expresses
   * an intent (open a row, publish, duplicate, archive, save, preview, read
   * history) and checked before anything derived from the request lands in
   * state — see studio-sequence.ts for the race this closes.
   */
  const studioSeq = useRef(0);
  /**
   * The sample the last preview used. The preview route composites a file and
   * stores nothing (D4), so the only copy of the photo in the composite is this
   * File — and a gesture-end preview has to reuse it. `openTemplate` clears it:
   * another row's applicant photo would describe neither template.
   */
  const previewSample = useRef<File | null>(null);
  /** The pending gesture-end preview. `null` means nothing is waiting. */
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const contest = useMemo(() => contests.find((c) => c.id === contestId), [contests, contestId]);

  const loadContests = useCallback(async () => {
    try {
      const rows = await listVotingContests();
      setContests(rows);
      setContestId((current) => current || rows[0]?.id || '');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load contests');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    if (!contestId) return;
    setError(null);
    try {
      setTemplates(await listContestTemplates(contestId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load templates');
    }
  }, [contestId]);

  useEffect(() => { void loadContests(); }, [loadContests]);
  useEffect(() => { void loadTemplates(); }, [loadTemplates]);
  // A gesture that settled 600 ms before the admin left the page has no row to
  // preview any more, and its response would write studio state onto whatever the
  // unmounted tree used to be.
  useEffect(() => () => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
  }, []);

  // One configuration read for the whole screen. The slider bounds, the preset and
  // mode lists and the slot anchors are the renderer's own tables, published by
  // /api/admin/photo-config-status, and this file must not restate any of them:
  // a locally typed range is a ceiling that can drift from the compositor's (D5).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await getStudioConfig();
        if (!cancelled) setStudioConfig(cfg);
      } catch (e) {
        if (!cancelled) {
          setStudioError(e instanceof Error ? e.message : 'Could not read the studio configuration');
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function upload() {
    if (!uploadFile) return setError('Choose an image file first');
    if (!uploadName.trim()) return setError('Template name is required');
    if (!contestId) return setError('Select a contest first');
    // Second gate, same sentence as the picker: a file that the API must refuse
    // should never spend the upload's worth of time getting there.
    const fileProblem = checkTemplateImage(uploadFile);
    if (fileProblem) return setError(fileProblem);

    setUploading(true); setError(null); setNotice(null);
    try {
      const form = new FormData();
      form.append('name', uploadName.trim());
      form.append('connectContestId', contestId);
      form.append('file', uploadFile);
      await createContestTemplate(form);
      setNotice('Template uploaded as a draft. Add slots before activating it.');
      setUploadName(''); setUploadFile(null);
      const input = document.getElementById('tpl-file') as HTMLInputElement | null;
      if (input) input.value = '';
      await loadTemplates();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  /**
   * Swap the preview image, revoking the object URL being replaced.
   *
   * The service hands back a `Blob` precisely because URL lifetime belongs to the
   * component that made it: a preview an admin never asked to keep must not stay
   * pinned to the page's memory while they open nine more templates.
   */
  function replacePreview(next: { url: string; applied: boolean; decisions?: string[] } | null) {
    const previous = previewRef.current;
    if (previous && previous.url !== next?.url) URL.revokeObjectURL(previous.url);
    previewRef.current = next;
    setPreview(next);
  }

  function openTemplate(t: ContestTemplate) {
    // Opening (or closing) a row invalidates every studio write still in
    // flight: nothing an older request resolves to belongs to this draft.
    studioSeq.current += 1;
    if (expandedId === t.id) { setExpandedId(null); return; }
    setExpandedId(t.id);
    setEditDraft({
      name: t.name,
      status: t.status,
      width: String(t.width || ''),
      height: String(t.height || ''),
      aspectRatio: t.aspectRatio || '',
    });
    setSlotDrafts(t.slots.map(toDraft));
    setCanvasEditor(null);
    setOverlayDrafts(t.textOverlays.map(toOverlayDraft));
    setOverlayEditor(null);
    // The retained sample belongs to the row that was open, not to this one:
    // compositing the previous template's photo onto this layout would describe
    // neither. A timer still waiting to fire is the same mistake one gesture late,
    // so it is cancelled here rather than left to preview a closed row.
    previewSample.current = null;
    if (previewTimer.current) {
      clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    setError(null); setNotice(null);
    // A new expansion is a new set of answers: the draft starts from this row's
    // stored values, and the previous row's error sentence, preview and history
    // are not carried over to describe it.
    setStudioDraft({
      photoMode: t.photoMode,
      blendPreset: t.blendPreset,
      blendSettings: t.blendSettings ?? {},
    });
    setStudioError(null); setStudioNotice(null); setVersions(null);
    replacePreview(null);
  }

  async function saveDetails(t: ContestTemplate) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const patch: Record<string, unknown> = {};
      if (editDraft.name.trim() && editDraft.name.trim() !== t.name) patch.name = editDraft.name.trim();
      if (editDraft.status !== t.status) patch.status = editDraft.status;
      if (editDraft.width) patch.width = Number(editDraft.width);
      if (editDraft.height) patch.height = Number(editDraft.height);
      if (editDraft.aspectRatio) patch.aspectRatio = editDraft.aspectRatio;
      await updateContestTemplate(t.id, patch);
      setNotice('Template updated.');
      await loadTemplates();
    } catch (e) {
      // The backend rejects status: 'active' when there's no contestant slot yet —
      // surface that message verbatim rather than a generic failure.
      setError(e instanceof Error ? e.message : 'Could not update the template');
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: ContestTemplate) {
    if (!window.confirm(`Delete the "${t.name}" template? This cannot be undone.`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await deleteContestTemplate(t.id);
      setNotice(`Deleted "${t.name}".`);
      if (expandedId === t.id) setExpandedId(null);
      await loadTemplates();
    } catch (e) {
      // 409: must archive an active template before it can be deleted.
      setError(e instanceof Error ? e.message : 'Could not delete the template');
    } finally {
      setBusy(false);
    }
  }

  /** `boolean` joins the value types because `snapToGrid` is a column the numeric fields cannot carry. */
  function updateSlot(key: string, field: keyof SlotDraft, value: string | number | boolean) {
    setSlotDrafts((prev) => prev.map((s) => (s._key === key ? { ...s, [field]: value } : s)));
  }

  function addSlot() {
    setSlotDrafts((prev) => [...prev, newDraft(prev.length)]);
  }

  function removeSlot(key: string) {
    setSlotDrafts((prev) => prev.filter((s) => s._key !== key));
  }

  /**
   * The one path a caption draft takes, from either surface.
   *
   * `mergeOverlayCanvas` is called once per expanded row per render (`overlayViewState` below),
   * and the two consumers get the same object: rows from `overlayDrafts`, view state from
   * `overlayEditor`, and the template's own pixel box. Writing from the canvas and writing from
   * the field panel therefore land in the same list, which is the property the whole overlay arc
   * exists to keep — `replaceTemplateOverlays` replaces *every* row, so a second list would delete
   * whatever the first one did not know about.
   */
  const writeOverlays = (next: OverlayEditorState) => {
    setOverlayEditor(next);
    setOverlayDrafts(commitOverlayEditor(next));
  };

  const overlayViewState = (t: ContestTemplate) =>
    mergeOverlayCanvas(overlayEditor, overlayDrafts.map((d) => toEditorOverlay(d, t)), { width: t.width, height: t.height });

  async function saveOverlays(t: ContestTemplate) {
    setBusy(true); setError(null); setNotice(null);
    try {
      // Straight through, no field-stripping here: `toWireOverlay` owns the nine columns, trims
      // the label and lower-cases the colour, and `replaceTemplateOverlays` is the only writer.
      // A blank name is impossible from the panel (the reducer refuses it), and if a row was
      // written by hand the route's own sentence is the answer.
      await replaceTemplateOverlays(t.id, overlayDrafts);
      setNotice('Text layers saved.');
      await loadTemplates();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save text layers');
    } finally {
      setBusy(false);
    }
  }

  async function saveSlots(t: ContestTemplate) {
    if (slotDrafts.some((s) => !s.slotName.trim())) {
      return setError('Every slot needs a name');
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      const payload: TemplateSlotInput[] = slotDrafts.map(({ _key, id, ...rest }) => ({
        ...rest,
        slotName: rest.slotName.trim(),
      }));
      await replaceTemplateSlots(t.id, payload);
      setNotice('Slots saved.');
      await loadTemplates();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save slots');
    } finally {
      setBusy(false);
    }
  }

  /**
   * The studio panel's callbacks. All of them write through the service, so the
   * rules about what a slot payload may omit live in one file (see
   * `toWireSlot`), and the rules about which rows are writable live on the server.
   */
  function applyStudioPatch(patch: StudioPatch) {
    setStudioDraft((prev) => ({
      ...prev,
      ...(patch.photoMode !== undefined ? { photoMode: patch.photoMode } : {}),
      ...(patch.blendPreset !== undefined ? { blendPreset: patch.blendPreset } : {}),
      // Key-wise merge: moving one slider must not erase the other overrides, and a
      // knob nobody touched stays unset instead of being written as a fresh
      // override of the position it happens to be drawn at.
      ...(patch.blendSettings !== undefined ? { blendSettings: { ...prev.blendSettings, ...patch.blendSettings } } : {}),
    }));
  }

  function applySlotArt(key: string | undefined, patch: SlotArtPatch) {
    if (!key) return;
    setSlotDrafts((prev) => prev.map((s) => (s._key === key ? { ...s, ...patch } : s)));
  }

  function onSlotField(index: number, patch: SlotArtPatch) {
    applySlotArt(slotDrafts[index]?._key, patch);
  }

  /**
   * Re-read the row after any write, so the panel shows stored truth, not intent.
   * `op` is the sequence number of the write that caused the refresh: if the
   * admin opened another row while it ran, this row's stored values must not
   * overwrite the draft they are now looking at (they can still reach this row
   * by opening it again, which re-reads it from scratch).
   */
  async function refreshStudioRow(id: string, op: number) {
    const fresh = await getContestTemplate(id);
    if (!isCurrent(studioSeq.current, op)) return fresh;
    setStudioDraft({
      photoMode: fresh.photoMode,
      blendPreset: fresh.blendPreset,
      blendSettings: fresh.blendSettings ?? {},
    });
    setSlotDrafts(fresh.slots.map(toDraft));
    setOverlayDrafts(fresh.textOverlays.map(toOverlayDraft));
    await loadTemplates();
    return fresh;
  }

  async function uploadArt(t: ContestTemplate, index: number, file: File) {
    const key = slotDrafts[index]?._key;
    // Same gate as the frame upload, before the transfer: a `.mov` spends nothing
    // but the click, and the admin learns why from the same sentence either way.
    const problem = checkTemplateImage(file);
    if (problem) return setStudioError(problem);
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    try {
      const url = await uploadSlotArt(t.id, file);
      applySlotArt(key, { imageUrl: url });
      setStudioNotice('Art uploaded and placed on that slot. It reaches the template when you save.');
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not upload the slot image');
    } finally {
      setStudioBusy(false);
    }
  }

  async function saveStudio(t: ContestTemplate) {
    if (slotDrafts.some((s) => !s.slotName.trim())) {
      return setStudioError('Every slot needs a name');
    }
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    const op = ++studioSeq.current;
    try {
      const patch: ContestTemplatePatch = {};
      if (studioDraft.photoMode !== t.photoMode) patch.photoMode = studioDraft.photoMode;
      if (studioDraft.blendPreset !== t.blendPreset) patch.blendPreset = studioDraft.blendPreset;
      if (JSON.stringify(studioDraft.blendSettings) !== JSON.stringify(t.blendSettings ?? {})) {
        patch.blendSettings = studioDraft.blendSettings;
      }
      // Only the fields that actually moved: the route answers 400 when a PATCH
      // carries nothing updatable, and sending an unchanged preset would still be
      // a write to a row whose rendering parameters are supposed to be stable.
      const clamped = Object.keys(patch).length > 0
        ? (await updateContestTemplate(t.id, patch)).clamped
        : [];
      await replaceTemplateSlots(t.id, slotDrafts.map(({ _key, id, ...rest }) => ({
        ...rest,
        slotName: rest.slotName.trim(),
      })));
      await refreshStudioRow(t.id, op);
      if (!isCurrent(studioSeq.current, op)) return;
      setStudioNotice(
        'Studio changes saved.' +
        (clamped.length > 0 ? ` The server clamped ${clamped.join(', ')} to the renderer's bounds.` : ''),
      );
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not save the studio changes');
    } finally {
      setStudioBusy(false);
    }
  }

  /**
   * Task 11: when a gesture settles, re-render the composite from the layout that
   * has not been saved yet, so the admin sees what Save will produce.
   *
   * `onState` already pushed the new geometry into `slotDrafts` and `canvasEditor`,
   * so this only asks the renderer. Two refusals are deliberate:
   *  · no sample, no preview. The route composites a file and stores nothing (D4),
   *    so with no file there is no honest answer about a draft — the last saved
   *    backdrop stays up and the canvas keeps saying "placement only";
   *  · no mapper answer, no preview. `slotsJsonForPreview` returns null for a slot
   *    that says nothing about its art, which on the save path is a raise. A
   *    pointer-up handler must not throw over it.
   *
   * The timer coalesces: a burst of settles becomes one request, and `runPreview`
   * takes the usual `studioSeq` token, so the newest answer is the one that lands.
   */
  function queueCanvasPreview(t: ContestTemplate, next: EditorState) {
    const file = previewSample.current;
    if (!file) return;
    const slotsJson = slotsJsonForPreview(commitEditor(next));
    if (slotsJson === null) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      previewTimer.current = null;
      // The captions travel with the slot gesture. Sent alone, `slotsJson` would make the route
      // read the *stored* overlay rows, so dragging a face box would appear to erase the caption
      // an admin is still typing — the same unsaved-draft contract, on the other input surface.
      void runPreview(t, file, slotsJson, overlaysJsonForPreview(overlayDrafts));
    }, CANVAS_PREVIEW_DEBOUNCE_MS);
  }

  /**
   * The caption twin of the above, and the reason `runPreview` takes both JSON strings: one
   * composite per settled gesture, whichever surface settled it.
   *
   * No `slotsJson === null` refusal here beyond the shared one inside the call below — a caption
   * edit says nothing about slot art, so the slot payload is sent as the drafts stand and the
   * route's own guard answers if a draft is mid-flight from the slot form.
   */
  function queueOverlayPreview(t: ContestTemplate, next: OverlayEditorState) {
    const file = previewSample.current;
    if (!file) return;
    const overlaysJson = overlaysJsonForPreview(commitOverlayEditor(next));
    const slotsJson = slotsJsonForPreview(slotDrafts);
    if (slotsJson === null) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      previewTimer.current = null;
      void runPreview(t, file, slotsJson, overlaysJson);
    }, CANVAS_PREVIEW_DEBOUNCE_MS);
  }

  async function runPreview(t: ContestTemplate, file: File | null, slotsJson?: string, overlaysJson?: string) {
    if (!file) {
      return setStudioError('Choose an image to preview with. The preview composites your own file and stores nothing.');
    }
    // Retained for the canvas: a gesture-end preview has no file of its own, and
    // the route needs one to composite against. `openTemplate` clears it, so this
    // can never carry a photo from one row's template onto another's.
    previewSample.current = file;
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    const op = ++studioSeq.current;
    try {
      const result = await previewContestTemplate(t.id, {
        sample: file,
        slotsJson,
        overlaysJson,
        photoMode: studioDraft.photoMode,
        blendPreset: studioDraft.blendPreset,
        blendSettings: studioDraft.blendSettings,
      });
      // A preview is annotated with the row it was asked against: if the admin
      // opened another row while it rendered, dropping the blob here (before an
      // object URL exists) beats pasting one row's preview onto another.
      if (!isCurrent(studioSeq.current, op)) return;
      replacePreview({
        url: URL.createObjectURL(result.blob),
        applied: result.applied,
        decisions: Object.entries(result.decisions).map(([k, v]) => `${k}: ${String(v)}`),
      });
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not render the preview');
    } finally {
      setStudioBusy(false);
    }
  }

  async function runPublish(t: ContestTemplate) {
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    const op = ++studioSeq.current;
    try {
      const { template: published, archivedIds } = await publishContestTemplate(t.id);
      if (!isCurrent(studioSeq.current, op)) return;
      setStudioNotice(
        `Published v${published.version}. ` +
        (archivedIds.length === 0
          ? 'No other template was active for this contest.'
          : `${archivedIds.length} previously active template${archivedIds.length === 1 ? ' was' : 's'} archived.`),
      );
      setVersions(null);
      await refreshStudioRow(t.id, op);
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not publish the template');
    } finally {
      setStudioBusy(false);
    }
  }

  async function runDuplicate(t: ContestTemplate) {
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    const op = ++studioSeq.current;
    try {
      // The duplicate answers with the new row *and* the slots it copied, so the
      // studio can start editing the copy without a second round trip.
      const { template: copy, slots } = await duplicateContestTemplate(t.id);
      // But it answers with neither the captions nor their count: the RPC copies the
      // `template_text_overlays` rows, the response body nests only the slots, so
      // `copy.textOverlays` is empty for a copy that is not. Reading the new row before the page
      // moves to it is what keeps Save from replacing the copied captions with nothing, and keeps
      // a failed read from leaving the source template's drafts pointed at the copy.
      const fresh = await getContestTemplate(copy.id);
      // Opening the copy IS a write: without the guard, a duplicate of a slow
      // row would re-seed the draft panel with the copy after the admin has
      // already moved to another row.
      if (!isCurrent(studioSeq.current, op)) return;
      setStudioNotice(
        `Duplicated as "${copy.name}" v${copy.version}, a draft with the same ${slots.length} slots` +
        ` and ${fresh.textOverlays.length} text layers. Edit the copy.`,
      );
      setExpandedId(copy.id);
      setCanvasEditor(null);
      setOverlayEditor(null);
      setEditDraft({
        name: copy.name,
        status: copy.status,
        width: String(copy.width || ''),
        height: String(copy.height || ''),
        aspectRatio: copy.aspectRatio || '',
      });
      setStudioDraft({
        photoMode: copy.photoMode,
        blendPreset: copy.blendPreset,
        blendSettings: copy.blendSettings ?? {},
      });
      setSlotDrafts(slots.map(toDraft));
      setOverlayDrafts(fresh.textOverlays.map(toOverlayDraft));
      setVersions(null);
      replacePreview(null);
      await loadTemplates();
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not duplicate the template');
    } finally {
      setStudioBusy(false);
    }
  }

  async function runArchive(t: ContestTemplate) {
    setStudioBusy(true); setStudioError(null); setStudioNotice(null);
    const op = ++studioSeq.current;
    try {
      const { template: archived, changed } = await archiveContestTemplate(t.id);
      if (!isCurrent(studioSeq.current, op)) return;
      setStudioNotice(changed
        ? `Archived v${archived.version}. This contest now has no active template, so new renders will not pick one up.`
        : `v${archived.version} was already archived.`);
      await refreshStudioRow(t.id, op);
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not archive the template');
    } finally {
      setStudioBusy(false);
    }
  }

  async function showHistory(t: ContestTemplate) {
    setStudioBusy(true); setStudioError(null);
    const op = ++studioSeq.current;
    try {
      const rows = await listContestTemplateVersions(t.id);
      if (!isCurrent(studioSeq.current, op)) return;
      setVersions(rows);
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : 'Could not read the version history');
    } finally {
      setStudioBusy(false);
    }
  }

  if (loading) {
    return <Page><PageHeader title="Contest Templates" /><Card><div style={{ padding: 24 }}>Loading…</div></Card></Page>;
  }

  const banner = (text: string, tone: 'danger' | 'success') => (
    <div style={{
      margin: '0 16px 16px', padding: 12, borderRadius: 6, fontSize: 13,
      background: tone === 'danger' ? '#fdecea' : '#eaf7ee',
      color: tone === 'danger' ? colors.danger : colors.success,
    }}>{text}</div>
  );

  return (
    <Page>
      <PageHeader
        title="Contest Templates"
        subtitle="Branded frames a contestant's photo gets composited onto. Configure a template's slots before activating it."
        actions={<Link href="/admin/competitions/list"><Button variant="outline">All contests</Button></Link>}
      />

      <Card>
        <div style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <label htmlFor="contest" style={{ fontSize: 13, color: colors.muted }}>Contest</label>
          <select
            id="contest"
            value={contestId}
            onChange={(e) => { setContestId(e.target.value); setExpandedId(null); }}
            style={{ padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}`, minWidth: 280 }}
          >
            {contests.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </div>

        {error && banner(error, 'danger')}
        {notice && banner(notice, 'success')}

        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={thCell} />
              <th style={thCell}>Name</th>
              <th style={thCell}>Status</th>
              <th style={thCell}>Version</th>
              <th style={thCell}>Slots</th>
              <th style={thCell} />
            </tr>
          </thead>
          <tbody>
            {templates.length === 0 && (
              <tr><td style={tdCell} colSpan={6}>No templates yet for this contest.</td></tr>
            )}
            {templates.map((t) => (
              <Fragment key={t.id}>
                <tr>
                  <td style={tdCell}>
                    {(t.thumbnailUrl || t.templateUrl) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={t.thumbnailUrl || t.templateUrl}
                        alt={t.name}
                        style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6, border: `1px solid ${colors.border}` }}
                      />
                    ) : (
                      <div style={{ width: 48, height: 48, borderRadius: 6, background: colors.border }} />
                    )}
                  </td>
                  <td style={tdCell}>{t.name}</td>
                  <td style={tdCell}><Badge text={t.status} color={STATUS_COLOR[t.status]} /></td>
                  <td style={tdCell}>v{t.version}</td>
                  <td style={tdCell}>{t.slots.length}</td>
                  <td style={tdCell}>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button variant="outline" sm onClick={() => openTemplate(t)}>
                        {expandedId === t.id ? 'Close' : 'Edit'}
                      </Button>
                      <Button variant="danger" sm disabled={busy} onClick={() => void remove(t)}>Delete</Button>
                    </div>
                  </td>
                </tr>
                {expandedId === t.id && (
                  <tr key={`${t.id}-detail`}>
                    <td style={{ ...tdCell, padding: 0 }} colSpan={6}>
                      <div style={{ padding: 16, background: '#fafafa' }}>
                        {/* Details */}
                        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', marginBottom: 12 }}>
                          <div>
                            <label style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Name</label>
                            <Input value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Status</label>
                            <select
                              value={editDraft.status}
                              onChange={(e) => setEditDraft({ ...editDraft, status: e.target.value as TemplateStatus })}
                              style={{ width: '100%', padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` }}
                            >
                              <option value="draft">draft</option>
                              <option value="active">active</option>
                              <option value="archived">archived</option>
                            </select>
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Width</label>
                            <Input type="number" min={0} value={editDraft.width} onChange={(e) => setEditDraft({ ...editDraft, width: e.target.value })} />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Height</label>
                            <Input type="number" min={0} value={editDraft.height} onChange={(e) => setEditDraft({ ...editDraft, height: e.target.value })} />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Aspect ratio</label>
                            <Input value={editDraft.aspectRatio} onChange={(e) => setEditDraft({ ...editDraft, aspectRatio: e.target.value })} placeholder="4:5" />
                          </div>
                        </div>
                        <Button variant="primary" sm disabled={busy} onClick={() => void saveDetails(t)}>
                          {busy ? 'Saving…' : 'Save details'}
                        </Button>

                        {/* Preview + slot editor */}
                        <div style={{ marginTop: 20, display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                          {t.templateUrl && t.width > 0 && t.height > 0 && (
                            <div style={{ width: 320, flexShrink: 0 }}>
                              <SlotCanvas
                                state={mergeCanvas(canvasEditor, slotDrafts.map((d) => toEditorSlot(d, t)), { width: t.width, height: t.height })}
                                onState={(next) => { setCanvasEditor(next); setSlotDrafts(commitEditor(next)); }}
                                templateName={t.name}
                                templateUrl={t.templateUrl}
                                backdropUrl={preview?.url ?? null}
                                refreshing={studioBusy}
                                onGestureEnd={(next) => queueCanvasPreview(t, next)}
                                overlays={overlayViewState(t)}
                                onOverlays={writeOverlays}
                                onOverlayGestureEnd={(next) => queueOverlayPreview(t, next)}
                              />
                              <p style={{ margin: '6px 0 0', fontSize: 11, color: colors.muted }}>
                                Drag a box to move it · Shift-click adds to the selection · click the canvas then use arrows to nudge 1 px (Shift for
                                10), Delete to remove, ⌘Z to undo. The bar above the frame sets paint order, the resize ratio and the slot list. The
                                numbers below are the same values, saved the same way. Let go and the composite re-renders that layout — unsaved, from
                                the photo you previewed — so what you see is what<strong> Save</strong> writes.
                              </p>
                            </div>
                          )}

                          <div style={{ flex: 1, minWidth: 320 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                              <h4 style={{ margin: 0, fontSize: 14 }}>Slots ({slotDrafts.length})</h4>
                              <Button variant="outline" sm onClick={addSlot}>Add slot</Button>
                              <Button variant="primary" sm disabled={busy} style={{ marginLeft: 'auto' }} onClick={() => void saveSlots(t)}>
                                {busy ? 'Saving…' : 'Save slots'}
                              </Button>
                            </div>

                            {slotDrafts.length === 0 && (
                              <p style={{ fontSize: 12, color: colors.muted }}>
                                No slots yet. A template needs at least one <code>contestant</code> slot before it can be activated.
                              </p>
                            )}

                            {slotDrafts.map((s) => (
                              <div key={s._key} style={{ border: `1px solid ${colors.border}`, borderRadius: 8, padding: 12, marginBottom: 10 }}>
                                <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                                  <Input
                                    placeholder="Slot name"
                                    value={s.slotName}
                                    onChange={(e) => updateSlot(s._key, 'slotName', e.target.value)}
                                    style={{ flex: 1 }}
                                  />
                                  <select
                                    value={s.slotType}
                                    onChange={(e) => updateSlot(s._key, 'slotType', e.target.value)}
                                    style={{ padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` }}
                                  >
                                    {SLOT_TYPES.map((v) => <option key={v} value={v}>{v}</option>)}
                                  </select>
                                  <Button variant="danger" sm onClick={() => removeSlot(s._key)}>Remove</Button>
                                </div>
                                <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))' }}>
                                  {(['slotOrder', 'x', 'y', 'width', 'height', 'rotation', 'zIndex', 'scale', 'borderRadius', 'opacity', 'gridSize'] as const).map((field) => (
                                    <div key={field}>
                                      <label style={{ display: 'block', fontSize: 11, color: colors.muted, marginBottom: 2 }}>{field}</label>
                                      <Input
                                        type="number"
                                        value={String(s[field])}
                                        onChange={(e) => updateSlot(s._key, field, Number(e.target.value))}
                                      />
                                    </div>
                                  ))}
                                  <div>
                                    <label style={{ display: 'block', fontSize: 11, color: colors.muted, marginBottom: 2 }}>cropMode</label>
                                    <select
                                      value={s.cropMode}
                                      onChange={(e) => updateSlot(s._key, 'cropMode', e.target.value)}
                                      style={{ width: '100%', padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` }}
                                    >
                                      {CROP_MODES.map((v) => <option key={v} value={v}>{v}</option>)}
                                    </select>
                                  </div>
                                  {/*
                                    The grid pair lives here, not in the numeric row,
                                    because one of the two is a boolean. `snapToGrid` was
                                    the switch nothing read until the canvas; leaving it
                                    out of the editor would keep it that way for an admin
                                    who never drags a box.
                                  */}
                                  <div>
                                    <label style={{ display: 'block', fontSize: 11, color: colors.muted, marginBottom: 2 }}>snapToGrid</label>
                                    <select
                                      value={s.snapToGrid ? 'true' : 'false'}
                                      onChange={(e) => updateSlot(s._key, 'snapToGrid', e.target.value === 'true')}
                                      style={{ width: '100%', padding: '8px 10px', fontSize: 13, borderRadius: 6, border: `1px solid ${colors.border}` }}
                                    >
                                      <option value="false">off</option>
                                      <option value="true">on</option>
                                    </select>
                                  </div>
                                </div>
                              </div>
                            ))}

                            {/*
                              The caption half of the same artwork. It sits under the slot rows,
                              not in the 320 px canvas column, because it is a form: an admin reads
                              a field name and types in it. What makes it the same list rather than
                              a second one is `writeOverlays` — the canvas drag and this panel's
                              keystroke both land in `overlayDrafts`, and `saveOverlays` sends that
                              list through the only writer.
                            */}
                            <div style={{ marginTop: 18, paddingTop: 16, borderTop: `1px solid ${colors.border}` }}>
                              {t.width > 0 && t.height > 0 ? (
                                <OverlayPanel
                                  state={overlayViewState(t)}
                                  onState={writeOverlays}
                                  onGestureEnd={(next) => queueOverlayPreview(t, next)}
                                  busy={busy}
                                  onSave={() => void saveOverlays(t)}
                                />
                              ) : (
                                <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>
                                  Set the template width and height above before adding text layers. A caption is placed in the template's own pixels, and
                                  this row has none yet.
                                </p>
                              )}
                            </div>
                          </div>
                        </div>

                        {/*
                          The studio half of the row: the three template-level blend
                          fields, each slot's art, the synchronous preview (D3) and the
                          lifecycle actions. It gets the row with the unsaved draft
                          merged over it, so the sliders move on what the admin is
                          editing rather than on what was last stored.
                        */}
                        <TemplateStudio
                          template={{ ...t, ...studioDraft }}
                          slots={slotDrafts}
                          config={studioConfig}
                          busy={studioBusy}
                          error={studioError}
                          notice={studioNotice}
                          preview={preview}
                          versions={versions}
                          onStudioChange={applyStudioPatch}
                          onSlotField={onSlotField}
                          onUploadArt={(index, file) => void uploadArt(t, index, file)}
                          onSave={() => void saveStudio(t)}
                          onPreview={(file) => void runPreview(t, file)}
                          onPublish={() => void runPublish(t)}
                          onDuplicate={() => void runDuplicate(t)}
                          onArchive={() => void runArchive(t)}
                          onShowHistory={() => void showHistory(t)}
                        />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title="Upload new template" style={{ marginTop: 16 }}>
        <div style={{ padding: 16, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <div>
            <label htmlFor="tpl-name" style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Name</label>
            <Input id="tpl-name" value={uploadName} onChange={(e) => setUploadName(e.target.value)} placeholder="Grand Finale Frame" />
          </div>
          <div>
            <label htmlFor="tpl-file" style={{ display: 'block', fontSize: 12, color: colors.muted, marginBottom: 4 }}>Image</label>
            <input
              id="tpl-file"
              type="file"
              accept={TEMPLATE_IMAGE_ACCEPT}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setUploadFile(file);
                // Refuse it as the file is picked — before the admin fills the
                // rest of the form and waits for a transfer that cannot succeed.
                const problem = checkTemplateImage(file);
                if (problem) setError(problem);
                else if (file) setError(null);
              }}
              style={{ fontSize: 13 }}
            />
            <span style={{ display: 'block', fontSize: 12, color: colors.muted, marginTop: 4 }}>
              {TEMPLATE_FORMATS_LABEL}, up to {TEMPLATE_MAX_MB}MB.
            </span>
          </div>
        </div>
        <div style={{ padding: '0 16px 16px', display: 'flex', gap: 10, alignItems: 'center' }}>
          <Button variant="primary" disabled={uploading || !contestId} onClick={() => void upload()}>
            {uploading ? 'Uploading…' : 'Upload template'}
          </Button>
          {!contestId && <span style={{ fontSize: 12, color: colors.muted }}>Select a contest above first.</span>}
        </div>
      </Card>
    </Page>
  );
}

export default function ContestTemplatesPage() {
  // useSearchParams needs a Suspense boundary under the app router.
  return (
    <Suspense fallback={<Page><PageHeader title="Contest Templates" /><Card><div style={{ padding: 24 }}>Loading…</div></Card></Page>}>
      <ContestTemplatesInner />
    </Suspense>
  );
}
