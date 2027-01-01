// A DIRECT Paystack charge for a purchase amount — NOT a wallet top-up. The
// caller pays the exact amount on the Paystack gateway and runs its own
// fulfilment (e.g. placeOrder) on the success callback.
//   web    → js.paystack.co/v2 inline `PaystackPop` (see usePaystackGateway.tsx)
//   native → the same inline JS inside a react-native-webview (…native.tsx)
// Both read the public key from EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY (the same
// pk_test_… used by the web app's NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY).
// NOTE: a client success callback is not proof of payment. Production must
// confirm server-side via the Paystack webhook before final fulfilment.

import type React from 'react';

export const PAYSTACK_PUBLIC_KEY = process.env.EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY ?? '';

/**
 * Which Paystack account mode a publishable key belongs to. Deliberately a
 * prefix reading and nothing more: the key body is never returned, compared or
 * logged, so every message built from this class is safe to print in a build
 * log.
 *
 * What this DOES do (IM-5 rewrite, final-review round): any `pk_live_`/`pk_test_`
 * with a non-empty body classifies as that mode — so a shaped placeholder copied
 * from `.env.example` (`pk_test_xxx`) reads 'test' here, and only a blank value,
 * the bare prefix (`pk_test_`) or a prefix-less string (`CHANGE_ME`, a stray `sk_`
 * secret key) reads 'unrecognised'. The web storefront guard
 * (`frontend-web/src/lib/payments/paystackKey.ts`, `isUsablePublishableKey`) is
 * deliberately STRICTER: it additionally refuses filler-shaped bodies. That
 * divergence is a ruling, not an accident — this classifier names a mode for
 * build-log messages, it does not gate a checkout — but aligning the two planes
 * under one parity rule is filed as debt.
 */
export type PaystackKeyClass = 'live' | 'test' | 'missing' | 'unrecognised';

export function paystackKeyClass(
  key: string | null | undefined,
): PaystackKeyClass {
  const value = (key ?? '').trim();
  if (!value) return 'missing';
  // The prefix alone is not a key: `pk_test_` (empty body) is what a half-filled
  // `.env` looks like, and classifying it as a usable test key would let a
  // placeholder clear the build gate.
  if (value.length > 'pk_live_'.length && value.startsWith('pk_live_')) return 'live';
  if (value.length > 'pk_test_'.length && value.startsWith('pk_test_')) return 'test';
  return 'unrecognised';
}

/** Builds whose Paystack key must be a live one. `prod` is included so a
 *  short-form plane name cannot dodge the check by being unrecognised. */
const PRODUCTION_ENVS = new Set(['production', 'prod']);

/**
 * The mode interlock (D4): Expo bakes EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY at build
 * time from the machine's `.env.<NODE_ENV>`, so the key a store binary carries is
 * decided by a file that is gitignored and invisible to review. Two failure
 * directions are worth blocking:
 *
 *   production build + test/absent key → every card attempt in the released app
 *     dies at Paystack (or worse, succeeds against a test account the server
 *     cannot verify with its live secret), and nothing in the build log says so.
 *   staging/dev build + live key → a tester's ₦10 purchase is real money in the
 *     live merchant account, and QA traffic pollutes production settlements.
 *
 * Returns null when the pairing is safe, otherwise a message that names the
 * offending CLASS and the fix — never the key. Off-production, an absent key is
 * not reported: open() already fails closed with its own clearer message, and
 * developers who do not exercise payments must stay able to build.
 */
export function paystackKeyMismatch(
  key: string | null | undefined,
  appEnv: string | null | undefined,
): string | null {
  const isProduction = PRODUCTION_ENVS.has((appEnv ?? '').trim().toLowerCase());
  const klass = paystackKeyClass(key);
  if (isProduction) {
    if (klass === 'live') return null;
    if (klass === 'missing') {
      return (
        'EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY was not baked into this production build, so card ' +
        'payments cannot open. Set the LIVE publishable key in .env.production (or the EAS ' +
        'production variables) and rebuild.'
      );
    }
    return (
      `This production build was packaged with a ${klass} key` +
      (klass === 'test'
        ? ' (prefix pk_test_, i.e. Paystack test mode)'
        : ' (unrecognised — neither a pk_live_ nor a pk_test_ publishable key)') +
      ', so live card payments will fail at the gateway. Set the LIVE publishable key in ' +
      '.env.production (or the EAS production variables) and rebuild.'
    );
  }
  if (klass === 'live') {
    return (
      'This ' +
      (appEnv || 'non-production') +
      ' build was packaged with a pk_live_ (LIVE) Paystack key, so every test purchase would move ' +
      'real money into the live merchant account. Use the pk_test_ publishable key for this plane.'
    );
  }
  return null;
}

export interface PaystackMetaField {
  display_name: string;
  variable_name: string;
  value: string;
}

/**
 * Payment options the Paystack inline checkout accepts. Passing none of these is
 * deliberately allowed: omitted `channels` means Paystack offers everything
 * enabled on the integration. Note the documented pairing rule — Google Pay
 * never initializes on its own, so `buildPaystackChargePayload` drops it unless
 * `card` travels with it.
 */
