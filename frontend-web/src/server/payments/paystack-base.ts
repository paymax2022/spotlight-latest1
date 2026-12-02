/**
 * Base URL for Paystack server-side API calls.
 *
 * Defaults to the real API. PAYSTACK_BASE_URL exists so local e2e and CI can
 * point the SAME code path at the deterministic rail in tools/fakes
 * (/transaction/initialize, /transaction/verify/:ref, /paystack/simulate)
 * instead of mocking fetch — the request shapes, signature scheme and settle
 * semantics are identical to the provider's.
 *
 * Server-side only: never NEXT_PUBLIC, never shipped to the client.
 */

/** The only host a production money call may be sent to. */
const REAL_API_ORIGIN = 'https://api.paystack.co';

/**
 * PAYSTACK_BASE_URL reroutes EVERY Paystack call — initialize, verify, DVA
 * listing, transfer status — away from the provider. That is the whole point of
 * the seam locally, and the whole danger of it in production: a stale variable
 * on a live service means real customers are told a payment succeeded by a fake
 * rail that will never settle (or, on the money-out paths, that a transfer was
 * initiated that no provider ever received).
 *
 * The Go plane refuses to boot on this
 * (backend/internal/config/config.go:1545-1547 → config.Validate() → log.Fatalf).
 * This plane deliberately does the weaker thing, for the reason already recorded
 * in src/lib/config/index.ts's validateEnv(): crashing the Next server takes
 * down every module behind it, which is a wider blast radius than the one
 * misconfiguration. So production pins the host back to the real API and shouts
 * about it instead — a loud, single, boot-time-and-first-call error that says
 * exactly what to delete, with money still flowing to Paystack.
 *
 * Detection is NODE_ENV === 'production', not APP_ENV: the cPanel Passenger
 * build sets NODE_ENV and nothing sets APP_ENV on this plane. The local fake-rail
 * e2e (scripts/e2e/wallet-topup-paystack-e2e.sh) runs `next dev`, so it keeps
 * its override.
 */
export function paystackApiBase(): string {
  const base = process.env.PAYSTACK_BASE_URL?.trim();
  if (!base) return REAL_API_ORIGIN;
  const normalized = base.replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production' && !isPaystackOrigin(normalized)) {
    warnOnce(normalized);
    return REAL_API_ORIGIN;
  }
  return normalized;
}

let warned = false;
function warnOnce(ignored: string) {
  if (warned) return;
  warned = true;
  console.error(
    `🚫 PAYSTACK_BASE_URL="${ignored}" is being IGNORED: this process runs with ` +
      `NODE_ENV=production, and a non-paystack base would send live payment ` +
      `traffic to a test rail (see backend/internal/config/config.go:1545 for the ` +
      `Go plane, which aborts boot instead). Delete the variable from this ` +
      `deployment — calls are pinned to ${REAL_API_ORIGIN} until you do. ` +
      `(Logged once.)`,
  );
}

/** True only for the real API host, whatever path or scheme it was written with. */
function isPaystackOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'api.paystack.co';
  } catch {
    return false;
  }
}

/** Test seam: the ignore-and-pin decision is per-process, and a suite that
 *  exercises both branches needs to reset it. Not used in app code. */
export function __resetPaystackBaseWarningForTests() {
  warned = false;
}
