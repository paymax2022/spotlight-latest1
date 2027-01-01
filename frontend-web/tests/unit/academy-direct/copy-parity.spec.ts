// frontend-web/tests/unit/academy-direct/copy-parity.spec.ts
//
// IM-6: the enrol-refusal copy lives TWICE by design — `enrolCopy` in
// DirectEnrolPanel.tsx and `ENROL_COPY` in the mobile rails
// (mobile-app/reactnative/src/features/filmAcademy/direct.ts). No cross-package
// import is allowed, so the pair can drift silently. This spec pins them
// together: it reads the mobile module BY PATH from the repo root (same
// source-reading idiom as tests/unit/openmic/standings-pages-switches.spec.ts),
// extracts the tables and the `mapVerifyStatus` verdict mapping, and asserts:
//   - keys, strings and the fallback are identical on both sides;
//   - the set of codes the server can emit (`EnrolFail['code']` in
//     directEnrol.ts) equals the table keys on both sides, so a new code
//     cannot land on one plane alone;
//   - `mapVerifyStatus` routes every raw RPC verdict the same on both planes.
// Every extraction failure is a loud assertion, never a silent skip: a guard
// that quietly stops seeing files is worse than no guard.

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  enrolCopy,
  enrolCopyFallback,
  mapVerifyStatus,
} from '@/app/service-details/film-academy/DirectEnrolPanel';

const ROOT = path.resolve(__dirname, '../../../..'); // frontend-web/tests/unit/academy-direct -> repo root
const MOBILE_DIRECT = path.join(ROOT, 'mobile-app/reactnative/src/features/filmAcademy/direct.ts');
const SERVER_SERVICE = path.join(ROOT, 'frontend-web/src/server/services/academy/directEnrol.ts');

function read(rel: string, abs: string): string {
  if (!existsSync(abs)) throw new Error(`copy-parity guard: ${rel} is missing — the guard cannot be silently skipped`);
  const src = readFileSync(abs, 'utf8');
  expect(src.length, `${rel} read empty`).toBeGreaterThan(0);
  return src;
}

type CopyEntry = { headline: string; body: string };

/** Pull `NAME = { key: { headline: '…', body: '…' }, … }` entries out of source. */
function extractCopyBlock(src: string, decl: string, where: string): Record<string, CopyEntry> {
  const start = src.indexOf(decl);
  expect(start, `${where}: no ${decl} declaration`).toBeGreaterThanOrEqual(0);
  const block = src.slice(start);
  const out: Record<string, CopyEntry> = {};
  // `[\s\S]` not `s`-flag `.`: frontend-web tsconfig targets ES2017 and tsc
  // rejects the dotAll flag (TS1501).
  const re = /([a-z_]+)\s*:\s*\{\s*headline:\s*(["'])((?:\\.|(?!\2)[\s\S])*)\2,\s*body:\s*(["'])((?:\\.|(?!\4)[\s\S])*)\4/g;
  for (const m of block.matchAll(re)) {
    out[m[1]!] = { headline: m[3]!, body: m[5]! };
  }
  expect(Object.keys(out).length, `${where}: ${decl} extraction found no entries`).toBeGreaterThan(0);
  return out;
}

/** Single `{ headline, body }` object literal following a declaration (the fallback). */
function extractFallback(src: string, decl: string, where: string): CopyEntry {
  const start = src.indexOf(decl);
  expect(start, `${where}: no ${decl} declaration`).toBeGreaterThanOrEqual(0);
  const m = src.slice(start).match(/headline:\s*(["'])((?:\\.|(?!\1)[\s\S])*)\1,\s*body:\s*(["'])((?:\\.|(?!\3)[\s\S])*)\3/);
  expect(m, `${where}: ${decl} headline/body not found`).toBeTruthy();
  return { headline: m![2]!, body: m![4]! };
}

/** Extract the server's full refusal-code union from `EnrolFail`. */
function extractServerCodes(src: string): string[] {
  const m = src.match(/code:\s*((?:'[a-z_]+'\s*\|\s*)*'[a-z_]+')/);
  expect(m, 'server: no EnrolFail code union found — refusing to assert against nothing').toBeTruthy();
  return [...m![1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!).sort();
}

/** Extract the mobile `mapVerifyStatus` mapping: raw verdict -> client verdict (+ default). */
function extractMobileVerdicts(src: string): { map: Record<string, string>; fallback: string } {
  const start = src.indexOf('export function mapVerifyStatus');
  expect(start, 'mobile: no mapVerifyStatus found').toBeGreaterThanOrEqual(0);
  const body = src.slice(start, src.indexOf('\n}', start));
  const map: Record<string, string> = {};
  const lineRe = /if\s*\(([^)]*)\)\s*return\s*'([a-z_]+)'/g;
  for (const m of body.matchAll(lineRe)) {
    const verdict = m[2]!;
    for (const raw of [...m[1]!.matchAll(/'([a-z_]+)'/g)]) map[raw[1]!] = verdict;
  }
  expect(Object.keys(map).length, 'mobile: mapVerifyStatus extraction found no verdicts').toBeGreaterThan(0);
  const def = body.match(/return\s*'([a-z_]+)';\s*(?:\/\/.*)?\n\}?\s*$/); // last bare return
  const bare = [...body.matchAll(/(?:^|\n)\s*return\s*'([a-z_]+)'/g)];
  expect(bare.length, 'mobile: mapVerifyStatus has no default return').toBeGreaterThan(0);
  void def;
  return { map, fallback: bare[bare.length - 1]![1]! };
}

describe('enrol copy tables stay mirrored across planes (IM-6)', () => {
  const mobileSrc = read('mobile-app/reactnative/src/features/filmAcademy/direct.ts', MOBILE_DIRECT);
  const serverSrc = read('frontend-web/src/server/services/academy/directEnrol.ts', SERVER_SERVICE);
  const mobileCopy = extractCopyBlock(mobileSrc, 'const ENROL_COPY', 'mobile');
  const mobileFallback = extractFallback(mobileSrc, 'const ENROL_COPY_FALLBACK', 'mobile');
  const serverCodes = extractServerCodes(serverSrc);

  it('the web table equals the mobile table, key for key and string for string', () => {
    expect(Object.keys(enrolCopy).sort()).toEqual(Object.keys(mobileCopy).sort());
    expect(enrolCopy).toEqual(mobileCopy);
  });

  it('the fallback pair is byte-identical too', () => {
    expect(enrolCopyFallback).toEqual(mobileFallback);
  });

  it('the codes the server can emit are exactly the table keys on both planes', () => {
    expect([...Object.keys(enrolCopy)].sort()).toEqual(serverCodes);
    expect([...Object.keys(mobileCopy)].sort()).toEqual(serverCodes);
  });

  it('mapVerifyStatus routes every raw RPC verdict identically on both planes', () => {
    const { map, fallback } = extractMobileVerdicts(mobileSrc);
    for (const [raw, verdict] of Object.entries(map)) {
      expect(mapVerifyStatus(raw), `web must route ${raw} the same as mobile`).toBe(verdict);
    }
    expect(mapVerifyStatus('no_such_verdict'), 'unmapped verdicts must fall to the mobile default').toBe(fallback);
  });
});
