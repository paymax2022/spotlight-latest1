'use client';

// Public landing page for a shared-ride invitation
// (…/ride/pool/invite/{token}, the URL POST /api/finance/mobility/pools/:id/invites mints).
// The person opening this has no session — a friend texted them a link, they are not signed
// in, and they may not even have the app. So this page:
//   1. Resolves the token through the public GET /api/v1/mobility/public/pool-invites/:token
//      (no auth — see that route's own comment for why it is split out of the authenticated
//      /api/v1/mobility/[...path] catch-all).
//   2. Shows what they were invited to: coarse route areas, seats, the join deadline, and the
//      price of the next seat.
//   3. Tries the app's custom-scheme deep link, then falls back to store links — which are
//      genuinely not configured yet (see APP_STORE_URL/PLAY_STORE_URL below), so a first-time
//      visitor sees an honest "not available yet" message instead of a dead link.
//
// What this page deliberately is NOT: a join form. Completing the join needs
// POST /pools/:id/join with a bearer token a share recipient does not have, and the join body
// (`poolJoinBody`, backend/internal/transport/pool_handler.go) carries no consent field — the
// consent decision belongs to the organiser, so a consent checkbox here would send nothing and
// be a lie on the wire. The page is a resolve + open-the-app funnel, exactly like vote-link.
//
// Privacy of the render: the payload is the anonymous projection (`identified:false` for a
// stranger), and this file renders only the coarse `originArea` label — there is no destination
// label to render, by design — never coordinates, never `quote.checksum`, never a participant
// name, phone or account id. Nothing is
// rendered before the resolve returns, so the server HTML is identical for every token and no
// crawler can enumerate or index pool contents — and no preview bot can spend the single-use
// token by fetching a page that already shows the answer.

import { useEffect, useState } from 'react';

/** Mirrors contracts PoolQuote, narrowed to the two fields this page is allowed to show. */
interface ResolvedPoolQuote {
  /** In approval order; the LAST row is the price of the next seat (contracts/transport.openapi.yaml). */
  joinerDueKobo?: number[];
  soloReferenceKobo?: number;
}

/**
 * Mirrors contracts Pool. `originArea` is the ONLY location this page may show: the backend
 * projects a coarse pickup label (pooling_service.go `PoolView.OriginArea`) and deliberately has
 * no destination field, because no coarse destination label is stored on trip_pools and deriving
 * one from the trip's address would ship a stranger the exact drop-off. So this type carries no
 * `destinationArea` — a field the wire never sends is how a screen ends up rendering "undefined".
 */
interface ResolvedPool {
  id?: string;
  state?: string;
  seatsTotal?: number;
  seatsTaken?: number;
  joinDeadlineAt?: string | null;
  originArea?: string;
  quote?: ResolvedPoolQuote | null;
}

interface ResolvePayload {
  pool?: ResolvedPool | null;
}

type Status = 'loading' | 'found' | 'gone' | 'full' | 'error';

// Genuinely unset until the app is actually published — same two variables
// app/vote-link/[token]/VoteLinkClient.tsx reads. Rendered only when present,
// never as a dead placeholder link.
const APP_STORE_URL = process.env.NEXT_PUBLIC_IOS_APP_STORE_URL || '';
const PLAY_STORE_URL = process.env.NEXT_PUBLIC_ANDROID_PLAY_STORE_URL || '';

/**
 * The copy per terminal state, as data so it can be pinned by a test.
 *
 * `gone` must NOT say "invalid": the backend answers 410 POOL_INVITE_INVALID for expired,
 * already-used and withdrawn alike, and 404/400 for a path that was never a token. Those are
 * different facts for the reader ("ask for a new link" vs "the link is broken"), and the
 * single-use rule means "expired or used" is the common case, not a typo.
 */
export const STATUS_COPY: Record<'gone' | 'full' | 'error', { heading: string; body: string }> = {
  gone: {
    heading: 'This invitation is gone',
    body: "It has expired, been used, or been withdrawn by the organiser. Ask them to send you a fresh link — invitation links are only shown once, when they are created.",
  },
  full: {
    heading: 'Every seat on this ride is taken',
    body: 'The shared seats on this trip are all reserved. The organiser can still invite you to a later ride.',
  },
  error: {
    heading: 'Something went wrong',
    body: 'Please try this link again in a moment.',
  },
};

