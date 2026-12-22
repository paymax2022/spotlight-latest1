/**
 * A Supabase read on the server must cost a page a bounded amount of time.
 *
 * On 2026-12-20 the staging site answered `/` in 98.9 s and `/open-mic`, `/season-2`
 * the same way, while prod answered the identical pages in 0.9–1.2 s. Nothing was
 * down: the staging Supabase project's origin stopped completing requests, and
 * Cloudflare held each one open for ~100 s before emitting Error 522. The app
 * already degrades correctly — the log shows `[academy/catalogue] settings
 * unavailable`, `[academy/formats] catalogue unavailable, using the launch
 * structure` — it just does it after waiting for the whole Cloudflare timeout, so
 * the visitor's browser gives up long before the fallback copy is ever rendered.
 *
 * The fix is a deadline, not a per-request timeout: `getAcademyCatalogue` issues six
 * reads through one client, so a per-request timeout of N would still let a dead
 * origin cost 6N. One absolute `deadlineAt` per client means the *client* is out of
 * time after N, whatever the number of queries.
 *
 * These tests run against a real HTTP server that accepts connections and never
 * replies, through the real supabase-js client, because the claim under test is
 * about that wiring: that `global.fetch` is honoured, that an abort surfaces as
 * `{ data: null, error }` (which every existing caller already handles) rather than
 * a rejection, and that an aborted request is not retried.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

import { createDeadlineFetch, SSR_READ_BUDGET_MS, newSsrReadDeadline } from '@/lib/supabase/readDeadline';

type Hang = { url: string; close: () => void; hits: () => number };

/** An origin that accepts the request and never answers — the 522 fault, minus Cloudflare. */
async function hangingOrigin(): Promise<Hang> {
  let hits = 0;
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer(() => {
    hits += 1;
    // deliberately no response
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => hits,
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

const ORIGINAL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

function pointAppAt(origin: string) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = origin;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key-not-a-jwt';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-not-a-jwt';
}

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.resetModules();
});

describe('createDeadlineFetch', () => {
  it('passes a response through untouched when the origin answers in time', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(201, { 'content-type': 'application/json', 'x-marker': 'kept' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => server.close());
    const base = createDeadlineFetch(globalThis.fetch, Date.now() + 2000);
    const res = await base(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, { method: 'POST' });
    expect(res.status).toBe(201);
    expect(res.headers.get('x-marker')).toBe('kept');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('abandons a request to an origin that never answers', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    const base = createDeadlineFetch(globalThis.fetch, Date.now() + 250);
    const started = Date.now();
    const error = await base(`${origin.url}/rest/v1/anything`).then(
      () => null,
      (e) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.name).toBe('AbortError');
    expect(Date.now() - started).toBeLessThan(1200);
    expect(origin.hits()).toBe(1);
  });

  it('refuses later reads on the same client outright, so N queries share one budget', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    const base = createDeadlineFetch(globalThis.fetch, Date.now() + 250);
    const started = Date.now();
    // getAcademyCatalogue awaits six reads in sequence; each one must not restart the clock.
    for (let i = 0; i < 6; i += 1) {
      await base(`${origin.url}/rest/v1/table_${i}`).catch(() => undefined);
    }
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(700);
    // Only the first read reaches the origin. `fetch` with an already-aborted signal
    // rejects before it opens a connection, so a dead database is not also stampeded
    // by the remaining five queries — and postgrest-js never retries an abort.
    expect(origin.hits()).toBe(1);
  });

  it('still honours a signal the caller supplied', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    const base = createDeadlineFetch(globalThis.fetch, Date.now() + 5000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    const started = Date.now();
    const error = await base(`${origin.url}/rest/v1/anything`, { signal: controller.signal }).then(
      () => null,
      (e) => e as Error,
    );
    expect(error?.name).toBe('AbortError');
    expect(Date.now() - started).toBeLessThan(1200);
  });
});

