// The one line a bottom-sheet picker shows when it has no rows.
//
// Kept as a pure function because `SelectField.tsx` is JSX, which the `node --test`
// registration suite cannot parse, and the wording was the visible half of a bug report:
// an applicant who opened the LGA picker before choosing a state of origin saw
// `No results for ""` — search phrasing that quotes a search box they never typed in.
// That reads as "the app failed to fetch the local governments", when the list is local
// reference data that is never fetched and was simply empty at that moment.
//
// Two different causes, two different sentences: a filter that matched nothing is the
// applicant's doing and names the text; an empty list is not, and must not blame them.

/**
 * @param optionCount how many choices the field has before filtering
 * @param query       what the applicant typed into the sheet's search box
 */
export function selectEmptyText(optionCount: number, query: string): string {
  const typed = query.trim();
  if (typed) return `No results for "${typed}"`;
  return optionCount > 0 ? 'No options match' : 'Nothing to choose from yet';
}
