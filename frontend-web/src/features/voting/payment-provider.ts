/**
 * One source of truth for which payment rails this platform can actually execute.
 *
 * Two columns are named `payment_provider` and they do NOT describe the same set:
 *
 * - `voting_settings.payment_provider` is CHECK-constrained to
 *   `('paystack','flutterwave','monnify','squad')`
 *   (`supabase/migrations/20260602100000_universal_voting_engine.sql:39-40`), but only
 *   Paystack has an implementation: `src/server/voting/paid-vote.service.ts:122` calls
 *   `initializePaystackPayment` regardless of what the row says, and `:102` then stamps
 *   that label onto every `vote_transactions` row it creates. So the extra three names in the
 *   CHECK are legacy, not routes. `app/api/admin/voting/settings/route.ts` refuses them at
 *   the write boundary (defect D11) — a type alone cannot, because `request.json()` is
 *   unvalidated.
 * - `vote_transactions.payment_provider` has **no CHECK constraint**, and the API writes
 *   two values into it today: the settings rail (`'paystack'`) and `'wallet'` for
 *   wallet-funded votes (`app/api/votes/paid/wallet/route.ts:156`,
 *   `src/server/voting-bridge/wallet-credit.ts:113`). Historical rows can still carry any
 *   of the four names above.
 *
 * Before this file existed, one union served both columns, which was wrong in both
 * directions: it listed rails the settings write must refuse, and it omitted `'wallet'`
 * that a live writer produces.
 */

/** The rails with an adapter behind them. The 400 message on the settings route renders this set. */
export const IMPLEMENTABLE_PAYMENT_PROVIDERS = ['paystack'] as const;

/** What `voting_settings.payment_provider` may be set to through the BFF. */
export type SettingsPaymentProvider = (typeof IMPLEMENTABLE_PAYMENT_PROVIDERS)[number];

/**
 * What a `vote_transactions.payment_provider` row can hold: the live rails, the wallet
 * rail, and the legacy labels that pre-date the Monnify removal (2026-12-02). Reads only —
 * nothing writes the legacy names any more.
 */
export type TransactionPaymentProvider =
  | SettingsPaymentProvider
  | 'wallet'
  | 'flutterwave'
  | 'monnify'
  | 'squad';

/**
 * Reads a settings row as the rail that will actually run. A legacy `voting_settings` row
 * can still hold `'monnify'` (the CHECK admits it, and only the write boundary added in
 * D11 refuses it going forward), while `paid-vote.service.ts:122` will charge Paystack for
 * it either way — so a reader that passed the stored label through would report a rail that
 * never handled the money. Anything outside the implementable set normalises to the rail
 * that does.
 */
export function toSettingsPaymentProvider(value: unknown): SettingsPaymentProvider {
  return (IMPLEMENTABLE_PAYMENT_PROVIDERS as readonly unknown[]).includes(value)
    ? (value as SettingsPaymentProvider)
    : 'paystack';
}
