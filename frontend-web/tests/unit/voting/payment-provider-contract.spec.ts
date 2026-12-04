/**
 * The two `payment_provider` columns are not the same set, and one TypeScript union
 * documented both — wrongly, in opposite directions on each side.
 *
 *   voting_settings.payment_provider  has a CHECK (migration
 *                                     20260602100000_universal_voting_engine.sql:39-40)
 *                                     admitting 4 values, but only ONE of them has an
 *                                     adapter, and the admin route now refuses the other
 *                                     three (landed 37c3ded07).
 *   vote_transactions.payment_provider has NO CHECK and legitimately holds 'wallet',
 *                                     which the old shared union forbade — so the wallet
 *                                     rails (`app/api/votes/paid/wallet/route.ts:156`,
 *                                     `src/server/voting/wallet-credit.ts:113`) wrote a
 *                                     value its own type said was impossible.
 *
 * `src/features/voting/payment-provider.ts` is the single source: a tuple for the
 * implementable rail set, one type per column, and a normalizer for reading legacy rows.
 * These tests pin the semantics AND the structure — a guard that reads a copy of the
 * allowlist can drift from the union it is supposed to enforce, which is the defect this
 * module removes. `settings-contest-sync.spec.ts` covers the route's runtime 400s; this
 * file covers the contract those 400s are derived from.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  IMPLEMENTABLE_PAYMENT_PROVIDERS,
  toSettingsPaymentProvider,
} from '@/src/features/voting/payment-provider';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

describe('payment-provider -> the implementable rail set', () => {
  it('is exactly paystack, so any new adapter is a deliberate, visible change', () => {
    expect(IMPLEMENTABLE_PAYMENT_PROVIDERS).toEqual(['paystack']);
  });

  it('passes the only implemented rail through untouched', () => {
    expect(toSettingsPaymentProvider('paystack')).toBe('paystack');
  });

  // The CHECK admits these three; none has an adapter, and `paid-vote.service.ts:122`
  // charges Paystack whatever the row claims. A legacy row must not be able to make the
  // served config name a rail that cannot take money.
  it.each(['monnify', 'flutterwave', 'squad', 'PAYSTACK', 'paystack ', 'wallet'])(
    'normalises the unimplementable settings value %p to paystack',
    (value) => {
      expect(toSettingsPaymentProvider(value)).toBe('paystack');
    },
  );

  it.each([null, undefined, 42, {}, [], true])(
    'normalises the non-string settings value %p to paystack',
    (value) => {
      expect(toSettingsPaymentProvider(value)).toBe('paystack');
    },
  );
});

describe('payment-provider -> one source of truth, not two copies', () => {
  it('types.ts declares no provider union of its own any more', () => {
    const src = read('src/features/voting/types.ts');

    // The retired alias, and the legacy literals that used to live in it.
    expect(src).not.toMatch(/export type PaymentProvider\s*=/);
    expect(src).not.toContain("'monnify'");
    expect(src).not.toContain("'flutterwave'");
    // It takes both types from the shared module instead.
    expect(src).toMatch(/import type \{[^}]*SettingsPaymentProvider[^}]*\} from '\.\/payment-provider'/);
    expect(src).toContain('paymentProvider: SettingsPaymentProvider;'); // VotingSettings
    expect(src).toContain('paymentProvider: TransactionPaymentProvider;'); // VoteTransaction
  });

  it('the D11 route guard imports the shared tuple rather than restating it', () => {
    const src = read('app/api/admin/voting/settings/route.ts');

    expect(src).toContain('IMPLEMENTABLE_PAYMENT_PROVIDERS');
    expect(src).toMatch(/from '@\/src\/features\/voting\/payment-provider'/);
    // A local copy is exactly the drift this removes: an inline array of literals.
    expect(src).not.toMatch(/const IMPLEMENTABLE_PAYMENT_PROVIDERS[^=\n]*=\s*\[/);
  });

  it('the settings reader normalises through the shared helper, not a blind cast', () => {
    const src = read('src/server/voting/free-vote.service.ts');

    expect(src).toContain('toSettingsPaymentProvider(row.payment_provider)');
    expect(src).not.toMatch(/paymentProvider:\s*\(row\.payment_provider as string\)/);
  });
});
