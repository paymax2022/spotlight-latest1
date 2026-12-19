/**
 * The fund tab with NO service mock — fetch → types → pixels.
 *
 * `fund-health.test.tsx` mocks `getFundHealth`, so it proves the renderer against payloads I typed by
 * hand and proves nothing about the request the page actually makes. That gap has a body in this repo:
 * `tradingAdminBase()` used to rebuild the host by hand, dropped `/api`, and inverted `admin/trading` —
 * "every admin call 404'd once the routes went live" (see the comment on that function). The wire fix
 * landed; no test in this package pinned the URL it produces, so the same class of mistake could return
 * silently, with a console that renders a healthy-looking screen off an empty 404 body.
 *
 * Four claims, in the order that matters:
 *   1. live mode asks the SAME-ORIGIN admin proxy for `/api/v1/admin/trading/fund/health` — the exact
 *      path the Go module mounts (finance_routes.go's `tAdmin := r.Group("/api/v1/admin/trading")`);
 *   2. a payload shaped by the real handler renders through the money card and the census card, so the
 *      keys commits 5-8 added survive the trip from `res.json()` to a cell;
 *   3. with no flag set, fixture mode answers pessimistically and touches NO network — the console never
 *      invents an all-clear, and never quietly goes to the wire when it thinks it is mocked;
 *   4. a refusal from the backend surfaces as that refusal, with no risk table behind it.
 *
 * The `fetch` stub answers ONLY the mounted path (404 + empty body otherwise), because a stub that
 * answers every URL would let a wrong base path still render a confident screen — the exact prod
 * failure this file exists to make loud.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const ORIGIN = 'http://localhost:3001';
const HEALTH_URL = `${ORIGIN}/api/admin-proxy/api/v1/admin/trading/fund/health`;

/** The wire row exactly as handler.go serialises it: lossWindowRow + the commit-8 coverage row. */
function wireRow(over: Record<string, unknown> = {}) {
  const win = (loss: number, marks: number, covered: boolean, asOf: string) => ({
    loss_kobo: loss, baseline_kobo: 40_000_000, baseline_as_of: asOf, net_flow_kobo: 0, marks, covered,
  });
  const now = new Date(Date.now() - 90 * 60_000).toISOString();
  return {
    success: true, has_verdict: true, halted: false, reason: '', swept_at: now, snapshot_error: '',
    unit_drift: 0, aum_drift_kobo: 0, mints_unbacked: 0, unposted_obligation: 0, orphan_legs: 0, orphan_kobo: 0,
    money_limits_kobo: { day: 5_000_000, week: 12_000_000, month: 25_000_000 },
    money_breaches: [],
    loss_windows_available: true, loss_windows_error: '', loss_windows_unobserved: false,
    loss_windows: {
      day: win(-100_000, 12, true, now),
      week: win(-400_000, 60, true, now),
      month: win(0, 240, true, now),
    },
    breaker_coverage: {
      configured: ['DATA_STALE', 'PRICE_ANOMALY', 'CONSECUTIVE_LOSSES', 'LOSS_RATE', 'ABNORMAL_SLIPPAGE', 'VOL_SPIKE'],
      measured: ['PRICE_ANOMALY', 'VOL_SPIKE'],
      unmeasured: [
        { code: 'DATA_STALE', why: 'no point-in-time quote timestamp exists on the wire, so feed age is unmeasurable' },
        { code: 'CONSECUTIVE_LOSSES', why: 'no venue fills to count a loss streak over' },
        { code: 'LOSS_RATE', why: 'no fill outcomes exist: the recent loss fraction is not measured, it is absent' },
        { code: 'ABNORMAL_SLIPPAGE', why: 'no venue fills to compare against a quote, so realised slippage is unmeasurable' },
      ],
      wired: { venue: 'noop', settles: false, reports_inputs: false },
    },
    ...over,
  };
}

async function liveRender(body: unknown, opts: { status?: number; mockFlag?: string | null } = {}) {
  vi.resetModules();
  vi.unstubAllEnvs();
  // null means "the operator set nothing", which is the case resolveUseMock exists to make safe.
  if (opts.mockFlag !== null) vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', opts.mockFlag ?? 'false');
  const status = opts.status ?? 200;
  // URL-aware on purpose: answering every URL would let a wrong base path still render a healthy screen,
  // which is the exact prod failure (a 404 with an empty body). Only the mounted path gets a body.
  const fn = vi.fn(async (url: string) => (url === HEALTH_URL
    ? { ok: status >= 200 && status < 300, status, json: async () => body }
    : { ok: false, status: 404, json: async () => ({}) }));
  vi.stubGlobal('fetch', fn);
  const { default: FundPage } = await import('./page');
  render(<FundPage />);
  return fn;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Fund tab on the wire — the request, the render, and the two defaults', () => {
  it('live mode asks the admin proxy for the path the Go module mounts', async () => {
    const fn = await liveRender(wireRow());
    await screen.findByTestId('money-card');
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(HEALTH_URL);
    expect(init.cache).toBe('no-store');
  });

  it('renders a handler-shaped payload through both cards, with no mocked service', async () => {
    const fn = await liveRender(wireRow());
    const state = await screen.findByTestId('money-state');
    expect(state.textContent).toMatch(/within/i);
    // caps in kobo reach naira text — the divide-by-100 is formatKobo's, not a fixture's
    expect((await screen.findByTestId('cap-day')).textContent).toContain('₦50,000.00');
    expect((await screen.findByTestId('cap-month')).textContent).toContain('₦250,000.00');
    expect((await screen.findByTestId('window-day')).textContent).toContain('-₦1,000.00');
    // the month window is zero-loss, which is a stated refusal rather than a gain
    expect((await screen.findByTestId('window-month')).textContent).toMatch(/did not lose/i);
    expect((await screen.findByTestId('coverage-summary')).textContent).toBe('2 of 6 measured');
    expect(screen.getByTestId('live-PRICE_ANOMALY')).toBeTruthy();
    expect(screen.queryByTestId('live-DATA_STALE')).toBeNull();
    expect(screen.getByTestId('gap-DATA_STALE').textContent).toMatch(/point-in-time quote/i);
    expect((await screen.findByTestId('wired-settles')).textContent).toBe('no');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('with no flag set it answers pessimistically and never touches the network', async () => {
    const fn = await liveRender(undefined, { mockFlag: null });
    // Wait for the render the fixture actually produces (it answers on a 120 ms timer) before claiming
    // "no network" — an assertion that runs against nothing is a broken probe, not a pass.
    expect((await screen.findByTestId('money-unreported')).textContent).toMatch(/does not report/i);
    expect(fn).not.toHaveBeenCalled();
    // The fixture's answer is "no sweep has run", not a clean bill — and its money surfaces are absent,
    // so the page must name the missing surface rather than show zeros.
    expect(await screen.findByTestId('coverage-unreported')).toBeTruthy();
    expect(screen.queryByTestId('money-state')).toBeNull();
  });

  it('shows the backend’s own refusal instead of an empty risk table', async () => {
    const fn = await liveRender({ error: { message: 'fund health is admin-only', code: 'FORBIDDEN' } }, { status: 403 });
    expect(await screen.findByText(/fund health is admin-only/)).toBeTruthy();
    expect(fn).toHaveBeenCalledTimes(1);
    // No health block at all: a failed read must not leave a table of zeros on screen.
    expect(screen.queryByTestId('money-card')).toBeNull();
    expect(screen.queryByTestId('window-day')).toBeNull();
  });
});
