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
 *
 * The money windows and the breaker census (commits 5, 7 and 8 of the same arc) are held to the
 * same rule as the sentinel verdict, because they carry the same trap: `loss_kobo: 0` means
 * "did not lose", not "made money"; `covered: false` means the window cannot see its own start,
 * so the figure below it is borrowed from an older mark; `money_breaches: []` next to
 * `loss_windows_available: false` means NO verdict was issued, and a screen that renders that
 * empty list as "within limits" is the exact lie the Go side spent five commits killing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { TradingFundHealth, TradingLossWindow } from '@/types/tradingAdmin';

const mockGet = vi.fn();
vi.mock('@/services/tradingAdminService', async () => ({
  ...(await vi.importActual<typeof import('@/services/tradingAdminService')>('@/services/tradingAdminService')),
  getFundHealth: (...a: unknown[]) => mockGet(...a),
}));

import FundPage, { windowCell } from './page';

const NOW = new Date('2026-12-19T09:00:00Z');
const iso = (minsAgo: number) => new Date(NOW.getTime() - minsAgo * 60_000).toISOString();

// The six breakers the deployed policy declares, in the order risk.circuitAxes walks them, and the
// four a NoopAdapter build leaves open. Hardcoded here on purpose: these are the published answer
// http_live_db_test.go pins on the server side, so if the Go table grows an axis the admin copy
// should be told about, this fixture going stale is the notification.
const DECLARED = ['DATA_STALE', 'PRICE_ANOMALY', 'CONSECUTIVE_LOSSES', 'LOSS_RATE', 'ABNORMAL_SLIPPAGE', 'VOL_SPIKE'];
const GAPS = ['DATA_STALE', 'CONSECUTIVE_LOSSES', 'LOSS_RATE', 'ABNORMAL_SLIPPAGE'];
const LIVE = ['PRICE_ANOMALY', 'VOL_SPIKE'];
// serverPolicy() in backend/internal/trading/promotion_handler.go: ₦50k / ₦120k / ₦250k.
const CAPS = { day: 5_000_000, week: 12_000_000, month: 25_000_000 };
const GAP_WHY: Record<string, string> = {
  DATA_STALE: 'no point-in-time feed: the series is checked for internal consistency, never for age',
  CONSECUTIVE_LOSSES: 'no fill outcomes exist: the strategy has never been reported a losing trade',
  LOSS_RATE: 'no fill outcomes exist: the recent loss fraction is not measured, it is absent',
  ABNORMAL_SLIPPAGE: 'no venue fills to compare against a quote, so realised slippage is unmeasurable',
};

/** One window as a fund with no history reports it: nothing covered, no figure, no baseline. */
const BLIND: TradingLossWindow = {
  loss_kobo: 0, baseline_kobo: 0, baseline_as_of: '0001-01-01T00:00:00Z', net_flow_kobo: 0, marks: 0, covered: false,
};
const windows = (over: Partial<Record<'day' | 'week' | 'month', Partial<TradingLossWindow>>> = {}) => ({
  day: { ...BLIND, ...over.day }, week: { ...BLIND, ...over.week }, month: { ...BLIND, ...over.month },
});

/** The coverage row as the shipped build answers it: nothing wired, so nothing creditable. */
const NOOP_COVERAGE = {
  configured: DECLARED,
  measured: LIVE,
  unmeasured: GAPS.map((code) => ({ code, why: GAP_WHY[code] })),
  wired: { venue: 'noop', settles: false, reports_inputs: false },
};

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
    money_limits_kobo: CAPS,
    money_breaches: [],
    breaker_coverage: NOOP_COVERAGE,
    loss_windows_available: true,
    loss_windows_error: '',
    loss_windows_unobserved: true,
    loss_windows: windows(),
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

