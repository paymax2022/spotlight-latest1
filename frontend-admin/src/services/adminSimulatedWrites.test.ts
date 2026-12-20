// @vitest-environment node
/**
 * Controls with no backend must FAIL, not succeed.
 *
 * Step 2 of docs/audit/ADMIN_SIMULATED_WRITES.md. Each of these actions had a fixture branch that
 * returned a success value: the operator approved a creator payout or arbitrated an escrow fraud
 * signal — saw it confirmed, and nothing happened anywhere.
 *
 * For the two below, no endpoint exists server-side. There is no honest success to return, so they
 * now refuse — and these tests pin that, because "returns success" is a state a future refactor
 * could quietly restore.
 *
 * Two entries from the original list of four do NOT belong here, and both were the same failure: the
 * audit's backend-existence check was a grep, and a grep that silently matches nothing reads
 * exactly like a true negative.
 *
 *   referral payout approval — finance/service.go:248 registers POST /finance/payouts/:id/approve
 *   under referral.payout.manage, and :249 registers the reject. Pinned in
 *   referralEnvelopeUnwrap.test.ts.
 *   KYC bypass — `trading.Register` has mounted POST /api/v1/admin/trading/kyc/:id/bypass behind perm
 *   `trading.kyc.bypass.approve` since 3c0b9f3d1 (2026-07-29), *before* the audit was written on
 *   2026-08-19. The registration then lived in backend/internal/trading/routes.go, which 25d45aed9
 *   (2026-10-01) deleted in favour of handler.go — so re-checking the audit's own citation today
 *   answers "no such file" and appears to confirm it. Pinned by tradingAdminRoutesSync.test.ts,
 *   which parses Register's body instead of grepping for a path.
 *
 * In both cases the client refused an action the backend supports: a disabled control plus a
 * message telling the operator nothing had changed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('backendless admin mutations refuse instead of faking success', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('creator payout decisions refuse', async () => {
    vi.stubEnv('NEXT_PUBLIC_CREATORS_USE_MOCK', 'true');
    const mod = await import('@/services/creatorsAdminService');
    await expect(mod.decidePayout('c1', 'approve')).rejects.toThrow(/not available|no backend/i);
  });

  it('escrow fraud actions refuse', async () => {
    const mod = await import('@/services/escrowAdminService');
    await expect(mod.decideEscrowFraud('e1', 'block')).rejects.toThrow(/not available|no backend/i);
  });

  it('KYC bypass refuses in fixture mode — and still validates its inputs first', async () => {
    vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', 'true');
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const mod = await import('@/services/tradingAdminService');
    // The maker-checker validation is client-side and worth keeping: bad input
    // should fail on its own terms, not on the environment.
    await expect(
      mod.bypassKyc('u1', { reason: '', checker_id: 'c', ttl_days: 1 } as never),
    ).rejects.toThrow(/justification/i);
    // With valid input it refuses because this mode has no backend to refuse *for*: it will not
    // claim a bypass it did not perform. The route itself exists — see the next case.
    await expect(
      mod.bypassKyc('u1', { reason: 'audited exception', checker_id: 'c2', ttl_days: 7 } as never),
    ).rejects.toThrow(/fixture mode/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('KYC bypass is NOT in the backendless group — it has a real route', async () => {
    // Guard against restoring the false refusal: trading.Register mounts
    // POST /api/v1/admin/trading/kyc/:id/bypass (perm trading.kyc.bypass.approve, granted to
    // trading-compliance by 20261029000200_trading_kyc.sql), so a client-side "no backend" throw
    // disables a working compliance control and — worse — tells the operator nothing changed when
    // an expired bypass is still sitting in the register.
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, status: 'BYPASSED' }) }));
    vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', 'false');
    vi.stubGlobal('fetch', fetchFn);
    const mod = await import('@/services/tradingAdminService');

    await expect(
      mod.bypassKyc('usr_9f2a', { reason: 'audited exception', checker_id: 'c2', ttl_days: 7 }),
    ).resolves.toEqual({ success: true, status: 'BYPASSED' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('referral payout approval is NOT in this group — it has a real route', async () => {
    // Guard against re-adding the false refusal: the approve endpoint exists
    // (finance/service.go:248), so a client-side "no backend" throw here would
    // disable a working money control and tell the operator nothing had changed.
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchFn);
    const mod = await import('@/services/referralAdminOpsService');

    await expect(mod.approvePayout('p1', 'ok')).resolves.toBeTruthy();
    expect(fetchFn).toHaveBeenCalled();
  });

  it('refusing does not quietly hit the network either', async () => {
    // A refusal that still fired a request would be worse than the original bug:
    // an unexplained call plus an error the operator cannot act on.
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const mod = await import('@/services/escrowAdminService');
    await expect(mod.decideEscrowFraud('e1', 'clear')).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

/**
 * Step 3: the two services whose backends DO exist now talk to them by default.
 *
 * Both were one env var away from working, and both had a mutation that reported
 * a money outcome it had not produced: runSettlement returned 3 ("3 settlements
 * processed"), and adminDecideWithdrawal approved a crypto withdrawal into an
 * in-memory array.
 */
