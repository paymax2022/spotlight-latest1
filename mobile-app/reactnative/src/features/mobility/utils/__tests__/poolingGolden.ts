// Shared loader for the pooling tests. NOT a *.test.ts file, so `node --test`
// does not run it — the behaviour tests import it and replay the same
// contract fixture the Go (WP-A) and admin (WP-F) suites replay.
//
// Everything here is a copy of a fixture integer into the JSON shape the live
// backend sends. There is no arithmetic in this file on purpose: if a builder
// had to compute a number, the client would be doing the server's job.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PoolQuote } from '../../types/pooling.ts';

const here = dirname(fileURLToPath(import.meta.url));
// .../mobile-app/reactnative/src/features/mobility/utils/__tests__ -> repo root
const repoRoot = resolve(here, '..', '..', '..', '..', '..', '..', '..');
export const goldenPath = join(repoRoot, 'contracts', 'fixtures', 'ride-pooling-golden.json');

export interface GoldenFare {
  id?: string;
  initial: number;
  base: number;
  bonus: number;
  due: number;
}
export interface GoldenInput {
  solo: number;
  length: number;
  commissionBps: number;
  riders: { start: number; end: number }[];
}
export interface GoldenBill {
  primary: number;
  fares: GoldenFare[];
  gross: number;
  fee: number;
  net: number;
}
export interface GoldenCase {
  name?: string;
  input: GoldenInput;
  output: GoldenBill;
}
export interface GoldenTraceStep {
  step: string;
  state: string;
  bill?: GoldenBill;
  preview?: GoldenFare & { id: string };
  held?: number;
  seatsHeld?: number;
  offerVisible?: boolean;
  joinVisible?: boolean;
  [k: string]: unknown;
}
export interface Golden {
  quotes: GoldenCase[];
  matrix: GoldenCase[];
  poolTrace: GoldenTraceStep[];
  withdrawal: Record<string, number>;
  rejections: unknown;
}

export function loadGolden(): Golden {
  return JSON.parse(readFileSync(goldenPath, 'utf8')) as Golden;
}

export const golden = loadGolden();

/** `quotes` + `matrix`, each with a label that survives a fixture edit. */
export function allCases(): { label: string; c: GoldenCase }[] {
  return [
    ...golden.quotes.map((c) => ({ label: c.name ?? 'quote', c })),
    ...golden.matrix.map((c, i) => ({ label: `matrix#${i}`, c })),
  ];
}

const at = (riders: GoldenInput['riders'], i: number) => riders[i] ?? { start: 0, end: 0 };

/**
 * The pool read the server returns for this allocation, field for field.
 *
 * `soloReferenceKobo` models the POOL READ as WP-A implements it: the host's own
 * solo fare (F), sent once per quote. The joiner's own same-leg price is their
 * `initialKobo`, which is why `toDisclosure` prefers that one — see
 * /tmp/ride/requests/wpE-invites-and-solo-reference.md.
 */
