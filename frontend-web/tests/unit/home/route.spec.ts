/**
 * Step 7 — GET /api/v1/home.
 *
 * `loadHome` and `assembleHome` already prove the failure semantics of the payload. This file
 * is about the three decisions that only exist in the route, each of which is a way the
 * aggregate could quietly become worse than the three calls it replaces:
 *
 *   • authentication stays fatal (a signed-out caller must not get a 200 with a plausible body),
 *   • the wallet's feature flag and KYC Tier 1 gate stay in front of the balance read — an
 *     aggregate is exactly the kind of refactor where a gate gets "temporarily" dropped because
 *     four reads are being written anyway,
 *   • a section outage is a 200 with that section marked failed, so the dashboard still renders.
 *
 * Follows tests/unit/api/module-visibility-route.spec.ts: mock the seams, import the route
 * dynamically, let the real response helpers run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const seams = vi.hoisted(() => ({
  requireRequestUser: vi.fn(),
  readHomeProfile: vi.fn(),
  readHomeActivity: vi.fn(),
  getBalance: vi.fn(),
  requireKycTier: vi.fn(),
  publishedModules: vi.fn(),
  featureFlags: { wallet: vi.fn(() => true) },
}));

vi.mock('@/src/lib/auth/request', () => ({ requireRequestUser: seams.requireRequestUser }));
vi.mock('@/src/server/home/queries', () => ({
  readHomeProfile: seams.readHomeProfile,
  readHomeActivity: seams.readHomeActivity,
}));
vi.mock('@/src/server/wallet/service', () => ({ getBalance: seams.getBalance }));
vi.mock('@/src/server/kyc/gate', () => ({ requireKycTier: seams.requireKycTier }));
vi.mock('@/src/server/modules/visibility', () => ({ publishedModules: seams.publishedModules }));
vi.mock('@/src/lib/feature-flags', () => ({ featureFlags: seams.featureFlags }));

const USER = { id: 'user-1', email: 'amina@example.com' };

async function get(url = 'https://app.test/api/v1/home') {
  const { GET } = await import('@/app/api/v1/home/route');
  return GET(new Request(url, { headers: { Authorization: 'Bearer jwt-under-test' } }));
}

/** Every read succeeds; returns the parsed body. */
async function healthy() {
  seams.requireRequestUser.mockResolvedValue(USER);
  seams.readHomeProfile.mockResolvedValue({ full_name: 'Amara Okafor', phone: '+2348031234567' });
  seams.getBalance.mockResolvedValue({ available_kobo: 1250000, currency: 'NGN', account_id: 'acct-1' });
  seams.readHomeActivity.mockResolvedValue([
    { id: 'tx-1', category: 'electricity', status: 'successful', amount_kobo: 500000,
      created_at: '2026-12-17T09:00:00.000Z', biller: [{ name: 'IKEDC' }] },
  ]);
  seams.publishedModules.mockResolvedValue(new Set(['wallet', 'airtime']));
  const res = await get();
  return { res, body: await res.json() };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  seams.featureFlags.wallet.mockReturnValue(true);
  seams.requireKycTier.mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

describe('GET /api/v1/home — one request, four sections', () => {
  it('answers with everything the dashboard first frame needs', async () => {
    const { res, body } = await healthy();

    expect(res.status).toBe(200);
    expect(body.user).toEqual({ fullName: 'Amara Okafor', phone: '+2348031234567' });
    expect(body.wallet).toEqual({ available_kobo: 1250000, currency: 'NGN' });
    expect(body.recentTransactions).toHaveLength(1);
    expect(body.modules).toEqual(['wallet', 'airtime']);
    expect(body.degraded).toBe(false);
  });

  it('does not put the ledger account id on the wire', async () => {
    // getBalance returns it, the projection must not carry it: the dashboard has one account and
    // an internal key in a screen payload is a surface, not a feature.
    const { body } = await healthy();
    expect(JSON.stringify(body)).not.toContain('acct-1');
  });
});

describe('GET /api/v1/home — what is allowed to fail', () => {
  it('is 401 without a session, not a 200 with a plausible body', async () => {
    seams.requireRequestUser.mockRejectedValue(new Error('UNAUTHORIZED'));
    const res = await get();

    expect(res.status).toBe(401);
    expect(seams.readHomeProfile).not.toHaveBeenCalled();
    expect(seams.getBalance).not.toHaveBeenCalled();
  });

  it('stays 200 with the rest of the dashboard when the balance read is down', async () => {
    seams.requireRequestUser.mockResolvedValue(USER);
    seams.readHomeProfile.mockResolvedValue({ full_name: 'Amara Okafor' });
    seams.getBalance.mockRejectedValue(new Error('pool-7.internal refused connection'));
    seams.readHomeActivity.mockResolvedValue([]);
    seams.publishedModules.mockResolvedValue(null);

    const res = await get();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.sections.wallet).toBe('failed');
    expect(body.wallet).toBeNull();
    expect(body.user.fullName).toBe('Amara Okafor');
    expect(body.degraded).toBe(true);
    // The reason is for the log, not the client.
    expect(JSON.stringify(body)).not.toContain('pool-7.internal');
  });

  it('answers the registry outage as unknown, so the grid keeps what it has', async () => {
    seams.requireRequestUser.mockResolvedValue(USER);
    seams.readHomeProfile.mockResolvedValue({ full_name: 'Amara Okafor' });
    seams.getBalance.mockResolvedValue({ available_kobo: 0, currency: 'NGN' });
    seams.readHomeActivity.mockResolvedValue([]);
    seams.publishedModules.mockRejectedValue(new Error('registry unreachable'));

    const body = await (await get()).json();
    expect(body.modules).toBeNull();
    expect(body.wallet).toEqual({ available_kobo: 0, currency: 'NGN' });
  });
});

