/**
 * Shared-rides pooling admin console — `GET /api/finance/admin/transport/pools`,
 * `GET …/pools/{id}`, `POST …/pools/{id}/void` (contracts/transport.openapi.yaml,
 * the `/admin/transport/pools*` block under `paths:`; servers base `/api/finance`).
 * Line numbers are not quoted here because the coordinator keeps editing that file —
 * the path is the stable locator.
 *
 * LIVE ONLY. No mock fallback, no `*_USE_MOCK` flag: this screen shows money, and a
 * fabricated pool that looks settled is worse than an error (see
 * scripts/check:mock-flags / check-simulated-writes.py). When the backend is
 * unreachable the screens say so and show nothing.
 *
 * Every request goes through the same-origin proxy (`apiRoot()` →
 * /api/admin-proxy → ADMIN_API_BASE_URL) so the admin key never reaches the browser.
 * `credentials: 'include'` carries the HttpOnly session cookie to the proxy; the proxy
 * forwards `Idempotency-Key` on its allowlist. Be precise about what that buys: Go records
 * the key in the pool's audit row (`admin_pooling.go`, the `poolAudit` write that closes VoidPool)
 * and does not dedupe on it, so a replay is refused by the void gate reading the pool's own
 * CANCELLED state — POOL_STATE_CONFLICT, "this pool was already voided" — and never by the key.
 * The CAS underneath answers a lost race with a different sentence ("this pool is no longer in a
 * state this action can close"), which is why the classifier must not read every 409 as a replay.
 * A-5 asks Go to enforce the key it is being sent.
 *
 * AUTHZ IS THE BACKEND'S. `mobility.pooling.view` / `mobility.pooling.manage` are
 * enforced in Go (backend/internal/finance/../transport admin handlers, seeded by
 * 20273000000001_transport_pooling_rbac.sql). The UI checks the same slugs only to
 * decide what to render; a 403 here is treated as a real answer, not retried.
 */
import { apiRoot, adminAuthHeaders } from '@/config/env';
import { operationKey } from './idempotency';
import type {
  AdminPoolRow,
  PoolDetail,
  PoolFailureCopy,
  PoolFailureKind,
  PoolListPage,
  PoolListResult,
  PoolListFilter,
  PoolVoidResult,
  TransportAuditFeed,
  TransportAuditRow,
} from '@/types/poolingAdmin';
import {
  POOL_FAILURE_COPY, fillPermPlaceholders, VOID_REASON_MAX, VOID_REASON_MIN,
} from '@/types/poolingAdmin';

const base = () => `${apiRoot()}/api/finance/admin/transport/pools`;

/**
 * A pooling refusal, in the shape the console can branch on.
 *
 * `status` and `code` come from the wire; the message is the SERVER'S OWN sentence (the
 * handler writes `{ error, code }`, and `pooling.Error.Body()` is what produces
 * "this pool was already voided" / "this pool is IN_TRIP and cannot be voided"). Do not
 * paraphrase it away: the state that decides the next step is inside that text.
 */
export class PoolAdminError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = 'PoolAdminError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Which refusal this is, as one enum both screens share.
 *
 * The old rule was `status === 409` ⇒ "already SETTLED", which was wrong twice over: the
 * void answers 409 for SETTLED, for an already-CANCELLED pool and for IN_TRIP with one
 * shared code (`POOL_STATE_CONFLICT`), and only the message separates them. So the 409
 * branch reads the message, and `knownState` — the state the page last READ from the
 * server — is a fallback, never the first authority.
 *
 * Reading prose is a courtesy the backend has not agreed to, and it has already changed the
 * wording once: when the void learned to look at the trip behind an IN_TRIP pool, the sentence
 * `this pool is IN_TRIP and cannot be voided` went away and three phase-shaped ones took its
 * place — still on the road, the trip has finished, and the ride could not be read
 * (`admin_pooling.go`: `poolVoidGate`, plus the loadTripPhase mapping in `VoidPool`). All four
 * spellings are recognised below, because an older build on another environment still sends the
 * first. An unrecognised message degrades to `knownState`, then to `pool-state-unknown`, which
 * tells the operator the truth (the console could not classify it) rather than guessing a terminal
 * state. `poolingAdminService.test.ts` copies each Go sentence verbatim and reads admin_pooling.go
 * to prove the copies are still what the service writes, so a rewording fails a test instead of
 * quietly downgrading an operator's advice. The permanent fix is a machine field on the error
 * payload, which is rank 24 of the 2026-12-25 audit and an open owner decision; this function is
 * the seam that wants it.
 */
