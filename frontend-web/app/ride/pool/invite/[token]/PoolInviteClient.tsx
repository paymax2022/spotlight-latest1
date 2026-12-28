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

type Status = 'loading' | 'found' | 'gone' | 'full' | 'closed' | 'broken' | 'error';

/**
 * The states a pool can hold that the join rail refuses, in the words the app's own invite screen
 * uses (mobile-app/reactnative/app/mobility/ride-share/invite/[token].tsx, `label`).
 *
 * This card exists because `ResolvePoolInvite` checks the TOKEN and not the POOL: it refuses on the
 * invitation's own status and expiry (pooling_service.go:2291), then loads the pool and returns it
 * with no state guard (:2262). A valid, unexpired invitation to a ride that has already been
 * confirmed, boarded, finished or called off still answers 200 with the pool in it. The join and
 * preview rails then refuse the reader — `joinable` for anything but OPEN, and preview as a 404 —
 * so a page that rendered every 200 as an invitation they could still take was promising a
 * sequence of taps that ends in a refusal. Rank 13 made that reachable for IN_TRIP too; before the
 * handover edge wrote it, only the other three states arrived here.
 *
 * The token is never printed. An unrecognised state says the general sentence instead, so a sixth
 * state on the wire cannot turn this card into a constant.
 */
const RIDE_STATE_WORDS: Record<string, string> = {
  CONFIRMED: 'the organiser has confirmed the ride',
  IN_TRIP: 'the ride is already under way',
  SETTLED: 'the ride has finished',
  CANCELLED: 'the ride was cancelled',
};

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
export const STATUS_COPY: Record<'gone' | 'full' | 'broken' | 'error', { heading: string; body: string }> = {
  gone: {
    heading: 'This invitation is gone',
    body: "It has expired, been used, or been withdrawn by the organiser. Ask them to send you a fresh link — invitation links are only shown once, when they are created.",
  },
  full: {
    heading: 'Every seat on this ride is taken',
    body: 'The shared seats on this trip are all reserved. The organiser can still invite you to a later ride.',
  },
  broken: {
    heading: 'This invitation link looks incomplete',
    body: 'A messaging app may have cut the link short or added a character to its end, so nothing here matches an invitation. Ask the organiser to send it again — the link is only shown once, when they create it.',
  },
  error: {
    heading: 'Something went wrong',
    body: 'Please try this link again in a moment.',
  },
};

/** The heading of the "you missed this one" card; its body depends on where the ride got to. */
export const CLOSED_HEADING = 'This ride is no longer open for joining';

/**
 * Why the ride cannot be joined, in words that do not name a database field, plus the one fact a
 * reader standing at this card needs: nothing was taken from them.
 */
export function closedReason(state?: string | null): string {
  const words = state ? RIDE_STATE_WORDS[state] : undefined;
  if (!words) {
    return 'The organiser has moved this ride past the point where seats can be added. Nothing was charged to you, and a new invitation will arrive with a new ride.';
  }
  return `Your invitation is real, but ${words}. Nothing was charged to you — ask the organiser to send a fresh link for a later ride.`;
}

/**
 * The card for one status. `closed` is the only one whose sentence varies, so it is composed here
 * rather than stored in the table: keeping the two in one function is what lets a test prove no
 * state name reaches the page.
 */
export function copyFor(
  status: Status,
  state?: string | null,
): { heading: string; body: string } | null {
  if (status === 'loading' || status === 'found') return null;
  if (status === 'closed') return { heading: CLOSED_HEADING, body: closedReason(state) };
  return STATUS_COPY[status];
}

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
 *   410                    → 'gone'   (POOL_INVITE_INVALID: expired / used / withdrawn, and also
 *                                      what Go answers for a token it simply cannot find)
 *   409 POOL_FULL          → 'full'
 *   200 with a pool the join rail will refuse → 'closed' (the resolve checks the token, not the
 *                                      ride: CONFIRMED / IN_TRIP / SETTLED / CANCELLED all arrive
 *                                      here, and `joinable` answers 409 to every one of them)
 *   200 with no seats left → 'full'   (resolve does not re-check seats, so a seat-full pool is
 *                                      answered 200 with seatsTaken === seatsTotal — the invite is
 *                                      still dead, and "all seats taken" is the true card)
 *   200 with an OPEN pool  → 'found'
 *   400 / 404              → 'broken' (the link itself never described an invitation)
 *   anything else (401/403/429/5xx, or a 200 that carries no pool) → 'error'
 */
export function mapResolveResponse(httpStatus: number, body: unknown): Status {
  if (httpStatus >= 200 && httpStatus < 300) {
    const pool = payloadOf(body)?.pool;
    if (!pool || typeof pool !== 'object') return 'error';
    // The ride's own state outranks the seat count: a confirmed pool with three seats left is
    // closed to a newcomer just as surely as a full one, and saying "every seat is taken" would be
    // the wrong explanation for why their tap will fail.
    if (typeof pool.state === 'string' && pool.state !== 'OPEN' && pool.state !== '') return 'closed';
    const { seatsTotal, seatsTaken } = pool;
    if (typeof seatsTotal === 'number' && typeof seatsTaken === 'number' && seatsTotal > 0 && seatsTaken >= seatsTotal) {
      return 'full';
    }
    return 'found';
  }
  if (httpStatus === 410) return 'gone';
  if (httpStatus === 409 && codeOf(body) === 'POOL_FULL') return 'full';
  // 400 is this gateway's own token-shape guard (the route's `/^[A-Za-z0-9_-]+$/`) and 404 means the
  // request never reached a resolve handler. Both describe a mangled link rather than a ride that
  // moved on, and neither is fixed by waiting — "try this link again in a moment" is the one
  // instruction that cannot work for them, so they get the sentence that names what happened.
  if (httpStatus === 400 || httpStatus === 404) return 'broken';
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
        setPool(next === 'found' || next === 'closed' ? (payloadOf(body)?.pool ?? null) : null);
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

        {status === 'broken' && (
          <>
            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">🔗</span>
            </div>
            <h1 className="text-xl font-bold text-white mb-2">{STATUS_COPY.broken.heading}</h1>
            <p className="text-gray-400 text-sm">{STATUS_COPY.broken.body}</p>
          </>
        )}

        {status === 'closed' && (
          <>
            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-5">
              <span className="text-4xl">🚦</span>
            </div>
            <h1 className="text-xl font-bold text-white mb-2">{CLOSED_HEADING}</h1>
            <p className="text-gray-400 text-sm">{closedReason(pool?.state)}</p>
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
