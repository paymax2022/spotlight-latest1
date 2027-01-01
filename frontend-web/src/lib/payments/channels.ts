/**
 * The Paystack payment options this app is willing to offer, in one place.
 *
 * Paystack's checkout shows a channel when the integration has it enabled, the
 * transaction currency supports it and the SDK supports it. Omitting `channels`
 * therefore means "everything the dashboard enables" — it is NOT "card only".
 * Passing the array is how a flow states its intent in code (and keeps it
 * reviewable) instead of relying on an account setting nobody can read from the
 * repo.
 *
 * The values below are the set the InlineJS integration documents
 * (https://paystack.com/docs/developer-tools/inlinejs/). `google_pay` is only
 * honoured alongside `card`: Paystack will not initialize a transaction that
 * offers Google Pay on its own, so `normalizePaystackChannels` drops it rather
 * than handing the customer a checkout that never opens.
 */

export type PaystackChannel =
  | 'card'
  | 'bank'
  | 'ussd'
  | 'qr'
  | 'eft'
  | 'mobile_money'
  | 'bank_transfer'
  | 'apple_pay'
  | 'google_pay';

/** Every channel the Paystack inline checkout accepts for an NGN charge. */
export const PAYSTACK_ALL_CHANNELS: readonly PaystackChannel[] = [
  'card',
  'bank',
  'ussd',
  'qr',
  'eft',
  'mobile_money',
  'bank_transfer',
  'apple_pay',
  'google_pay',
];

/**
 * Clean a caller-supplied channel list.
 *
 * Returns `undefined` for nothing / blank / empty, which the SDK reads as
 * "offer whatever this integration enables". Trims, lower-cases and
 * de-duplicates, and enforces the documented Google Pay pairing.
 */
export function normalizePaystackChannels(
  channels?: readonly (string | null | undefined)[] | null,
): PaystackChannel[] | undefined {
  if (!channels || channels.length === 0) return undefined;

  const seen: PaystackChannel[] = [];
  for (const raw of channels) {
    const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!value) continue;
    if (isPaystackChannel(value) && !seen.includes(value)) seen.push(value);
  }

  if (seen.includes('google_pay') && !seen.includes('card')) {
    return seen.filter((channel) => channel !== 'google_pay');
  }

  return seen.length > 0 ? seen : undefined;
}

function isPaystackChannel(value: string): value is PaystackChannel {
  return (PAYSTACK_ALL_CHANNELS as readonly string[]).includes(value);
}
