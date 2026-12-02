/**
 * D5 (docs/e2e/results/prod-payment-verification-2026-12-02.md): PAYSTACK_BASE_URL
 * reroutes EVERY Paystack call on this plane — initialize, verify, DVA listing,
 * transfer status. The Go plane refuses to boot on a non-paystack value
 * (backend/internal/config/config.go:1545); until this file the web plane honoured
 * it silently, and src/server/voting/payment/paystack.ts ignored it entirely
 * (hardcoded host), so one plane ran two base-URL policies and the flagship
 * paid-vote rail sat on the one the fake rail could not reach.
 *
 * The chosen web behaviour is pin-and-shout, not abort: crashing the Next server
 * would take down every module behind it, a wider blast radius than the
 * misconfiguration (the same reasoning validateEnv() records). These are the two
 * directions that has to hold: a test rail is honoured off-production, and can
 * never be honoured in production.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  paystackApiBase,
  __resetPaystackBaseWarningForTests,
} from '@/src/server/payments/paystack-base';

const REAL = 'https://api.paystack.co';
const FAKE = 'http://127.0.0.1:9999';

beforeEach(() => __resetPaystackBaseWarningForTests());
afterEach(() => vi.unstubAllEnvs());

describe('paystackApiBase()', () => {
  it('defaults to the real API when nothing is configured', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(paystackApiBase()).toBe(REAL);
  });

  it('honours the fake rail for local e2e (next dev / vitest)', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', FAKE);
    vi.stubEnv('NODE_ENV', 'development');
    expect(paystackApiBase()).toBe(FAKE);
    expect(paystackApiBase()).toBe(FAKE); // still honoured, and silent
  });

  it('strips trailing slashes so callers can append /transaction/…', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', `${FAKE}///`);
    vi.stubEnv('NODE_ENV', 'development');
    expect(paystackApiBase()).toBe(FAKE);
  });

  it('ignores a non-paystack base under NODE_ENV=production and shouts once', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', FAKE);
    vi.stubEnv('NODE_ENV', 'production');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(paystackApiBase()).toBe(REAL);
    expect(paystackApiBase()).toBe(REAL);
    expect(err).toHaveBeenCalledTimes(1);
    const line = String(err.mock.calls[0][0]);
    expect(line).toContain('PAYSTACK_BASE_URL');
    expect(line).toContain('IGNORED');
    // The remedy, not just the symptom.
    expect(line).toContain('Delete the variable');
  });

  it('keeps a production override that IS the real host, whatever spelling', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', `${REAL}/`);
    vi.stubEnv('NODE_ENV', 'production');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(paystackApiBase()).toBe(REAL);
    expect(err).not.toHaveBeenCalled();
  });

  it('refuses a plain-http api.paystack.co in production (it pins to https)', () => {
    vi.stubEnv('PAYSTACK_BASE_URL', 'http://api.paystack.co');
    vi.stubEnv('NODE_ENV', 'production');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(paystackApiBase()).toBe(REAL);
    expect(err).toHaveBeenCalledTimes(1);
  });

  it('refuses a look-alike host in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const decoy of [
      'https://api.paystack.co.evil.test',
      'https://paystack.co',
      'https://evil.test/?h=api.paystack.co',
      'not a url',
    ]) {
      __resetPaystackBaseWarningForTests();
      vi.stubEnv('PAYSTACK_BASE_URL', decoy);
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(paystackApiBase(), decoy).toBe(REAL);
      err.mockRestore();
    }
  });
});

describe('every Paystack call resolves through the seam', () => {
  // The invariant src/server/voting/payment/paystack.ts documents: no module may
  // put a Paystack host in its own literal, because that module then silently
  // ignores whatever guard this file implements.
  it('leaves no hardcoded provider host in app source', async () => {
    const { readdirSync, statSync, readFileSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const roots = ['src', 'app', 'components', 'lib'];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry === 'node_modules' || entry === '.next') continue;
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry)) continue;
        // paystack-base.ts owns the one literal the policy needs.
        if (full.endsWith('server/payments/paystack-base.ts')) continue;
        // Comment lines may quote the host while explaining why code must not
        // (src/server/voting/payment/paystack.ts does exactly that), so scan only
        // executable lines.
        const code = readFileSync(full, 'utf8')
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .join('\n');
        if (/['"`]https?:\/\/api\.paystack\.co/.test(code)) {
          offenders.push(relative(process.cwd(), full));
        }
      }
    };
    for (const root of roots) {
      try {
        walk(root);
      } catch {
        /* root absent in this checkout */
      }
    }
    expect(offenders).toEqual([]);
  });
});
