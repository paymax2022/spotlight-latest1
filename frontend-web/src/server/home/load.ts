/**
 * Step 7 — the orchestration layer between the route and `assembleHome`.
 *
 * Exists so the aggregate's central promise ("a dead section never erases the live ones") is
 * testable without booting Next or reaching a database. The route supplies four async readers
 * and this file guarantees three things:
 *
 *   1. A rejection becomes `{ status: 'failed', reason }`, never an escaping throw. That is the
 *      whole difference between the aggregate and the `Promise.all` version someone would write
 *      in ten minutes.
 *   2. The reads run concurrently. Serialising them would make one request slower than the three
 *      parallel client calls it replaces, which is the only reason the request exists.
 *   3. Nothing here interprets a result. `assembleHome` owns that, so the two different notions
 *      of failure (call failed vs. call succeeded and answered "nothing") stay in one place.
 *
 * A reader that also enforces policy — the wallet read carries the feature flag and the KYC Tier
 * 1 gate from `/api/v1/wallet/balance` — simply throws, and lands in the same failed bucket.
 * That is the correct reading from the dashboard's side: a refused balance is an unavailable
 * section, and the user keeps their name, their activity and their module grid.
 *
 * `reasons` is deliberately outside the payload shape that `assembleHome` defines: it is
 * operator-facing. An `ApiError` message is safe to show a user, but a driver or fetch error can
 * name an internal host, and the aggregate is exactly the kind of route that would ship it
 * without noticing. The route logs reasons and returns the body.
 */
import { assembleHome, type HomePayload, type HomeSection, type Settled } from './assemble';

function reasonOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

/** Turns any outcome of one read into the value `assembleHome` expects. */
export async function settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { status: 'ok', value: await work() };
  } catch (err) {
    return { status: 'failed', reason: reasonOf(err) };
  }
}

export interface HomeReads {
  profile: () => Promise<Record<string, unknown> | null>;
  wallet: () => Promise<Record<string, unknown> | null>;
  activity: () => Promise<Array<Record<string, unknown>>>;
  modules: () => Promise<Set<string> | string[] | null>;
}

export type HomeLoadResult = HomePayload & { reasons: Partial<Record<HomeSection, string>> };

export async function loadHome(
  user: { id: string; email?: string | null },
  reads: HomeReads,
): Promise<HomeLoadResult> {
  const [profile, wallet, activity, modules] = await Promise.all([
    settle(reads.profile),
    settle(reads.wallet),
    settle(reads.activity),
    settle(reads.modules),
  ]);

  const home = assembleHome({ user, profile, wallet, activity, modules });
  const reasons: Partial<Record<HomeSection, string>> = {};
  for (const [name, result] of Object.entries({ profile, wallet, activity, modules })) {
    if (result.status === 'failed') reasons[name as HomeSection] = result.reason;
  }

  return { ...home, reasons };
}
