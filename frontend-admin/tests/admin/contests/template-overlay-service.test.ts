// @vitest-environment node
/**
 * Task 9 — the console's side of the overlay contract.
 *
 * Node on purpose, for the same reason `template-studio-request.test.ts` is: this
 * package's default jsdom environment cannot start a worker on this machine's Node
 * 22.14.0 (undici 8.12.3 binds `zlib.createZstdDecompress`, which does not exist
 * before 22.15), so the whole jsdom corpus dies before a test runs. Nothing here
 * needs a DOM — it stubs `fetch` and reads the request body.
 *
 * Three things are worth the file, and each is a failure a reviewer cannot see by
 * reading the component:
 *
 *   the model     `ContestTemplate.textOverlays` used to be `unknown[]`, kept "so the
 *                 raw payload round-trips". It cannot round-trip if the console never
 *                 reads it, and the first consumer that does (Task 12's panel) needs a
 *                 type that states `fontSize` rather than one that lets it be anything.
 *                 So the mapper must *name* the ten fields — and must drop the four the
 *                 server owns (`templateId`, `createdAt`, `updatedAt`, and the row `id`
 *                 on the way out), because `PUT …/overlays` is a replace and a body
 *                 carrying a stale `templateId` is a body about a different template.
 *
 *   the replace   `replaceTemplateOverlays` is `replaceTemplateSlots` with a different
 *                 danger: the web validator requires all nine fields on every row and
 *                 says so with `overlay_field_missing` — "a field the payload omits is
 *                 not kept from the row that was there — it is lost". So the emitted
 *                 keys are asserted as a set, not as a subset.
 *
 *   the three states  Task 8's route reads an absent `overlaysJson` as "preview what is
 *                 stored" and `'[]'` as "preview none". Two different intents, and the
 *                 cheap way to lose one is a helper that writes
 *                 `overlays.length ? JSON.stringify(…) : undefined`. Hence the case
 *                 below that asks for `'[]'` by name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getContestTemplate,
  overlaysJsonForPreview,
  previewContestTemplate,
  replaceTemplateOverlays,
  type TemplateTextOverlay,
  type TemplateTextOverlayInput,
} from '@/services/contestTemplatesService';

const BASE = 'http://127.0.0.1:3001/api/web-proxy/api/admin/voting/contest-templates';

/** One stored row, exactly as `_shared.ts`'s `mapOverlayRow` answers it. */
function storedRow(over: Record<string, unknown> = {}) {
  return {
    id: 'ov-1',
    templateId: 't-1',
    label: 'Title',
    fieldType: 'contest_title',
    content: 'Miss Spotlight 2026',
    x: 64,
    y: 512,
    fontSize: 48,
    fontWeight: 'bold',
    color: '#ffd166',
    zIndex: 10,
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
    ...over,
  };
}

/** The nine fields `validateOverlays` requires, and nothing else. */
const WIRE_KEYS = ['label', 'fieldType', 'content', 'x', 'y', 'fontSize', 'fontWeight', 'color', 'zIndex'];

function draft(over: Partial<TemplateTextOverlayInput> = {}): TemplateTextOverlayInput {
  return {
    label: 'Title',
    fieldType: 'custom',
    content: 'VOTE',
    x: 40,
    y: 520,
    fontSize: 64,
    fontWeight: 'bold',
    color: '#FFD166',
    zIndex: 2,
    ...over,
  };
}

type Recorded = { url: string; init: RequestInit };

