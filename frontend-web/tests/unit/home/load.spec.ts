// Step 7 — the orchestration contract: a rejection must never escape as a throw.
//
// assembleHome is pure, so its spec can hand it settled values. The claim that actually needs
// proving is one level up: that a route which awaits four readers converts a failing reader into
// a degraded section instead of a 500. That is the entire difference between the aggregate and
// the `Promise.all` version someone would write in ten minutes, and it is invisible to a test
// that pre-sorts the results.
import { describe, it, expect } from 'vitest';
import { loadHome, settle } from '../../../src/server/home/load';

const user = { id: 'user-1', email: 'amina@example.com' };

const profile = { full_name: 'Amara Okafor', phone: '+2348031234567' };
const wallet = { available_kobo: 450000, currency: 'NGN' };
const activity = [{ id: 'tx-1', status: 'successful', amount_kobo: 500000 }];
const modules = new Set(['airtime', 'bills']);

const neverThrows = <T,>(v: T) => async () => v;

describe('loadHome — a failing reader is a section status, not a failed request', () => {
  it('resolves with every section present when all four readers succeed', async () => {
    const home = await loadHome(user, {
      profile: neverThrows(profile), wallet: neverThrows(wallet),
      activity: neverThrows(activity), modules: neverThrows(modules),
    });

    expect(home.degraded).toBe(false);
    expect(home.sections).toEqual({ profile: 'ok', wallet: 'ok', activity: 'ok', modules: 'ok' });
    expect(home.user.fullName).toBe('Amara Okafor');
    expect(home.wallet).toEqual({ available_kobo: 450000, currency: 'NGN' });
  });

  it('does not reject when one reader throws, and keeps the other three', async () => {
    const boom = async () => { throw new Error('wallet service unreachable'); };
    const home = await loadHome(user, {
      profile: neverThrows(profile), wallet: boom,
      activity: neverThrows(activity), modules: neverThrows(modules),
    });

    expect(home.sections.wallet).toBe('failed');
    expect(home.degraded).toBe(true);
    expect(home.wallet).toBeNull();
    expect(home.user.fullName).toBe('Amara Okafor');
    expect(home.recentTransactions).toHaveLength(1);
    expect(home.modules).toEqual(['airtime', 'bills']);
  });

  it('returns the thrown reason to the server, where it can be logged', async () => {
    // The reason is operator-facing, not user-facing: an ApiError message is safe to show but a
    // raw driver error can name a host or a table. So loadHome hands it back and the route keeps
    // it out of the body — which the next test pins.
    const home = await loadHome(user, {
      profile: neverThrows(profile),
      wallet: async () => { throw new Error('This feature requires KYC Tier 1.'); },
      activity: neverThrows(activity), modules: neverThrows(modules),
    });
    expect(home.reasons.wallet).toBe('This feature requires KYC Tier 1.');
    expect(home.sections.wallet).toBe('failed');
  });

  it('keeps the reason out of the fields that go on the wire', async () => {
    const { reasons, ...body } = await loadHome(user, {
      profile: neverThrows(profile),
      wallet: async () => { throw new Error('pool-7.internal:6432 connection refused'); },
      activity: neverThrows(activity), modules: neverThrows(modules),
    });
    expect(reasons.wallet).toContain('pool-7.internal');
    expect(JSON.stringify(body)).not.toContain('pool-7.internal');
    expect(JSON.stringify(body)).not.toContain('reasons');
  });

  it('survives a reader that rejects with something that is not an Error', async () => {
    const home = await loadHome(user, {
      profile: async () => { throw 'registry down'; }, // a bare string on purpose: the settler must not assume an Error
      wallet: neverThrows(wallet), activity: neverThrows(activity), modules: neverThrows(modules),
    });
    expect(home.sections.profile).toBe('failed');
    expect(home.reasons.profile).toBe('registry down');
    expect(home.user.fullName).toBe('amina@example.com');
  });
});

describe('loadHome — the aggregate is a performance change, not a latency regression', () => {
  it('runs all four reads at the same time, not one after another', async () => {
    // In-flight count, not a cumulative counter. A sequential implementation also reaches
    // "four calls happened", which is why the first version of this test stayed green while
    // loadHome awaited the reads one by one — peak concurrency is the only number that proves
    // the aggregate is faster than the three parallel client calls it replaces.
    let inflight = 0;
    let peak = 0;
    const gated = async <T,>(value: T) => {
      inflight += 1;
      peak = Math.max(peak, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight -= 1;
      return value;
    };

    await loadHome(user, {
      profile: () => gated(profile), wallet: () => gated(wallet),
      activity: () => gated(activity), modules: () => gated(modules),
    });

    expect(peak).toBe(4);
    expect(inflight).toBe(0);
  });
});

describe('settle', () => {
  it('labels a success with the value and a failure with a readable reason', async () => {
    expect(await settle(async () => 7)).toEqual({ status: 'ok', value: 7 });
    expect(await settle(async () => { throw new Error('nope'); })).toEqual({ status: 'failed', reason: 'nope' });
    const opaque = await settle(async (): Promise<string> => { throw { code: 'X' }; });
    expect(opaque.status).toBe('failed');
    if (opaque.status === 'failed') expect(opaque.reason).toContain('X');
  });
});