export function poolFailureKind(e: unknown, knownState?: string | null): PoolFailureKind {
  if (!(e instanceof PoolAdminError)) return 'unknown';
  if (e.code === 'FEATURE_DISABLED') return 'flag-off';
  if (e.status === 0) return 'unreachable';
  if (e.status === 401) return 'no-session';
  if (e.status === 403) return 'forbidden';
  if (e.status === 404 || e.code === 'POOL_NOT_FOUND') return 'not-found';
  // A malformed body or path arrives with no `code` at all (the generic handlers answer
  // `{success:false, error:…}`), so this branch is keyed on status alone. `INVALID_STATE` is
  // the car-hire patch route's code and no pooling answer carries it — matching on it here
  // would be a name this surface never sends.
  if (e.status === 400) return 'bad-request';
  // Both of these answers arrive as 409, so the code has to be consulted first.
  if (e.code === 'POOL_STALE_VERSION') return 'stale-version';
  if (e.status === 409 || e.code === 'POOL_STATE_CONFLICT') return stateConflictKind(e.message, knownState);
  return 'unknown';
}

/**
 * `this pool is IN_TRIP and cannot be voided` — the state the server names, if any.
 *
 * Upper-case and word-shaped on purpose: the token is a wire value, and the looser form used to
 * capture the ordinary English of `this pool is no longer in a state this action can close`,
 * naming the state "NO". A message that names no token falls through to `knownState`.
 */
const POOL_STATE_IN_MESSAGE = /this pool is\s+"?([A-Z][A-Z_]+)"?/;

/** Phrases the void gate writes when the pool's state is not the whole answer. */
const RIDE_STILL_LIVE = /on the road|not the way out/;
const RIDE_AWAITING_SETTLEMENT = /settles with it|reconciliation sweep/;
// The ride read failed. First among the phase tests, because this is the one refusal that says
// nothing about the pool's state: every other branch here asserts something the read could not
// establish, and the `knownState` fallback would then answer IN_TRIP — the console's "wait for
// the ride" card, which is the one instruction that cannot resolve a broken read.
const RIDE_UNREADABLE = /could not be read/;
// Terminal states are keyed on the POOL, not on the words alone. A bare `includes('settled')` reads
// "the pool has not settled yet" — a waiting case — as the terminal one, and `retry: 'never'` then
// deletes the only button the operator has. `\bcancelled\b` fails from the other side: it fires on
// prose about the RIDE being cancelled, which since 1d50966b6 is the case the void is supposed to
// ACCEPT, so a cancelled ride must never infer a voided pool. Both tests require the subject.
const POOL_IS_SETTLED = /\bpool(?: is| was| has)?(?: already)? settled\b/;
const POOL_IS_CANCELLED = /already voided|\bpool(?: is| was)?(?: already)? cancelled\b|\bpool was already\b/;

export function stateConflictKind(message: string, knownState?: string | null): PoolFailureKind {
  const m = (message ?? '').toLowerCase();
  if (RIDE_UNREADABLE.test(m)) return 'pool-trip-unreadable';
  if (POOL_IS_CANCELLED.test(m)) return 'pool-cancelled';
  if (POOL_IS_SETTLED.test(m)) return 'pool-settled';
  // Two IN_TRIP refusals, because the gate asks a second question now. A ride under way is a stale
  // read to refresh; a finished trip whose pool never moved is the reconciler's, and telling the
  // operator to "wait for the ride" would be the one instruction that cannot resolve it.
  if (RIDE_AWAITING_SETTLEMENT.test(m)) return 'pool-settling';
  if (RIDE_STILL_LIVE.test(m)) return 'pool-in-trip';
  const named = POOL_STATE_IN_MESSAGE.exec(message ?? '')?.[1]?.toUpperCase();
  const state = named ?? (knownState ?? '').toUpperCase();
  if (state === 'CANCELLED') return 'pool-cancelled';
  if (state === 'SETTLED') return 'pool-settled';
  if (state === 'IN_TRIP') return 'pool-in-trip';
  return 'pool-state-unknown';
}

/**
 * Copy + next step for a refusal. `knownState` is the state the calling screen last READ,
 * used only when the server's message names none; `perm` fills the `{perm}` placeholder with
 * the slug THIS call needs (void = manage, pool reads = view, audit feed = mobility.view).
 * The raw server message is left to the caller (`e.message`) — it is the evidence for the
 * branch, so the screens print it rather than replacing it with the paraphrase.
 */
