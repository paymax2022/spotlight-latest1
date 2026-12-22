/**
 * Pool arithmetic — integer kobo, and nothing else.
 *
 * WHAT THIS IS FOR: the admin review screen shows the server's locked totals beside a
 * reconciliation of the manifest it was given, so an operator can see whether the pool
 * row and the participant rows agree. It is a CHECK on the numbers the API returned,
 * never a second definition of them:
 *
 *   • the platform's commission comes from `platformFeeKobo`
 *     (backend/internal/transport/service.go, tier table `driver_tiers.commission_bps`)
 *     and the shares from the Go `pooling` package. Design D-11
 *     forbids a second implementation of that arithmetic anywhere else, and D-15 forbids
 *     a pooling-specific leg function. Nothing here allocates a share.
 *   • every quantity in and out is an integer kobo (or metres/bps). No float, no
 *     `BalanceNaira`, no rounding helper — the only division is the exact basis-point
 *     step below, done with integer arithmetic.
 *
 * THE THREE IDENTITIES THE SCREEN PRINTS (design §5 + the migration CHECKs):
 *   gross            = fare_kobo + Σ bonuses          (trip_pools_gross_ck, :91)
 *   net              = gross − commission_locked     (trip_pools_net_ck, :92-93)
 *   commission_locked = the platform's cut of gross   (quote.commissionKobo)
 * and the two totals the screen must keep APART:
 *   reserved_kobo    = a reservation RECORD on the pool row (`trip_pools.reserved_kobo`,
 *                      whose own DDL comment calls it "a per-pool reservation RECORD for
 *                      the delta rule") — the
 *                      delta rule's memory and support traceability. NOT a wallet
 *                      balance, NOT money the platform has taken.
 *
 * UNKNOWNS: a null/absent amount stays null all the way through and renders "—".
 * Treating "the server did not say" as 0 would make an unread pool look settled.
 */
import type { PoolParticipantRow, PoolQuote } from '@/types/poolingAdmin';

/** Amounts that count toward the split: only APPROVED members (brief §40-§42). */
export function splitParticipants(participants: PoolParticipantRow[]): PoolParticipantRow[] {
  return participants.filter((p) => p.state === 'APPROVED');
}

type KoboField = keyof Pick<
  PoolParticipantRow,
  'initialKobo' | 'shareKobo' | 'bonusKobo' | 'dueKobo'
>;

export type KoboSum = {
  /** null when any counted row was missing the field — "unknown", not 0. */
  totalKobo: number | null;
  missingCount: number;
  counted: number;
};

/** Integer sum over one kobo column of the given rows. */
export function sumKobo(rows: PoolParticipantRow[], field: KoboField): KoboSum {
  let total = 0;
  let missing = 0;
  for (const r of rows) {
    const v = r[field];
    if (typeof v === 'number' && Number.isFinite(v)) total += v;
    else missing += 1;
  }
  return { totalKobo: missing === 0 ? total : null, missingCount: missing, counted: rows.length };
}

/** gross = F + Σ bonuses. Null when either side is unknown. */
export function poolGrossKobo(fareKobo: number | null | undefined, bonusSumKobo: number | null): number | null {
  if (typeof fareKobo !== 'number' || bonusSumKobo === null) return null;
  return fareKobo + bonusSumKobo;
}

/** net = gross − commission_locked (the exact shape of trip_pools_net_ck). */
export function poolNetKobo(grossKobo: number | null, commissionLockedKobo: number | null): number | null {
  if (grossKobo === null || commissionLockedKobo === null) return null;
  return grossKobo - commissionLockedKobo;
}

/**
 * gross × bps, half-up, in integers: floor((gross*bps + 5000) / 10000).
 *
 * Reproduced from the oracle, not guessed: all 20 `quotes[]` + `matrix[]` cases in
 * contracts/fixtures/ride-pooling-golden.json satisfy it (poolMath.golden.test.ts),
 * including matrix[0] where gross 219999 at 333 bps gives 7326, not 7325.
 *
 * Used ONLY to flag a divergence from the server's `commissionKobo`. The server's tier
 * table (`platformFeeKobo`) is the authority and may legitimately differ from a flat bps
 * read, so a mismatch is reported as a check, never corrected here.
 */
