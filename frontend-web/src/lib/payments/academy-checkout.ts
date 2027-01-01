/**
 * The one place the Film Academy builds a Paystack checkout config.
 *
 * Three screens charge an applicant: the application form (registration fee plus
 * the first tuition instalment, against a reference the server minted and priced),
 * the student dashboard (a later instalment), and the direct-enrolment panel
 * (a Signature Studio offer, charged against the reference the enrol rails
 * created). All used to hand
 * `PaystackPop.newTransaction` a card-shaped config, and the form's copy told
 * applicants "Card payment secured by Paystack". Building the config here means
 * the payment options — and the reference rule — are stated once instead of
 * drifting between the three call sites.
 */

import {
  PAYSTACK_ALL_CHANNELS,
  normalizePaystackChannels,
  type PaystackChannel,
} from './channels';
import type { PaystackTransactionConfig } from './index';

export interface AcademyCheckoutInput {
  /** NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY, already validated by the caller. */
  publicKey: string;
  email: string;
  /** Minor units (kobo) — the server's frozen quote, never a client figure. */
  amountKobo: number;
  /**
   * Reference the backend already recorded a payment intent against. Sending one
   * is what lets the webhook/reconcile sweep find the charge; an academy fee
   * reference Paystack mints itself is unfulfillable.
   */
  reference?: string | null;
  metadata?: PaystackTransactionConfig['metadata'];
  /** Narrow the options for a specific flow. Defaults to every Paystack option. */
  channels?: readonly (PaystackChannel | string)[] | null;
}

/**
 * Config for `PaystackPop.newTransaction`. Callbacks stay at the call site —
 * each screen does something different on success — but the money fields and the
 * channel list come from here.
 */
export function academyCheckoutConfig(
  input: AcademyCheckoutInput,
): Omit<PaystackTransactionConfig, 'onSuccess' | 'onCancel' | 'onError'> {
  const channels = normalizePaystackChannels(input.channels ?? PAYSTACK_ALL_CHANNELS);
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';

  return {
    key: input.publicKey,
    email: input.email,
    amount: input.amountKobo,
    currency: 'NGN',
    ...(reference ? { reference } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    ...(channels ? { channels } : {}),
  };
}