describe('the server clients accept a read deadline', () => {
  it('createAdminClient({ deadlineAt }) surfaces an abandoned query as { data, error }, never a throw', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { createAdminClient } = await import('@/lib/supabase/server');
    const supabase = createAdminClient({ deadlineAt: Date.now() + 300 });
    const started = Date.now();
    const result = await supabase.from('academy_interest_areas').select('id');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.data).toBeNull();
    expect(result.error).toBeTruthy();
    expect(result.error!.message).not.toContain('DOCTYPE');
  }, 20000);

  it('leaves the client alone when no deadline is given, so the other 320 call sites keep today\'s behaviour', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { createAdminClient } = await import('@/lib/supabase/server');
    const supabase = createAdminClient();
    let settled = false;
    // Promise.resolve: postgrest-js `then()` hands back a PromiseLike, which has no `.catch`, and
    // the closer below exists so an unbounded query cannot outlive the test and leak a socket.
    const query = Promise.resolve(
      supabase.from('academy_interest_areas').select('id').then((r) => {
        settled = true;
        return r;
      }),
    );
    closers.push(() => void query.catch(() => undefined));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(settled).toBe(false);
  }, 20000);
});

/*

 * The 20 s third argument on the tests below is harness patience, not the claim. Vitest's default

 * 5 s covers a test's whole body, and each of these bodies starts with `await import()` of a route

 * or a server module; on a saturated runner that import alone cost 5.17 s — the deadline test for

 * `listContests` timed out on its import, in a run where the same test finished in 322 ms. The

 * bounds that carry the claim (`toBeLessThan(1500)` / `(3500)`) stay exactly as tight, so a real

 * regression still reddens, and reddens with a number.

 */
