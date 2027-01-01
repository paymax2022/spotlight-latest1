// frontend-web/tests/unit/academy-direct/panel-direct.spec.ts
//
// Unit coverage for the pure helpers the inline web enrolment panel leans on
// for its money path (spec §6 / brief Task 10-12). These are exported from
// DirectEnrolPanel.tsx precisely so the key guard and the §8 copy table can be
// pinned without spinning up the React component, the Paystack SDK, or a DB.
//
// Everything here is a pure function / plain table; importing the panel module
// only evaluates its top-level `import`s (all client-safe), never its hooks.
import { describe, expect, it } from 'vitest';
import {
  enrolCopy,
  enrolCopyFallback,
  isUsablePublishableKey,
  mapVerifyStatus,
} from '@/app/service-details/film-academy/DirectEnrolPanel';

describe('isUsablePublishableKey — filler / placeholder matrix', () => {
  // Halts: nothing but a prefix, a filler body, a marker token, or no prefix at
  // all. A popup opened on any of these spends a display key on an account
  // nobody can look up afterwards — after the unpaid enrolment already exists.
  it('rejects the shipped placeholder literals and empty/blank keys', () => {
    // `.env.example` ships `pk_test_xxx` verbatim; the same `xxx` body also
    // appears on the live prefix. Both must halt despite looking "shaped".
    expect(isUsablePublishableKey('pk_test_xxx')).toBe(false);
    expect(isUsablePublishableKey('pk_live_xxx')).toBe(false);
    expect(isUsablePublishableKey('replace-with-paystack-test-key')).toBe(false);
    expect(isUsablePublishableKey('')).toBe(false);
    expect(isUsablePublishableKey('   ')).toBe(false); // whitespace trims to blank
    expect(isUsablePublishableKey('\t\n  ')).toBe(false);
    expect(isUsablePublishableKey('undefined')).toBe(false);
    expect(isUsablePublishableKey('CHANGE_ME')).toBe(false);
  });

  it('rejects a bare prefix (no body at all)', () => {
    // `pk_test_` / `pk_live_` are exactly 8 chars — the length guard must reject
    // them before the prefix/trim checks could otherwise let an empty body pass.
    expect(isUsablePublishableKey('pk_test_')).toBe(false);
    expect(isUsablePublishableKey('pk_live_')).toBe(false);
    expect(isUsablePublishableKey('pk_test')).toBe(false); // shorter still
  });

  it('rejects any body built only from filler characters (x, *, #, ., -)', () => {
    expect(isUsablePublishableKey('pk_test_XXXX')).toBe(false); // filler is case-insensitive
    expect(isUsablePublishableKey('pk_test_*#.-x')).toBe(false);
    expect(isUsablePublishableKey('pk_live_x-x.x#x*')).toBe(false);
  });

  it('rejects a key that merely carries the `placeholder` substring', () => {
    // The token ApplyForm greps for; a shaped key containing it is still a
    // template someone forgot to fill in.
    expect(isUsablePublishableKey('pk_test_placeholder')).toBe(false);
    expect(isUsablePublishableKey('pk_live_5f8a_PLACEHOLDER_key')).toBe(false);
  });

  it('accepts a real shaped key body', () => {
    expect(isUsablePublishableKey('pk_test_academye2efake123')).toBe(true);
    expect(isUsablePublishableKey('pk_live_5f8a2c9b1e7d3f0')).toBe(true);
    expect(isUsablePublishableKey('pk_test_ABCdef123')).toBe(true);
  });

  it('trims surrounding whitespace before deciding', () => {
    expect(isUsablePublishableKey('  pk_test_academye2efake123  ')).toBe(true);
    expect(isUsablePublishableKey('  ')).toBe(false);
  });

  it('prefix match is case-sensitive: an uppercased prefix is not a key', () => {
    // `startsWith('pk_test_')` is exact, so `PK_TEST_…` never opens the popup
    // even though the body is real.
    expect(isUsablePublishableKey('PK_TEST_academye2efake123')).toBe(false);
    expect(isUsablePublishableKey('Pk_Live_academye2efake123')).toBe(false);
    expect(isUsablePublishableKey('pk_TEST_academye2efake123')).toBe(false);
  });
});

