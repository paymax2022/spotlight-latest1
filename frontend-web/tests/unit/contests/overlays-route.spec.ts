// @vitest-environment node
/**
 * The overlay write path — and the ordering of its refusals is the test.
 *
 * The route clears `template_text_overlays` before it inserts, so a refusal that happens
 * after the delete would leave a template with no text and no error the operator can act
 * on. Every case below therefore asserts `deletedFrom` as well as the status: a 400 that
 * also emptied the table is a data-loss bug wearing a validation badge.
 *
 * Gate order mirrors the slots route on purpose (`[templateId]/slots/route.ts`): permission
 * → uuid shape → body → validator → row exists → editable status → clear → insert. One
 * intentional difference: an empty overlay list is accepted on an active template, because
 * "take the caption off" is editorial, while an active template without a contestant slot
 * cannot render at all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/src/server/admin/auth', () => ({ assertAdminPermission: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from '@/lib/supabase/server';
import { assertAdminPermission } from '@/src/server/admin/auth';
import { PUT } from '@/app/api/admin/voting/contest-templates/[templateId]/overlays/route';
import { makeSupabase } from '../voting/_contest-template-fake';

const TEMPLATE_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const camel = (over: Record<string, unknown> = {}) => ({
  label: 'Vote count', fieldType: 'vote_count', content: 'VOTE NOW',
  x: 540, y: 1180, fontSize: 72, fontWeight: 'bold', color: '#FFD166', zIndex: 10, ...over,
});

const ctxFor = (templateId: string) => ({ params: Promise.resolve({ templateId }) });

function request(overlays: unknown, raw?: string) {
  return new Request('https://x/api', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: raw ?? JSON.stringify({ overlays }),
  }) as never;
}

function mount(templateRow: any, existingOverlays: any[] = []) {
  const { client, calls } = makeSupabase({ templateRow, existingOverlays });
  vi.mocked(createAdminClient).mockReturnValue(client as never);
  return calls;
}

const draft = { id: TEMPLATE_UUID, status: 'draft' };
const active = { id: TEMPLATE_UUID, status: 'active' };

beforeEach(() => vi.mocked(assertAdminPermission).mockResolvedValue(undefined as never));

describe('PUT /contest-templates/[templateId]/overlays', () => {
  it('stores a valid list and answers with the mapped rows', async () => {
    const calls = mount(draft);
    const res = await PUT(request([camel(), camel({ label: 'Title', fieldType: 'contest_title' })]), ctxFor(TEMPLATE_UUID));

    expect(res.status).toBe(200);
    expect(calls.deletedFrom).toEqual(['template_text_overlays']);
    expect(calls.insertRows).toHaveLength(2);
    expect(calls.insertRows![0]).toEqual({
      template_id: TEMPLATE_UUID, label: 'Vote count', field_type: 'vote_count', content: 'VOTE NOW',
      x: 540, y: 1180, font_size: 72, font_weight: 'bold', color: '#ffd166', z_index: 10,
    });
    const body = (await res.json()) as { success: boolean; overlays: Record<string, unknown>[] };
    expect(body.success).toBe(true);
    // camelCase back out, the same mapper the GET uses, so the console can re-render its
    // own save without a second translation.
    expect(body.overlays[0]).toMatchObject({ label: 'Vote count', fieldType: 'vote_count', fontSize: 72 });
    expect((calls.eqs ?? []).some((e) => e.table === 'template_text_overlays' && e.column === 'template_id')).toBe(true);
  });

  it('refuses a non-UUID id before touching the body, and deletes nothing', async () => {
    const calls = mount(draft);
    const res = await PUT(request([camel()]), ctxFor('not-a-uuid'));

    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('template_id_invalid');
    expect(calls.deletedFrom).toEqual([]);
    expect(calls.eqs).toHaveLength(0);
  });

  it('refuses a body that is not JSON', async () => {
    const calls = mount(draft);
    const res = await PUT(request(null, '{oops'), ctxFor(TEMPLATE_UUID));
    expect(res.status).toBe(400);
    expect(calls.deletedFrom).toEqual([]);
  });

  it('refuses a payload the validator refuses, with its code, before the clear', async () => {
    const calls = mount(draft);
    const res = await PUT(request([camel({ color: '#000" onload="alert(1)' })]), ctxFor(TEMPLATE_UUID));

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('overlay_color_invalid');
    expect(body.error).toMatch(/SVG attribute/);
    expect(calls.deletedFrom).toEqual([]);
    expect(calls.insertRows).toBeNull();
  });

  it('answers 404 for a template that does not exist, without clearing anything', async () => {
    const calls = mount(null);
    const res = await PUT(request([camel()]), ctxFor(TEMPLATE_UUID));
    expect(res.status).toBe(404);
    expect(calls.deletedFrom).toEqual([]);
  });

  it('answers 500 rather than guessing when the row read fails', async () => {
    const { client, calls } = makeSupabase({ templateRow: draft, templateReadError: { message: 'boom' } });
    vi.mocked(createAdminClient).mockReturnValue(client as never);
    const res = await PUT(request([camel()]), ctxFor(TEMPLATE_UUID));
    expect(res.status).toBe(500);
    expect(calls.deletedFrom).toEqual([]);
  });

  it('refuses to author text on an active template and points at duplicate (D6)', async () => {
    const calls = mount(active);
    const res = await PUT(request([camel()]), ctxFor(TEMPLATE_UUID));

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('template_is_published');
    expect(body.error).toMatch(/active/);
    expect(body.error).toMatch(/[Dd]uplicate/);
    expect(calls.deletedFrom).toEqual([]);
  });

  it('allows an empty list on an active template: removing the caption is editorial', async () => {
    const calls = mount(active, [{ id: 'ov-1', label: 'Old', field_type: 'custom' }]);
    const res = await PUT(request([]), ctxFor(TEMPLATE_UUID));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; overlays: unknown[] };
    expect(body.overlays).toEqual([]);
    expect(calls.deletedFrom).toEqual(['template_text_overlays']);
    expect(calls.insertRows).toBeNull();
  });

  it('reports an authorization failure without clearing the table', async () => {
    vi.mocked(assertAdminPermission).mockRejectedValueOnce(new Error('FORBIDDEN'));
    const calls = mount(draft);
    const res = await PUT(request([camel()]), ctxFor(TEMPLATE_UUID));
    expect(res.status).toBe(403);
    expect(calls.deletedFrom).toEqual([]);
  });

  it('asks for votes:manage, the same permission the slots and publish routes require', async () => {
    mount(draft);
    await PUT(request([camel()]), ctxFor(TEMPLATE_UUID));
    expect(assertAdminPermission).toHaveBeenCalledWith(expect.anything(), 'votes:manage');
  });
});