describe('Fund integrity tab — the money windows', () => {
  it('prints the three caps the gate enforces, in naira', async () => {
    await mounted(health());
    expect((await screen.findByTestId('cap-day')).textContent).toContain('₦50,000.00');
    expect(screen.getByTestId('cap-week').textContent).toContain('₦120,000.00');
    expect(screen.getByTestId('cap-month').textContent).toContain('₦250,000.00');
  });

  // risk.LossWindowBreaches treats a cap of 0 as "the platform declared no such cap", so a console
  // that prints ₦0.00 there shows an operator a fund that may never lose a naira.
  it('reads a zero cap as no cap declared, not as a zero allowance', async () => {
    await mounted(health({ money_limits_kobo: { day: 0, week: 0, month: 0 } }));
    const el = await screen.findByTestId('cap-day');
    expect(el.textContent).toMatch(/no cap/i);
    expect(el.textContent).not.toMatch(/₦0\.00/);
  });

  it('renders a measured window signed, with its marks and its baseline age', async () => {
    await mounted(health({
      loss_windows_unobserved: false,
      loss_windows: windows({ day: { loss_kobo: -2_500_000, covered: true, marks: 12, baseline_kobo: 40_000_000, baseline_as_of: iso(90) } }),
    }));
    const el = await screen.findByTestId('window-day');
    expect(el.textContent).toMatch(/-₦25,000\.00/);
    expect(el.textContent).toContain('12');
    expect(el.textContent).toMatch(/1h ago/);
  });

  // windowLossKobo returns <= 0: a fund that gained and a fund that sat still are the same number,
  // so the row has to name what a zero does NOT mean.
  it('says a zero window did not lose, and never dresses it as a gain', async () => {
    await mounted(health({
      loss_windows_unobserved: false,
      loss_windows: windows({ day: { covered: true, marks: 12 } }),
    }));
    const el = await screen.findByTestId('window-day');
    expect(el.textContent).toMatch(/did not lose/i);
    expect(el.textContent).not.toMatch(/\+₦/);
  });

  it('names an uncovered window as standing in from an older mark', async () => {
    await mounted(health({
      loss_windows: windows({ day: { covered: false, marks: 3, loss_kobo: -100_000, baseline_as_of: iso(60 * 40) } }),
    }));
    const el = await screen.findByTestId('window-day');
    expect(el.textContent).toMatch(/no mark at|oldest mark|cannot see its own start/i);
  });

  // The no-marks case: the handler still serialises LossWindow{}, whose BaselineAsOf is Go's zero
  // time. Same rule the sweep date follows — an absent reading never renders as a date.
  it('refuses to print the zero baseline as a date', async () => {
    await mounted(health({ loss_windows_unobserved: true }));
    const el = await screen.findByTestId('window-day');
    expect(el.textContent).toMatch(/no baseline/i);
    expect(el.textContent).not.toMatch(/0001|1970/);
  });

  it('badges the caps the fund is over with the gate’s own codes', async () => {
    await mounted(health({
      money_breaches: ['MAX_DAILY_LOSS', 'MAX_WEEKLY_LOSS'],
      loss_windows_unobserved: false,
      loss_windows: windows({
        day: { loss_kobo: -6_000_000, covered: true, marks: 24 },
        week: { loss_kobo: -13_000_000, covered: true, marks: 100 },
      }),
    }));
    const badges = await screen.findByTestId('money-breaches');
    expect(badges.textContent).toContain('MAX_DAILY_LOSS');
    expect(badges.textContent).toContain('MAX_WEEKLY_LOSS');
    expect(screen.getByTestId('money-state').textContent).toMatch(/over (its )?cap|breach/i);
  });

  // THE marquee case. risk.Codes(nil) is an empty array, so an unreadable fund looks identical to a
  // compliant one unless the screen reads loss_windows_available.
  it('issues no verdict when the live read fails, instead of showing the zeros it refused to invent', async () => {
    await mounted(health({
      loss_windows_available: false,
      loss_windows_error: 'trading: fund mark series unavailable: context deadline exceeded',
      loss_windows: undefined,
      loss_windows_unobserved: undefined,
      money_breaches: [],
    }));
    const state = await screen.findByTestId('money-state');
    expect(state.textContent).toMatch(/no verdict|cannot (answer|be read)|not measured/i);
    expect(state.textContent).not.toMatch(/within|no loss/i);
    expect(screen.getByTestId('money-card').textContent).toContain('context deadline exceeded');
    // The figure cells stay on the page — so the caps keep their context — but they say they were not
    // measured, and no amount is printed for a fund whose books could not be read.
    expect(screen.getByTestId('window-day').textContent).toMatch(/not measured/i);
    expect(screen.getByTestId('money-card').textContent).not.toMatch(/₦0\.00/);
  });

  it('says nobody has watched a fund whose windows cannot see their own start', async () => {
    await mounted(health({ loss_windows_unobserved: true }));
    expect((await screen.findByTestId('money-state')).textContent).toMatch(/no window can see its own start|never been observed/i);
  });

  it('reads within limits only when a window was actually measured', async () => {
    await mounted(health({
      loss_windows_unobserved: false,
      money_breaches: [],
      loss_windows: windows({
        day: { covered: true, marks: 12, loss_kobo: -100_000 },
        week: { covered: true, marks: 60, loss_kobo: -400_000 },
        month: { covered: true, marks: 240, loss_kobo: -900_000 },
      }),
    }));
    expect((await screen.findByTestId('money-state')).textContent).toMatch(/within/i);
  });
});

