// node --experimental-strip-types --test "src/features/referral/constants/__tests__/*.test.ts"
//
// The Earn hub used to sell money for headcounts: a promo banner, a "6 more activations
// to earn ₦5,000" progress bar on the hub, a ₦ price list against referral counts on the
// explainer, and a "bonus incoming" card on the rewards home. None of that describes how
// money actually arrives here, and the milestone figures were a client-side constant while
// the real table lives in the server's published program config — so the app could show a
// price the engine would never pay. These guards read the screens and fail if a
// count-for-cash claim comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HOW_YOU_EARN_RULE } from '../referral.constants.ts';

const screen = (rel: string) =>
  readFileSync(new URL(`../../../../../app/referral/${rel}`, import.meta.url), 'utf8');

const HOME = screen('(tabs)/home.tsx');
const REWARDS_HOME = screen('rewards/index.tsx');
const TIERS = screen('rewards/tiers.tsx');

// Every one of these screens now carries a comment explaining what was removed and
// why, so a bare grep reads that prose as a regression (it named `RemoteBanner` and
// the milestone table in the past tense). Negative assertions read the code with
// comments stripped; a live import or a rendered claim is not a comment, so it still
// trips them. Positive assertions may read the raw source.
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HOME_CODE = stripComments(HOME);
const REWARDS_HOME_CODE = stripComments(REWARDS_HOME);
const TIERS_CODE = stripComments(TIERS);

test('the earning rule names the transaction, the profit share and the code', () => {
  assert.match(HOW_YOU_EARN_RULE, /carries out a transaction/);
  assert.match(HOW_YOU_EARN_RULE, /percentage of that transaction’s profit/);
  assert.match(HOW_YOU_EARN_RULE, /signed up with your code/);
});

test('no Earn-hub screen promises cash for a count', () => {
  const banned = [
    /more activations? to earn/i,
    /more (active )?referrals? to (earn|unlock)/i,
    /bonus incoming/i,
    /one-time milestone bonuses/i,
    /to earn ₦/i,
  ];
  for (const [name, code] of Object.entries({ home: HOME_CODE, rewardsHome: REWARDS_HOME_CODE, tiers: TIERS_CODE })) {
    for (const re of banned) {
      assert.equal(re.test(code), false, `${name} still renders a ${re} claim`);
    }
  }
});

test('the milestone bonus table is not rendered from a client-side price list', () => {
  assert.equal(/MILESTONE_TABLE/.test(TIERS_CODE), false, 'explainer still maps the hardcoded table');
  // The engine does pay milestones; the celebration screen stays because it reports a
  // bonus the backend already credited (referral.milestone.paid), not a future one.
  assert.equal(/MILESTONE_TABLE/.test(REWARDS_HOME_CODE), false);
});

test('the Earn hub carries no operator promo banner', () => {
  assert.equal(/RemoteBanner/.test(HOME_CODE), false, 'a marketing slot is back on the hub');
  assert.equal(/features\/media\/banners/.test(HOME_CODE), false);
});

test('the screens that explain earning state the rule', () => {
  assert.match(HOME, /HOW_YOU_EARN_RULE/);
  assert.match(TIERS, /HOW_YOU_EARN_RULE/);
  assert.equal(/COMPLIANT_EARN_SHORT/.test(HOME_CODE), false, 'hub reverted to the vague short line');
});