function stubFetch(handler: (call: Recorded) => Response) {
  const calls: Recorded[] = [];
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return calls;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function bodyOf(call: Recorded): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

beforeEach(() => {
  vi.stubEnv('ADMIN_SELF_ORIGIN', 'http://127.0.0.1:3001');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('ContestTemplate.textOverlays is the modelled row, not an unknown[]', () => {
  it('maps every column and drops the four the server owns', async () => {
    stubFetch(() => jsonResponse({ template: { id: 't-1', name: 'Miss', textOverlays: [storedRow()] } }));
    const template = await getContestTemplate('t-1');
    const [overlay] = template.textOverlays as TemplateTextOverlay[];

    expect(Object.keys(overlay).sort()).toEqual(
      ['color', 'content', 'fieldType', 'fontSize', 'fontWeight', 'id', 'label', 'x', 'y', 'zIndex'].sort(),
    );
    expect(overlay).toMatchObject({
      id: 'ov-1',
      label: 'Title',
      fieldType: 'contest_title',
      content: 'Miss Spotlight 2026',
      x: 64,
      y: 512,
      fontSize: 48,
      fontWeight: 'bold',
      color: '#ffd166',
      zIndex: 10,
    });
  });

  it('coerces numerics the way toSlot does, so the editor adds rather than concatenates', async () => {
    stubFetch(() =>
      jsonResponse({ template: { id: 't-1', textOverlays: [storedRow({ fontSize: '48', y: '512', zIndex: null })] } }),
    );
    const [overlay] = (await getContestTemplate('t-1')).textOverlays;
    expect(overlay.fontSize).toBe(48);
    expect(overlay.y).toBe(512);
    expect(overlay.zIndex).toBe(0);
  });

  it('treats a template with no overlays as an empty list, because the PUT replaces', async () => {
    stubFetch(() => jsonResponse({ template: { id: 't-1' } }));
    expect((await getContestTemplate('t-1')).textOverlays).toEqual([]);
  });

  it('keeps the rows in the order the server sent them', async () => {
    stubFetch(() =>
      jsonResponse({
        template: { id: 't-1', textOverlays: [storedRow({ id: 'a', zIndex: 9 }), storedRow({ id: 'b', zIndex: 1 })] },
      }),
    );
    expect((await getContestTemplate('t-1')).textOverlays.map((o) => o.id)).toEqual(['a', 'b']);
  });
});

describe('replaceTemplateOverlays', () => {
  it('PUTs the overlays route with exactly the nine required fields per row', async () => {
    const calls = stubFetch(() => jsonResponse({ success: true, overlays: [] }));
    await replaceTemplateOverlays('t-1', [draft()]);

    expect(calls[0].url).toBe(`${BASE}/t-1/overlays`);
    expect(calls[0].init.method).toBe('PUT');
    expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toBe('application/json');

    const [row] = bodyOf(calls[0]).overlays as Record<string, unknown>[];
    expect(Object.keys(row).sort()).toEqual([...WIRE_KEYS].sort());
  });

  it('strips the id, trims the label and lower-cases the colour', async () => {
    const calls = stubFetch(() => jsonResponse({ success: true, overlays: [] }));
    await replaceTemplateOverlays('t-1', [
      { id: 'ov-9', ...draft({ label: '  Ribbon  ' }) } as unknown as TemplateTextOverlayInput,
    ]);

    const [row] = bodyOf(calls[0]).overlays as Record<string, unknown>[];
    expect(row).not.toHaveProperty('id');
    expect(row.label).toBe('Ribbon');
    // The web stores `color.toLowerCase()`, so a console that sends upper case reads back a
    // different string than it wrote — which would make Task 12's dirty check see an edit
    // that never happened and keep re-sending a draft the operator already saved.
    expect(row.color).toBe('#ffd166');
  });

  it('returns the rows the insert echoed, mapped', async () => {
    stubFetch(() => jsonResponse({ success: true, overlays: [storedRow({ id: 'ov-7' })] }));
    const rows = await replaceTemplateOverlays('t-1', [draft()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'ov-7', fontSize: 48, fieldType: 'contest_title' });
    expect(rows[0]).not.toHaveProperty('templateId');
  });

  it('sends an empty list as a real replace, not as an omitted body', async () => {
    const calls = stubFetch(() => jsonResponse({ success: true, overlays: [] }));
    await expect(replaceTemplateOverlays('t-1', [])).resolves.toEqual([]);
    expect(bodyOf(calls[0])).toEqual({ overlays: [] });
  });

  it('carries the server\'s own refusal sentence, so the banner can name the fix', async () => {
    stubFetch(() =>
      jsonResponse({
        success: false,
        error: 'A published template’s overlays are the ones past portraits were drawn with, so they are read-only.',
        code: 'template_is_published',
      }, 409),
    );
    await expect(replaceTemplateOverlays('t-1', [draft()])).rejects.toThrow(
      'A published template’s overlays are the ones past portraits were drawn with, so they are read-only.',
    );
  });

  it('carries the colour refusal too, since that is the guard the editor cannot replace', async () => {
    stubFetch(() =>
      jsonResponse({ success: false, error: 'overlays[0].color must be a 6-digit hex colour such as #FFD166', code: 'overlay_color_invalid' }, 400),
    );
    await expect(replaceTemplateOverlays('t-1', [draft({ color: 'red' })])).rejects.toThrow(/6-digit hex/);
  });
});

describe('overlaysJsonForPreview', () => {
  it('says nothing when there is no draft, so the route previews the stored rows', () => {
    expect(overlaysJsonForPreview(undefined)).toBeUndefined();
    expect(overlaysJsonForPreview(null)).toBeUndefined();
  });

  it('says "none" for an empty draft — a different intent from saying nothing', () => {
    expect(overlaysJsonForPreview([])).toBe('[]');
  });

  it('encodes the same rows replaceTemplateOverlays would send', () => {
    const json = overlaysJsonForPreview([draft({ label: '  Ribbon  ', color: '#FF0000' })]);
    const rows = JSON.parse(String(json)) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual([...WIRE_KEYS].sort());
    expect(rows[0]).toMatchObject({ label: 'Ribbon', color: '#ff0000', fontSize: 64, zIndex: 2 });
  });
});

describe('previewContestTemplate transports the caption draft', () => {
  const sample = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

  it('sets overlaysJson only when the caller states a draft', async () => {
    const calls = stubFetch(() => new Response(new Blob(['img']), { status: 200, headers: { 'content-type': 'image/png' } }));
    await previewContestTemplate('t-1', { sample: sample(), slotsJson: '[{"x":1}]' });
    const untouched = calls[0].init.body as FormData;
    expect(untouched.get('slotsJson')).toBe('[{"x":1}]');
    expect(untouched.has('overlaysJson')).toBe(false);

    await previewContestTemplate('t-1', { sample: sample(), overlaysJson: '[]' });
    expect((calls[1].init.body as FormData).get('overlaysJson')).toBe('[]');
  });
});