export function poolFailureCopy(
  e: unknown,
  knownState?: string | null,
  perm?: string | null,
): PoolFailureCopy & { kind: PoolFailureKind; status: number } {
  const kind = poolFailureKind(e, knownState);
  const status = e instanceof PoolAdminError ? e.status : -1;
  return { ...fillPermPlaceholders(POOL_FAILURE_COPY[kind], perm ?? null), kind, status };
}

/** Kept for callers that only need to know "is this the terminal settled refusal". */
export function isSettledConflict(e: unknown): boolean {
  return poolFailureKind(e) === 'pool-settled';
}

/** A void this pool can never accept again, as opposed to one the operator can re-read into. */
export function isVoidDeadEnd(e: unknown): boolean {
  const kind = poolFailureKind(e);
  return POOL_FAILURE_COPY[kind].retry === 'never';
}

export function isForbidden(e: unknown): boolean {
  return e instanceof PoolAdminError && e.status === 403;
}

/**
 * Low-level fetch → parsed body. `json === null` means the answer was not readable JSON,
 * which callers must treat as UNKNOWN and never as "the key is absent, so there is none".
 */
async function send(url: string, init?: RequestInit): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      cache: 'no-store',
      credentials: 'include',
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...adminAuthHeaders(),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    // An unreachable backend is a refusal, not an empty list: rendering "0 pools" from a
    // dead endpoint would tell an operator there is nothing to look at.
    throw new PoolAdminError('The pooling service could not be reached.', 0, 'UPSTREAM_UNREACHABLE');
  }

  const text = await res.text().catch(() => '');
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const b = (parsed ?? {}) as { error?: string; message?: string; code?: string | number };
    const msg = b?.error || b?.message || (text.trim() ? `Request failed (${res.status})` : `The service answered ${res.status} with no readable body.`);
    const code = b?.code !== undefined && b?.code !== null ? String(b.code) : null;
    throw new PoolAdminError(code ? `${msg} [${code}]` : msg, res.status, code);
  }
  return { status: res.status, json: parsed };
}

/**
 * A parsed JSON body is only a record if it is an object. A 200 whose body is a bare string
 * or number (a proxy error page, a gateway that answers JSON `"queued"`) must read as
 * "this shape is not the one I know", never throw and never be indexed into.
 */
function asRecord(json: unknown): Record<string, unknown> {
  return json !== null && typeof json === 'object' && !Array.isArray(json)
    ? json as Record<string, unknown>
    : {};
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const raw = await send(url, init);
  return asRecord(raw.json) as T;
}

/** Only send params the operator actually set; the contract treats absent as "all". */
function qs(params: Record<string, string | number | undefined | boolean>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '' || v === false) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * Rows per page the console asks for, and the number of pages it will follow.
 *
 * The contract declares both paging parameters on this operation — `limit` (1..200, default
 * 50) and an opaque `cursor` — the handler reads them (`limit`, `cursor` in `PoolList`) and
 * the Go side clamps to its own maximum. Console policy (audit A-7): read the server's
 * biggest page, then keep following `nextCursor` until it answers `null`, up to a ceiling
 * this file owns so a server that replays the same cursor cannot spin the browser forever.
 *
 * Query names are spelled as the contract spells them: `state`, `tripId`, `exceptionOnly`.
 * The brief called the toggle `exception_only`; the contract wins and
 * /tmp/ride/requests/wpF-list-query-params.md records the discrepancy.
 */
export const POOL_PAGE_LIMIT = 200;
export const POOL_PAGE_CEILING = 25;

/** One page, exactly as the handler answers it: `{ pools, nextCursor }`. */
export async function listPoolsPage(filter: PoolListFilter = {}): Promise<PoolListPage> {
  const out = await request<{ pools?: AdminPoolRow[] | null; nextCursor?: string | null }>(
    `${base()}${qs({
      state: filter.state,
      tripId: filter.tripId?.trim() || undefined,
      exceptionOnly: filter.exceptionOnly,
      limit: filter.limit ?? POOL_PAGE_LIMIT,
      cursor: filter.cursor || undefined,
    })}`,
  );
  // A missing/empty array means "no pools match", never "unknown": render an empty list.
  // `nextCursor` is read as a string or nothing — the handler always sends the key, but a
  // build that omits it must terminate the walk rather than loop on `undefined`.
  const next = typeof out.nextCursor === 'string' && out.nextCursor ? out.nextCursor : null;
  return { pools: Array.isArray(out.pools) ? out.pools : [], nextCursor: next };
}

/**
 * Every pool the filters match, page by page.
 *
 * `truncated` is true only when the walk stopped for a reason other than the server saying
 * it was done — i.e. it hit POOL_PAGE_CEILING with a cursor still outstanding. That is the
 * case the old screen hid: a 50-row table that looked like the whole queue.
 */
