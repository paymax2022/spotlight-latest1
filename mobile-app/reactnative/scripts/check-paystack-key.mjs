#!/usr/bin/env node
/**
 * check-paystack-key — refuse to build when the Paystack publishable key baked
 * into this artifact belongs to the wrong account mode.
 *
 * Why this exists (D4 in
 * docs/e2e/results/prod-payment-verification-2026-12-02.md). Expo bakes
 * `EXPO_PUBLIC_*` at BUILD time from the machine's `.env.<NODE_ENV>`, and until
 * today no `eas.json` profile injected `EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY` at all —
 * so whichever key happened to be on the building machine shipped. Every local
 * key in this repository is `pk_test_`/`sk_test_`, which means the store binary
 * most likely carried a TEST key while the server minted LIVE transactions: the
 * charge fails at Paystack, and the user is told their payment failed. The
 * mirror mistake — a LIVE key in a staging build — moves real money on every QA
 * pass. Both are invisible after the build, because the artifact is stamped
 * `app-release-<NODE_ENV>` either way.
 *
 * This is the same interlock `check-env-plane.mjs` runs for the API host and the
 * Supabase project, applied to the one value that decides whose ledger a payment
 * lands in. Like that script, it prints the key's CLASS and length and never the
 * value: a guard that touches credentials is a guard that eventually prints one.
 *
 * The rule lives in TypeScript next to the code it protects, and both hooks call
 * it — src/features/payments/paystackGateway.ts's paystackKeyClass() /
 * paystackKeyMismatch(), covered by src/features/payments/__tests__/paystackGateway.test.ts.
 * Node cannot import a .ts module without a flag these build scripts do not
 * pass, so the three prefix tests below are duplicated on purpose. Keep them
 * identical: `pk_live_` ⇒ live, `pk_test_` ⇒ test, empty ⇒ missing, else
 * unrecognised.
 *
 * Usage:  node scripts/check-paystack-key.mjs [.env.production]
 * Exit 0 = the baked key's mode is the right one for this plane.
 */
import { readFileSync } from 'node:fs';
import { resolve, basename } from 'node:path';

const KEY = 'EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY';
const PRODUCTION_ENVS = new Set(['production', 'prod']);

const argv = process.argv.slice(2);
const envFile = resolve(argv.find((a) => !a.startsWith('--')) || '.env.production');
const profile = basename(envFile).replace(/^\.env\./, '');
const isProduction = PRODUCTION_ENVS.has(profile.toLowerCase());

function fail(msg) {
  console.error(`✗ check-paystack-key — ${msg}`);
  process.exit(1);
}

let text;
try {
  text = readFileSync(envFile, 'utf8');
} catch {
  fail(
    `cannot read ${basename(envFile)}. Expo bakes its public keys from that file, and this build` +
      ` targets the "${profile}" plane.`,
  );
}

// Last assignment wins, matching dotenv precedence inside a single file.
let baked = '';
for (const line of text.split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && m[1] === KEY && !/^\s*#/.test(line)) baked = m[2].replace(/^["']|["']$/g, '');
}
// An exported value outranks the file (eas build injects profile/EAS variables into
// the environment; the Gradle-path scripts do not, which is why the file matters).
const fromEnv = (process.env[KEY] || '').trim();
const value = (fromEnv || baked).trim();
const source = fromEnv ? 'process environment' : `${basename(envFile)}`;

function klass(v) {
  if (!v) return 'missing';
  // Prefix plus a non-empty body: `pk_test_` on its own is a half-filled file, and
  // a placeholder must not clear the gate. Mirrors paystackKeyClass() in
  // src/features/payments/paystackGateway.ts.
  if (v.length > 8 && v.startsWith('pk_live_')) return 'live';
  if (v.length > 8 && v.startsWith('pk_test_')) return 'test';
  return 'unrecognised';
}

const mode = klass(value);
// What gets printed: the mode and the length, never the key. That is enough for a
// reviewer to tell a real test key from a placeholder, and cannot leak anything —
// a publishable key is client-visible by design, but a log line that starts
// printing key bodies is one step from printing secret ones.
const descriptor = mode === 'missing' ? 'absent' : `${mode}-mode value, ${value.length} chars`;
// `an unrecognised` reads correctly; a map beats an inline ternary in two places.
const article = mode === 'unrecognised' ? 'an' : 'a';

if (mode === 'live' && !isProduction) {
  fail(
    `${basename(envFile)} bakes a pk_live_ publishable key into a "${profile}" build.\n` +
      `   Every test purchase in that artifact would move REAL money into the live merchant\n` +
      `   account and land in production settlements. Set ${KEY} to the pk_test_ key\n` +
      `   (Paystack Dashboard → API Keys & Webhooks → Test) for this plane.`,
  );
}

if (isProduction && mode !== 'live') {
  const detail =
    mode === 'missing'
      ? `${KEY} is not baked into this "${profile}" build.\n` +
        `   Card payments in the released app will fail with "Paystack key missing". Add the LIVE\n` +
        `   publishable key to ${basename(envFile)} (or export it for the EAS build) before building.`
      : `this "${profile}" build would ship ${article} ${descriptor} (mode: ${mode}) read from ${source}.\n` +
        `   Only a pk_live_ key can charge the LIVE transactions the server initializes, so this\n` +
        `   artifact fails every card payment at the gateway with a generic "payment failed".\n` +
        `   ${basename(envFile)} must carry the pk_live_ publishable key\n` +
        `   (Paystack Dashboard → API Keys & Webhooks → Live).`;
  fail(`${basename(envFile)}: ${detail}`);
}

// Off-production, only a LIVE key is fatal (handled above). Anything else passes
// with what it actually is stated plainly, so the build log never reads "✓ correct"
// about a placeholder that will fail at the gateway.
if (mode === 'missing') {
  console.log(
    `⚠️  check-paystack-key — ${basename(envFile)} has no ${KEY}; client-initialized\n` +
      `   charges will fail closed with "Paystack key missing". Fine if this build does not take\n` +
      `   card payments; add the pk_test_ key if it should.`,
  );
} else if (mode === 'unrecognised') {
  console.log(
    `⚠️  check-paystack-key — ${basename(envFile)}'s ${KEY} is ${article} ${descriptor}\n` +
      `   (read from ${source}), i.e. a placeholder rather than a key. Real checkout in this\n` +
      `   "${profile}" build will fail at Paystack until a pk_test_ key is set.`,
  );
} else {
  console.log(
    `✓ check-paystack-key — "${profile}" build bakes a ${descriptor} (from ${source}), ` +
      `correct for this plane.`,
  );
}