export function commissionAtBpsKobo(grossKobo: number, commissionBps: number): number | null {
  if (!Number.isInteger(grossKobo) || !Number.isInteger(commissionBps)) return null;
  if (grossKobo < 0 || commissionBps < 0 || commissionBps > 10_000) return null;
  const scaled = grossKobo * commissionBps; // <= ~1e13 for any real fare: far inside int53
  if (!Number.isSafeInteger(scaled)) return null;
  return Math.floor((scaled + 5_000) / 10_000);
}

export type PoolInvariantCode =
  | 'SHARE_SUM'
  | 'GROSS'
  | 'DUE_SUM'
  | 'NET'
  | 'COMMISSION'
  | 'PRIMARY_BONUS'
  | 'DUE_NONPOSITIVE'
  | 'SEATS_TAKEN'
  | 'INCOMPLETE';

export type PoolInvariantViolation = {
  code: PoolInvariantCode;
  message: string;
  expectedKobo?: number | null;
  actualKobo?: number | null;
};

export type PoolBalances = {
  fareKobo: number | null;
  /** Σ shareKobo over APPROVED rows (the fixture calls this `base`). */
  shareSumKobo: number | null;
  bonusSumKobo: number | null;
  dueSumKobo: number | null;
  /** primary row's share — the fixture's `primary`. */
  primaryShareKobo: number | null;
  grossKobo: number | null;
  commissionLockedKobo: number | null;
  reservedKobo: number | null;
  netKobo: number | null;
  recomputedGrossKobo: number | null;
  recomputedNetKobo: number | null;
  recomputedCommissionKobo: number | null;
  violations: PoolInvariantViolation[];
};

/**
 * Reconcile a pool's money block against its manifest.
 *
 * `quote` is the server's answer; `participants` are the manifest rows. A null quote
 * field means the pool has not locked totals yet (state OPEN — trip_pools_locked_totals_ck
 * only requires them from CONFIRMED onwards), which is reported as `INCOMPLETE`
 * rather than as a mismatch.
 */
