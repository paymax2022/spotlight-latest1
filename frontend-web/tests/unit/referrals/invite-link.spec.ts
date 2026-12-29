/**
 * Invite-link resolution — `/j/<slug>` on the web app. (fix/invite-link-alias)
 *
 * The mobile app hands out `https://…/j/MKP9V` and nothing served that path: the live
 * host answered Next's prerendered 404 (`x-nextjs-prerender: 1`), so every invite the app
 * generates dead-ends. These specs cover the resolver that replaces that 404 — the pure
 * slug logic, the two Supabase reads, and the route handler's redirect contract.
 *
 * The rules the tests exist to hold:
 *   - a slug that is not a code may still be an approved alias, and BOTH have to land on
 *     the owner's canonical code, because attribution, per-code reward caps and the
 *     late-claim grace logic are all keyed on the code;
 *   - junk never reaches the database (the endpoint is public and unauthenticated);
 *   - a resolution failure never costs the visitor a page — they get the referral landing.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { makeSupabaseMock } from '../golden-path/_fixtures';

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: vi.fn(),
}));

import {
  inviteRedirectTarget,
  isAliasShape,
  normalizeInviteSlug,
  resolveInviteSlug,
  type InviteLookup,
} from '@/src/server/referrals/inviteLink';
import { canonicalCodeForUser, findApprovedAliasUser, recordAliasClick } from '@/src/server/referrals/service';
import { createAdminClient } from '@/lib/supabase/server';

const USER_ID = 'referrer-0001';
const CODE = 'MKP9V';

/** Every dependency is a spy, so a spec can assert both the answer and the call. */
type LookupMocks = { [K in keyof InviteLookup]: Mock<InviteLookup[K]> };

function lookupWith(over: Partial<LookupMocks> = {}): LookupMocks {
  const mocks: LookupMocks = {
    codeOwner: vi.fn<(code: string) => Promise<string | null>>().mockResolvedValue(null),
    aliasOwner: vi.fn<(alias: string) => Promise<string | null>>().mockResolvedValue(null),
    codeOfUser: vi.fn<(userId: string) => Promise<string | null>>().mockResolvedValue(null),
  };
  return { ...mocks, ...over };
}

describe('normalizeInviteSlug', () => {
  it('accepts a code and a hyphenated alias, minus padding and any path framing', () => {
    expect(normalizeInviteSlug('  MKP9V  ')).toBe('MKP9V');
    expect(normalizeInviteSlug('chidi-lagos')).toBe('chidi-lagos');
    expect(normalizeInviteSlug('/MKP9V/')).toBe('MKP9V');
  });

  // The endpoint is public, so anything that is not shaped like a code or an alias is
  // answered without a database read: traversal, encoded slashes, query remnants, an empty
  // segment, and over-long values all collapse to null.
  it('rejects anything that cannot be a code or an alias', () => {
    for (const junk of ['', '   ', '..', '%2e%2e', 'a/b', 'chidi lagos', '-lead', 'trail-', 'x'.repeat(65), 'ğŸ‡³ğŸ‡¹', 'q?next=/admin']) {
      expect(normalizeInviteSlug(junk), junk).toBeNull();
    }
  });
});

describe('isAliasShape', () => {
  it('matches the database constraint the request endpoint enforces', () => {
    for (const ok of ['chidi', 'chidi-lagos', 'a1b', 'x'.repeat(30)]) expect(isAliasShape(ok)).toBe(true);
    // 3–30, letters/digits/hyphen, no leading or trailing hyphen, no doubled hyphen,
    // and lowercase — an uppercase run is a code, never an alias.
    for (const bad of ['ab', '-a', 'a-', 'chidi--lagos', 'CHIDI', 'chidi.lagos', 'chidi_lagos', 'x'.repeat(31)]) {
      expect(isAliasShape(bad), bad).toBe(false);
    }
  });
});