describe('services with real backends are live by default', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function mockFetch(body: unknown) {
    const fn = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));
    vi.stubGlobal('fetch', fn);
    return fn;
  }

  it('invest settlement run reaches the network instead of returning 3', async () => {
    const fetchFn = mockFetch({ processed: 0 });
    const mod = await import('@/services/investAdminService');
    const processed = await mod.runSettlement();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toContain('/admin/invest/settlement/run');
    // The server's number, not the fixture's.
    expect(processed).toBe(0);
  });

  it('invest settlement run carries an Idempotency-Key', async () => {
    // It posts a settlement batch; a retry must not run it twice.
    const fetchFn = mockFetch({ processed: 1 });
    const mod = await import('@/services/investAdminService');
    await mod.runSettlement();
    const init = (fetchFn.mock.calls[0] as [string, RequestInit])[1];
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(Object.keys(headers).some((k) => k.toLowerCase() === 'idempotency-key')).toBe(true);
  });

  it('crypto withdrawal decisions reach the network', async () => {
    const fetchFn = mockFetch({ withdrawal: { id: 'w1', status: 'pending' } });
    const mod = await import('@/services/cryptoAdminService');
    await mod.adminDecideWithdrawal('w1', { decision: 'approve', note: 'verified' } as never);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toContain('/admin/crypto/withdrawals/w1/decision');
  });

  it('crypto withdrawal decisions still require an operator note', async () => {
    // Client-side guard that predates the flip; it must survive it.
    const fetchFn = mockFetch({});
    const mod = await import('@/services/cryptoAdminService');
    await expect(
      mod.adminDecideWithdrawal('w1', { decision: 'approve', note: '  ' } as never),
    ).rejects.toThrow(/note/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('explicit fixture mode refuses the money actions it cannot simulate', async () => {
    vi.stubEnv('NEXT_PUBLIC_INVEST_ADMIN_USE_MOCK', 'true');
    vi.stubEnv('NEXT_PUBLIC_CRYPTO_ADMIN_USE_MOCK', 'true');
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);

    // A settlement batch is a server-side run over real positions, so fixture
    // mode has no honest answer for it and refuses (see the header of
    // investAdminService.ts and docs/audit/ADMIN_SIMULATED_WRITES.md).
    const invest = await import('@/services/investAdminService');
    await expect(invest.runSettlement()).rejects.toThrow(/fixture mode/i);

    // Approving or rejecting a crypto withdrawal asks the custody provider to
    // broadcast — irreversible, so cryptoAdminService.ts:179 refuses in fixture
    // mode too instead of returning a withdrawal whose status never changed.
    const crypto = await import('@/services/cryptoAdminService');
    await expect(
      crypto.adminDecideWithdrawal('wd_c1', { decision: 'reject', note: 'reviewed' } as never),
    ).rejects.toThrow(/fixture mode/i);

    expect(fetchFn).not.toHaveBeenCalled();
  });
});