export const PAYSTACK_ALL_CHANNELS = [
  'card',
  'bank',
  'ussd',
  'qr',
  'eft',
  'mobile_money',
  'bank_transfer',
  'apple_pay',
  'google_pay',
] as const;

export type PaystackChannel = (typeof PAYSTACK_ALL_CHANNELS)[number];

/**
 * Clean a caller-supplied channel list. Returns undefined for nothing/blank/empty
 * so the SDK falls back to the integration's own enabled channels.
 */
export function normalizePaystackChannels(
  channels?: readonly (PaystackChannel | string | null | undefined)[] | null,
): PaystackChannel[] | undefined {
  if (!channels || channels.length === 0) return undefined;
  const known = PAYSTACK_ALL_CHANNELS as readonly string[];
  const seen: PaystackChannel[] = [];
  for (const raw of channels) {
    const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!value || !known.includes(value)) continue;
    if (!seen.includes(value as PaystackChannel)) seen.push(value as PaystackChannel);
  }
  if (seen.includes('google_pay') && !seen.includes('card')) {
    return seen.filter((c) => c !== 'google_pay');
  }
  return seen.length > 0 ? seen : undefined;
}

export interface PaystackChargeArgs {
  /** Customer email — Paystack requires it to open a transaction. */
  email: string;
  /** Amount in kobo (integer minor units). */
  amountKobo: number;
  /**
   * What is being paid for, e.g. 'food_order' | 'vote_purchase'. Sent in
   * metadata.domain so the Paystack webhook can route/reconcile the charge.
   */
  domain: string;
  /** Optional idempotent reference; one is generated when omitted. */
  reference?: string;
  /**
   * When set, the SDK RESUMES a transaction already created server-side via the
   * Paystack Initialize API (`resumeTransaction(accessCode)`) instead of opening
   * a fresh client-initialized one (`newTransaction`). Use this for flows where
   * the server owns the transaction (wallet top-up, bills, registration): the
   * server keeps the Idempotency-Key + ledger authority and the client only
   * completes the checkout. Obtain it from the initialize response's
   * authorization_url via `extractAccessCode`.
   */
  accessCode?: string;
  metadataFields?: PaystackMetaField[];
  /**
   * Payment options to show on the checkout (e.g. `PAYSTACK_ALL_CHANNELS` for the
   * Film Academy). Omitted = Paystack offers whatever the integration enables.
   * Server-owned transactions (an `accessCode`) ignore this: their channels were
   * fixed when the backend initialized them.
   */
  channels?: readonly (PaystackChannel | string)[];
  onSuccess: (reference: string) => void;
  onCancel?: () => void;
  onError?: (message: string) => void;
}

/**
 * Pull the Paystack access code out of an Initialize response's
 * `authorization_url`. Paystack returns `https://checkout.paystack.com/<code>`;
 * the access code is the last path segment. Returns null for empty, malformed,
 * or non-Paystack URLs so callers can fail safely.
 */
export function extractAccessCode(authorizationUrl: string): string | null {
  if (!authorizationUrl || typeof authorizationUrl !== 'string') return null;
  const noProto = authorizationUrl.replace(/^[a-z]+:\/\//i, '');
  const [pathPart] = noProto.split(/[?#]/);
  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length < 2) return null; // need host + at least one path segment
  const host = segments[0].toLowerCase();
  if (!host.includes('paystack.')) return null; // only Paystack checkout URLs
  const code = segments[segments.length - 1].trim();
  return code.length > 0 ? code : null;
}

/**
 * Metadata sent with every gateway charge. `purpose: 'paymax_gateway'` is the
 * marker the server webhook (gateway-handler.ts) matches on to claim, verify and
 * record the charge; `domain` tells it which flow it belongs to.
 */
export function buildPaystackMetadata(args: PaystackChargeArgs): Record<string, unknown> {
  return {
    purpose: 'paymax_gateway',
    domain: args.domain,
    ...(args.metadataFields ? { custom_fields: args.metadataFields } : {}),
  };
}

/**
 * The object handed to `PaystackPop.newTransaction` — built ONCE so the web popup
 * (usePaystackGateway.tsx) and the native WebView (usePaystackGateway.native.tsx)
 * cannot offer different payment options for the same charge. Callbacks are added
 * by each platform; they are functions and do not survive JSON serialization.
 */
export function buildPaystackChargePayload(args: PaystackChargeArgs): Record<string, unknown> {
  const reference = (args.reference ?? '').trim();
  const channels = normalizePaystackChannels(args.channels);
  return {
    key: PAYSTACK_PUBLIC_KEY,
    email: args.email,
    amount: Math.round(args.amountKobo), // kobo
    currency: 'NGN',
    ...(reference ? { reference } : {}),
    ...(channels ? { channels } : {}),
    metadata: buildPaystackMetadata(args),
  };
}

export interface PaystackGatewayController {
  /** Open the Paystack gateway for a charge. */
  open: (args: PaystackChargeArgs) => void;
  /**
   * Render once near the pay button. On native this hosts the checkout WebView;
   * on web it renders nothing (the SDK opens its own popup).
   */
  Sheet: React.FC;
}
