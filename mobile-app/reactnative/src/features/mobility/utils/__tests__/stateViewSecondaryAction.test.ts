// Behaviour: when a screen offers a second way out of an empty or error state, the commuter or
// owner gets to press it. Run with npm run test:mobility
//
// Why this file exists. `StateView` declares `secondaryActionLabel` / `onSecondaryAction`, says in
// its own prop comment that they render "under the primary one as a quieter link", and ships the
// `styles.secondaryAction` and `styles.secondaryActionLabel` keys for it — but until now the JSX
// never read those props. `0edc8e05b` introduced all four pieces and no render, so every call site
// has been wiring an action into a void, and a call site cannot tell: TypeScript is satisfied,
// the screen looks normal, one affordance is simply absent.
//
// The shared-ride case is rank 36 of docs/RIDE_POOLING_STATE_AUDIT_2026_12_25.md. A commuter who
// opens an invitation link whose resolve call failed transiently was shown "This invitation is
// gone" with one way out — leave and browse other people's rides. The retry the screen asked for
// (`onSecondaryAction={() => void q.refetch()}`,
// app/mobility/ride-share/invite/[token].tsx:117-118) existed only in the source.
//
// These are source guards, the convention in this folder: there is no render harness here, so this
// pins the wiring. What it must catch is the render silently going away again, or degrading into
// something a screen reader or a thumb cannot reach.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(appRoot, rel), 'utf8');

const STATE_VIEW = 'src/components/StateView.tsx';
const src = read(STATE_VIEW);

/**
 * What the component renders, comments removed.
 *
 * The block that fixes this defect is explained in a comment that names the props it renders, so a
 * bare `src.includes` would pass on the prose. Only the JSX is the contract.
 */
const visible = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');

test('the declared secondary action is actually rendered', () => {
  assert.match(visible, /\{secondaryActionLabel && onSecondaryAction \? \(/, 'both halves are required, as with the primary');
  assert.match(visible, /<Pressable[\s\S]{0,200}?onPress=\{onSecondaryAction\}/, 'a real press target, not a styled Text');
  assert.match(visible, /<Text style=\{styles\.secondaryActionLabel\}>\{secondaryActionLabel\}<\/Text>/, 'and the label is the caller’s words, verbatim');
});

test('the style keys are in use, so the link looks like a link', () => {
  assert.match(visible, /style=\{styles\.secondaryAction\}/, 'the padding that makes it tappable');
  assert.ok(/secondaryAction: \{/.test(src) && /secondaryActionLabel: \{/.test(src), 'the declared styles still exist to be used');
});

test('the secondary action is reachable by assistive tech', () => {
  // A quieter visual treatment is the point; a quieter accessibility tree is a defect.
  assert.match(visible, /accessibilityRole="button"/, 'screen readers announce it as a control');
  assert.match(visible, /hitSlop=\{8\}/, 'and a thumb can hit it at bodySm size');
});

test('a loading state still offers nothing to press', () => {
  const loadingBranch = visible.slice(visible.indexOf("kind === 'loading' ? ("), visible.indexOf(') : (', visible.indexOf("kind === 'loading'")));
  assert.ok(loadingBranch.length > 0, 'the loading branch was found');
  assert.ok(!loadingBranch.includes('secondaryAction'), 'no action on a state that has not resolved yet');
  assert.ok(!loadingBranch.includes('PrimaryButton'), 'unchanged: the primary is not offered here either');
});

test('the order is primary first, secondary under it', () => {
  const primary = visible.indexOf('{actionLabel && onAction ? (');
  const secondary = visible.indexOf('{secondaryActionLabel && onSecondaryAction ? (');
  assert.ok(primary !== -1 && secondary !== -1, 'both blocks exist');
  assert.ok(primary < secondary, 'the prop comment promises "under the primary one"');
});

test('both call sites that were passing into a void are still passing', () => {
  // The fix is in the component, so a call site that quietly dropped its retry would undo the
  // user-visible half of it. The restaurant owner's promotion link is pinned too: same defect,
  // same component, and nothing else in this repo would notice if it went.
  const invite = read('app/mobility/ride-share/invite/[token].tsx');
  assert.ok(invite.includes('secondaryActionLabel="Try again"'), 'the commuter can re-read the invitation');
  assert.ok(invite.includes('onSecondaryAction={() => void q.refetch()}'), 'and it refetches rather than reseeding the route');
  const restaurant = read('app/food/restaurant/index.tsx');
  assert.ok(restaurant.includes("secondaryActionLabel={myStore ? 'Feature my restaurant' : undefined}"), 'the owner keeps the promotion offer, store-gated');
});