describe('resolveInviteSlug', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves a code without consulting the alias table', async () => {
    const deps = lookupWith({ codeOwner: vi.fn().mockResolvedValue(USER_ID) });
    const outcome = await resolveInviteSlug('MKP9V', deps);
    expect(outcome).toEqual({ kind: 'known', via: 'code', slug: 'MKP9V', code: CODE });
    expect(deps.aliasOwner).not.toHaveBeenCalled();
  });

  // Codes are stored upper-case and every resolver folds with UPPER(code), but a link
  // pasted from a chat app arrives lower-cased half the time.
  it('tries the code lookup case-folded before treating the slug as an alias', async () => {
    const deps = lookupWith({ codeOwner: vi.fn().mockResolvedValue(USER_ID) });
    await resolveInviteSlug('mkp9v', deps);
    expect(deps.codeOwner).toHaveBeenCalledWith('MKP9V');
  });

  // REF-004: this column has held two generators at once, and the seeded house account is
  // literally `SPOT-HOUSE`. A shape rule that allows only alphanumerics sends both down the
  // alias branch, so the house link and every legacy `SPOT-XXXXXX` link 404s.
  it('resolves hyphenated codes as codes, not as aliases', async () => {
    const deps = lookupWith({ codeOwner: vi.fn().mockResolvedValue(USER_ID) });
    const outcome = await resolveInviteSlug('SPOT-HOUSE', deps);
    expect(outcome).toEqual({ kind: 'known', via: 'code', slug: 'SPOT-HOUSE', code: 'SPOT-HOUSE' });
    expect(deps.aliasOwner).not.toHaveBeenCalled();
  });

  // Both namespaces now allow an inner hyphen, so the order is the rule: a real code wins
  // over an alias that happens to spell the same string, because that is what the money path
  // resolves too.
  it('prefers a code over an alias with the same text', async () => {
    const deps = lookupWith({
      codeOwner: vi.fn().mockResolvedValue(USER_ID),
      aliasOwner: vi.fn().mockResolvedValue('someone-else'),
    });
    const outcome = await resolveInviteSlug('spot-house', deps);
    expect(outcome).toEqual({ kind: 'known', via: 'code', slug: 'spot-house', code: 'SPOT-HOUSE' });
    expect(deps.aliasOwner).not.toHaveBeenCalled();
  });

  it('falls through to an approved alias and reports the owner canonical code', async () => {
    const deps = lookupWith({
      aliasOwner: vi.fn().mockResolvedValue(USER_ID),
      codeOfUser: vi.fn().mockResolvedValue(CODE),
    });
    const outcome = await resolveInviteSlug('chidi-lagos', deps);
    expect(outcome).toEqual({ kind: 'known', via: 'alias', slug: 'chidi-lagos', code: CODE });
    expect(deps.aliasOwner).toHaveBeenCalledWith('chidi-lagos');
    expect(deps.codeOfUser).toHaveBeenCalledWith(USER_ID);
  });

  // A pending or rejected request must not resolve — that is the whole point of the review
  // queue. Only the approved-row read is consulted, so an unapproved alias is a miss.
  it('answers unknown when the alias exists but no approved row holds it', async () => {
    const deps = lookupWith({ aliasOwner: vi.fn().mockResolvedValue(null) });
    expect(await resolveInviteSlug('chidi-lagos', deps)).toEqual({ kind: 'unknown', slug: 'chidi-lagos' });
  });

  // An approved alias whose owner has no code row cannot be attributed, and sending the
  // visitor to a sign-up form that silently drops attribution is worse than the landing.
  it('answers unknown when an alias resolves but its owner has no code', async () => {
    const deps = lookupWith({ aliasOwner: vi.fn().mockResolvedValue(USER_ID), codeOfUser: vi.fn().mockResolvedValue(null) });
    expect(await resolveInviteSlug('chidi-lagos', deps)).toEqual({ kind: 'unknown', slug: 'chidi-lagos' });
  });

  it('skips every lookup for a slug that is not shaped like a code or an alias', async () => {
    const deps = lookupWith();
    expect(await resolveInviteSlug('../admin', deps)).toEqual({ kind: 'unknown', slug: null });
    expect(deps.codeOwner).not.toHaveBeenCalled();
    expect(deps.aliasOwner).not.toHaveBeenCalled();
  });

  it('reports unavailable instead of throwing when the database is unreachable', async () => {
    const deps = lookupWith({ codeOwner: vi.fn().mockRejectedValue(new Error('pool down')) });
    expect(await resolveInviteSlug('MKP9V', deps)).toEqual({ kind: 'unavailable', slug: 'MKP9V' });
  });
});