describe('mapVerifyStatus — four-way split (transient never folds into terminal)', () => {
  it('approved and noop confirm', () => {
    expect(mapVerifyStatus('approved')).toBe('approved');
    expect(mapVerifyStatus('noop')).toBe('approved');
  });
  it('pending and unpaid poll', () => {
    expect(mapVerifyStatus('pending')).toBe('pending');
    expect(mapVerifyStatus('unpaid')).toBe('pending');
  });
  it('failed and expired decline', () => {
    expect(mapVerifyStatus('failed')).toBe('declined');
    expect(mapVerifyStatus('expired')).toBe('declined');
  });
  it('every other verdict goes to staff review, never a false terminal', () => {
    // sold_out | not_found | flagged | captured_no_seat — the direct-confirm
    // vocabulary the panel cannot resolve on its own.
    expect(mapVerifyStatus('sold_out')).toBe('review');
    expect(mapVerifyStatus('not_found')).toBe('review');
    expect(mapVerifyStatus('flagged')).toBe('review');
    expect(mapVerifyStatus('captured_no_seat')).toBe('review');
    expect(mapVerifyStatus('')).toBe('review');
    expect(mapVerifyStatus('something_else')).toBe('review');
  });
});

describe('enrolCopy — §8 refusal table + fallback', () => {
  it('carries the five contract codes with non-empty headline and body', () => {
    const codes = ['invalid', 'no_offer', 'window_closed', 'already_enrolled', 'terms_stale'];
    for (const code of codes) {
      expect(enrolCopy[code], `missing copy for ${code}`).toBeDefined();
      expect(enrolCopy[code].headline.trim().length).toBeGreaterThan(0);
      expect(enrolCopy[code].body.trim().length).toBeGreaterThan(0);
    }
  });

  it('known code resolves to its table row (the lookup the panel runs)', () => {
    // Mirrors `enrolCopy[code] ?? enrolCopyFallback` at DirectEnrolPanel.tsx:325.
    // The claim of this case is that a KNOWN code does not fall through, so the
    // assertions have to be able to tell the two rows apart. Comparing
    // `enrolCopy[code] ?? fallback` with `enrolCopy[code]` alone cannot: it
    // holds for any table shape, and pins nothing about the §8 copy the panel
    // actually paints. Pinned instead: object identity with the module's own
    // exported row, non-identity with the fallback, and the exact strings.
    const code = 'already_enrolled';
    const resolved = enrolCopy[code] ?? enrolCopyFallback;
    expect(resolved).toBe(enrolCopy['already_enrolled']);
    expect(resolved).not.toBe(enrolCopyFallback);
    expect(resolved.headline).toBe('You are already enrolled');
    expect(resolved.body).toBe('You have an active enrolment for this cohort — go to your classroom instead of paying again.');
    // and the fallback this code must NOT reach says something else entirely
    expect(enrolCopyFallback.headline).not.toBe(resolved.headline);
  });

  it('unknown code (route drift / non-envelope) falls back, never undefined', () => {
    for (const code of ['sold_out', 'flagged', 'captured_no_seat', 'made_up_code', '']) {
      expect(Object.prototype.hasOwnProperty.call(enrolCopy, code)).toBe(false);
      const copy = enrolCopy[code] ?? enrolCopyFallback;
      expect(copy).toBe(enrolCopyFallback);
      expect(copy.headline.trim().length).toBeGreaterThan(0);
      expect(copy.body.trim().length).toBeGreaterThan(0);
    }
  });

  it('fallback quotes the reference — the honest money-path copy', () => {
    expect(enrolCopyFallback.body).toMatch(/reference/i);
  });
});
