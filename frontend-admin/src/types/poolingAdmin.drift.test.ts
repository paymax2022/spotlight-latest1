// @vitest-environment node
/**
 * CROSS-SURFACE NAMING DRIFT GUARD for the pooling console.
 *
 * Shared rides were built by parallel work packages and three names went quiet-wrong:
 * the admin `PoolErrorCode` union dropped `POOL_COMMISSION_UNFUNDED` that the contract
 * and mobile both carry, `PoolJournalEntry.operation` was typed with the pooling
 * movement words (hold/capture/release) instead of the ledger labels the server posts,
 * and `POOL_EXCEPTION_ROWS` carried four `overviewKey`s that no registry row has ever
 * had — and that nothing read.
 *
 * So: the two declarations this file owns are compared against the sources of truth as
 * PARSED from disk, not against a transcription of them. The one constant list here is
 * the four registry keys, which is acceptable because
 * backend/internal/handlers/admin_overview.go is itself guarded in Go
 * (TestOverviewSpecs_AreLedgedInTheStandardDoc); the point is only that the console can
 * no longer drift silently.
 *
 * Reads only: this test opens backend/ and contracts/ to compare names, it never owns them.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { POOL_EXCEPTION_KINDS, POOL_EXCEPTION_ROWS } from './poolingAdmin';

const CONTRACT = readFileSync(fileURLToPath(new URL('../../../contracts/transport.openapi.yaml', import.meta.url)), 'utf8');
const REGISTRY = readFileSync(fileURLToPath(new URL('../../../backend/internal/handlers/admin_overview.go', import.meta.url)), 'utf8');
const POOL_ADMIN_GO = readFileSync(fileURLToPath(new URL('../../../backend/internal/transport/admin_pooling.go', import.meta.url)), 'utf8');
const HOLD_GO = readFileSync(fileURLToPath(new URL('../../../backend/internal/transport/pool_commission_hold.go', import.meta.url)), 'utf8');
const TYPES = readFileSync(fileURLToPath(new URL('./poolingAdmin.ts', import.meta.url)), 'utf8');

/** Block + line comments removed, so prose can neither trip a scan nor hide a regression. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => line.replace(/(^|[^:]):\/\/.*$/, '$1').replace(/^\s*\/\/.*$/, ''))
    .join('\n');
}
const CODE = stripComments(TYPES);

/** `PoolErrorCode:` block → its `enum:` list items, stopping at the first non-item key. */
function contractPoolErrorCodeEnum(): string[] {
  const start = CONTRACT.indexOf('\n    PoolErrorCode:\n');
  expect(start, 'PoolErrorCode is gone from the contract').toBeGreaterThanOrEqual(0);
  const out: string[] = [];
  for (const line of CONTRACT.slice(start + 1).split('\n').slice(1)) {
    if (line.trim() === '') continue;
    if (/^ {0,4}\S/.test(line)) break;
    const item = /^\s+-\s+([A-Z][A-Z0-9_]+)\s*$/.exec(line);
    if (item) out.push(item[1]);
    else if (out.length) break;
  }
  return out;
}