export async function listPools(filter: PoolListFilter = {}): Promise<PoolListResult> {
  const limit = filter.limit ?? POOL_PAGE_LIMIT;
  const rows: AdminPoolRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = filter.cursor ?? null;
  let pages = 0;
  let truncated = false;

  for (;;) {
    const page = await listPoolsPage({ ...filter, limit, cursor });
    rows.push(...page.pools);
    pages += 1;
    if (!page.nextCursor) break;
    // A cursor we have already sent means the server is not advancing. Stop on the repeat
    // rather than paging forever into the same rows.
    if (seen.has(page.nextCursor)) {
      truncated = true;
      break;
    }
    if (pages >= POOL_PAGE_CEILING) {
      truncated = true;
      break;
    }
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  return { pools: rows, truncated, pages, limit };
}

export async function getPool(id: string): Promise<PoolDetail> {
  return request<PoolDetail>(`${base()}/${encodeURIComponent(id)}`);
}

/**
 * The transport-audit rail lives on the same admin group as the pooling routes but outside
 * the `pools` prefix, so it is NOT covered by the proxy's pooling gate or by Go's
 * `mobility.pooling.*` slugs — it is gated on the general `mobility.view` admin permission
 * (backend/internal/app/finance_routes.go, `adminTr.GET("/audit", …)`). A pooling reader
 * without that slug gets a 403 here, which is why this rail has its own sentence and can
 * never be merged into `voidPool`.
 *
 * The endpoint takes no parameters (the Go read is a fixed
 * `ORDER BY created_at DESC LIMIT 200` over every transport entity), so one pool's rows are
 * selected client-side by `poolAuditRows`. That is a filter over real returned rows, not a
 * substitute for them: a void older than the newest 200 events is simply not in this answer,
 * and the card says so.
 */
export async function getTransportAudit(): Promise<TransportAuditFeed> {
  const raw = await send(`${apiRoot()}/api/finance/admin/transport/audit`);
  const body = asRecord(raw.json) as { audit?: TransportAuditRow[] | null; entries?: TransportAuditRow[] | null };
  // `audit` is the key the handler writes (`gin.H{"audit": a}`); `entries` is tolerated only
  // so a renamed field reads as the shape this console does not recognise, never as an
  // empty log. A nil slice from Go arrives as `audit: null`, which IS "the log is empty".
  const key = 'audit' in body ? body.audit : 'entries' in body ? body.entries : undefined;
  if (key === undefined) return { rows: [], returned: false };
  return { rows: Array.isArray(key) ? key : [], returned: true };
}

/** Contract validation lives client-side too so the button says why it is inert. */
export function voidReasonError(reason: string): string | null {
  const r = reason.trim();
  if (r.length < VOID_REASON_MIN) return `A void needs a reason of at least ${VOID_REASON_MIN} characters.`;
  if (r.length > VOID_REASON_MAX) return `Keep the reason under ${VOID_REASON_MAX} characters (it goes in the audit trail).`;
  return null;
}

/**
 * Void a pool. TWO required fields, both from the contract:
 *   • body `reason`, 3-500 chars, required (void requestBody schema) — no silent default text.
 *   • header `Idempotency-Key` — derived from the operation identity (pool + the
 *     state_version the operator was looking at), so the audit row names the attempt this
 *     click belongs to. Go stores it (`admin_pooling.go:930`) and does not dedupe on it:
 *     the protection against a double void is the state CAS, not this header.
 *
 * A 409 is NOT one answer. The handler refuses a void on a SETTLED pool, on an
 * already-CANCELLED pool and on any other non-voidable state (`IN_TRIP`, …) with the SAME
 * code, so callers go through `poolFailureCopy` — which reads the message — rather than
 * printing "already SETTLED" on all three (audit A-4). None of the three is retried with
 * the same request: the terminal ones never, the state-dependent ones only after a re-read.
 */
export async function voidPool(
  id: string,
  input: { reason: string; stateVersion?: number | null },
): Promise<PoolVoidResult> {
  const reason = input.reason.trim();
  const invalid = voidReasonError(reason);
  if (invalid) throw new Error(invalid);

  return request<PoolVoidResult>(`${base()}/${encodeURIComponent(id)}/void`, {
    method: 'POST',
    headers: {
      'Idempotency-Key': operationKey('pool:void', id, input.stateVersion ?? 'unknown'),
    },
    body: JSON.stringify({ reason }),
  });
}
