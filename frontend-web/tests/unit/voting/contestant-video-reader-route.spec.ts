// The voter-facing video reader: /api/v1/contestants/[id]/video.
//
// Same rule as the photo reader: the API names this route because only this app
// knows whether the uploaded bytes landed in R2 or on its own disk. What the video
// adds is the player's Range header, and the same two guards that make the photo
// route safe — the id is a UUID and the key comes from the row, never the request.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createAdminClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createAdminClient }));

const serveContestantVideo = vi.hoisted(() => vi.fn());
vi.mock('@/src/lib/storage/contestant-video', () => ({ serveContestantVideo }));

import { GET } from '@/app/api/v1/contestants/[id]/video/route';

const ID = '5af2241f-ddf0-44be-b9f9-39f7a48b15a7';

type Row = { video_url?: string | null; status?: string } | null;

/** The chain the route builds: from().select().eq().in().maybeSingle(). */
function installRow(row: Row, error: unknown = null): string[] {
  const calls: string[] = [];
  const builder: Record<string, unknown> = {
    from: vi.fn((table: string) => {
      calls.push(`from:${table}`);
      return builder;
    }),
    select: vi.fn((cols: string) => {
      calls.push(`select:${cols.replace(/\s+/g, ' ').trim()}`);
      return builder;
    }),
    eq: vi.fn((col: string, value: string) => {
      calls.push(`eq:${col}=${value}`);
      return builder;
    }),
    in: vi.fn((col: string, values: string[]) => {
      calls.push(`in:${col}=${values.join(',')}`);
      return builder;
    }),
    maybeSingle: vi.fn(async () => ({ data: row, error })),
  };
  createAdminClient.mockReturnValue(builder as never);
  return calls;
}

function get(id = ID, range: string | null = null) {
  return GET(new Request(`http://localhost:3000/api/v1/contestants/${id}/video`, {
    headers: range ? { Range: range } : undefined,
  }), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  createAdminClient.mockReset();
  serveContestantVideo.mockReset();
  serveContestantVideo.mockImplementation(
    async () => new Response(null, { status: 307, headers: { Location: 'https://r2.example/video?sig=abc' } }),
  );
});

describe('GET /api/v1/contestants/[id]/video', () => {
  it('answers from the stored row and forwards the player range request', async () => {
    const stored = JSON.stringify({ storageKey: 'registration/u1/profile.mp4' });
    const calls = installRow({ video_url: stored, status: 'approved' });

    const res = await get(ID, 'bytes=0-1023');

    expect(res.status).toBe(307);
    expect(serveContestantVideo).toHaveBeenCalledTimes(1);
    expect(serveContestantVideo).toHaveBeenCalledWith(stored, 'bytes=0-1023');
    expect(calls).toEqual([
      'from:contestants',
      'select:video_url, status',
      `eq:id=${ID}`,
      'in:status=approved,active',
    ]);
  });

  it('refuses a malformed id before touching the database', async () => {
    installRow(null);

    const res = await get('..%2Fetc%2Fpasswd');

    expect(res.status).toBe(400);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(serveContestantVideo).not.toHaveBeenCalled();
  });

  // 404, not 403: the route never confirms that an application exists.
  it('404s a contestant the roster does not publish', async () => {
    installRow(null);

    const res = await get();

    expect(res.status).toBe(404);
    expect(serveContestantVideo).not.toHaveBeenCalled();
  });

  it('hands a null column to the responder, which 404s it', async () => {
    installRow({ video_url: null, status: 'active' });
    serveContestantVideo.mockImplementation(async () => new Response('{"success":false}', { status: 404 }));

    const res = await get();

    expect(res.status).toBe(404);
    expect(serveContestantVideo).toHaveBeenCalledWith(null, null);
  });

  it('reports a query failure through the shared error envelope', async () => {
    installRow(null, new Error('boom'));

    const res = await get();

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.json()).toMatchObject({ success: false });
  });
});