/** Go's error body is `{ code, error }`; the BFF's own guards are `{ success, error, code }`. */
function codeOf(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const code = (body as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** Unwrap the two shapes this BFF can hand back: `{pool, invite}` and `{data:{…}}`. */
function payloadOf(body: unknown): ResolvePayload | null {
  if (!body || typeof body !== 'object') return null;
  const wrapped = (body as { data?: unknown }).data;
  return (wrapped && typeof wrapped === 'object' ? wrapped : body) as ResolvePayload;
}

/**
 * HTTP status + body → which card to render. Pure, so the mapping is testable without a DOM.
 *
 *   410                    → 'gone'   (POOL_INVITE_INVALID: expired / used / withdrawn)
 *   409 POOL_FULL          → 'full'
 *   200 with no seats left → 'full'   (resolve does not re-check seats, so a seat-full pool is
 *                                      answered 200 with seatsTaken === seatsTotal — the invite is
 *                                      still dead, and "all seats taken" is the true card)
 *   200 with a pool        → 'found'
 *   anything else (400/401/403/404/5xx, or a 200 that carries no pool) → 'error'
 */
export function mapResolveResponse(httpStatus: number, body: unknown): Status {
  if (httpStatus >= 200 && httpStatus < 300) {
    const pool = payloadOf(body)?.pool;
    if (!pool || typeof pool !== 'object') return 'error';
    const { seatsTotal, seatsTaken } = pool;
    if (typeof seatsTotal === 'number' && typeof seatsTaken === 'number' && seatsTotal > 0 && seatsTaken >= seatsTotal) {
      return 'full';
    }
    return 'found';
  }
  if (httpStatus === 410) return 'gone';
  if (httpStatus === 409 && codeOf(body) === 'POOL_FULL') return 'full';
  return 'error';
}

/**
 * Price of the seat the reader would take: the last `joinerDueKobo` row (in approval order that
 * is the next seat), falling back to the same-route solo price, exactly as the app's discovery
 * feed does (mobile-app/reactnative/app/mobility/ride-share/index.tsx). Null means the manifest
 * carries nothing honest to quote, so the price line is omitted rather than shown as ₦0.
 */
export function nextSeatKobo(quote?: ResolvedPoolQuote | null): number | null {
  const rows = Array.isArray(quote?.joinerDueKobo) ? (quote?.joinerDueKobo ?? []) : [];
  const last = rows[rows.length - 1];
  if (typeof last === 'number' && Number.isFinite(last) && last > 0) return last;
  const solo = quote?.soloReferenceKobo;
  return typeof solo === 'number' && Number.isFinite(solo) && solo > 0 ? solo : null;
}

/** Kobo (integer minor units) → naira. Never rounds a fare away: fractions show when present. */
function formatKobo(kobo: number): string {
  return `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/** `joinDeadlineAt` is RFC3339 UTC or null. Invalid or absent renders nothing, not "Invalid Date". */
function formatDeadline(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function PoolInviteClient({ token }: { token: string }) {
  const [status, setStatus] = useState<Status>('loading');
  const [pool, setPool] = useState<ResolvedPool | null>(null);
  const [triedDeepLink, setTriedDeepLink] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/v1/mobility/public/pool-invites/${encodeURIComponent(token)}`);
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        if (cancelled) return;
        const next = mapResolveResponse(res.status, body);
        setPool(next === 'found' ? (payloadOf(body)?.pool ?? null) : null);
        setStatus(next);
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const openInApp = () => {
    setTriedDeepLink(true);
    // expo-router maps this file route onto the `paymaxrn` scheme. Reaching the page from an
    // HTTPS link needs iOS associated domains + Android intent filters, which are not configured
    // — which is why this is a button the reader presses, not a claim that the app will open.
    window.location.href = `paymaxrn://mobility/ride-share/invite/${encodeURIComponent(token)}`;
  };

  // A bare area name under a heading that promises a route would read as a bug, so the one
  // label the payload does carry is phrased as what it is. The destination is withheld on
  // purpose (see ResolvedPool); the app screen the reader lands on shows the full trip.
  const routeLabel = pool?.originArea ? `Leaving from ${pool.originArea}` : '';
  const seatPrice = nextSeatKobo(pool?.quote);
  const seatsLeft =
    typeof pool?.seatsTotal === 'number' && typeof pool?.seatsTaken === 'number'
      ? Math.max(pool.seatsTotal - pool.seatsTaken, 0)
      : null;
  const deadline = formatDeadline(pool?.joinDeadlineAt);

  return (
    <main className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
      <div className="bg-gray-900 rounded-2xl p-8 max-w-md w-full text-center shadow-2xl">
        {status === 'loading' && (
          <>
            <div className="w-14 h-14 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto mb-5" />
            <h1 className="text-xl font-bold text-white">Checking your invitation…</h1>
          </>
        )}

        {status === 'gone' && (
          <>
            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">⌛</span>
            </div>
            <h1 className="text-xl font-bold text-white mb-2">{STATUS_COPY.gone.heading}</h1>
            <p className="text-gray-400 text-sm">{STATUS_COPY.gone.body}</p>
          </>
        )}

        {status === 'full' && (
          <>
            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">🪑</span>
            </div>
            <h1 className="text-xl font-bold text-white mb-2">{STATUS_COPY.full.heading}</h1>
            <p className="text-gray-400 text-sm">{STATUS_COPY.full.body}</p>
          </>
        )}

        {status === 'error' && (
          <>
            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">⚠️</span>
            </div>
            <h1 className="text-xl font-bold text-white mb-2">{STATUS_COPY.error.heading}</h1>
            <p className="text-gray-400 text-sm">{STATUS_COPY.error.body}</p>
          </>
        )}

        {status === 'found' && pool && (
          <>
            <div className="w-16 h-16 bg-amber-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">🚗</span>
            </div>
            <h1 className="text-2xl font-bold text-white mb-1">You&apos;re invited to share a ride</h1>
            {routeLabel && <p className="text-gray-400 text-sm mb-4">{routeLabel}</p>}

            {typeof pool.seatsTaken === 'number' && typeof pool.seatsTotal === 'number' && (
              <p className="text-gray-300 text-sm mb-1">
                {pool.seatsTaken.toLocaleString()} of {pool.seatsTotal.toLocaleString()} seats taken
              </p>
            )}
            {seatsLeft !== null && (
              <p className="text-gray-400 text-sm mb-4">
                {seatsLeft.toLocaleString()} seat{seatsLeft === 1 ? '' : 's'} left
              </p>
            )}

            {seatPrice !== null && (
              <p className="text-amber-400 text-lg font-semibold mb-4">
                {formatKobo(seatPrice)} <span className="text-gray-400 text-sm font-normal">for your seat</span>
              </p>
            )}

            {deadline && (
              <p className="text-gray-500 text-xs mb-6">
                Closes {deadline} — the organiser&apos;s local time may differ.
              </p>
            )}

            <button
              onClick={openInApp}
              className="w-full bg-amber-500 hover:bg-amber-400 text-black font-bold py-3 rounded-xl transition-all mb-3"
            >
              Open this invitation in the app
            </button>

            {triedDeepLink && (
              <p className="text-gray-500 text-xs mb-4">
                Nothing happened? You probably don&apos;t have the app installed yet.
              </p>
            )}

            {(APP_STORE_URL || PLAY_STORE_URL) ? (
              <div className="flex gap-3">
                {APP_STORE_URL && (
                  <a
                    href={APP_STORE_URL}
                    className="flex-1 border border-gray-700 text-gray-300 py-3 rounded-xl text-sm"
                  >
                    App Store
                  </a>
                )}
                {PLAY_STORE_URL && (
                  <a
                    href={PLAY_STORE_URL}
                    className="flex-1 border border-gray-700 text-gray-300 py-3 rounded-xl text-sm"
                  >
                    Google Play
                  </a>
                )}
              </div>
            ) : (
              <p className="text-gray-500 text-xs">
                The Paymax Spotlight app isn&apos;t publicly downloadable yet — check back soon.
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
