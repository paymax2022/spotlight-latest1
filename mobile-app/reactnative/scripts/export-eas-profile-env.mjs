#!/usr/bin/env node
// Prints the EXPO_PUBLIC_* env of an eas.json build profile as KEY=value lines
// (the $GITHUB_ENV format), and refuses to print anything if the profile cannot
// produce a working deployed bundle.
//
// `eas update` bundles JS wherever it runs and does NOT read a build profile's
// `env`, so the OTA workflow feeds it through here. The asserts are the gate: an
// OTA without EXPO_PUBLIC_APP_ENV is treated as a development bundle by
// src/config/mockPolicy.ts and ships mock data to real users.
//
// Profiles inherit. `preview`, `staging-aab` and `production-apk` declare only
// `extends` plus a channel/buildType override, so their env lives entirely on the
// parent. The lookup used to read `build[profile].env` directly and stopped there,
// which made the OTA path die on "no build profile with an env block" for 3 of the
// 6 profiles — including `preview`, one of the two choices in mobile-eas.yml's
// dispatch form. The chain is therefore resolved here, parents first, child keys
// overriding, and a broken chain is reported rather than silently treated as empty.
//
// Usage: node scripts/export-eas-profile-env.mjs <profile> >> "$GITHUB_ENV"
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REQUIRED = ['EXPO_PUBLIC_APP_ENV', 'EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY'];
const DEPLOYED = new Set(['staging', 'production', 'prod']);

function fail(message) {
  console.error(`✗ export-eas-profile-env — ${message}`);
  process.exit(1);
}

const profile = process.argv[2];
if (!profile) fail('usage: export-eas-profile-env.mjs <profile>');

const easJson = JSON.parse(readFileSync(fileURLToPath(new URL('../eas.json', import.meta.url)), 'utf8'));
const build = easJson.build ?? {};

// Walk `extends` upward. `seen` makes a cycle an error instead of an infinite loop,
// and the chain is kept so every message can name where a value was expected.
const chain = [];
const seen = new Set();
let cursor = profile;
while (cursor !== undefined && cursor !== null && cursor !== '') {
  if (seen.has(cursor)) {
    fail(`eas.json has a circular "extends" chain: ${chain.map((c) => c.name).join(' -> ')} -> ${cursor}`);
  }
  const def = build[cursor];
  if (!def) {
    if (chain.length === 0) fail(`eas.json has no build profile "${profile}"`);
    fail(`profile "${chain[chain.length - 1].name}" extends "${cursor}", which eas.json does not define`);
  }
  if (def.extends !== undefined && typeof def.extends !== 'string') {
    fail(`profile "${cursor}" has a non-string "extends" (${JSON.stringify(def.extends)})`);
  }
  seen.add(cursor);
  chain.push({ name: cursor, def });
  cursor = def.extends;
}

// Parents first so a child overrides the profile it extends.
const env = {};
for (const { def } of [...chain].reverse()) Object.assign(env, def.env ?? {});
const chainLabel = chain.map((c) => c.name).join(' -> ');
if (!Object.keys(env).length) {
  fail(`profile "${profile}" (${chainLabel}) declares no env at any level`);
}

const publicEnv = Object.entries(env).filter(([key]) => key.startsWith('EXPO_PUBLIC_'));
const values = Object.fromEntries(publicEnv);

for (const key of REQUIRED) {
  if (!String(values[key] ?? '').trim()) fail(`profile "${chainLabel}" does not set ${key}`);
}
if (!DEPLOYED.has(String(values.EXPO_PUBLIC_APP_ENV).trim().toLowerCase())) {
  fail(`profile "${chainLabel}" has EXPO_PUBLIC_APP_ENV=${values.EXPO_PUBLIC_APP_ENV}; an OTA must target a deployed environment`);
}
for (const key of ['EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_SUPABASE_URL']) {
  if (!/^https:\/\//.test(values[key]) || /localhost|127\.0\.0\.1/.test(values[key])) {
    fail(`profile "${chainLabel}" has a non-https or loopback ${key}`);
  }
}

// The runtime Server switch (EXPO_PUBLIC_LOCAL_*) holds localhost templates and
// must never ship in a production bundle, which also ignores it at runtime. Inherited
// keys count: `production-apk` extends `production`, so a LOCAL key added to
// `production` would otherwise reach a store artifact through the child.
if (/^(production|prod)$/i.test(String(values.EXPO_PUBLIC_APP_ENV).trim())) {
  const local = publicEnv.map(([key]) => key).filter((key) => key.startsWith('EXPO_PUBLIC_LOCAL_'));
  if (local.length) fail(`production profile "${chainLabel}" sets ${local.join(', ')}; the Local server switch is non-production only`);
}

for (const [key, value] of publicEnv) {
  if (/[\r\n]/.test(String(value))) fail(`${key} contains a newline`);
  console.log(`${key}=${value}`);
}
