// @vitest-environment node
// Pure integer arithmetic against a file on disk: no DOM is involved, so it asks for the
// node environment explicitly rather than inheriting the jsdom default.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  checkPoolBalances, commissionAtBpsKobo, moneyViolations, poolGrossKobo, poolNetKobo,
  splitParticipants, sumKobo,
} from './poolMath';
import type { PoolParticipantRow, PoolQuote } from '@/types/poolingAdmin';

/**
 * REPLAYING THE ORACLE.
 *
 * contracts/fixtures/ride-pooling-golden.json is the pooling arithmetic reference
 * (generated from RideSharing.mjs, its own 23/23 tests passing). The Go `pooling`
 * package and the mobile client are replayed against it too. This file does the admin
 * console's half: it proves the reconciliation on the review screen tells the truth
 * about those numbers — same integer identities, same rounding, no float.
 *
 * The fixture states the split as `primary` + `fares[]` (A is not in `fares[]`), while
 * the admin manifest has ONE ROW PER MEMBER including A. `asManifest()` performs that
 * one translation, and nothing else: no amount is computed from an input here, every
 * kobo value comes from the fixture's own `output`.
 */
type FixtureCase = {
  input: { solo: number; length: number; commissionBps: number; riders: { start: number; end: number }[] };
  output: {
    primary: number;
    fares: { initial: number; base: number; bonus: number; due: number }[];
    gross: number;
    fee: number;
    net: number;
  };
};

const FIXTURE_PATH = new URL('../../../contracts/fixtures/ride-pooling-golden.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fileURLToPath(FIXTURE_PATH), 'utf8')) as {
  meta: { invariants: string[]; units: Record<string, string> };
  quotes: (FixtureCase & { name: string })[];
  matrix: FixtureCase[];
  poolTrace: { step: string; state: string; bill?: FixtureCase['output'] }[];
};

/** One APPROVED row per member, A included — the shape the admin API returns. */
function asManifest(c: FixtureCase): { quote: PoolQuote; participants: PoolParticipantRow[] } {
  const rows: PoolParticipantRow[] = [
    {
      id: 'participant-primary',
      role: 'primary',
      state: 'APPROVED',
      // A's share IS A's bill: no initial, no bonus, no uplift.
      initialKobo: c.output.primary,
      shareKobo: c.output.primary,
      bonusKobo: 0,
      dueKobo: c.output.primary,
    },
    ...c.output.fares.map((f, i) => ({
      id: `participant-${i}`,
      role: 'joiner' as const,
      state: 'APPROVED' as const,
      initialKobo: f.initial,
      shareKobo: f.base,
      bonusKobo: f.bonus,
      dueKobo: f.due,
    })),
  ];
  return {
    quote: {
      baseFareKobo: c.input.solo,
      routeLengthM: c.input.length,
      commissionBps: c.input.commissionBps,
      grossKobo: c.output.gross,
      commissionKobo: c.output.fee,
      netKobo: c.output.net,
      // OPEN until settlement decides it; the fixture models the lock, not the hold.
      reservedKobo: undefined,
    },
    participants: rows,
  };
}

const cases = [...fixture.quotes.map((q) => ({ name: q.name, c: q as FixtureCase })), ...fixture.matrix.map((c, i) => ({ name: `matrix[${i}]`, c }))];