describe('the public pages that stalled stop waiting for the database', () => {
  it('getAcademyCatalogue reports every section it could not read, inside the budget', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { getAcademyCatalogue } = await import('@/src/server/services/academy/catalogue');
    const started = Date.now();
    const catalogue = await getAcademyCatalogue();
    expect(Date.now() - started).toBeLessThan(3500);
    expect(catalogue.loadErrors).toEqual(
      expect.arrayContaining(['intakes', 'areas', 'tuition', 'tuition formats', 'fees']),
    );
    expect(catalogue.areas).toEqual([]);
  }, 20000);

  it('listSeasons gives the page its null season rather than its wait', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { listSeasons } = await import('@/src/server/services/reality-show/persistence');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const result = await listSeasons({ deadlineAt: newSsrReadDeadline(300) }).then(
      (seasons) => ({ settled: 'resolved' as const, seasons }),
      (error) => ({ settled: 'rejected' as const, error: error as Error }),
    );
    expect(Date.now() - started).toBeLessThan(1500);
    // /season-2 catches and renders copy-only, so either outcome is inside the budget —
    // what must not happen is the old 99 s wait.
    if (result.settled === 'resolved') expect(Array.isArray(result.seasons)).toBe(true);
    else expect(result.error.name).toBeTruthy();
  }, 20000);

  it('listContests answers with its error inside the budget, and the page catches it', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ getAll: () => [], setAll: () => undefined, set: () => undefined }),
    }));
    const { listContests } = await import('@/src/server/openmic/persistence');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const contests = await listContests({ includeNonPublic: true, deadlineAt: newSsrReadDeadline(300) }).catch(
      () => [] as never[],
    );
    expect(Date.now() - started).toBeLessThan(1500);
    expect(contests).toEqual([]);
  }, 20000);

  it('getPublicContests gives the talent vault an empty grid inside the budget', async () => {
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { getPublicContests } = await import('@/src/server/contests/public-contests');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const contests = await getPublicContests({ deadlineAt: newSsrReadDeadline(300) });
    expect(Date.now() - started).toBeLessThan(1500);
    // Its own catch already turns a failed read into the empty state; the deadline
    // only decides how long getting there takes.
    expect(contests).toEqual([]);
  }, 20000);

  it('a shared vote link answers generateMetadata with its fallback, inside the budget', async () => {
    // /vote/<contest>/<contestant> measured 20.41 s on the dead staging database, and it is
    // the URL a contestant posts during a contest. The body is a client component, so that
    // whole wait is this layout's metadata. Asserted on the returned tags, not on a regex:
    // the claim a crawler cares about is that og:title arrives with the fallback copy fast.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ getAll: () => [], setAll: () => undefined, set: () => undefined }),
    }));
    // Stubbed for a harness reason only: SiteChrome is used by the default export, never by
    // generateMetadata, and its subtree is JSX inside legacy `.js` files, which Vite will not
    // transform. The claim under test is the metadata read, so the chrome is removed, not faked.
    vi.doMock('@/components/layout/SiteChrome', () => ({ default: () => null }));
    const { generateMetadata } = await import('@/app/vote/[contestSlug]/[contestantSlug]/layout');
    const started = Date.now();
    const meta = await generateMetadata({
      params: Promise.resolve({ contestSlug: 'rising-star', contestantSlug: 'aj' }),
    });
    // Measured 2504 ms: the read is abandoned at SSR_READ_BUDGET_MS, which is the whole claim.
    // The bound sits above that and far below the 20.41 s the same page cost on staging, and
    // below vitest's 5 s timeout — an unguarded layout never settles and reddens as a timeout.
    expect(Date.now() - started).toBeLessThan(3500);
    expect(meta.title).toBe('Vote on Spotlight');
    // The fallback must still carry a renderable image, or a crawler shows a blank card.
    const images = meta.openGraph?.images as Array<{ url: string }>;
    expect(Array.isArray(images)).toBe(true);
    expect(images[0].url).toMatch(/^https?:\/\//);
    // One read reaches the dead origin; the contest lookup returns nothing, so the other two
    // are never issued and the page falls back.
    expect(origin.hits()).toBe(1);
  }, 20000);

  it('two reads on one deadline cost one wait, and the origin is asked once', async () => {
    // /open-mic/winners awaits listContests then listSubmissions. With one shared
    // instant the second read is refused before it opens a socket, so the page
    // costs the budget once rather than twice.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ getAll: () => [], setAll: () => undefined, set: () => undefined }),
    }));
    const { listContests, listSubmissions } = await import('@/src/server/openmic/persistence');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const deadlineAt = newSsrReadDeadline(300);
    const started = Date.now();
    const contests = await listContests({ includeNonPublic: true, deadlineAt }).catch(() => [] as never[]);
    const submissions = await listSubmissions({ deadlineAt }).catch(() => [] as never[]);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(contests).toEqual([]);
    expect(submissions).toEqual([]);
    expect(origin.hits()).toBe(1);
  }, 20000);

  it('the contest detail page lets both reads fail inside the budget, not as a 404', async () => {
    // /open-mic/<slug> measured 20.04 s on the dead staging database. The page has no fallback
    // catch on purpose: a blip must not render as "contest not found" on the link a contestant
    // shares. So the honest assertion is a *rejection* that arrives inside the budget, after which
    // app/error.tsx draws "Something went wrong … Try again" at 2.5 s instead of 20 s.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { getContestBySlug, getLeaderboard } = await import('@/src/server/openmic/persistence');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const deadlineAt = newSsrReadDeadline(300);
    const started = Date.now();
    const contest = await getContestBySlug('nope', { deadlineAt }).then(
      () => 'resolved',
      () => 'rejected',
    );
    const board = await getLeaderboard('some-contest-id', { deadlineAt }).then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(Date.now() - started).toBeLessThan(1500);
    expect(contest).toBe('rejected');
    expect(board).toBe('rejected');
    expect(origin.hits()).toBe(1);
  }, 20000);

  it('getFinalePlaylist bounds the contest read it makes inside itself', async () => {
    // /open-mic/<slug>/finale measured 20.14 s. Its second reader performs its own lookup, so the
    // deadline has to travel getFinalePlaylist → getContestById; a page that passes the option
    // only to getContestBySlug would still stall on this route.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    const { getFinalePlaylist } = await import('@/src/server/openmic/persistence');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const outcome = await getFinalePlaylist('some-contest-id', {
      deadlineAt: newSsrReadDeadline(300),
    }).then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(Date.now() - started).toBeLessThan(1500);
    expect(outcome).toBe('rejected');
    expect(origin.hits()).toBe(1);
  }, 20000);

  it('readHandinRecord bounds the inheritance read it makes, even though it swallows', async () => {
    // /open-mic/<slug>/enter awaits a second reader below the contest lookup. That helper's whole
    // contract is to return an empty record on any failure, which is exactly why it needs the
    // deadline: a swallow that fires after 20 s is still a 20-second page, and the artist staring at
    // an all-empty form is the same lie as a not-found on a shared link.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    vi.doMock('@/src/lib/auth/server', () => ({
      requireUser: async () => ({ user: { id: 'user-1', email: 'artist@example.com' } }),
    }));
    const { readHandinRecord } = await import('@/src/server/openmic/handin-record');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const record = await readHandinRecord('open-mic-dev', {
      deadlineAt: newSsrReadDeadline(300),
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(record.accountEmail).toBe('artist@example.com');
    // The abandoned read has to land on the same value the form already handles for an artist who
    // never applied — not a half-filled record, not a thrown error the swallow would then hide.
    const { EMPTY_INHERITANCE } = await import('@/src/features/openmic/handin-record');
    expect(record.inheritance).toEqual(EMPTY_INHERITANCE);
    expect(origin.hits()).toBe(1);
    vi.doUnmock('@/src/lib/auth/server');
  }, 20000);

  it('loadOpenMicEditionSteps puts one deadline across the edition read and the board', async () => {
    // /service-details/open-mic-competition measured 20.38 s. One deadline must cover both of this
    // helper's reads, the way getAcademyCatalogue's covers six.
    const origin = await hangingOrigin();
    closers.push(origin.close);
    pointAppAt(origin.url);
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ getAll: () => [], setAll: () => undefined, set: () => undefined }),
    }));
    const { loadOpenMicEditionSteps } = await import('@/src/features/openmic/active-edition');
    const { newSsrReadDeadline } = await import('@/lib/supabase/readDeadline');
    const started = Date.now();
    const outcome = await loadOpenMicEditionSteps({ deadlineAt: newSsrReadDeadline(300) }).then(
      (value) => ({ state: 'resolved', value }),
      () => ({ state: 'rejected' }),
    );
    expect(Date.now() - started).toBeLessThan(1500);
    // Either settled shape is acceptable — the helper already distinguishes "no edition" from "no
    // board". What must not happen is the 20 s wait.
    expect(outcome.state).toBeTruthy();
    expect(origin.hits()).toBe(1);
  }, 20000);
});