describe('Fund integrity tab — breaker coverage', () => {
  it('counts live guards against the declared ones and gives every gap its missing input', async () => {
    await mounted(health());
    const card = await screen.findByTestId('coverage-card');
    expect(card.textContent).toMatch(/2 of 6/);
    for (const code of GAPS) {
      expect(screen.getByTestId(`gap-${code}`).textContent).toContain(GAP_WHY[code]);
    }
    for (const code of LIVE) expect(screen.getByTestId(`live-${code}`)).toBeTruthy();
    // The badge split is the census, not a decoration: a gap must never be painted as a live guard.
    for (const code of GAPS) expect(screen.queryByTestId(`live-${code}`)).toBeNull();
  });

  it('names the adapter the census was derived from and both answers it gave', async () => {
    await mounted(health());
    expect((await screen.findByTestId('coverage-wired')).textContent).toContain('noop');
    expect(screen.getByTestId('wired-settles').textContent).toBe('no');
    expect(screen.getByTestId('wired-reports').textContent).toBe('no');
    expect(screen.getByTestId('coverage-credit').textContent).toMatch(/not credited/i);
  });

  // Nothing installed and the reject-all stand-in answer the census identically (both say no/no), so
  // the venue name is the only thing separating "install an adapter" from "wire the real one".
  it('tells an adapter that declined to answer from no adapter at all', async () => {
    await mounted(health({
      breaker_coverage: { ...NOOP_COVERAGE, wired: { venue: 'none', settles: false, reports_inputs: false } },
    }));
    const wired = await screen.findByTestId('coverage-wired');
    expect(wired.textContent).toMatch(/no adapter is installed/i);
    expect(wired.textContent).not.toContain('noop');
  });

  // Commit 8's rule, made visible: a paper venue measures real slippage over real stored fills, and
  // none of it is creditable, because its fills cannot lose a naira.
  it('does not credit an adapter that reports inputs but settles no money', async () => {
    await mounted(health({
      breaker_coverage: { ...NOOP_COVERAGE, wired: { venue: 'paper-1', settles: false, reports_inputs: true } },
    }));
    expect((await screen.findByTestId('coverage-wired')).textContent).toContain('paper-1');
    expect(screen.getByTestId('wired-settles').textContent).toBe('no');
    expect(screen.getByTestId('wired-reports').textContent).toBe('yes');
    expect(screen.getByTestId('coverage-card').textContent).toMatch(/2 of 6/);
    expect(screen.getByTestId('coverage-credit').textContent).toMatch(/not credited/i);
  });

  // The other half of commit 8’s conjunction: settling money is not enough if the adapter will not
  // say what it measured. Both attestations are required independently, so this pair of cases pins
  // each side of the AND.
  it('refuses to credit an adapter that settles money but will not report its inputs', async () => {
    await mounted(health({
      breaker_coverage: { ...NOOP_COVERAGE, wired: { venue: 'metamarket', settles: true, reports_inputs: false } },
    }));
    expect((await screen.findByTestId('wired-settles')).textContent).toBe('yes');
    expect(screen.getByTestId('wired-reports').textContent).toBe('no');
    expect(screen.getByTestId('coverage-credit').textContent).toMatch(/not credited/i);
    expect(screen.getByTestId('coverage-card').textContent).toMatch(/2 of 6/);
  });

  // Deploy skew inside one surface: `wired` is additive JSON that commit 8 put on an object commits
  // 5–7 already sent, so this console really can be served a coverage row with no adapter block in
  // it. Absent is its own answer — defaulting it to a venue, or to crediting it, would be the lie.
  it('names a coverage row that carries no adapter block instead of defaulting it', async () => {
    const { wired: _wired, ...noWired } = NOOP_COVERAGE;
    await mounted(health({ breaker_coverage: noWired as typeof NOOP_COVERAGE }));
    const wired = await screen.findByTestId('coverage-wired');
    expect(wired.textContent).toMatch(/did not report which adapter/i);
    expect(wired.textContent).not.toMatch(/noop/);
    expect(screen.getByTestId('wired-settles').textContent).toBe('no');
    expect(screen.getByTestId('wired-reports').textContent).toBe('no');
    expect(screen.getByTestId('coverage-credit').textContent).toMatch(/not credited/i);
    expect(screen.getByTestId('coverage-card').textContent).toMatch(/2 of 6/);
  });

  it('reads a closed census as credited coverage, naming the venue that earned it', async () => {
    await mounted(health({
      breaker_coverage: { configured: DECLARED, measured: DECLARED, unmeasured: [], wired: { venue: 'metamarket', settles: true, reports_inputs: true } },
    }));
    const card = await screen.findByTestId('coverage-card');
    expect(card.textContent).toMatch(/6 of 6/);
    expect(screen.getByTestId('coverage-wired').textContent).toContain('metamarket');
    expect(screen.getByTestId('coverage-credit').textContent).toMatch(/are credited/i);
    expect(screen.getByTestId('coverage-credit').textContent).not.toMatch(/not credited/i);
    expect(screen.queryByTestId('gap-DATA_STALE')).toBeNull();
  });

  // The console can be served against an API that predates this surface (separate deploy lanes). A
  // missing block is its own answer; rendering nothing at all would read as "no gaps".
  it('says the API does not report these surfaces instead of blanking, and still renders the verdict', async () => {
    await mounted(health({
      money_limits_kobo: undefined, money_breaches: undefined, breaker_coverage: undefined,
      loss_windows_available: undefined, loss_windows_error: undefined,
      loss_windows: undefined, loss_windows_unobserved: undefined,
    }));
    expect(await screen.findByTestId('health')).toBeTruthy();
    expect(screen.getByTestId('money-unreported').textContent).toMatch(/does not report/i);
    expect(screen.getByTestId('coverage-unreported').textContent).toMatch(/does not report/i);
    expect(screen.queryByTestId('window-day')).toBeNull();
    expect(screen.queryByTestId('gap-DATA_STALE')).toBeNull();
  });
});
// ── The window cell as a pure function ──────────────────────────────────────────────────────────
// Two of the nineteen census mutants survived the render suite, and both survivals were measured,
// not assumed. The cases below are what each one lacked. They call windowCell directly because the
// point is the cell's own arithmetic: a rendering assertion that a *coincidental* substring also
// satisfies is not a guard (that is exactly how the first one got through).
describe('Fund integrity tab — the window cell refuses two figures it could invent', () => {
  // CENSUS KILL (C9-M6). With the marks === 0 guard removed, a fund that has never been marked falls
  // into the measured-zero branch and windowCell returns signedKobo(0) = "₦0.00". The render suite
  // missed it because its copy assertion, /no baseline/i, is also present in the borrowed-baseline
  // note ("no baseline date"), so the mutant kept the test green while printing a naira amount for a
  // fund nobody has measured — the zero-read-as-clean lie this whole arc exists to kill.
  it('reports no amount at all for a fund that has never been marked, with the read available', () => {
    const cell = windowCell(health({ loss_windows_unobserved: true }), 'day');
    expect(cell.value).toBe('—');
    expect(cell.value).not.toMatch(/₦/);
    expect(cell.flow).toBe('—');
    expect(cell.note).toMatch(/no baseline recorded/i);
  });

  // CENSUS KILL (C9-M10). zeroDate() was unreachable in the render suite: every payload with marks > 0
  // in these fixtures carries a real baseline date. It is unreachable from the deployed handler too,
  // and that is a proof, not a guess: in wallet/fundloss.go lossWindows() leaves BaselineAsOf at its
  // zero value only on the `no marks at all` early return, and oldestBefore() fails only on an empty
  // slice, so marks > 0 implies a real timestamp. The guard therefore protects against a payload this
  // build cannot produce — an older or foreign serialiser — and the case below pins it directly rather
  // than contriving a render path. Without it timeAgo() prints the zero time as ~730000d ago.
  it('names a zero baseline date instead of an age, on a covered window', () => {
    const cell = windowCell(health({
      loss_windows_unobserved: false,
      loss_windows: windows({ day: { covered: true, marks: 12, loss_kobo: -100_000, baseline_as_of: '0001-01-01T00:00:00Z' } }),
    }), 'day');
    expect(cell.note).toMatch(/no baseline date/i);
    expect(cell.note).not.toMatch(/ago/);
  });

  it('names a zero baseline date instead of an age, on the borrowed-baseline branch', () => {
    const cell = windowCell(health({
      loss_windows_unobserved: false,
      loss_windows: windows({ day: { covered: false, marks: 3, loss_kobo: -100_000, baseline_as_of: '0001-01-01T00:00:00Z' } }),
    }), 'day');
    expect(cell.note).toMatch(/no baseline date/i);
    expect(cell.note).not.toMatch(/ago/);
  });
});
