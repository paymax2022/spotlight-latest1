/**
 * Pure paging logic for the doctor catalogue.
 *
 * Kept out of `@/api/telemedicine.api` for the same reason `mapping.ts` and
 * `pricing.ts` are: the api module pulls in the axios client, so anything living
 * there cannot be unit-tested under `node --test`. These three functions are the
 * whole contract with `GET /api/v1/telemedicine/doctors` and they run under
 * `npm run test:telemedicine`.
 *
 * What the backend actually does (verified, not assumed):
 *   handler.go ListDoctors   → q.Limit, q.Offset = ginutil.PageParams(c, 20, 0)
 *   model.go                 → `limit` / `offset` form fields, snake_case
 *   service.go ListDoctors   → `if q.Limit <= 0 || q.Limit > 100 { q.Limit = 20 }`
 *   handler.go               → c.JSON(200, gin.H{"data": doctors}) — NO total
 *   ORDER BY d.name (or rating DESC when top_rated=true), LIMIT $1 OFFSET $2
 *
 * Two consequences this module exists to handle:
 *   1. There is no total, so "the page came back shorter than we asked for" is the
 *      only end-of-list signal a client gets. A requested page larger than 100
 *      would be silently rewritten to 20 and end the list early, so the size is
 *      clamped HERE rather than trusted to the server.
 *   2. Params must be the server's snake_case. There is no case-transforming
 *      interceptor on this axios client and the Next.js proxy forwards
 *      `url.search` verbatim, so a camelCase key is dropped by c.Query(...) and
 *      the filter looks applied while it is not.
 */
import type { DoctorFilters } from '@/api/telemedicine.api';

/** What the Go service defaults to; asking explicitly keeps the client honest. */
export const DOCTOR_PAGE_SIZE = 20;

/** The largest page `service.go ListDoctors` will serve — above it, it sends 20. */
export const MAX_DOCTOR_PAGE = 100;

/** One page of doctors, as the screens consume it. */
export interface DoctorPage {
  items: unknown[];
  limit: number;
  offset: number;
  /** True while this page was full, i.e. more rows MAY follow. */
  hasMore: boolean;
}

/** A page size the server will honour rather than silently rewrite. */
export function doctorPageSize(limit?: number): number {
  if (!limit || limit <= 0) return DOCTOR_PAGE_SIZE;
  return Math.min(limit, MAX_DOCTOR_PAGE);
}

/**
 * Query string for one page of the catalogue, in the server's parameter names.
 * `limit` and `offset` are ALWAYS sent: a request that omits them gets the
 * server's default first page back, which is exactly how the browse screens ended
 * up presenting 20 rows as the entire list.
 */
export function doctorQueryParams(filters: DoctorFilters = {}): Record<string, string> {
  const limit = doctorPageSize(filters.limit);
  const offset = Math.max(filters.offset ?? 0, 0);
  const params: Record<string, string> = { limit: String(limit), offset: String(offset) };

  if (filters.specialtyId)  params.specialty_id   = filters.specialtyId;
  if (filters.search?.trim()) params.search       = filters.search.trim();
  if (filters.minRating)    params.min_rating     = String(filters.minRating);
  if (filters.minExperience) params.min_experience = String(filters.minExperience);
  if (filters.availableNow) params.available_now  = 'true';
  if (filters.featured)     params.featured       = 'true';
  if (filters.topRated)     params.top_rated      = 'true';

  return params;
}

/**
 * Wrap a served page. Generic over the row type so the live path can pass mapped
 * `Doctor`s and the mock path its fixtures through the same hasMore rule — a mock
 * that paged differently would hide a paging bug until it hit a live build.
 */
export function doctorPage<T>(items: T[], limit: number, offset: number): {
  items: T[]; limit: number; offset: number; hasMore: boolean;
} {
  return { items, limit, offset, hasMore: items.length >= limit && limit > 0 };
}

/**
 * The offset for the following page, or undefined when the list is done.
 * Advanced by the rows ACTUALLY served, never by a locally accumulated count.
 */
export function nextDoctorOffset(page: DoctorPage): number | undefined {
  return page.hasMore ? page.offset + page.items.length : undefined;
}
