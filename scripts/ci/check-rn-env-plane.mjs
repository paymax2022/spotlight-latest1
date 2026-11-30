#!/usr/bin/env node
/**
 * check-rn-env-plane — regression test for mobile-app/reactnative's plane interlock.
 *
 * Lives here, in scripts/ci, rather than beside the RN app's own specs because it is
 * the one guard in this pair that CI can actually run: the RN suites need
 * `--experimental-strip-types` (Node 22+; CI pins Node 20) and no RN unit spec runs
 * in CI at all. Plain .mjs + the preinstalled node is the difference between an
 * enforced guard and one that rots until the next store build.
 *
 * RN-PLANE-001: `.env.production` is gitignored, and build-aab.sh / build-apk.sh run
 * local Gradle — so eas.json's `production` profile never applies to a store build,
 * Expo selects the env file purely by NODE_ENV, and the artifact is stamped
 * app-release-production whatever it holds. The on-disk file carried the staging API
 * host, the staging Supabase project and EXPO_PUBLIC_APP_ENV=staging (which re-enables
 * the on-device server switch, src/lib/serverProfile.ts), so the production module
 * registry — the admin readiness portal — governed nothing a store user would see.
 * scripts/check-env-plane.mjs is the interlock; this proves it bites.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RN = join(REPO_ROOT, 'mobile-app/reactnative');
const GUARD = join(RN, 'scripts/check-env-plane.mjs');

const PROD_API = 'https://frontend-web-production-9259.up.railway.app';
const PROD_SB = 'https://nmseefdlliejmdbxytej.supabase.co';
const STAGING_API = 'https://frontend-web-staging-new.up.railway.app';
const STAGING_SB = 'https://wnicsubiznmishkmunsv.supabase.co';

// A reference of our own, so the fixtures assert against known values instead of
// coupling every case to whatever the repo's eas.json says today.
const dir = mkdtempSync(join(tmpdir(), 'rn-plane-'));
const easPath = join(dir, 'eas.json');
writeFileSync(easPath, JSON.stringify({
  build: {
    production: {
      env: {
        EXPO_PUBLIC_APP_ENV: 'production',
        EXPO_PUBLIC_API_BASE_URL: PROD_API,
        EXPO_PUBLIC_SUPABASE_URL: PROD_SB,
      },
    },
    bare: { env: { SENTRY_DISABLE_AUTO_UPLOAD: 'true' } },
  },
}));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Run the guard over an env file written from `lines`. */
function run(name, lines, eas = easPath) {
  const file = join(dir, name);
  writeFileSync(file, lines.join('\n') + '\n');
  const r = spawnSync(process.execPath, [GUARD, file, '--eas', eas], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

const agreeing = [
  `EXPO_PUBLIC_API_BASE_URL=${PROD_API}`,
  `EXPO_PUBLIC_SUPABASE_URL=${PROD_SB}`,
  'EXPO_PUBLIC_APP_ENV=production',
];

test('the guard exists and an agreeing file passes', () => {
  const { code, out } = run('.env.production', agreeing);
  assert.equal(code, 0, out);
  assert.match(out, /3\/3 markers/);
});

test('the real defect — staging values in .env.production — fails on all three markers', () => {
  const { code, out } = run('.env.production', [
    `EXPO_PUBLIC_API_BASE_URL=${STAGING_API}`,
    `EXPO_PUBLIC_SUPABASE_URL=${STAGING_SB}`,
    'EXPO_PUBLIC_APP_ENV=staging',
  ]);
  assert.equal(code, 1, out);
  assert.match(out, /EXPO_PUBLIC_API_BASE_URL → frontend-web-staging-new\.up\.railway\.app/s);
  assert.match(out, /EXPO_PUBLIC_SUPABASE_URL → wnicsubiznmishkmunsv\.supabase\.co/s);
  assert.match(out, /EXPO_PUBLIC_APP_ENV → "staging"/);
  // The consequence, not just the mismatch: this line is what tells an operator why
  // a build named production must not say staging.
  assert.match(out, /server switch/);
});

test('APP_ENV alone is enough to fail, and matching is exact rather than prefix-based', () => {
  const { code, out } = run('.env.production', [agreeing[0], agreeing[1], 'EXPO_PUBLIC_APP_ENV=prd']);
  assert.equal(code, 1, out);
  assert.match(out, /EXPO_PUBLIC_APP_ENV → "prd"/);
  assert.doesNotMatch(out, /EXPO_PUBLIC_API_BASE_URL/);
});

test('a marker the profile sets but the file omits fails closed', () => {
  const { code, out } = run('.env.production', [agreeing[0], agreeing[2]]);
  assert.equal(code, 1, out);
  assert.match(out, /EXPO_PUBLIC_SUPABASE_URL is MISSING/);
});

test('a trailing slash or padding is not a plane change', () => {
  const { code, out } = run('.env.production', [
    `${agreeing[0]}/ `,
    ` ${agreeing[1]}`,
    agreeing[2],
  ]);
  assert.equal(code, 0, out);
});

test('a commented-out marker is not read as a value', () => {
  const { code, out } = run('.env.production', ['# EXPO_PUBLIC_API_BASE_URL=https://elsewhere.example.com', ...agreeing]);
  assert.equal(code, 0, out);
});

test('an unknown profile is skipped aloud, never as a silent pass', () => {
  const { code, out } = run('.env.review', ['EXPO_PUBLIC_API_BASE_URL=https://whatever.example.com']);
  assert.equal(code, 0, out);
  assert.match(out, /no "review" profile/);
});

test('a profile declaring no markers is skipped aloud', () => {
  const { code, out } = run('.env.bare', agreeing);
  assert.equal(code, 0, out);
  assert.match(out, /declares none of the plane markers/);
});

test('an unreadable env file fails rather than passing', () => {
  const r = spawnSync(process.execPath, [GUARD, join(dir, '.env.missing'), '--eas', easPath], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match((r.stdout ?? '') + (r.stderr ?? ''), /cannot read env file/);
});

test('both build paths call the guard before any Gradle work', () => {
  // The interlock only exists if it runs on the path that produces store artifacts.
  for (const script of ['build-aab.sh', 'build-apk.sh']) {
    const text = readFileSync(join(RN, script), 'utf8');
    const at = text.indexOf('check-env-plane.mjs');
    assert.ok(at > 0, `${script} does not call check-env-plane.mjs`);
    const gradle = text.indexOf('gradlew');
    assert.ok(gradle > at, `${script} runs Gradle before the plane check`);
  }
});

test('the production template agrees with the tracked production profile', () => {
  // The trap is a file that looks filled in but names the wrong plane, so the copy
  // step must not reintroduce it by default. Values, not the guard, are compared
  // here: the guard derives its profile from the filename, and this file is
  // `.env.production.example`.
  const values = {};
  for (const line of readFileSync(join(RN, '.env.production.example'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !/^\s*#/.test(line)) values[m[1]] = m[2];
  }
  const profile = JSON.parse(readFileSync(join(RN, 'eas.json'), 'utf8')).build.production.env;
  for (const key of ['EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_APP_ENV']) {
    assert.equal(values[key], profile[key], `.env.production.example ${key} drifted from eas.json's production profile`);
  }
});

test('eas.json still states the whole production plane', () => {
  // The guard compares against whatever the profile declares; if those three markers
  // ever leave it, the comparison silently narrows to nothing and passes.
  const profile = JSON.parse(readFileSync(join(RN, 'eas.json'), 'utf8')).build.production.env;
  for (const key of ['EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_APP_ENV']) {
    assert.ok(String(profile[key] ?? '').trim(), `eas.json's production profile no longer sets ${key} — check-env-plane would compare nothing`);
  }
});

// ---------------------------------------------------------------------------
// The OTA half of the same interlock: scripts/export-eas-profile-env.mjs.
// mobile-eas.yml pipes it into $GITHUB_ENV before `eas update`, because a build
// profile's `env` block applies to `eas build` only and an OTA bundle is built
// wherever the update command happens to run.
//
// RN-EAS-001: the resolver read `build[profile].env` and stopped there, so every
// profile whose env lives on a parent — `preview`, `staging-aab`,
// `production-apk` — died with "no build profile with an env block". `preview` is
// one of the two choices in the dispatch form, so half the documented OTA path was
// unreachable, and the failure only showed up on a runner: locally nothing
// exercises the script.
// ---------------------------------------------------------------------------
const EXPORTER = join(RN, 'scripts/export-eas-profile-env.mjs');
const easJson = JSON.parse(readFileSync(join(RN, 'eas.json'), 'utf8')).build;

function exportRun(script, profile) {
  const r = spawnSync(process.execPath, [script, profile], { encoding: 'utf8', timeout: 10000 });
  assert.ok(!r.signal, `export-eas-profile-env "${profile}" was killed by ${r.signal} — it hung instead of failing`);
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), printed: r.stdout ?? '' };
}

const live = (profile) => exportRun(EXPORTER, profile);

// The exporter resolves `../eas.json` relative to itself, so a fixture is a temp
// dir holding a copy of the script beside the eas.json under test.
const fixtureRoots = [];
function fixture(build) {
  const d = mkdtempSync(join(tmpdir(), 'rn-eas-export-'));
  mkdirSync(join(d, 'scripts'), { recursive: true });
  const script = join(d, 'scripts/export-eas-profile-env.mjs');
  copyFileSync(EXPORTER, script);
  writeFileSync(join(d, 'eas.json'), JSON.stringify({ build }));
  fixtureRoots.push(d);
  return (profile) => exportRun(script, profile);
}
after(() => {
  for (const d of fixtureRoots) rmSync(d, { recursive: true, force: true });
});

// A profile that satisfies every assert on its own, so each case below changes one
// thing rather than re-deciding what a valid production env is.
const parent = {
  distribution: 'store',
  env: {
    EXPO_PUBLIC_APP_ENV: 'production',
    EXPO_PUBLIC_API_BASE_URL: PROD_API,
    EXPO_PUBLIC_SUPABASE_URL: PROD_SB,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-anon-key',
  },
};

test('a profile that only extends resolves to its parent — the live defect', () => {
  // Mutant: revert to `easJson.build[profile].env` and preview/staging-aab/
  // production-apk each return code 1 here.
  const inherited = ['preview', 'staging-aab', 'production-apk'];
  for (const profile of inherited) {
    assert.equal(easJson[profile].env, undefined, `${profile} now declares its own env, so this no longer proves inheritance resolves`);
    const { code, out } = live(profile);
    assert.equal(code, 0, `${profile}: ${out}`);
  }
  // Not just "it printed something": the child must print the parent's plane.
  assert.equal(live('preview').printed, live('staging').printed, 'preview exports something other than staging env');
  assert.equal(live('production-apk').printed, live('production').printed, 'production-apk exports something other than production env');
  assert.match(live('preview').printed, /^EXPO_PUBLIC_APP_ENV=staging$/m);
});

test('a child key wins over the profile it extends', () => {
  const run = fixture({ parent, child: { extends: 'parent', env: { EXPO_PUBLIC_API_BASE_URL: 'https://child.example.com' } } });
  const { code, out } = run('child');
  assert.equal(code, 0, out);
  assert.match(out, /EXPO_PUBLIC_API_BASE_URL=https:\/\/child\.example\.com/);
  assert.doesNotMatch(out, /frontend-web-production-9259/, 'the parent value survived the override');
});

test('a broken chain is named instead of reading as an empty profile', () => {
  const orphan = fixture({ orphan: { extends: 'ghost' } });
  const { code, out } = orphan('orphan');
  assert.equal(code, 1, out);
  assert.match(out, /"orphan" extends "ghost", which eas\.json does not define/);
  const missing = fixture({ parent });
  assert.match(missing('nope').out, /no build profile "nope"/);
});

test('a circular chain fails closed rather than spinning', () => {
  // Mutant: drop the `seen` set and exportRun's timeout assert fires instead of
  // this clean verdict.
  const run = fixture({ a: { extends: 'b' }, b: { extends: 'a' } });
  const { code, out } = run('a');
  assert.equal(code, 1, out);
  assert.match(out, /circular "extends" chain: a -> b -> a/);
});

test('inherited keys are gated, not only the child\'s own', () => {
  // The security direction: `production-apk` extends `production`, so a Local
  // server-switch template added to the parent must still block the child. Without
  // this, resolving `extends` would quietly widen what a store artifact carries.
  const local = { ...parent, env: { ...parent.env, EXPO_PUBLIC_LOCAL_API_BASE_URL: 'http://localhost:3000' } };
  const run = fixture({ production: local, 'production-apk': { extends: 'production' } });
  const { code, out } = run('production-apk');
  assert.equal(code, 1, out);
  assert.match(out, /EXPO_PUBLIC_LOCAL_API_BASE_URL/);
  assert.match(run('production').out, /EXPO_PUBLIC_LOCAL_API_BASE_URL/, 'the parent itself must fail too');
});

test('the deployed-environment gate applies to a resolved chain', () => {
  const run = fixture({ dev: { ...parent, env: { ...parent.env, EXPO_PUBLIC_APP_ENV: 'development' } } });
  assert.match(run('dev').out, /must target a deployed environment/);
  // And the live development profile stays off the OTA path however it changes.
  const { code, out } = live('development');
  assert.equal(code, 1, `development exported an env block: ${out}`);
  assert.match(out, /"development"/);
});

test('every profile the dispatch form offers can produce an OTA bundle', () => {
  // Ties the workflow's choices to eas.json: add `development` (or typo a profile)
  // to the `profile` options and this fails here instead of on the runner.
  const wf = readFileSync(join(REPO_ROOT, '.github/workflows/mobile-eas.yml'), 'utf8');
  // Line-scoped on purpose. The first version spanned the input block with
  // /profile:\s*\n(?:\s+[^\n]*\n)*?\s+options:.../, and CodeQL scored that as
  // exponential backtracking (high severity): `\s+` inside a repeated group whose
  // body also matches whitespace means a `profile:` line followed by enough blank
  // indentation backtracks forever — in the required hygiene lane, not on a runner.
  // A YAML flow sequence is one line, so a bounded window of linear per-line tests
  // reads the same fact with no nested quantifier.
  const lines = wf.split('\n');
  const at = lines.findIndex((l) => /^[ \t]*profile:[ \t]*$/.test(l));
  assert.ok(at >= 0, 'mobile-eas.yml no longer declares a `profile` input block');
  const decl = lines.slice(at, at + 8).find((l) => /^[ \t]*options:[ \t]*\[[^\]]*\]/.test(l));
  assert.ok(decl, 'the `profile` input no longer declares an inline options list (block-style options need this guard updated too)');
  const options = decl.slice(decl.indexOf('[') + 1, decl.indexOf(']')).split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(options.length >= 1, 'the profile options list is empty');
  for (const profile of options) {
    const { code, out } = live(profile);
    assert.equal(code, 0, `dispatching profile=${profile} with ota_only=true dies in the env-export step: ${out}`);
  }
});

test('the workflow still bridges the exporter before eas update runs', () => {
  // Same shape as the build-script check above: the interlock exists only if the
  // step that publishes the bundle is preceded by the step that sets its env.
  const wf = readFileSync(join(REPO_ROOT, '.github/workflows/mobile-eas.yml'), 'utf8');
  const bridge = wf.indexOf('export-eas-profile-env.mjs "$PROFILE"');
  const update = wf.indexOf('eas update --branch');
  assert.ok(bridge > 0, 'mobile-eas.yml no longer exports the profile env for the OTA step');
  assert.ok(update > bridge, 'mobile-eas.yml runs `eas update` before exporting the profile env');
});