describe('poolMath replays the golden fixture', () => {
  it('has the cases to replay', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
  });

  it('every fixture case reconciles with zero violations', () => {
    const failures: string[] = [];
    for (const { name, c } of cases) {
      const { quote, participants } = asManifest(c);
      const balances = checkPoolBalances(quote, participants, participants.length);
      const bad = moneyViolations(balances.violations);
      if (bad.length) failures.push(`${name}: ${bad.map((v) => v.code).join(', ')}`);
      // The identities the screen prints, asserted directly rather than only via flags.
      if (balances.recomputedGrossKobo !== c.output.gross) failures.push(`${name}: gross`);
      if (balances.recomputedNetKobo !== c.output.net) failures.push(`${name}: net`);
      if (balances.recomputedCommissionKobo !== c.output.fee) failures.push(`${name}: commission`);
    }
    expect(failures).toEqual([]);
  });

  it('adds and subtracts in integers only — never a naira float', () => {
    for (const { c } of cases) {
      const bonus = c.output.fares.reduce((n, f) => n + f.bonus, 0);
      expect(poolGrossKobo(c.input.solo, bonus)).toBe(c.output.gross);
      expect(poolNetKobo(c.output.gross, c.output.fee)).toBe(c.output.net);
      expect(Number.isInteger(c.output.gross)).toBe(true);
      expect(Number.isInteger(c.output.fee)).toBe(true);
    }
    // Division is never part of the identity check.
    expect(poolGrossKobo(1_000_000, 100_000)).toBe(1_100_000);
    expect(poolNetKobo(1_100_000, 55_000)).toBe(1_045_000);
  });

  it('reproduces the fixture half-up commission rounding, matrix[0] included', () => {
    // 219999 × 333 bps = 7325.9667 kobo-units → 7326, not floor-to-7325.
    expect(commissionAtBpsKobo(219_999, 333)).toBe(7_326);
    expect(commissionAtBpsKobo(1_000_000, 500)).toBe(50_000);
    for (const { c } of cases) {
      expect(commissionAtBpsKobo(c.output.gross, c.input.commissionBps)).toBe(c.output.fee);
    }
    // Guards: a nonsense rate is refused rather than silently priced.
    expect(commissionAtBpsKobo(1000, 20_000)).toBeNull();
    expect(commissionAtBpsKobo(1000.5, 500)).toBeNull();
  });

  it('sums only APPROVED rows into the split (fixture: pending/declined contribute zero)', () => {
    const { participants } = asManifest(fixture.quotes[1]);
    const withPending: PoolParticipantRow[] = [
      ...participants,
      { id: 'p-declined', role: 'joiner', state: 'DECLINED', shareKobo: 12345, bonusKobo: 678, dueKobo: 13023 },
      { id: 'p-withdrawn', role: 'joiner', state: 'WITHDRAWN', shareKobo: 999, bonusKobo: 0, dueKobo: 999 },
      { id: 'p-pending', role: 'joiner', state: 'PENDING' },
    ];
    const counted = splitParticipants(withPending);
    expect(counted.map((p) => p.id)).toEqual(participants.map((p) => p.id));
    const b = checkPoolBalances(fixture.quotes[1] ? asManifest(fixture.quotes[1]).quote : undefined, withPending, counted.length);
    expect(moneyViolations(b.violations)).toEqual([]);
    expect(sumKobo(withPending, 'dueKobo').counted).toBe(withPending.length);
  });

  it('flags a tampered manifest instead of nodding at it', () => {
    const { quote, participants } = asManifest(fixture.quotes[1]);
    const tampered: PoolParticipantRow[] = participants.map((p) =>
      p.role === 'joiner' ? { ...p, dueKobo: (p.dueKobo ?? 0) + 1000 } : p,
    );
    const codes = checkPoolBalances(quote, tampered, tampered.length).violations.map((v) => v.code);
    expect(codes).toContain('DUE_SUM');

    // A pool that has not locked totals yet is INCOMPLETE, never a mismatch against 0.
    // B is PENDING, so B is outside the split entirely: A still carries the whole fare.
    const openRows: PoolParticipantRow[] = [
      { id: 'a', role: 'primary', state: 'APPROVED', shareKobo: 1_000_000, bonusKobo: 0, dueKobo: 1_000_000 },
      { id: 'b', role: 'joiner', state: 'PENDING' },
    ];
    const open = checkPoolBalances({ baseFareKobo: 1_000_000, commissionBps: 500 }, openRows, 1);
    expect(open.grossKobo).toBeNull();
    expect(open.violations.map((v) => v.code)).not.toContain('DUE_SUM');
    expect(moneyViolations(open.violations)).toEqual([]);

    // And an APPROVED row with no due is reported as unknown, not summed as zero.
    const holey = checkPoolBalances(
      { baseFareKobo: 1_000_000, commissionBps: 500 },
      [
        { id: 'a', role: 'primary', state: 'APPROVED', shareKobo: 666_667, bonusKobo: 0 },
        { id: 'b', role: 'joiner', state: 'APPROVED', shareKobo: 333_333, bonusKobo: 100_000, dueKobo: 433_333 },
      ],
      2,
    );
    expect(holey.violations.map((v) => v.code)).toContain('INCOMPLETE');
    expect(holey.dueSumKobo).toBeNull();
  });

  it('keeps a missing amount unknown instead of reading it as zero', () => {
    const rows: PoolParticipantRow[] = [
      { id: 'a', role: 'primary', state: 'APPROVED', shareKobo: 600000, dueKobo: 600000 },
      { id: 'b', role: 'joiner', state: 'APPROVED', shareKobo: 400000, bonusKobo: 80000 },
    ];
    const s = sumKobo(rows, 'bonusKobo');
    expect(s.totalKobo).toBeNull();
    expect(s.missingCount).toBe(1);
    expect(poolGrossKobo(1_000_000, null)).toBeNull();
    expect(poolNetKobo(null, 5000)).toBeNull();
  });

  it('replays every poolTrace bill it carries', () => {
    const bills = fixture.poolTrace.filter((t) => t.bill);
    expect(bills.length).toBeGreaterThan(0);
    for (const t of bills) {
      const o = t.bill as FixtureCase['output'];
      // net = gross − fee, and the member bills add back to gross.
      expect(poolNetKobo(o.gross, o.fee)).toBe(o.net);
      expect(o.primary + o.fares.reduce((n, f) => n + f.due, 0)).toBe(o.gross);
      expect(o.fares.every((f) => f.bonus === Math.floor((f.initial * 2000 + 5000) / 10000))).toBe(true);
    }
  });
});
