// Source guard for K6 (app/kyc-verify/id-verifying.tsx).
// Run with `npm run test:kyc-verify` (node --test, strip-types).
//
// This app has no component-test harness (no .spec.tsx, no @testing-library), so a
// screen's wiring is only reviewable as text — the same approach as
// tests/unit/voting/liveEndpoints.spec.ts. The copy itself is measured in
// ./checkError.test.ts; what is pinned here is that the screen actually uses it,
// that a retry really re-sends the check, and that the single hard-coded sentence
// which caused the report stays gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'app/kyc-verify/id-verifying.tsx'), 'utf8');

test('the error branch is classified, not flattened into one sentence', () => {
  assert.match(src, /classifyCheckError\(/, 'must import and call the classifier');
  assert.doesNotMatch(
    src,
    /Something went wrong reaching the verification service/,
    'the one unconditional sentence is what the member reported as unactionable',
  );
  assert.doesNotMatch(src, /const idTypeReused = /, 'the single-case ternary is replaced by the classifier');
});

// A message that says "please try again" beside a button that says "Back" is the
// actual defect. Retry has to re-run the same check with the same three inputs.
test('a retryable failure offers a retry that re-sends the same check', () => {
  assert.match(src, /const fire = /, 'the check call must be shared by the mount effect and the retry');
  assert.match(src, /fired\.current = true;\s*fire\(\);/, 'the mount effect must use that shared call');
  assert.match(src, /run\.mutate\(\s*\{\s*sessionId,[\s\S]*?idType,[\s\S]*?idNumber,/, 'retry sends session + id type + id number');
  assert.match(src, /failure\.action === 'retry'[\s\S]*?onPress=\{fire\}/, 'the retry button is wired to fire()');
});

test('the other three actions go somewhere real', () => {
  assert.match(src, /failure\.action === 'changeId'[\s\S]*?\/kyc-verify\/id-type/);
  assert.match(src, /failure\.action === 'consent'[\s\S]*?\/kyc-verify\/consent/);
  assert.match(src, /failure\.action === 'back'[\s\S]*?goBack\('\/kyc-verify'\)/);
});

// Support is only offered where the member cannot fix it themselves (an outage), so
// it must be driven by the flag rather than printed on every failure.
test('support is offered conditionally, from the classifier flag', () => {
  assert.match(src, /failure\.support &&/, 'contact-support must key off the classified failure');
  assert.match(src, /KYC_SUPPORT_EMAIL/, 'the address comes from the feature module, not a second hard-coded copy');
});
