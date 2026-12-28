/**
 * Step 7 — GET /api/v1/home : the dashboard's first frame in one request.
 *
 * Replaces three client round trips (profile, wallet, recent activity) plus the boot-time module
 * registry read. Two rules shape it, and both come from behaviour the app already has:
 *
 *   1. Authentication is fatal, data sections are not. The client today throws on a missing
 *      session (dashboard.api.ts:27) and treats the three reads as non-fatal
 *      (`Promise.allSettled`, line 32). So `requireRequestUser` is awaited outside the settle
 *      group and the four section reads go through `loadHome`, which converts every rejection
 *      into a section status. A wallet outage answers 200 with `sections.wallet: "failed"`; it
 *      does not blank a dashboard.
 *   2. Gates stay where they are. `/api/v1/wallet/balance` requires the wallet feature flag and
 *      KYC Tier 1; dropping either to make the aggregate simpler would let a screen read money
 *      the API refuses to show. The wallet reader below applies both, so a refusal costs the
 *      wallet section and nothing else.
 *
 * Failure reasons are logged, never returned: an `ApiError` message is safe to show a user but a
 * driver error can name an internal host, and this route reads four sources at once.
 */
import { featureFlags } from '@/src/lib/feature-flags';
import { requireRequestUser } from '@/src/lib/auth/request';
import { requireKycTier } from '@/src/server/kyc/gate';
import { getBalance } from '@/src/server/wallet/service';
import { publishedModules } from '@/src/server/modules/visibility';
import { successResponse, handleApiError } from '@/src/lib/api/responses';
import { readHomeProfile, readHomeActivity } from '@/src/server/home/queries';
import { loadHome } from '@/src/server/home/load';

export const dynamic = 'force-dynamic';

/** Bounded so a caller cannot turn the dashboard read into an unbounded scan. */
function activityLimit(raw: string | null): number {
  const asked = Number(raw);
  if (!Number.isFinite(asked) || asked <= 0) return 5;
  return Math.min(Math.trunc(asked), 20);
}

export async function GET(request: Request) {
  try {
    const user = await requireRequestUser(request);
    const limit = activityLimit(new URL(request.url).searchParams.get('activityLimit'));

    const { reasons, ...home } = await loadHome(user, {
      profile: () => readHomeProfile(user.id),
      wallet: async () => {
        if (!featureFlags.wallet()) throw new Error('Wallet feature is not available.');
        await requireKycTier(user.id, 1);
        const balance = await getBalance(user.id);
        // Named here as well as projected in assembleHome: `account_id` is an internal ledger
        // key, and a reader that hands over the whole object leaves dropping it to one layer.
        return { available_kobo: balance.available_kobo, currency: balance.currency };
      },
      activity: () => readHomeActivity(user.id, limit),
      modules: () => publishedModules(),
    });

    if (home.degraded) {
      // The one line that makes a partial outage diagnosable after the fact.
      console.warn(`[home] degraded for user ${user.id}: ${JSON.stringify(reasons)}`);
    }

    return successResponse({ success: true, ...home });
  } catch (err) {
    return handleApiError(err);
  }
}
