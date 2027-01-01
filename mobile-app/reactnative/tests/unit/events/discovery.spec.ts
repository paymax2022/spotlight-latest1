// The discovery vocabulary: chips, windows, date labels and the day strip. These are
// the parts of the Signature layout that decide *which rows the server is asked
// for*, so they are tested rather than eyeballed.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUICK_FILTERS, todayWindow, weekendWindow, monthWindow, quickFilterActive,
  dateParts, shortDate, dateStrip, stripSelectedKey, stripWindow, SORT_LABEL,
  type QuickFilterId,
} from '@/features/events/design/discovery';

const localNoon = (y: number, m: number, d: number) => new Date(y, m, d, 12, 0, 0, 0);
const at = (iso: string) => new Date(iso);

// ---------------------------------------------------------------- date windows

test('todayWindow is local midnight to local end of day', () => {
  const w = todayWindow(localNoon(2026, 11, 18));
  const from = at(w.from!); const to = at(w.to!);
  assert.deepEqual([from.getFullYear(), from.getMonth(), from.getDate()], [2026, 11, 18]);
  assert.deepEqual([from.getHours(), from.getMinutes(), from.getSeconds(), from.getMilliseconds()], [0, 0, 0, 0]);
  assert.deepEqual([to.getFullYear(), to.getMonth(), to.getDate()], [2026, 11, 18]);
  assert.deepEqual([to.getHours(), to.getMinutes(), to.getSeconds(), to.getMilliseconds()], [23, 59, 59, 999]);
});

test('weekendWindow is Saturday to Sunday and never lands in the past', () => {
  const friday = localNoon(2026, 11, 20);          // Fri 20 Nov 2026
  const w = weekendWindow(friday);
  assert.equal(at(w.from!).getDay(), 6, 'from must be a Saturday');
  assert.equal(at(w.to!).getDay(), 0, 'to must be the following Sunday');
  assert.ok(at(w.from!) >= friday, 'the weekend must not already have happened');

  // Sunday is the last day of a weekend, so "this weekend" has to mean next one.
  const sunday = localNoon(2026, 11, 22);
  const next = weekendWindow(sunday);
  assert.ok(at(next.from!) > sunday, 'from Sunday, the chip should scope to the next weekend');
  assert.equal(at(next.from!).getDay(), 6);
});

test('monthWindow runs from today to the last day of the month', () => {
  const w = monthWindow(localNoon(2026, 11, 18));          // Fri 18 Dec 2026
  assert.deepEqual([at(w.from!).getMonth(), at(w.from!).getDate(), at(w.from!).getHours()], [11, 18, 0]);
  assert.deepEqual([at(w.to!).getMonth(), at(w.to!).getDate()], [11, 31]);
  // A February in a leap year ends on the 29th, not on a rolled-over March 1st.
  const feb = monthWindow(localNoon(2028, 1, 10));
  assert.deepEqual([at(feb.to!).getMonth(), at(feb.to!).getDate()], [1, 29]);
});

// --------------------------------------------------------------------- chips

test('every chip only touches keys the events API actually filters on', () => {
  // EventQuery, restated as data: if a chip starts writing a field the backend has
  // never heard of, the filter is decorative and this test should fail.
  const allowed = new Set(['category', 'state', 'city', 'q', 'from', 'to', 'sort']);
  for (const f of QUICK_FILTERS) {
    const out = f.apply({ sort: 'date_asc', category: 'music', q: 'yk' });
    for (const key of Object.keys(out)) {
      assert.ok(allowed.has(key), `${f.id} introduced an unserved query key: ${key}`);
    }
  }
});

test('a when-chip narrows the window and leaves the rest of the query alone', () => {
  const base = { sort: 'date_asc' as const, category: 'tech', q: 'lagos' };
  const today = QUICK_FILTERS.find((f) => f.id === 'today')!.apply(base);
  assert.equal(today.category, 'tech');
  assert.equal(today.q, 'lagos');
  assert.ok(today.from && today.to, 'today must scope both ends');
});

test('the any-date chip clears the window without clearing the sort', () => {
  const scoped = { sort: 'price_asc' as const, from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
  const cleared = QUICK_FILTERS.find((f) => f.id === 'any')!.apply(scoped);
  assert.equal(cleared.from, undefined);
  assert.equal(cleared.to, undefined);
  assert.equal(cleared.sort, 'price_asc');
});

test('order chips set the sort the server whitelists', () => {
  const sorts = { soonest: 'date_asc', latest: 'date_desc', cheapest: 'price_asc', dearest: 'price_desc' } as const;
  for (const [id, sort] of Object.entries(sorts)) {
    const f = QUICK_FILTERS.find((x) => x.id === id);
    assert.ok(f, `missing order chip ${id}`);
    assert.equal(f!.group, 'order');
    assert.equal(f!.apply({}).sort, sort);
  }
});

test('a when-chip re-derives its window at press time, not at module load', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 18, 9, 0, 0, 0).getTime() });
  const morning = QUICK_FILTERS.find((f) => f.id === 'today')!.apply({});

  t.mock.timers.setTime(new Date(2026, 11, 19, 23, 30, 0, 0).getTime());
  const nextDay = QUICK_FILTERS.find((f) => f.id === 'today')!.apply({});

  assert.notEqual(morning.from, nextDay.from, 'the Today chip froze on the day the bundle loaded');
  assert.deepEqual([at(nextDay.from!).getDate(), at(nextDay.to!).getDate()], [19, 19]);
  t.mock.timers.reset();
});