export function quoteFor(c: GoldenCase): PoolQuote {
  const solo = c.input.solo;
  return {
    baseFareKobo: solo,
    routeLengthM: c.input.length,
    grossKobo: c.output.gross,
    commissionBps: c.input.commissionBps,
    commissionTier: 'standard',
    commissionKobo: c.output.fee,
    reservedKobo: c.output.fee,
    netKobo: c.output.net,
    primaryDueKobo: c.output.primary,
    joinerDueKobo: c.output.fares.map((f) => f.due),
    soloReferenceKobo: solo,
    checksum: c.name ?? 'golden',
    participants: [
      {
        id: 'p-a',
        riderId: 'rider-a',
        displayName: 'A',
        initials: 'A',
        role: 'primary',
        state: 'APPROVED',
        pickupM: 0,
        dropoffM: c.input.length,
        travelledM: c.input.length,
        pickupArea: 'Lekki Phase 1',
        dropoffArea: 'Ikeja GRA',
        initialKobo: solo,
        shareKobo: c.output.primary,
        bonusKobo: 0,
        dueKobo: c.output.primary,
        authorisedMaxKobo: solo,
        paymentMethod: 'wallet',
        joinedAt: '2026-12-21T00:00:00Z',
      },
      ...c.output.fares.map((f, i) => ({
        id: `p-${f.id ?? `rider-${i + 1}`}`,
        displayName: f.id ?? `R${i + 1}`,
        initials: (f.id ?? 'R').slice(0, 1),
        role: 'joiner' as const,
        state: 'APPROVED' as const,
        pickupM: at(c.input.riders, i).start,
        dropoffM: at(c.input.riders, i).end,
        travelledM: 0,
        pickupArea: 'Yaba',
        dropoffArea: 'Surulere',
        initialKobo: f.initial,
        shareKobo: f.base,
        bonusKobo: f.bonus,
        dueKobo: f.due,
        authorisedMaxKobo: f.initial,
        paymentMethod: 'wallet' as const,
        joinedAt: '2026-12-21T00:00:00Z',
      })),
    ],
  };
}

/** The join-preview response for the prospective (last) joiner of a case. */
export function previewFor(c: GoldenCase) {
  const q = quoteFor(c);
  const last = c.output.fares[c.output.fares.length - 1];
  const me = q.participants[q.participants.length - 1];
  return { quote: q, meId: me.id, preview: last };
}

/**
 * A `poolTrace` step carries only the bill, plus what the server had actually
 * managed to hold at that moment. Those are different numbers — `created` has a
 * 50000 commission and 0 held, because the driver had not accepted sharing yet —
 * so `held` is passed in rather than assumed to equal the fee.
 */
export function billQuote(
  bill: GoldenBill,
  soloReference: number,
  label: string,
  held: number = bill.fee,
): PoolQuote {
  return {
    baseFareKobo: soloReference,
    routeLengthM: 10_000,
    grossKobo: bill.gross,
    commissionBps: 500,
    commissionTier: 'standard',
    commissionKobo: bill.fee,
    reservedKobo: held,
    netKobo: bill.net,
    primaryDueKobo: bill.primary,
    joinerDueKobo: bill.fares.map((f) => f.due),
    soloReferenceKobo: soloReference,
    checksum: label,
    participants: [
      {
        id: 'p-a',
        displayName: 'A',
        initials: 'A',
        role: 'primary',
        state: 'APPROVED',
        pickupM: 0,
        dropoffM: 10_000,
        travelledM: 10_000,
        pickupArea: 'Lekki Phase 1',
        dropoffArea: 'Ikeja GRA',
        initialKobo: soloReference,
        shareKobo: bill.primary,
        bonusKobo: 0,
        dueKobo: bill.primary,
        authorisedMaxKobo: soloReference,
        paymentMethod: 'wallet',
        joinedAt: '2026-12-21T00:00:00Z',
      },
      ...bill.fares.map((f, i) => ({
        id: `p-${f.id ?? `rider-${i + 1}`}`,
        displayName: f.id ?? `R${i + 1}`,
        initials: (f.id ?? 'R').slice(0, 1),
        role: 'joiner' as const,
        state: 'APPROVED' as const,
        pickupM: 0,
        dropoffM: 5_000,
        travelledM: 5_000,
        pickupArea: 'Yaba',
        dropoffArea: 'Surulere',
        initialKobo: f.initial,
        shareKobo: f.base,
        bonusKobo: f.bonus,
        dueKobo: f.due,
        authorisedMaxKobo: f.initial,
        paymentMethod: 'wallet' as const,
        joinedAt: '2026-12-21T00:00:00Z',
      })),
    ],
  };
}

/** An axios-shaped rejection, i.e. what the api layer actually hands the hooks. */
export function httpError(status: number, code: string, message: string, currentVersion?: number) {
  return { response: { status, data: { error: message, code, currentVersion } } };
}
