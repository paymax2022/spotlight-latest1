// The empty state of every bottom-sheet picker in the app, kept as a pure function so
// the wording is testable: `SelectField.tsx` is JSX, which the `node --test` suite cannot
// parse, and the copy is the part that was wrong.
//
// WHY THIS EXISTS. An applicant who tapped "Local government (LGA)" before choosing a
// state of origin got a sheet headed "Local government (LGA)" reading:
//
//     No results for ""
//
// — search wording, quoting a search box they never typed in. It reads as a failed
// request, which is why the bug was reported as "LGA option is not fetching any local
// government". The list was not failing to fetch (LGAs are local reference data, never
// fetched); it was empty because the field above it was blank.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectEmptyText } from '@/components/selectEmptyText';

describe('select sheet empty state', () => {
  it('never quotes an empty search', () => {
    const text = selectEmptyText(0, '   ');
    assert.ok(text.length > 0, 'the sheet still needs a line to show');
    assert.doesNotMatch(text, /""/, 'No results for "" is what the bug report was about');
    assert.doesNotMatch(text, /No results/i, 'nothing was searched for');
  });

  it('keeps search wording only when the applicant actually typed a filter', () => {
    assert.equal(selectEmptyText(21, 'onit'), 'No results for "onit"');
  });

  it('separates an empty list from a filtered-out list', () => {
    // Same visible sheet, two different causes — and only one of them is the user's doing.
    assert.equal(selectEmptyText(0, ''), 'Nothing to choose from yet');
    assert.notEqual(selectEmptyText(0, ''), selectEmptyText(21, 'zzz'));
  });
});