test('quickFilterActive reflects the live query, including across midnight', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 18, 23, 59, 0, 0).getTime() });
  const query = QUICK_FILTERS.find((f) => f.id === 'today')!.apply({ sort: 'date_asc' });
  assert.equal(quickFilterActive('today', query), true);
  assert.equal(quickFilterActive('month', query), false);
  assert.equal(quickFilterActive('any', query), false);

  // Past midnight the same query is yesterday's, so the chip must stop looking on.
  t.mock.timers.setTime(new Date(2026, 11, 19, 0, 5, 0, 0).getTime());
  assert.equal(quickFilterActive('today', query), false);
  assert.equal(quickFilterActive('any', { sort: 'date_asc' }), true);
  t.mock.timers.reset();
});

test('a sort chip is active only while the feed is sorted that way', () => {
  assert.equal(quickFilterActive('soonest', { sort: 'date_asc' }), true);
  assert.equal(quickFilterActive('latest', { sort: 'date_asc' }), false);
  assert.equal(quickFilterActive('cheapest', { sort: 'price_asc' }), true);
  assert.equal(quickFilterActive('nope' as QuickFilterId, { sort: 'price_asc' }), false);
});

test('the rail labels promise nothing the API cannot deliver', () => {
  // Ports of the kit's chips that the events endpoint has no predicate for. Keeping
  // them in the rail would be a control that looks alive and does nothing.
  const banned = [/near/i, /trending/i, /popular/i, /\bfree\b/i, /campus/i, /online/i, /for you/i, /distance/i, /nearby/i];
  for (const f of QUICK_FILTERS) {
    for (const re of banned) {
      assert.equal(re.test(f.label), false, `chip "${f.label}" advertises an unsupported filter`);
    }
  }
});

// ---------------------------------------------------------------- date labels

test('dateParts formats a local date without Intl', () => {
  const p = dateParts(new Date(2026, 11, 18, 20, 30).toISOString());
  assert.equal(p.valid, true);
  assert.equal(p.weekday, 'Fri');
  assert.equal(p.month, 'Dec');
  assert.equal(p.day, 18);
  assert.equal(p.time, '8:30pm');
  assert.equal(p.line, 'Fri 18 Dec · 8:30pm');
});

test('dateParts keeps 12-hour edges honest and pads single-digit minutes', () => {
  assert.equal(dateParts(new Date(2026, 0, 1, 0, 0).toISOString()).time, '12am');
  assert.equal(dateParts(new Date(2026, 0, 1, 12, 0).toISOString()).time, '12pm');
  assert.equal(dateParts(new Date(2026, 0, 1, 12, 5).toISOString()).time, '12:05pm');
  assert.equal(dateParts(new Date(2026, 0, 1, 13, 0).toISOString()).time, '1pm');
});

test('dateParts degrades instead of printing Invalid Date', () => {
  const bad = dateParts('not-a-date');
  assert.equal(bad.valid, false);
  assert.equal(bad.line, '—');
  assert.equal(dateParts(null).line, '');
  assert.equal(dateParts(undefined).valid, false);
  assert.equal(shortDate('not-a-date'), 'Date TBC');
  assert.equal(shortDate(new Date(2026, 5, 6, 9, 0).toISOString()), 'Sat 6 Jun');
});

test('SORT_LABEL names every sort the server accepts', () => {
  assert.deepEqual(SORT_LABEL, { date_asc: 'Soonest', date_desc: 'Latest', price_asc: 'Cheapest', price_desc: 'Dearest' });
});

// ---------------------------------------------------------------- day strip

test('dateStrip is seven Monday-first days containing the focus date', () => {
  const focus = localNoon(2026, 11, 18);          // Fri 18 Dec 2026
  const strip = dateStrip(focus);
  assert.equal(strip.length, 7);
  assert.equal(strip[0].weekday, 'Mon');
  assert.equal(strip[6].weekday, 'Sun');
  // StripDay carries real Dates, so read them directly rather than re-parsing.
  assert.equal(strip[0].start.getDate(), 14, 'the week containing Fri 18 Dec 2026 starts Mon 14');
  assert.ok(strip.some((d) => d.key === stripSelectedKey(focus)), 'the focused day must be selectable');
  assert.equal(new Set(strip.map((d) => d.key)).size, 7, 'day keys must be unique');
});

test('a Sunday focus closes its own week instead of opening the next one', () => {
  const strip = dateStrip(localNoon(2026, 11, 20));        // Sun 20 Dec 2026
  assert.equal(strip[0].start.getDay(), 1);
  assert.equal(strip[0].start.getDate(), 14);
  assert.equal(strip[6].start.getDate(), 20);
  assert.equal(strip[6].weekday, 'Sun');
});

test('strip cells are bounded by their own local day', () => {
  const WEEKDAY_NUMBER: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };
  for (const d of dateStrip(localNoon(2026, 11, 18))) {
    const w = stripWindow(d);
    assert.equal(at(w.from!).getHours(), 0);
    assert.equal(at(w.to!).getHours(), 23);
    assert.equal(at(w.from!).getDate(), at(w.to!).getDate());
    assert.equal(at(w.from!).getDay(), WEEKDAY_NUMBER[d.weekday]);
  }
});
