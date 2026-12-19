/**
 * Fund integrity tab — the operator's view of the sentinel's last verdict
 * (AI-trading Pillar 2, §3 reconcile arc).
 *
 * Read-only, and deliberately strict about THREE distinct states, because each one calls
 * for a different action and a screen that conflates them is how a torn fund survives a
 * deploy:
 *   no verdict  — nobody has swept (wiring/boot problem)     → attention
 *   clean       — the last sweep agreed with itself           → all clear
 *   halted      — drift, or a scan that could not run          → reconcile the money
 * A sweep that went stale with the fund reading "clean" is the fourth case the Operations
 * console counts, so it must raise the alarm here too.
 *
 * The drift axes are asserted WITH their sign on purpose: dropping it would hide whether
 * cash vanished or appeared, which is the difference between two different investigations.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { TradingFundHealth } from '@/types/tradingAdmin';

const mockGet = vi.fn();
vi.mock('@/services/tradingAdminService', async () => ({
  ...(await vi.importActual<typeof import('@/services/tradingAdminService')>('@/services/tradingAdminService')),
  getFundHealth: (...a: unknown[]) => mockGet(...a),
}));

import FundPage from './page';

const NOW = new Date('2026-12-19T09:00:00Z');
const iso = (minsAgo: number) => new Date(NOW.getTime() - minsAgo * 60_000).toISOString();

/** A verdict with every axis green — the shape a healthy fund reports. */
function health(over: Partial<TradingFundHealth> = {}): TradingFundHealth {
  return {
    success: true,
    has_verdict: true,
    halted: false,
    reason: '',
    swept_at: iso(7),
    snapshot_error: '',
    unit_drift: 0,
    aum_drift_kobo: 0,
    mints_unbacked: 0,
    unposted_obligation: 0,
    orphan_legs: 0,
    orphan_kobo: 0,
    ...over,
  };
}

async function mounted(h: TradingFundHealth | null) {
  mockGet.mockResolvedValue(h);
  render(<FundPage />);
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Fund integrity tab — the three states', () => {
  it('reports an open fund from a clean verdict, with no alarm', async () => {
    await mounted(health());
    expect((await screen.findByTestId('health')).textContent).toMatch(/open to deposits|clean/i);
    expect(screen.queryByTestId('health-alert')).toBeNull();
    expect(screen.getByTestId('health').textContent).toMatch(/7m ago/);
  });

  it('raises the alarm carrying the sentinel’s own reason, and says what is blocked', async () => {
    const reason = 'fund integrity: unbacked mints=2 unposted obligations=1 orphan legs=4 orphan kobo=-150000';
    await mounted(health({ halted: true, reason, unit_drift: -3, aum_drift_kobo: -40000, mints_unbacked: 2, unposted_obligation: 1, orphan_legs: 4, orphan_kobo: -150000 }));
    const alert = await screen.findByTestId('health-alert');
    expect(alert.textContent).toContain(reason);
    expect(alert.textContent).toMatch(/new deposits (are )?(refused|blocked|suspended)/i);
    // Redeem must stay open — the fund's problem is not the member's money.
    expect(alert.textContent).toMatch(/redem?(ent|ptions).*(open|stay|continue)/i);
  });

  it('says no sweep has run instead of printing the zero date', async () => {
    await mounted(health({ has_verdict: false, swept_at: '0001-01-01T00:00:00Z' }));
    const banner = await screen.findByTestId('health');
    expect(banner.textContent).toMatch(/no sweep has run|never swept/i);
    expect(banner.textContent).not.toMatch(/0001|1970/);
    // A sentinel that never ran is an attention item, not an all-clear.
    expect(screen.getByTestId('health-alert').textContent).toMatch(/has not swept|never swept|not running/i);
  });

  it('warns when a clean verdict went stale', async () => {
    await mounted(health({ swept_at: iso(5 * 60) }));
    const alert = await screen.findByTestId('health-alert');
    expect(alert.textContent).toMatch(/no sweep in|stale/i);
    expect(alert.textContent).toMatch(/5h ago/);
    expect(screen.queryByText(/new deposits are refused/i)).toBeNull();
  });
});

describe('Fund integrity tab — the axes', () => {
  it('shows every pairing axis signed, so the short side is readable', async () => {
    await mounted(health({
      halted: true, reason: 'fund integrity: units drift=-3', unit_drift: -3, aum_drift_kobo: -40000,
      mints_unbacked: 2, unposted_obligation: 1, orphan_legs: 4, orphan_kobo: -150000,
    }));
    expect((await screen.findByTestId('axis-unit_drift')).textContent).toContain('-3');
    expect(screen.getByTestId('axis-aum_drift_kobo').textContent).toMatch(/-₦?400\.00/);
    expect(screen.getByTestId('axis-mints_unbacked').textContent).toContain('2');
    expect(screen.getByTestId('axis-unposted_obligation').textContent).toContain('1');
    expect(screen.getByTestId('axis-orphan_legs').textContent).toContain('4');
    expect(screen.getByTestId('axis-orphan_kobo').textContent).toMatch(/-₦1,500\.00/);
  });

  // The other half of the rule: a positive axis must read as money that APPEARED, so the
  // sign survives in both directions rather than only as a minus.
  it('marks the opposite direction with a plus', async () => {
    await mounted(health({ halted: true, reason: 'fund integrity: units drift=5', unit_drift: 5, aum_drift_kobo: 123_400, orphan_kobo: 250_000 }));
    expect((await screen.findByTestId('axis-unit_drift')).textContent).toContain('+5');
    expect(screen.getByTestId('axis-aum_drift_kobo').textContent).toMatch(/\+₦1,234\.00/);
    expect(screen.getByTestId('axis-orphan_kobo').textContent).toMatch(/\+₦2,500\.00/);
  });

  it('names the table the Operations console counts', async () => {
    await mounted(health());
    expect((await screen.findByTestId('verdict-source')).textContent).toContain('trading_fund_health');
  });

  it('reports a snapshot failure as bookkeeping, not a halt', async () => {
    await mounted(health({ snapshot_error: 'cryptosvc: nav snapshot rejected: unique index unavailable' }));
    const note = await screen.findByTestId('snapshot-error');
    expect(note.textContent).toContain('nav snapshot rejected: unique index unavailable');
    expect(note.textContent).toMatch(/does not (halt|close|stop)/i);
    expect(screen.queryByTestId('health-alert')).toBeNull();
  });

  it('keeps the tab bar honest about where this screen lives', async () => {
    await mounted(health());
    await screen.findByTestId('health');
    const links = screen.getAllByRole('link', { name: /fund/i }) as HTMLAnchorElement[];
    expect(links.length).toBeGreaterThanOrEqual(1);
    for (const l of links) expect(l.getAttribute('href')).toBe('/admin/trading/fund');
  });
});