/**
 * The behaviour tests above prove the deadline works when a caller passes one.
 * This proves the callers that needed it still do: `/`, `/season-2` and `/open-mic`
 * were the three routes that took ~99 s on staging, and each of them is protected by
 * one option on one call. A guard on the source is the right granularity precisely
 * because the regression here is a future edit dropping that option — no runtime
 * assertion in the read itself would notice.
 */
describe('the public surfaces that stalled keep their deadline', () => {
  const guarded: Array<[string, RegExp]> = [
    ['app/page.tsx', /readAcademyPriceFloor/],
    ['src/server/services/academy/catalogue.ts', /createAdminClient\(\{ deadlineAt \}\)/],
    ['src/server/services/academy/catalogue.ts', /tryGetTrainingFormats\(\{ deadlineAt \}\)/],
    ['src/server/services/academy/catalogue.ts', /getActiveAcademySettings\(\{ deadlineAt \}\)/],
    ['app/season-2/page.tsx', /listSeasons\(\{ deadlineAt: newSsrReadDeadline\(\) \}\)/],
    ['components/season2/RealityShowApply.tsx', /listSeasons\(\{ deadlineAt: newSsrReadDeadline\(\) \}\)/],
    ['app/open-mic/page.tsx', /deadlineAt: newSsrReadDeadline\(\)/],
    ['app/open-mic/page.tsx', /\.catch\(\(\) => \[\]/],
    // Measured 2026-12-20 against the dead staging database: these two also stalled
    // (~20 s each), so they carry the same one option.
    ['app/open-mic/winners/page.tsx', /listContests\(\{ includeNonPublic: true, deadlineAt \}\)/],
    ['app/open-mic/winners/page.tsx', /listSubmissions\(\{ deadlineAt \}\)/],
    [
      'app/open-mic/winners/page.tsx',
      /listSubmissions\(\{ deadlineAt \}\)\.catch\(\s*\(\) => \[\]/,
    ],
    ['app/talent-vault/page.tsx', /getPublicContests\(\{ deadlineAt: newSsrReadDeadline\(\) \}\)/],
    ['src/server/contests/public-contests.ts', /createAdminClient\(\{ deadlineAt \}\)/],
    ['src/server/openmic/persistence.ts', /listSubmissions\(input\?: \{[^}]*deadlineAt\?: number/],
    // The vote-link metadata and the contest detail page: both measured ~20 s on the
    // dead staging database, and both read Supabase from a server component.
    [
      'app/vote/[contestSlug]/[contestantSlug]/layout.tsx',
      /createAdminClient\(\{ deadlineAt: newSsrReadDeadline\(\) \}\)/,
    ],
    ['app/open-mic/[slug]/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\)/],
    ['app/open-mic/[slug]/page.tsx', /getLeaderboard\(contest\.id, \{ deadlineAt \}\)/],
    // Deliberate: this page has no fallback catch. A database blip must not render as "contest
    // not found" on the link a contestant shares — `app/error.tsx` owns that failure. The
    // semicolon is the point: adding `.catch(() => null)` here reddens this test.
    ['app/open-mic/[slug]/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    ['src/server/openmic/persistence.ts', /getContestBySlug\(slug: string, options\?: \{ deadlineAt\?: number \}\)/],
    ['src/server/openmic/persistence.ts', /getLeaderboard\(contestId: string, options\?: \{ deadlineAt\?: number \}\)/],
    // Round 4, measured against the same dead database at 20:47–20:52Z: the rest of the Open Mic
    // public surface (entries 20.02 s, finale 20.14 s, entry card 19.88 s, programme page 20.38 s).
    ['app/open-mic/[slug]/entries/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\)/],
    ['app/open-mic/[slug]/entries/page.tsx', /getLeaderboard\(contest\.id, \{ deadlineAt \}\)/],
    ['app/open-mic/[slug]/finale/page.tsx', /getFinalePlaylist\(contest\.id, \{ deadlineAt \}\)/],
    [
      'app/open-mic/[slug]/entry/[artistSlug]/page.tsx',
      /getContestBySlug\(slug, \{ deadlineAt \}\)/,
    ],
    [
      'app/open-mic/[slug]/entry/[artistSlug]/page.tsx',
      /getLeaderboard\(contest\.id, \{ deadlineAt \}\)/,
    ],
    ['app/open-mic/[slug]/apply/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\)/],
    ['app/open-mic/[slug]/enter/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\)/],
    ['app/service-details/open-mic-competition/page.tsx', /loadOpenMicEditionSteps\(\{ deadlineAt \}\)/],
    ['app/apply/open-mic-competition/page.tsx', /getActiveOpenMicEdition\(\{ deadlineAt \}\)/],
    [
      'src/server/openmic/persistence.ts',
      /getContestById\(contestId: string, options\?: \{ deadlineAt\?: number \}\)/,
    ],
    [
      'src/server/openmic/persistence.ts',
      /getFinalePlaylist\(contestId: string, options\?: \{ deadlineAt\?: number \}\)/,
    ],
    [
      'src/features/openmic/active-edition.ts',
      /getActiveOpenMicEdition\(\s*options\?: \{ deadlineAt\?: number \}/,
    ],
    [
      'src/features/openmic/active-edition.ts',
      /loadOpenMicEditionSteps\(\s*options\?: \{ deadlineAt\?: number \}/,
    ],
    ['src/features/openmic/active-edition.ts', /listContests\(\{ deadlineAt \}\)/],
    ['src/features/openmic/active-edition.ts', /getLeaderboard\(contest\.id, \{ deadlineAt \}\)/],
    // Fail-closed against a future tidying-up pass. Each of these routes answers a missing row
    // with notFound(), so wrapping the read in `.catch(() => null)` would turn a database outage
    // into "this contest does not exist" on the very link a contestant shares. The trailing
    // semicolon is the whole assertion — see the note on app/open-mic/[slug]/page.tsx above.
    ['app/open-mic/[slug]/entries/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    ['app/open-mic/[slug]/finale/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    ['app/open-mic/[slug]/entry/[artistSlug]/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    ['app/open-mic/[slug]/apply/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    ['app/open-mic/[slug]/enter/page.tsx', /getContestBySlug\(slug, \{ deadlineAt \}\);/],
    // The apply route has a second read: when the requested slug is not live it falls back to the
    // current edition, and that fallback read is as expensive as the first one.
    ['app/open-mic/[slug]/apply/page.tsx', /getActiveOpenMicEdition\(\{ deadlineAt \}\)/],
    // Round 5, from a surviving mutant: a page-level `.catch(() => [])` on the *second* read of a
    // shared page passes every deadline census, because the option is still being passed. These
    // semicolons close that hole for the three reads whose swallow would misreport real data —
    // an empty playlist during an outage reads as "the running order is not out yet".
    ['app/open-mic/[slug]/finale/page.tsx', /getFinalePlaylist\(contest\.id, \{ deadlineAt \}\);/],
    ['app/open-mic/[slug]/entries/page.tsx', /getLeaderboard\(contest\.id, \{ deadlineAt \}\);/],
    [
      'app/open-mic/[slug]/entry/[artistSlug]/page.tsx',
      /getLeaderboard\(contest\.id, \{ deadlineAt \}\);/,
    ],
    // And the /enter page's own second reader, which threads the deadline three levels deep.
    ['app/open-mic/[slug]/enter/page.tsx', /readHandinRecord\(contest\.slug, \{ deadlineAt \}\)/],
    // The apply page reads the same record, and its deadline was threaded before its call site was
    // updated — which is exactly the mistake a source census catches and a code review skims past.
    ['app/open-mic/[slug]/apply/page.tsx', /readHandinRecord\(contest\.slug, \{ deadlineAt \}\)/],
    [
      'src/server/openmic/handin-record.ts',
      /readHandinRecord\(\s*contestSlug: string,\s*options\?: \{ deadlineAt\?: number \}/,
    ],
    [
      'src/server/openmic/handin-record.ts',
      /getHandinInheritance\(\s*userId: string,\s*contestSlug: string,\s*options\?: \{ deadlineAt\?: number \}/,
    ],
    [
      'src/server/openmic/handin-record.ts',
      /readOpenMicApplications\(\s*userId: string,\s*contestSlug: string,\s*options\?: \{ deadlineAt\?: number \}/,
    ],
    ['src/server/openmic/handin-record.ts', /createAdminClient\(\{ deadlineAt: options\?\.deadlineAt \}\)/],
    ['src/server/openmic/handin-record.ts', /readOpenMicApplications\(userId, contestSlug, options\)/],
  ];

  for (const [file, pattern] of guarded) {
    it(`${file} still carries ${pattern}`, () => {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(source).toMatch(pattern);
    });
  }
});

describe('the budget is a documented number, not a magic constant', () => {
  it('is several times the healthy-plane cost of these pages, and far under Cloudflare\'s ~100 s', () => {
    // Measured 2026-12-20 against www.spotlightng.com with a working database:
    // `/` start-transfer 0.87 s, `/open-mic` 1.15 s, `/season-2` 1.01 s.
    expect(SSR_READ_BUDGET_MS).toBeGreaterThanOrEqual(1500);
    expect(SSR_READ_BUDGET_MS).toBeLessThanOrEqual(5000);
    expect(newSsrReadDeadline()).toBeGreaterThan(Date.now());
    expect(newSsrReadDeadline(10)).toBeLessThanOrEqual(Date.now() + 10);
  });
});
