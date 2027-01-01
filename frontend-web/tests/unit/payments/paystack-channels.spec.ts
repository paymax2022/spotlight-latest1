/**
 * Film Academy checkout must offer EVERY Paystack payment option, not just cards.
 *
 * The academy's two charge sites (registration fee + first instalment in
 * ApplyForm, tuition instalments in the dashboard) called
 * `PaystackPop.newTransaction` with no `channels` key, and the surrounding copy
 * told applicants "Card payment secured by Paystack". Paystack's InlineJS
 * contract (https://paystack.com/docs/developer-tools/inlinejs/) accepts an
 * explicit channel array —
 * `['card','bank','ussd','qr','eft','mobile_money','bank_transfer','apple_pay','google_pay']`
 * — with the documented rule that `google_pay` has to travel with `card` or the
 * transaction will not initialize at all. An empty/absent array means "show
 * whatever the integration enables", which is the fallback we keep.
 *
 * These specs pin the single source of truth both academy sites read from.
 */
import { describe, it, expect } from 'vitest';
import {
  PAYSTACK_ALL_CHANNELS,
  normalizePaystackChannels,
} from '@/src/lib/payments/channels';
import { academyCheckoutConfig } from '@/src/lib/payments/academy-checkout';

describe('Paystack channel set', () => {
  it('offers every channel the InlineJS checkout accepts', () => {
    expect([...PAYSTACK_ALL_CHANNELS].sort()).toEqual(
      [
        'card',
        'bank',
        'ussd',
        'qr',
        'eft',
        'mobile_money',
        'bank_transfer',
        'apple_pay',
        'google_pay',
      ].sort(),
    );
  });

  it('treats "no channels" as "let Paystack decide", not as "card only"', () => {
    expect(normalizePaystackChannels(undefined)).toBeUndefined();
    expect(normalizePaystackChannels(null)).toBeUndefined();
    expect(normalizePaystackChannels([])).toBeUndefined();
  });

  it('drops google_pay when card is absent, because it cannot initialize alone', () => {
    expect(normalizePaystackChannels(['google_pay', 'bank'])).toEqual(['bank']);
    expect(normalizePaystackChannels(['card', 'google_pay'])).toEqual(['card', 'google_pay']);
  });

  it('normalizes case, trims and de-duplicates', () => {
    expect(
      normalizePaystackChannels([' Card ', 'card', '', 'USSD', null as unknown as string]),
    ).toEqual(['card', 'ussd']);
  });
});

describe('Film Academy checkout config', () => {
  const base = {
    publicKey: 'pk_test_123',
    email: 'applicant@spotlight.test',
    amountKobo: 25000,
    metadata: {
      custom_fields: [
        { display_name: 'Payment Type', variable_name: 'payment_type', value: 'Film Academy Registration Fee' },
      ],
    },
  };

  it('asks Paystack for every payment option by default', () => {
    const config = academyCheckoutConfig(base);
    expect(config.channels).toEqual(PAYSTACK_ALL_CHANNELS);
    expect(config.key).toBe('pk_test_123');
    expect(config.email).toBe('applicant@spotlight.test');
    expect(config.amount).toBe(25000);
    expect(config.currency).toBe('NGN');
    expect(config.metadata).toEqual(base.metadata);
  });

  it('keeps a server-minted reference so the frozen fee intent is not orphaned', () => {
    const config = academyCheckoutConfig({ ...base, reference: 'academy-fee-abc' });
    expect(config.reference).toBe('academy-fee-abc');
  });

  it('omits the reference when the flow has no intent, instead of sending an empty string', () => {
    const config = academyCheckoutConfig({ ...base, reference: '   ' });
    expect('reference' in config).toBe(false);
  });

  it('lets a caller narrow the options without ever offering a broken pairing', () => {
    const config = academyCheckoutConfig({ ...base, channels: ['card', 'google_pay', 'bank'] });
    expect(config.channels).toEqual(['card', 'google_pay', 'bank']);

    const transferOnly = academyCheckoutConfig({ ...base, channels: ['google_pay', 'bank'] });
    expect(transferOnly.channels).toEqual(['bank']);
  });
});
