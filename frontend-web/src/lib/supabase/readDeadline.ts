/**
 * A single, absolute deadline for the Supabase reads a server render depends on.
 *
 * Why this exists rather than `db: { timeout }`: a page rarely makes one query.
 * `getAcademyCatalogue` awaits six of them through one client, so a per-request
 * timeout of N lets a dead database cost the page 6N. Here the deadline is an
 * absolute instant attached to the *client*: the first read is cut off at N, and
 * every later read on that client is refused outright because the clock has
 * already run out. One client, one wait.
 *
 * What the caller sees is unchanged in kind. PostgREST builders catch a fetch
 * rejection and hand back `{ data: null, error }` (see
 * `postgrest-js/src/PostgrestBuilder.ts`, which special-cases `AbortError` with the
 * hint "Request was aborted (timeout or manual cancellation)"), and they never
 * retry an aborted request. So an abandoned read flows into the same degradation
 * branch a 500 or an RLS refusal already does — no caller needs a try/catch it does
 * not already have, and nothing about a healthy read changes.
 */

/**
 * How long a public page may wait for the database before it renders what it can.
 *
 * Measured 2026-12-20 on the healthy plane (www.spotlightng.com): time-to-first-byte
 * 0.87 s for `/`, 1.01 s for `/season-2`, 1.15 s for `/open-mic` — that is the whole
 * page, of which these reads are a part. So this budget is several times the cost of
 * a working read, and 40x shorter than the ~100 s Cloudflare holds a dead origin
 * open, which is the wait that made staging look unreachable.
 */
export const SSR_READ_BUDGET_MS = 2500;

/** The instant `budgetMs` from now, for handing one deadline to several clients. */
export function newSsrReadDeadline(budgetMs: number = SSR_READ_BUDGET_MS): number {
  return Date.now() + budgetMs;
}

/**
 * Wraps `baseFetch` so every request made through it is abandoned once
 * `deadlineAt` (an epoch-ms instant) has passed, and refused immediately after.
 */
export function createDeadlineFetch(
  baseFetch: typeof globalThis.fetch,
  deadlineAt: number,
): typeof globalThis.fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const controller = new AbortController();
    const remaining = deadlineAt - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (remaining > 0) {
      timer = setTimeout(() => controller.abort(), remaining);
    } else {
      controller.abort();
    }

    // Keep whatever cancellation the caller already asked for.
    const caller = init?.signal ?? null;
    const signal =
      caller && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([caller, controller.signal])
        : controller.signal;

    let promise: Promise<Response>;
    try {
      promise = baseFetch(input, { ...init, signal });
    } catch (error) {
      if (timer) clearTimeout(timer);
      throw error;
    }

    return promise.finally(() => {
      if (timer) clearTimeout(timer);
    });
  }) as typeof globalThis.fetch;
}