describe('inviteRedirectTarget', () => {
  it('sends a known slug to sign-up carrying the canonical code', () => {
    expect(inviteRedirectTarget({ kind: 'known', via: 'code', slug: 'MKP9V', code: CODE })).toBe('/login?tab=signup&ref=MKP9V');
    expect(inviteRedirectTarget({ kind: 'known', via: 'alias', slug: 'chidi-lagos', code: CODE })).toBe('/login?tab=signup&ref=MKP9V');
  });

  it('sends an unknown slug to the referral landing without inventing attribution', () => {
    expect(inviteRedirectTarget({ kind: 'unknown', slug: 'nobody-here' })).toBe('/earn?invite=unknown');
    expect(inviteRedirectTarget({ kind: 'unavailable', slug: 'MKP9V' })).toBe('/earn?invite=unavailable');
  });
});

describe('service reads for alias resolution', () => {
  function setup() {
    const { mock, maybySingle } = makeSupabaseMock();
    vi.mocked(createAdminClient).mockReturnValue(mock as any);
    return { mock, maybySingle };
  }

  // Reading an alias without the status filter would let a pending request resolve the
  // moment it was filed, which is the approval gate bypassed by a URL.
  it('only reads approved alias rows, folded to lower case', async () => {
    const { mock, maybySingle } = setup();
    maybySingle.mockResolvedValueOnce({ data: { user_id: USER_ID }, error: null });
    await expect(findApprovedAliasUser('Chidi-Lagos')).resolves.toBe(USER_ID);
    expect(mock.from).toHaveBeenCalledWith('referral_alias_requests');
    expect(mock.eq).toHaveBeenCalledWith('alias', 'chidi-lagos');
    expect(mock.eq).toHaveBeenCalledWith('status', 'approved');
  });

  it('returns null for a miss and for a read error rather than throwing', async () => {
    const { mock, maybySingle } = setup();
    maybySingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(findApprovedAliasUser('nobody')).resolves.toBeNull();
    maybySingle.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    await expect(findApprovedAliasUser('nobody')).resolves.toBeNull();
    expect(mock.from).toHaveBeenCalledTimes(2);
  });

  // Mirrors resolveCodeToReferrer in reverse, with the same table preference: referral_links
  // is the canonical code, finance_referral_codes is the legacy seed.
  it('prefers referral_links and falls back to finance_referral_codes for the code', async () => {
    const { mock, maybySingle } = setup();
    maybySingle
      .mockResolvedValueOnce({ data: { code: CODE }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { code: 'JIDE4' }, error: null });

    await expect(canonicalCodeForUser(USER_ID)).resolves.toBe(CODE);
    expect(mock.from).toHaveBeenNthCalledWith(1, 'referral_links');

    await expect(canonicalCodeForUser(USER_ID)).resolves.toBe('JIDE4');
    expect(mock.from).toHaveBeenNthCalledWith(2, 'referral_links');
    expect(mock.from).toHaveBeenNthCalledWith(3, 'finance_referral_codes');
  });

  // Counting has to be atomic — two people opening a link in the same second is the normal
  // case for a posted invite, and a read-then-write would drop one of them. The increment
  // lives in the migration as a service-role function; PostgREST has no `incr`.
  it('counts a click through the atomic increment and never rejects', async () => {
    const { mock } = setup();
    await expect(recordAliasClick('Chidi-Lagos')).resolves.toBeUndefined();
    expect(mock.rpc).toHaveBeenCalledWith('record_invite_alias_click', { alias: 'chidi-lagos' });

    // A counter that cannot be written must not cost the visitor the redirect.
    mock.rpc.mockRejectedValueOnce(new Error('connection reset'));
    await expect(recordAliasClick('chidi-lagos')).resolves.toBeUndefined();
  });
});
