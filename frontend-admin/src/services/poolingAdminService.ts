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
 * forwards `Idempotency-Key` on its allowlist, which is what makes the void safe to
 * click twice.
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
  PoolListFilter,
  PoolVoidResult,
} from '@/types/poolingAdmin';
import { VOID_REASON_MAX, VOID_REASON_MIN } from '@/types/poolingAdmin';

const base = () => `${apiRoot()}/api/finance/admin/transport/pools`;

/**
 * Carries the HTTP status so the UI can map the contract's three answers
 * (403 missing permission / 404 unknown pool / 409 already SETTLED) to different
 * instructions instead of one generic failure.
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

/** The pool is past the point a void can undo (`/admin/transport/pools/{id}/void` → 409). */
export function isSettledConflict(e: unknown): boolean {
  return e instanceof PoolAdminError && e.status === 409;
}

export function isForbidden(e: unknown): boolean {
  return e instanceof PoolAdminError && e.status === 403;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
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

  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (!res.ok) {
    const b = body as { error?: string; message?: string; code?: string | number };
    const msg = b?.error || b?.message || `Request failed (${res.status})`;
    const code = b?.code !== undefined && b?.code !== null ? String(b.code) : null;
    throw new PoolAdminError(code ? `${msg} [${code}]` : msg, res.status, code);
  }
  return body as T;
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
 * Query names are spelled as the FINAL contract spells them: `state`, `tripId`,
 * `exceptionOnly` (parameters of `GET /admin/transport/pools`). The brief called the
 * toggle `exception_only`; the
 * contract wins and /tmp/ride/requests/wpF-list-query-params.md records the
 * discrepancy so the coordinator can reconcile the two spellings.
 *
 * There is deliberately no limit/offset: the fragment declares no paging on this
 * operation, so inventing query params would send the backend keys it ignores.
 * Asked for in wpF-list-query-params.md instead.
 */
export async function listPools(filter: PoolListFilter = {}): Promise<{ pools: AdminPoolRow[] }> {
  const out = await request<{ pools?: AdminPoolRow[] }>(
    `${base()}${qs({
      state: filter.state,
      tripId: filter.tripId?.trim() || undefined,
      exceptionOnly: filter.exceptionOnly,
    })}`,
  );
  // A missing/empty array means "no pools match", never "unknown": render an empty list.
  return { pools: Array.isArray(out.pools) ? out.pools : [] };
}

export async function getPool(id: string): Promise<PoolDetail> {
  return request<PoolDetail>(`${base()}/${encodeURIComponent(id)}`);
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
 *     state_version the operator was looking at) so a double-click or a retry
 *     dedupes server-side, while a genuinely later void attempt gets a fresh key.
 *
 * A 409 is NOT a failure to retry: the pool is SETTLED and the commission leaves
 * through the refund rail. Callers must surface `isSettledConflict` that way.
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
