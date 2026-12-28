import test from 'node:test';
import assert from 'node:assert/strict';

import { orgListParams, locationTokens, matchesSelectedLocations, LOCATION_PARAM, MAX_LOCATION_SELECTIONS } from '../listParams.ts';

// Why this file exists (and why the rule is not inline in association.api.ts):
// the api modules cannot be imported under `node --test` — they reach
// @/api/client, which pulls expo-router and the supabase polyfill. Same split
// this package already makes in adminScope.ts. So the wire contract for the new
// location filter lives here, where it can be pinned.
//
// The two facts worth pinning, both of which a future refactor can silently
// break:
//   1. The Go handler reads `location` via c.QueryArray. An axios array value
//      serialises as `location[]=Lagos`, which Go does NOT see as `location`, so
//      the selection would be dropped in silence and the screen would look
//      unfiltered rather than wrong. A single comma-joined string is what the
//      backend is built to split.
//   2. An empty selection must produce NO location key. `location=''` reaches Go
//      as one blank element, and a predicate written as "match any element"
//      against [""] matches every organisation whose location is non-null —
//      turning "filter cleared" into "hide the location-less ones".

test('no search and no selection sends nothing: the endpoint keeps its pre-filter shape', () => {
  assert.deepEqual(orgListParams('', []), {});
  assert.deepEqual(orgListParams(undefined, undefined), {});
});

test('search still rides alone when no location is picked', () => {
  assert.deepEqual(orgListParams('alumni', []), { search: 'alumni' });
});

test('selections ride as one comma-joined `location`, not an array', () => {
  assert.deepEqual(orgListParams('', ['Lagos', 'Kano']), { [LOCATION_PARAM]: 'Lagos,Kano' });
});

test('a blank selection is absent, not empty: `location=""` would filter instead of unfilter', () => {
  const p = orgListParams('acs', ['', '   ']);
  assert.deepEqual(p, { search: 'acs' });
  assert.ok(!('location' in p));
});

test('each selection is trimmed before it goes on the wire', () => {
  assert.deepEqual(orgListParams('', ['  Lagos  ']), { [LOCATION_PARAM]: 'Lagos' });
});

test('duplicate selections collapse: two chips for one state must not ask for two', () => {
  assert.deepEqual(orgListParams('', ['Lagos', 'Lagos']), { [LOCATION_PARAM]: 'Lagos' });
});

test('a comma inside a selection cannot forge a second one', () => {
  // STATE_NAMES carries no commas today ("FCT - Abuja" uses a dash), but the
  // value is user-visible text that a future option source could supply. A
  // stray comma would silently widen the query.
  assert.deepEqual(orgListParams('', ['Lagos, Nigeria']), { [LOCATION_PARAM]: 'Lagos Nigeria' });
});

test('the picker label goes on the wire verbatim, including its dash', () => {
  assert.deepEqual(orgListParams('', ['FCT - Abuja']), { [LOCATION_PARAM]: 'FCT - Abuja' });
});

test('an oversized selection is capped, so a crafted URL cannot ask for unbounded ORs', () => {
  const many = Array.from({ length: MAX_LOCATION_SELECTIONS + 25 }, (_, i) => `State ${i}`);
  const p = orgListParams('', many);
  assert.equal((p[LOCATION_PARAM] ?? '').split(',').length, MAX_LOCATION_SELECTIONS);
});

// ---- the fixture-mode mirror -------------------------------------------------
// USE_MOCK filters in-memory, so it has to apply the same rule the Go query
// does or the screen shows one result set in dev and another in a build.

test('a plain state label is matched whole', () => {
  assert.deepEqual(locationTokens('Lagos'), ['Lagos']);
});

test('the compound FCT label also offers its parts, matching what an HQ really says', () => {
  assert.deepEqual(locationTokens('FCT - Abuja'), ['FCT - Abuja', 'FCT', 'Abuja']);
});

test('fixture mode matches a typed HQ substring, case-insensitively', () => {
  assert.equal(matchesSelectedLocations('Ikoyi, Lagos', ['Lagos']), true);
  assert.equal(matchesSelectedLocations('lagos state', ['Lagos']), true);
  assert.equal(matchesSelectedLocations('Abuja, Nigeria', ['Lagos']), false);
});

test('fixture mode matches an empty location only when nothing is selected', () => {
  assert.equal(matchesSelectedLocations(null, ['Lagos']), false);
  assert.equal(matchesSelectedLocations(null, []), true);
  assert.equal(matchesSelectedLocations(undefined, []), true);
});

test('fixture mode is an OR across the selection', () => {
  assert.equal(matchesSelectedLocations('NMA House, Ikeja', ['Lagos', 'Kano']), false);
  assert.equal(matchesSelectedLocations('Abuja, FCT', ['FCT - Abuja']), true);
});
