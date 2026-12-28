// Wire contract for the Associations list endpoint's location filter.
//
// Kept out of association.api.ts for the reason that file's own tests document:
// the api modules import @/api/client (expo-router + the supabase polyfill) and
// therefore cannot be loaded under `node --test`. The pure rule lives here so it
// can be pinned; the api layer calls it.

/** The Go handler reads this key with c.QueryArray("location"). */
export const LOCATION_PARAM = 'location';

/**
 * Upper bound on one request. The picker offers 37 states, so a real user
 * cannot reach it; it exists so a hand-made URL cannot turn the query into an
 * unbounded OR chain over assoc_chapters.
 */
export const MAX_LOCATION_SELECTIONS = 37;

export type OrgListParams = { search?: string; location?: string };

/**
 * Turn the screen's (search, selectedStates) into axios `params`.
 *
 * Selections go out as ONE comma-joined string rather than a JS array: axios
 * serialises an array as `location[]=Lagos`, and Go's QueryArray("location")
 * never sees that key, so an array value would make the filter silently inert.
 * The handler splits this form back into a list.
 */
export function orgListParams(
  search?: string,
  locations?: readonly string[],
): OrgListParams {
  const out: OrgListParams = {};

  const term = (search ?? '').trim();
  if (term) out.search = term;

  const seen = new Set<string>();
  for (const raw of locations ?? []) {
    // A comma in a value would otherwise smuggle an extra selection past the
    // server-side split, so it is flattened to a space first.
    const token = raw.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (!token) continue;
    seen.add(token);
    if (seen.size >= MAX_LOCATION_SELECTIONS) break;
  }

  // An empty selection is ABSENT, not `location=`. A blank string arrives in Go
  // as one empty element, and "match any element" against [""] matches every
  // organisation that has a location — so clearing the filter would quietly
  // become a filter.
  if (seen.size > 0) out[LOCATION_PARAM] = [...seen].join(',');

  return out;
}

/**
 * Search terms a picker label stands for.
 *
 * 36 of the 37 labels in src/data/nigeria.ts are bare state names; one is
 * compound — "FCT - Abuja". Nobody types that hyphenated form into a free-text
 * HQ field, so matching the label whole would return an empty list for the most
 * searched capital in the country. Splitting on " - " yields the label plus each
 * side, which is what the Go predicate expands to as well.
 */
export function locationTokens(label: string): string[] {
  const whole = label.replace(/\s+/g, ' ').trim();
  if (!whole) return [];
  const parts = whole.split(' - ').map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? [whole, ...parts] : [whole];
}

/**
 * Fixture-mode mirror of the server predicate: does this organisation's typed HQ
 * text satisfy ANY of the selected labels? An empty selection matches anything,
 * so the mock list stays identical to the unfiltered request.
 */
export function matchesSelectedLocations(
  locationText: string | null | undefined,
  labels: readonly string[],
): boolean {
  if (labels.length === 0) return true;
  const text = (locationText ?? '').toLowerCase();
  if (!text) return false;
  return labels.some((label) =>
    locationTokens(label).some((token) => text.includes(token.toLowerCase())),
  );
}
