import type { EventQuery, EventSort } from '../types';

/**
 * The discovery vocabulary the design kit draws, reduced to the filters the
 * events API can actually honour.
 *
 * `EventQuery` is `{ category, state, city, q, from, to, sort }` and `sort` is a
 * whitelisted four-value enum (`date_asc|date_desc|price_asc|price_desc`);
 * anything else the backend silently falls back to `date_asc`. The kit's rail
 * advertises eight chips — For You, Today, This Weekend, Nearby, Trending, Free,
 * Campus, Online — of which two are date windows the API serves and six are not:
 * no personalisation endpoint, no coordinates on `EventSummary` (so no distance
 * filter or sort), no trend signal, no price predicate, and `music|tech|sports|
 * comedy|faith` are the only categories that exist server-side.
 *
 * The rule the repo already applies elsewhere (see the city input's
 * `EVENTS_COMMERCE_ENABLED` guard in `app/events/index.tsx`): show a control the
 * backend honours, never a control that looks alive and does nothing. So the rail
 * keeps its shape and role — one tap, instantly-scoped feed — and carries the
 * filters that are real.
 */
export type QuickFilterId =
  | 'any' | 'today' | 'weekend' | 'month'
  | 'soonest' | 'latest' | 'cheapest' | 'dearest';

export interface QuickFilter {
  id: QuickFilterId;
  label: string;
  /** Which half of the rail it belongs to: scope narrows the set, order re-ranks it. */
  group: 'when' | 'order';
  /** Idempotent: applies this filter's slice of the query without disturbing the rest. */
  apply: (q: EventQuery) => EventQuery;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());

/**
 * RFC3339 bounds computed from LOCAL midnight, so "Today" means today on the
 * device — the same rule `dateWindow()` in `app/events/index.tsx` already applies,
 * and the reason the chip and the feed cannot disagree about which rows appear.
 */
function windowOf(from: Date, to: Date): Pick<EventQuery, 'from' | 'to'> {
  return { from: from.toISOString(), to: to.toISOString() };
}

/** Sat–Sun of the current week; a weekend that has passed yields next weekend. */
export function weekendWindow(now = new Date()): Pick<EventQuery, 'from' | 'to'> {
  const day = now.getDay();                      // 0 Sun … 6 Sat
  const toSat = day === 0 ? 6 : (6 - day);
  const sat = startOfDay(addDays(now, toSat));
  return windowOf(sat, endOfDay(addDays(sat, 1)));
}

export function todayWindow(now = new Date()): Pick<EventQuery, 'from' | 'to'> {
  return windowOf(startOfDay(now), endOfDay(now));
}

/**
 * Today to the last day of this month — deliberately not the 1st. This is a feed of
 * events you can still attend, so a "This month" chip that surfaced three weeks of
 * past events would be a chip that mostly shows nothing.
 */
export function monthWindow(now = new Date()): Pick<EventQuery, 'from' | 'to'> {
  return windowOf(startOfDay(now), endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
}

// A `when` filter derives its window when it is applied, not at module load: a
// frozen window would keep filtering on yesterday if the app stays open past
// midnight, which is the one thing a "Today" shortcut must never do.
export const QUICK_FILTERS: readonly QuickFilter[] = [
  { id: 'any',     label: 'Any date',     group: 'when',  apply: (q) => { const { from, to, ...rest } = q; void from; void to; return rest; } },
  { id: 'today',   label: 'Today',        group: 'when',  apply: (q) => ({ ...q, ...todayWindow() }) },
  { id: 'weekend', label: 'This weekend', group: 'when',  apply: (q) => ({ ...q, ...weekendWindow() }) },
  { id: 'month',   label: 'This month',   group: 'when',  apply: (q) => ({ ...q, ...monthWindow() }) },
  { id: 'soonest', label: 'Soonest',      group: 'order', apply: (q) => ({ ...q, sort: 'date_asc' }) },
  { id: 'latest',  label: 'Latest',       group: 'order', apply: (q) => ({ ...q, sort: 'date_desc' }) },
  { id: 'cheapest',label: 'Cheapest',     group: 'order', apply: (q) => ({ ...q, sort: 'price_asc' }) },
  { id: 'dearest', label: 'Dearest',      group: 'order', apply: (q) => ({ ...q, sort: 'price_desc' }) },
] as const;

/** The chip is active when the query currently equals what the chip would set. */
export function quickFilterActive(id: QuickFilterId, q: EventQuery, now = new Date()): boolean {
  const filter = QUICK_FILTERS.find((f) => f.id === id);
  if (!filter) return false;
  const next = filter.apply(q);
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
  if (filter.group === 'order') return next.sort === q.sort;
  // Re-deriving the window on `now` keeps a pressed chip honest across midnight.
  const wanted = id === 'today' ? todayWindow(now) : id === 'weekend' ? weekendWindow(now) : id === 'month' ? monthWindow(now) : { from: undefined, to: undefined };
  return same(wanted.from, q.from) && same(wanted.to, q.to);
}

export const SORT_LABEL: Record<EventSort, string> = {
  date_asc: 'Soonest', date_desc: 'Latest', price_asc: 'Cheapest', price_desc: 'Dearest',
};

// ---------------------------------------------------------------- date labels

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface DateParts {
  valid: boolean;
  weekday: string;   // 'Fri'
  month: string;     // 'Dec'
  day: number;       // 18
  /** '8:30pm' — 12-hour, matching the en-NG formatting the module already uses. */
  time: string;
  /** 'Fri 18 Dec · 8:30pm' */
  line: string;
}

/**
 * Hand-rolled rather than `Intl`: the app calls `toLocaleDateString('en-NG', …)`
 * all over, and on Android/Hermes ICU coverage is narrower than on iOS, which is
 * exactly the kind of difference that makes a datebox render `undefined` in the
 * field. These five lines behave identically on both, and stay local-time like
 * the day windows above.
 */
export function dateParts(iso: string | null | undefined): DateParts {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) {
    return { valid: false, weekday: '', month: '', day: 0, time: '', line: iso ? '—' : '' };
  }
  const h = d.getHours();
  const suffix = h < 12 ? 'am' : 'pm';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const minute = d.getMinutes();
  const time = `${hour12}${minute ? ':' + String(minute).padStart(2, '0') : ''}${suffix}`;
  const weekday = WEEKDAYS[d.getDay()];
  const month = MONTHS[d.getMonth()];
  const day = d.getDate();
  return { valid: true, weekday, month, day, time, line: `${weekday} ${day} ${month} · ${time}` };
}

/** 'Fri 18 Dec' — the cover line the kit prints under a title. */
export function shortDate(iso: string | null | undefined): string {
  const p = dateParts(iso);
  return p.valid ? `${p.weekday} ${p.day} ${p.month}` : 'Date TBC';
}

/**
 * The kit's 7-day strip, Monday-first from the week containing `focus`, each cell
 * carrying the ISO instant its window would select so the screen can key a query
 * off it without re-deriving.
 */
export interface StripDay { key: string; weekday: string; day: number; start: Date; end: Date }

export function dateStrip(focus: Date = new Date()): StripDay[] {
  const monday = addDays(startOfDay(focus), -((focus.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, k) => {
    const start = addDays(monday, k);
    return { key: `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`, weekday: WEEKDAYS[start.getDay()], day: start.getDate(), start, end: endOfDay(start) };
  });
}

export function stripSelectedKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** A strip day is "has events today" only as a visual cue; the count never comes from here. */
export function stripWindow(day: StripDay): Pick<EventQuery, 'from' | 'to'> {
  return windowOf(day.start, day.end);
}
