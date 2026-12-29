/**
 * `/j/<slug>` — the route half of the invite fix. (fix/invite-link-alias)
 *
 * `invite-link.spec.ts` proves the resolver; this proves the four decisions that only exist
 * in the handler, each of which is a way the deployed host could keep failing invites the way
 * it does today:
 *
 *   • the response must be built per request (`dynamic = 'force-dynamic'`) — the measured 404
 *     was a PRERENDERED page, so a static build would freeze the miss for every code,
 *   • a redirect is 302 with `no-store`: 301 is cached by every chat app's webview for
 *     months, and a cached invite would outlive an admin renaming the code,
 *   • attribution is carried by the canonical code, whatever slug was opened,
 *   • the click counter is decoration on top of the redirect; a failure there must never
 *     cost an invite its landing (and an un-awaited rejection must never reach the loop).
 *
 * Follows tests/unit/home/route.spec.ts: mock the seams, import the route dynamically,
 * let the real NextResponse helpers run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const seams = vi.hoisted(() => ({
  resolveCodeToReferrer: vi.fn(),
  findApprovedAliasUser: vi.fn(),
  canonicalCodeForUser: vi.fn(),
  recordAliasClick: vi.fn(),
}));

vi.mock('@/src/server/referrals/service', () => seams);

const USER_ID = 'referrer-0001';
const CODE = 'MKP9V';

async function get(slug: string, origin = 'https://www.spotlightng.com') {
  const { GET } = await import('@/app/j/[slug]/route');
  return GET(new Request(`${origin}/j/${slug}`), { params: Promise.resolve({ slug }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  seams.recordAliasClick.mockResolvedValue(undefined);
});

describe('GET /j/[slug]', () => {
  // The bug in one line: an existing code answered with Next's prerendered 404.
  it('redirects a known code to sign-up carrying that code', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(USER_ID);
    const res = await get(CODE);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://www.spotlightng.com/login?tab=signup&ref=${CODE}`);
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('never serves a cached invite: the route is dynamic and the response is uncacheable', async () => {
    const route = await import('@/app/j/[slug]/route');
    expect(route.dynamic).toBe('force-dynamic');
    expect(route.revalidate).toBe(0);
  });

  // A lowercase paste of the same code must land on the same owner, and the redirect has to
  // carry the stored upper-case value, because attribution, per-code caps and the grace
  // window all key on the code as written.
  it('upper-cases a code slug before the lookup', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(USER_ID);
    await get('mkp9v');
    expect(seams.resolveCodeToReferrer).toHaveBeenCalledWith('MKP9V');
  });

  // The alias is a second door onto the same person, so it redirects with the owner's code,
  // not with the alias — a signup carrying `ref=chidi-lagos` would attribute to nobody.
  it('redirects an approved alias to the owner canonical code and counts the click', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(null);
    seams.findApprovedAliasUser.mockResolvedValue(USER_ID);
    seams.canonicalCodeForUser.mockResolvedValue(CODE);

    const res = await get('chidi-lagos');

    expect(res.headers.get('location')).toBe(`https://www.spotlightng.com/login?tab=signup&ref=${CODE}`);
    expect(seams.recordAliasClick).toHaveBeenCalledWith('chidi-lagos');
  });

  // Counting belongs to the alias only: the referral engine already tracks code traffic, and
  // double-counting every code hit would make the alias table useless as a signal.
  it('does not touch the alias counter when the slug is a code', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(USER_ID);
    await get(CODE);
    expect(seams.recordAliasClick).not.toHaveBeenCalled();
  });

  it('redirects an unknown slug to the referral landing without a ref', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(null);
    seams.findApprovedAliasUser.mockResolvedValue(null);

    const res = await get('nobody-here');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.spotlightng.com/earn?invite=unknown');
    expect(seams.recordAliasClick).not.toHaveBeenCalled();
  });

  // A public endpoint whose database is unreachable must still hand the visitor a page, and
  // the honest one: an outage is not "this code does not exist".
  it('redirects to the landing with a distinct reason when the lookups fail', async () => {
    seams.resolveCodeToReferrer.mockRejectedValue(new Error('pool exhausted'));
    const res = await get(CODE);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.spotlightng.com/earn?invite=unavailable');
  });

  // Malformed slugs are answered from shape alone: this URL is public, unauthenticated and
  // the columns behind the lookups are not indexed for arbitrary strings.
  it('answers junk with no database read at all', async () => {
    const res = await get('../admin');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.spotlightng.com/earn?invite=unknown');
    expect(seams.resolveCodeToReferrer).not.toHaveBeenCalled();
    expect(seams.findApprovedAliasUser).not.toHaveBeenCalled();
  });

  // The counter runs behind the redirect rather than in front of it, so a rejection has to be
  // caught where it is fired — otherwise the one thing this feature adds to the request path
  // becomes an unhandled rejection in the Node process serving every other page.
  it('redirects first and lets a rejecting counter die quietly', async () => {
    seams.resolveCodeToReferrer.mockResolvedValue(null);
    seams.findApprovedAliasUser.mockResolvedValue(USER_ID);
    seams.canonicalCodeForUser.mockResolvedValue(CODE);
    seams.recordAliasClick.mockRejectedValue(new Error('connection reset'));

    const rejections: unknown[] = [];
    const collect = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', collect);
    try {
      const res = await get('chidi-lagos');
      expect(res.headers.get('location')).toBe(`https://www.spotlightng.com/login?tab=signup&ref=${CODE}`);
      await new Promise((done) => setTimeout(done, 0));
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', collect);
    }
  });
});