/** The same union as written in this file (a type is invisible at runtime, so read the text). */
function declaredPoolErrorCodeUnion(): string[] {
  const start = TYPES.indexOf('export type PoolErrorCode =');
  expect(start, 'PoolErrorCode is gone from poolingAdmin.ts').toBeGreaterThanOrEqual(0);
  const body = TYPES.slice(start, TYPES.indexOf(';', start));
  return [...body.matchAll(/'([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]);
}

/** `PoolException:` → `kind:` → its inline `enum: [ … ]`. */
function contractExceptionKinds(): string[] {
  const start = CONTRACT.indexOf('\n    PoolException:\n');
  expect(start, 'PoolException is gone from the contract').toBeGreaterThanOrEqual(0);
  const block = CONTRACT.slice(start);
  const inline = /\n\s+kind:[\s\S]{0,400}?enum:\s*\[([^\]]+)\]/.exec(block);
  expect(inline, 'PoolException.kind lost its enum').not.toBeNull();
  return inline![1].split(',').map((s) => s.trim()).filter(Boolean);
}

/** admin_pooling.go names each kind and its severity in one SELECT list per condition. */
function serverExceptionSeverities(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of POOL_ADMIN_GO.matchAll(/,\s*'(STRANDED_ESCROW|HOLD_WITHOUT_CAPTURE|POOL_OPEN_PAST_JOIN_DEADLINE|POOL_ARITHMETIC_MISMATCH)',\s*'(critical|warn)'/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

/** The Needs-attention registry: every `Key: "pooling-…"` in overviewSpecs. */
function registryPoolingKeys(): string[] {
  return [...REGISTRY.matchAll(/\{Key:\s*"(pooling-[a-z-]+)"/g)].map((m) => m[1]);
}

describe('poolingAdmin names the same things the server names', () => {
  it('parses enough from the contract and the backend to be a real guard', () => {
    // A guard that sees nothing passes vacuously; assert it sees the expected volume.
    expect(contractPoolErrorCodeEnum().length).toBeGreaterThanOrEqual(12);
    expect(contractExceptionKinds()).toHaveLength(4);
    expect(Object.keys(serverExceptionSeverities())).toHaveLength(4);
    expect(registryPoolingKeys().length).toBeGreaterThanOrEqual(4);
  });

  it('PoolErrorCode union === the contract enum, in the contract order', () => {
    expect(declaredPoolErrorCodeUnion()).toEqual(contractPoolErrorCodeEnum());
  });

  it('POOL_COMMISSION_UNFUNDED is declared, so no consumer can miss it later', () => {
    // The regression this work package was opened for. To be honest about impact: the
    // admin rail does not answer 402 today — the three POOL_COMMISSION_UNFUNDED responses
    // are on /mobility/pools/{id}/join, …/requests/{id}/decide and
    // /driver/trips/{id}/accept-sharing — so this is mirror-honesty, not a live bug. A
    // union missing a wire code is what bites whoever writes the next copy map.
    expect(declaredPoolErrorCodeUnion()).toContain('POOL_COMMISSION_UNFUNDED');
  });

  it('exception kinds === the contract PoolException.kind enum', () => {
    expect([...POOL_EXCEPTION_KINDS].sort()).toEqual(contractExceptionKinds().sort());
  });

  it('every kind has copy, a legal severity, and the severity the backend sends', () => {
    const server = serverExceptionSeverities();
    for (const kind of POOL_EXCEPTION_KINDS) {
      const row = POOL_EXCEPTION_ROWS[kind];
      expect(row, `no row for ${kind}`).toBeDefined();
      expect(row.label.trim().length, `${kind} label`).toBeGreaterThan(2);
      expect(row.why.trim().length, `${kind} why`).toBeGreaterThan(20);
      expect(['critical', 'warn']).toContain(row.severity);
      expect(row.severity, `${kind} severity vs admin_pooling.go`).toBe(server[kind]);
    }
    expect(Object.keys(POOL_EXCEPTION_ROWS).sort()).toEqual([...POOL_EXCEPTION_KINDS].sort());
  });

  it('carries no client-invented overview key, and names only real registry keys', () => {
    expect(CODE).not.toMatch(/overviewKey/);
    // The four registry keys this file documents in prose must still be the registry's.
    expect([...registryPoolingKeys()].sort()).toEqual(
      ['pooling-approvals', 'pooling-invariant', 'pooling-settlement', 'pooling-void-hold'].sort(),
    );
    // Every pooling queue key spelled in this file — comment included — has to exist
    // upstream, so the prose cannot rot the way the deleted field did. The lookbehind
    // skips the four dead `mobility-pooling-*` names the header records as removed.
    const named = [...TYPES.matchAll(/(?<![-a-z])pooling-[a-z]+(?:-[a-z]+)*/g)].map((m) => m[0]);
    expect(named.length).toBeGreaterThan(0);
    for (const key of named) expect(registryPoolingKeys(), `${key} is not a registry key`).toContain(key);
  });

  it('types operation as the ledger labels the server joins, not the movement words', () => {
    // `hold` / `capture` / `release` belong to `reference`; `operation` is DEBIT/CREDIT/
    // REVERSAL_* (poolOperationLabel). If someone restores the old union this fails.
    const op = /export type PoolJournalOperation =([^;]+);/.exec(TYPES);
    expect(op, 'PoolJournalOperation is gone').not.toBeNull();
    const names = [...op![1].matchAll(/'([A-Z_/]+)'/g)].map((m) => m[1]);
    expect(names).toEqual(expect.arrayContaining(['DEBIT', 'CREDIT', 'REVERSAL_DEBIT', 'REVERSAL_CREDIT', 'UNKNOWN']));
    for (const movement of ['hold', 'capture', 'release']) {
      expect(names, `operation must not claim the movement word ${movement}`).not.toContain(movement);
    }
    // And the reference namespace that DOES carry them is the server's, not ours.
    expect(HOLD_GO).toContain('":pool:" + poolID + ":hold');
    expect(CONTRACT).toContain('trip:<tripId>:pool:<poolId>:hold');
  });
});
