// node --experimental-strip-types --test "src/features/referral/constants/__tests__/*.test.ts"
//
// The referral module built invite links in five places, and when the host was wrong all
// five were wrong — which is how a link to a domain with no DNS record (`spotlight.ng`)
// survived every screen review: fixing one constant left four interpolating the literal.
// This guard is the cheap version of a rule the module cannot enforce by convention:
// one exported base, no host literals anywhere else in the referral feature.
//
// It reads the shipped source rather than the bundle, because the failure mode is a
// developer typing a URL into a screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const MODULE_ROOT = join(import.meta.dirname, '..', '..'); // src/features/referral
const APP_ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..', 'app', 'referral');

/** Hosts that no longer exist (or never existed) and must not be typed again. */
const DEAD_HOSTS = ['https://spotlight.ng', 'http://spotlight.ng', 'https://spot.ng'];

function sourceFiles(dir: string): string[] {
  try {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return sourceFiles(full);
      return /\.(ts|tsx)$/.test(name) && !full.includes('__tests__') ? [full] : [];
    });
  } catch {
    return [];
  }
}

test('no referral screen or api file hard-codes a dead invite host', () => {
  const offenders = sourceFiles(MODULE_ROOT)
    .concat(sourceFiles(APP_ROOT))
    .filter((file) => DEAD_HOSTS.some((host) => readFileSync(file, 'utf8').includes(host)))
    .map((file) => relative(join(MODULE_ROOT, '..'), file));

  assert.deepEqual(offenders, [], `these files build links from a host literal instead of constants/share.ts: ${offenders.join(', ')}`);
});

// The share base is what every builder must go through; if it stops being derived from
// inviteWebBase, the env override silently stops working for staging builds.
test('the invite base is derived, not typed', () => {
  const src = readFileSync(join(MODULE_ROOT, 'constants', 'share.ts'), 'utf8');
  assert.match(src, /REFERRAL_SHARE_BASE\s*=\s*`\$\{REFERRAL_WEB_BASE\}\/j`/);
});