export function checkPoolBalances(
  quote: PoolQuote | undefined,
  participants: PoolParticipantRow[],
  seatsTaken?: number | null,
): PoolBalances {
  const q = quote ?? {};
  const approved = splitParticipants(participants);
  const primary = participants.find((p) => p.role === 'primary');

  const shares = sumKobo(approved, 'shareKobo');
  const bonuses = sumKobo(approved, 'bonusKobo');
  const dues = sumKobo(approved, 'dueKobo');

  const fareKobo = typeof q.baseFareKobo === 'number' ? q.baseFareKobo : null;
  const grossKobo = typeof q.grossKobo === 'number' ? q.grossKobo : null;
  const commissionLockedKobo = typeof q.commissionKobo === 'number' ? q.commissionKobo : null;
  const reservedKobo = typeof q.reservedKobo === 'number' ? q.reservedKobo : null;
  const netKobo = typeof q.netKobo === 'number' ? q.netKobo : null;
  const primaryShareKobo = typeof primary?.shareKobo === 'number' ? primary.shareKobo : null;

  const recomputedGrossKobo = poolGrossKobo(fareKobo, bonuses.totalKobo);
  const recomputedNetKobo = poolNetKobo(grossKobo, commissionLockedKobo);
  const recomputedCommissionKobo =
    grossKobo !== null && typeof q.commissionBps === 'number'
      ? commissionAtBpsKobo(grossKobo, q.commissionBps)
      : null;

  const violations: PoolInvariantViolation[] = [];
  const push = (v: PoolInvariantViolation) => violations.push(v);

  // A manifest with holes cannot be reconciled. Say which field is missing rather
  // than silently summing it as zero.
  for (const [label, s] of [
    ['share', shares],
    ['bonus', bonuses],
    ['due', dues],
  ] as const) {
    if (s.missingCount > 0) {
      push({
        code: 'INCOMPLETE',
        message: `${s.missingCount} of ${s.counted} approved participant row(s) have no ${label} amount — the ${label} total is unknown, not zero.`,
      });
    }
  }

  // Invariant 1: the whole split adds back to the quoted fare. The fixture states it as
  // "primary + sum(fares[].base) === solo" because its `fares[]` omits A; the admin
  // manifest has one row per member INCLUDING A, so the same fact is Σ share === F.
  if (primaryShareKobo !== null && shares.totalKobo !== null && fareKobo !== null) {
    if (shares.totalKobo !== fareKobo) {
      push({
        code: 'SHARE_SUM',
        message: 'Shares do not add back to the quoted fare: Σ share ≠ fare_kobo.',
        expectedKobo: fareKobo,
        actualKobo: shares.totalKobo,
      });
    }
  }

  // Invariant 2: gross === F + Σ bonuses (trip_pools_gross_ck).
  if (grossKobo !== null && recomputedGrossKobo !== null && grossKobo !== recomputedGrossKobo) {
    push({
      code: 'GROSS',
      message: 'Locked gross ≠ fare_kobo + Σ bonuses.',
      expectedKobo: recomputedGrossKobo,
      actualKobo: grossKobo,
    });
  }

  // Invariant 3: Σ due === gross (fixture meta: "gross === primary + sum(fares[].due)";
  // A's row carries A's due, so over the full manifest it is the same statement).
  if (grossKobo !== null && dues.totalKobo !== null && dues.totalKobo !== grossKobo) {
    push({
      code: 'DUE_SUM',
      message: 'Locked gross ≠ Σ due across the approved manifest.',
      expectedKobo: grossKobo,
      actualKobo: dues.totalKobo,
    });
  }

  // Invariant 4: net === gross − commission_locked (trip_pools_net_ck).
  if (netKobo !== null && recomputedNetKobo !== null && netKobo !== recomputedNetKobo) {
    push({
      code: 'NET',
      message: 'Locked net ≠ gross − commission_locked.',
      expectedKobo: recomputedNetKobo,
      actualKobo: netKobo,
    });
  }

  // The tier check: informational, because platformFeeKobo may read a tier table.
  if (commissionLockedKobo !== null && recomputedCommissionKobo !== null
      && commissionLockedKobo !== recomputedCommissionKobo) {
    push({
      code: 'COMMISSION',
      message: 'Locked commission ≠ gross × commission_bps (half-up). Fine if a tier table priced it; worth reading beside the tier.',
      expectedKobo: recomputedCommissionKobo,
      actualKobo: commissionLockedKobo,
    });
  }

  // Invariant 5: A's bonus is always 0 (brief §52-§54; trip_pool_participants_bonus_ck).
  if (primary && typeof primary.bonusKobo === 'number' && primary.bonusKobo !== 0) {
    push({
      code: 'PRIMARY_BONUS',
      message: 'The primary participant carries a bonus — the rule says A never pays one.',
      expectedKobo: 0,
      actualKobo: primary.bonusKobo,
    });
  }

  // due_kobo > 0 for every approved row (trip_pool_participants_positive_ck).
  const badDue = approved.filter((p) => typeof p.dueKobo === 'number' && p.dueKobo <= 0);
  if (badDue.length) {
    push({
      code: 'DUE_NONPOSITIVE',
      message: `${badDue.length} approved participant row(s) have due_kobo ≤ 0, which the table CHECK forbids.`,
    });
  }

  // seats_taken counts APPROVED members only (Pool.seatsTaken description).
  if (typeof seatsTaken === 'number' && Number.isFinite(seatsTaken) && seatsTaken !== approved.length) {
    push({
      code: 'SEATS_TAKEN',
      message: 'seats_taken disagrees with the number of APPROVED participant rows.',
      expectedKobo: approved.length,
      actualKobo: seatsTaken,
    });
  }

  return {
    fareKobo,
    shareSumKobo: shares.totalKobo,
    bonusSumKobo: bonuses.totalKobo,
    dueSumKobo: dues.totalKobo,
    primaryShareKobo,
    grossKobo,
    commissionLockedKobo,
    reservedKobo,
    netKobo,
    recomputedGrossKobo,
    recomputedNetKobo,
    recomputedCommissionKobo,
    violations,
  };
}

/** Money-only violations — the ones an operator must act on. */
export function moneyViolations(v: PoolInvariantViolation[]): PoolInvariantViolation[] {
  return v.filter((x) => x.code !== 'INCOMPLETE');
}
