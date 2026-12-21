// Behaviour: pooling degrades to a solo ride when the flag is off, and can never
// show invented fares in a deployed environment. Run with npm run test:mobility
//
// Design §7 + brief: "nothing pooling-related renders unless the feature is
// enabled", and `EXPO_PUBLIC_POOLING_USE_MOCK` must be explicitly false in the
// production env file or `npm run check:env-mocks` fails. The mock switch is not
// trusted to the flag alone — src/config/mockPolicy.ts makes it inert in
// staging/production, which is the trap that bit earlier mobility work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMocklessEnvironment, mockAllowed } from '../../../../config/mockPolicy.ts';

const here = fileURLToPath(import.meta.url).slice(0, fileURLToPath(import.meta.url).lastIndexOf('/'));
const appRoot = join(here, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(appRoot, rel), 'utf8');

const FLAGS = 'src/features/mobility/constants/mobility.constants.ts';
const HOOKS = 'src/features/mobility/hooks/usePooling.ts';
const SCREENS = [
  'app/mobility/trip/[id]/share.tsx',
  'app/mobility/ride-share/index.tsx',
  'app/mobility/ride-share/[offerId].tsx',
  'app/mobility/driver/pool/[id].tsx',
];

test('the flag is off unless someone says otherwise, in every spelling', () => {
  const src = read(FLAGS);
  assert.match(src, /EXPO_PUBLIC_POOLING_ENABLED\s*\?\?\s*'false'/, 'an unset flag must not enable pooling');
  assert.match(src, /===\s*'true'/, 'only a literal true enables it');
});

test('every pooling read is gated on the flag and polled, not pushed (D-18)', () => {
  const src = read(HOOKS);
  const enabledLines = src.split('\n').filter((l) => l.includes('enabled:'));
  assert.ok(enabledLines.length >= 6, `expected gated queries, found ${enabledLines.length}`);
  for (const line of enabledLines) {
    assert.ok(line.includes('POOLING_ENABLED'), `ungated query: ${line.trim()}`);
  }
  assert.match(src, /refetchInterval:\s*options\?\.poll\s*\?\s*POOLING_POLL_MS\s*:\s*false/);
  assert.match(read(FLAGS), /POOLING_POLL_MS\s*=\s*5_000/, 'the offer poll is five seconds');
  assert.ok(!/refetchInterval\(\s*\d+\s*\)/.test(src), 'no unbounded poll');
});

test('a screen with the flag off renders a solo-ride state, not a pooling UI', () => {
  for (const rel of SCREENS) {
    const src = read(rel);
    assert.match(src, /import \{[^}]*POOLING_ENABLED[^}]*\} from/, `${rel} must read the flag`);
    assert.match(src, /if \(!POOLING_ENABLED\) \{/, `${rel} must bail before rendering pooling content`);
    assert.match(src, /StateView/, `${rel} bails to an empty/notice state, not a crash`);
    // Nothing pooling-shaped may be rendered before the guard.
    const before = src.split('if (!POOLING_ENABLED)')[0];
    assert.ok(!/formatNaira\(/.test(before), `${rel} shows money before the flag check`);
  }
});

test('mock pools are impossible in a deployed build, whatever the flag says', () => {
  const before = process.env.EXPO_PUBLIC_APP_ENV;
  try {
    for (const env of ['production', 'staging', 'prod']) {
      process.env.EXPO_PUBLIC_APP_ENV = env;
      assert.equal(isMocklessEnvironment(), true, `${env} must be mockless`);
      assert.equal(mockAllowed('true', true), false, `${env}: an explicit true is still inert`);
      assert.equal(mockAllowed('false', true), false);
    }
    process.env.EXPO_PUBLIC_APP_ENV = 'development';
    assert.equal(isMocklessEnvironment(), false);
    assert.equal(mockAllowed(undefined, true), true, 'local keeps its default');
    assert.equal(mockAllowed('false', true), false, 'and a developer can still opt out');
  } finally {
    if (before === undefined) delete process.env.EXPO_PUBLIC_APP_ENV;
    else process.env.EXPO_PUBLIC_APP_ENV = before;
  }
});

test('the production env template states both pooling flags explicitly', () => {
  // check-env-mocks.mjs DERIVES every EXPO_PUBLIC_*_USE_MOCK referenced in src/
  // and requires `false` in the production file — an omitted line fails the gate.
  const file = '.env.production.example';
  assert.ok(existsSync(join(appRoot, file)), `${file} is missing`);
  const src = read(file);
  assert.match(src, /^EXPO_PUBLIC_POOLING_USE_MOCK=false$/m, 'must be explicitly false, not commented out');
  assert.match(src, /^EXPO_PUBLIC_POOLING_ENABLED=false$/m, 'deploy ships the feature dark');
  assert.ok(!/^#\s*EXPO_PUBLIC_POOLING_USE_MOCK/m.test(src), 'a commented flag satisfies nothing');
});

test('the pooling mock is unreachable from a screen', () => {
  for (const rel of [...SCREENS, HOOKS]) {
    assert.ok(!/pooling\.mock/.test(read(rel)), `${rel} must go through the api layer's mockAllowed branch`);
  }
  const api = read('src/features/mobility/api/pooling.api.ts');
  assert.match(api, /mockAllowed\(/, 'the api layer is the only mock door');
});