describe('GET /api/v1/home — the wallet keeps its gates', () => {
  it('checks KYC Tier 1 before reading the balance, as /wallet/balance does', async () => {
    await healthy();
    expect(seams.requireKycTier).toHaveBeenCalledWith('user-1', 1);
  });

  it('never reads the balance under the gate, so a refusal costs one section', async () => {
    seams.requireRequestUser.mockResolvedValue(USER);
    seams.readHomeProfile.mockResolvedValue({ full_name: 'Amara Okafor' });
    seams.readHomeActivity.mockResolvedValue([]);
    seams.publishedModules.mockResolvedValue(new Set(['wallet']));
    seams.requireKycTier.mockRejectedValue(new Error('This feature requires KYC Tier 1. Your current tier is 0.'));

    const res = await get();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(seams.getBalance).not.toHaveBeenCalled();
    expect(body.sections.wallet).toBe('failed');
    expect(body.user.fullName).toBe('Amara Okafor');
  });

  it('honours the wallet ops flag without taking the rest of the dashboard down', async () => {
    seams.featureFlags.wallet.mockReturnValue(false);
    const { res, body } = await healthy();

    expect(res.status).toBe(200);
    expect(seams.getBalance).not.toHaveBeenCalled();
    expect(body.sections.wallet).toBe('failed');
    expect(body.modules).toEqual(['wallet', 'airtime']);
  });
});

describe('GET /api/v1/home — the activity window is bounded', () => {
  it('defaults to five rows and refuses a caller-asked scan', async () => {
    await get('https://app.test/api/v1/home?activityLimit=5000');
    expect(seams.readHomeActivity).toHaveBeenCalledWith('user-1', 20);

    await get('https://app.test/api/v1/home');
    expect(seams.readHomeActivity).toHaveBeenLastCalledWith('user-1', 5);

    await get('https://app.test/api/v1/home?activityLimit=banana');
    expect(seams.readHomeActivity).toHaveBeenLastCalledWith('user-1', 5);
  });
});
