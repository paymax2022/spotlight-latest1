// Paging unit tests for the doctor catalogue.
// npm run test:telemedicine
//
// The bug these guard: `/services/telemedicine` asked for doctors with no page
// parameters, so the backend answered ITS default first page
// (backend/internal/app/finance_routes.go → handler.go ListDoctors →
// ginutil.PageParams(c, 20, 0)) and the screen presented that window as the whole
// catalogue — "Available now / N online" with no way to reach doctor 21.
//
// These tests are pure (no axios, no react-native app shell): the param builder
// and the page shape are the load-bearing parts, and both live in
// `@/features/telemedicine/paging` for exactly that reason.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCTOR_PAGE_SIZE,
  MAX_DOCTOR_PAGE,
  doctorPage,
  doctorQueryParams,
  nextDoctorOffset,
} from '@/features/telemedicine/paging';

describe('GET /doctors query params', () => {
  it('always asks for a page, so the client never silently inherits the server default', () => {
    assert.deepEqual(doctorQueryParams(), { limit: String(DOCTOR_PAGE_SIZE), offset: '0' });
    assert.deepEqual(doctorQueryParams({}), { limit: '20', offset: '0' });
  });

  it('names every parameter the way the Go handler reads it', () => {
    const params = doctorQueryParams({
      specialtyId:   'cardio',
      search:        'Amina',
      minRating:     4.5,
      minExperience: 10,
      availableNow:  true,
      featured:      true,
      topRated:      true,
      limit:         40,
      offset:        80,
    });
    assert.deepEqual(Object.keys(params).sort(), [
      'available_now', 'featured', 'limit', 'min_experience', 'min_rating',
      'offset', 'search', 'specialty_id', 'top_rated',
    ]);
    // The trap recorded in telemedicine.api.ts: no interceptor rewrites case, and
    // the Next proxy forwards url.search verbatim, so a camelCase key is dropped
    // by c.Query("snake_case") and the filter looks applied while it is not.
    for (const key of Object.keys(params)) {
      assert.doesNotMatch(key, /[A-Z]/, `param ${key} is not snake_case`);
    }
    assert.equal(params.min_rating, '4.5');
    assert.equal(params.available_now, 'true');
    assert.equal(params.limit, '40');
    assert.equal(params.offset, '80');
  });

  it('omits filters that were not chosen, rather than sending empty ones', () => {
    const params = doctorQueryParams({ search: '   ', minRating: 0, availableNow: false });
    assert.deepEqual(params, { limit: '20', offset: '0' });
  });

  it('clamps the page to the size the service will actually honour', () => {
    // service.go ListDoctors: `if q.Limit <= 0 || q.Limit > 100 { q.Limit = 20 }`.
    // Asking for 200 and then testing "did I get 200 rows?" would end the list
    // after the server's silent 20 — a page that reports itself complete.
    assert.equal(doctorQueryParams({ limit: 500 }).limit, String(MAX_DOCTOR_PAGE));
    assert.equal(doctorQueryParams({ limit: 0 }).limit, String(DOCTOR_PAGE_SIZE));
    assert.equal(doctorQueryParams({ limit: -5 }).limit, String(DOCTOR_PAGE_SIZE));
    assert.equal(doctorQueryParams({ offset: -10 }).offset, '0');
  });
});

describe('page shape', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i}` }));

  it('a full page may have a successor; a short page is the last one', () => {
    // The envelope is `{"data": [...]}` with no total, so a short page is the only
    // end-of-list signal the client has.
    assert.equal(doctorPage(rows(20), 20, 0).hasMore, true);
    assert.equal(doctorPage(rows(7), 20, 0).hasMore, false);
    assert.equal(doctorPage(rows(0), 20, 0).hasMore, false);
  });

  it('reports the window it holds, not a locally accumulated count', () => {
    const page = doctorPage(rows(3), 20, 40);
    assert.deepEqual(
      { limit: page.limit, offset: page.offset, items: page.items.length },
      { limit: 20, offset: 40, items: 3 },
    );
  });

  it('advances the cursor by the rows actually served', () => {
    assert.equal(nextDoctorOffset(doctorPage(rows(20), 20, 0)), 20);
    assert.equal(nextDoctorOffset(doctorPage(rows(20), 20, 20)), 40);
    assert.equal(nextDoctorOffset(doctorPage(rows(4), 20, 40)), undefined);
    assert.equal(nextDoctorOffset(doctorPage(rows(0), 20, 40)), undefined);
  });
});
