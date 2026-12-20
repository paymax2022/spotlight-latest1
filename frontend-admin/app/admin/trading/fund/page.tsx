'use client';

import { useCallback, useEffect, useState } from 'react';
import { getFundHealth, formatKobo } from '@/services/tradingAdminService';
import type { TradingFundHealth } from '@/types/tradingAdmin';
import {
  PageHeader, TradingTabs, Card, DisclosureNote, StateBlock, PermissionBanner,
  btn, th, td, timeAgo, TRADING_PERMS, useTradingPermission,
} from '../_ui';

/**
 * Fund integrity — the operator's read of the sentinel's last verdict (AI-trading Pillar 2,
 * §3 reconcile arc).
 *
 * The sentinel (backend/internal/trading/wallet/sentinel.go) runs hourly: it snapshots NAV,
 * then pairs the fund's books against themselves. When the pairing disagrees — or when it
 * could not run — it HALTS the fund, and Subscribe refuses new cash while Redeem stays open.
 * This screen is how a human finds out which of those states the fund is in and what to do.
 *
 * Three things drive the copy below, and each exists because the wrong version of it is a
 * real failure mode:
 *   - "no verdict" is shown as its own state, never as a clean row. An empty answer that
 *     renders as an all-clear is how a fund with no sentinel survives a deploy — the same
 *     reason public.trading_fund_health ships a seeded never_swept row instead of starting
 *     empty (migration 20272900000000_trading_fund_health.sql).
 *   - every axis is rendered WITH its sign, because "cash is short" and "cash appeared" are
 *     different investigations.
 *   - a NAV snapshot failure is reported but never dressed as a halt: it is bookkeeping, and
 *     member deposits do not stop for a lost history row.
 *
 * Read the in-process verdict, not the table. The sweep writes the row for the Operations
 * console and for restart survival; the handler answers from memory, so a halt is visible
 * here the instant it is decided rather than after a database round-trip. The two can differ
 * for milliseconds (the boot sweep runs immediately), and a database that is struggling
 * enough to lose the echo still reports its verdict on this page.
 */

// wallet.FundSentinelInterval and wallet.fundSweepGrace, restated for the clock test below.
// The Operations console's `trading-sentinel` row (backend/internal/handlers/admin_overview.go)
// counts staleness at the same 3 hours; if that window moves, move this one with it, or the
// tile and this page disagree about the same row.
export const SENTINEL_INTERVAL_MIN = 60;
export const SENTINEL_STALE_AFTER_MIN = 180;

type FundVerdictState = 'no-verdict' | 'halted' | 'stale' | 'clean';

/** The one decision this screen makes: which of four states the payload describes. */
export function classifyFundHealth(h: TradingFundHealth, now = Date.now()): FundVerdictState {
  if (!h.has_verdict) return 'no-verdict';
  if (h.halted) return 'halted';
  const swept = new Date(h.swept_at).getTime();
  if (Number.isNaN(swept) || now - swept > SENTINEL_STALE_AFTER_MIN * 60_000) return 'stale';
  return 'clean';
}

// Signed naira: the sign is the finding, so it is rendered outside formatKobo rather than
// relying on the locale formatter to keep it.
function signedKobo(kobo: number): string {
  const s = kobo < 0 ? '-' : kobo > 0 ? '+' : '';
  return `${s}${formatKobo(Math.abs(kobo))}`;
}
function signedInt(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

interface Axis {
  key: keyof TradingFundHealth & string;
  label: string;
  /** Which side of the pairing this axis compares, and what a nonzero answer costs. */
  meaning: string;
  fmt: (h: TradingFundHealth) => string;
}

// Field names double as the row testids and mirror the handler's response keys, so a rename
// on either side of the wire shows up as a missing row rather than a silently blank cell.
const AXES: Axis[] = [
  {
    key: 'unit_drift', label: 'Unit drift',
    meaning: 'Units issued minus units the ledger legs support. Signed: negative means members hold units the fund cannot account for.',
    fmt: (h) => signedInt(h.unit_drift),
  },
  {
    key: 'aum_drift_kobo', label: 'AUM drift',
    meaning: 'NAV-implied fund value minus the cash actually recorded. Paper mode has no venue positions yet, so this axis is still a self-comparison.',
    fmt: (h) => signedKobo(h.aum_drift_kobo),
  },
  {
    key: 'mints_unbacked', label: 'Unbacked mints',
    meaning: 'Subscriptions that minted units with no matching ledger debit. Corruption at any age — this axis ignores the sweep grace window.',
    fmt: (h) => String(h.mints_unbacked),
  },
  {
    key: 'unposted_obligation', label: 'Unposted obligations',
    meaning: 'Settled redemptions whose payout leg was never written. A member is owed money the books do not show.',
    fmt: (h) => String(h.unposted_obligation),
  },
  {
    key: 'orphan_legs', label: 'Orphan legs',
    meaning: 'Journal entries with no order behind them — the shape a crash between two transactions leaves.',
    fmt: (h) => String(h.orphan_legs),
  },
  {
    key: 'orphan_kobo', label: 'Orphan kobo',
    meaning: 'Money moved by those unmatched legs. Signed, so the direction of the leak is readable.',
    fmt: (h) => signedKobo(h.orphan_kobo),
  },
];

function anyDrift(h: TradingFundHealth): boolean {
  return AXES.some((a) => (h[a.key] as number) !== 0);
}

// ── The money windows (AI-trading §3, commits 5–7 of the reconcile arc) ──────────────────────
//
// The sentinel above answers "do the books agree with themselves". These two surfaces answer the
// other half of the go/no-go: "is the fund allowed to lose this much", and "which of the guards
// that decide that question can actually fire in this build". Both were added to the handler in the
// same arc precisely because the wire shape lies: risk.Codes(nil) is an EMPTY array, so a fund whose
// books could not be read serialises identically to a compliant one, and windowLossKobo returns
// <= 0, so a profit and a flat fund are the same number.
// The three windows the gate reads, in the order risk.LossWindowBreaches walks them, with the risk
// code each one breaches. A fourth window added on the Go side shows up here as a missing row,
// which is what the cap/window tests below are for.
type WindowKey = 'day' | 'week' | 'month';

const WINDOWS: { key: WindowKey; label: string; span: string; breach: string }[] = [
  { key: 'day', label: 'Daily', span: '24h', breach: 'MAX_DAILY_LOSS' },
  { key: 'week', label: 'Weekly', span: '7d', breach: 'MAX_WEEKLY_LOSS' },
  { key: 'month', label: 'Monthly', span: '30d', breach: 'MAX_MONTHLY_LOSS' },
];

/**
 * The five answers this half of the screen can give, in fail-closed order.
 *
 * `unreported` is first because deploy skew is the case with no data at all, and `unreadable`
 * before `breached` because an empty breach list caused by a failed read must never be dressed as
 * compliance — that inversion is the defect this whole arc exists to kill.
 */
export type MoneyState = 'unreported' | 'unreadable' | 'breached' | 'unobserved' | 'within';

export function classifyMoney(h: TradingFundHealth): MoneyState {
  if (h.money_limits_kobo === undefined || h.loss_windows_available === undefined) return 'unreported';
  if (!h.loss_windows_available) return 'unreadable';
  if ((h.money_breaches ?? []).length > 0) return 'breached';
  if (h.loss_windows_unobserved) return 'unobserved';
  return 'within';
}

// Deliberately worded so the unreadable verdict cannot contain the words the compliant verdict is
// pinned against ("within", "no loss"): the fund’s state is unknown, and the copy has to survive
// being skimmed by an operator at 2am.
function moneyStateCopy(h: TradingFundHealth, state: MoneyState): string {
  switch (state) {
    case 'unreadable': return 'NO VERDICT — the live fund read failed, so nothing below was measured. The empty breach list is the sound of the calculator being put away, not a clean bill.';
    case 'breached': return `OVER CAP — realised loss reached the declared limit (${(h.money_breaches ?? []).join(', ')}). New subscriptions are gated; redemptions stay open.`;
    case 'unobserved': return 'No window can see its own start: this fund has no NAV mark at or before the opening instant of any window, so it has never been observed losing or holding. The figures below stand in from the oldest mark there is.';
    case 'within': return 'Within every cap on the windows that could be read.';
    default: return '';
  }
}

/** Go’s zero time on the wire. It is an absent reading, and timeAgo() would print it as an age. */
function zeroDate(s?: string | null): boolean {
  return !s || s.startsWith('0001-01-01');
}

/**
 * A cap of 0 means the platform declared NO such cap (risk.LossWindowBreaches guards each window
 * with `> 0`), so it must not read as a zero-naira allowance. An absent caps block is already
 * handled upstream as `unreported`, so the caller’s fallback lands here as “no cap declared” —
 * never as a number nobody published.
 */
function capText(kobo: number): string {
  return kobo > 0 ? formatKobo(kobo) : 'no cap declared';
}

interface WindowCell { value: string; note: string; flow: string }

/**
 * One window as the operator may honestly read it. The three refusals here are the point of the
 * function: no figure when the read failed, no figure when there is no baseline to measure from,
 * and no plus sign ever — `windowLossKobo` returns <= 0, so zero means "did not lose" and money
 * that gained is indistinguishable from money that sat still.
 */
export function windowCell(h: TradingFundHealth, key: WindowKey): WindowCell {
  if (!h.loss_windows_available) {
    return { value: 'not measured', note: 'the live risk read failed, so no number is shown', flow: '—' };
  }
  const w = h.loss_windows?.[key];
  if (!w || w.marks === 0) {
    return { value: '—', note: 'no baseline recorded: the fund has no mark to measure a change from', flow: '—' };
  }
  const flow = signedKobo(w.net_flow_kobo);
  if (!w.covered) {
    return {
      value: signedKobo(w.loss_kobo),
      note: `${w.marks} marks · no mark at the window’s start — measured from the oldest one (${zeroDate(w.baseline_as_of) ? 'no baseline date' : timeAgo(w.baseline_as_of)})`,
      flow,
    };
  }
  return {
    value: w.loss_kobo < 0 ? signedKobo(w.loss_kobo) : `${formatKobo(0)} — did not lose`,
    note: `${w.marks} marks · baseline ${zeroDate(w.baseline_as_of) ? 'no baseline date' : timeAgo(w.baseline_as_of)}`,
    flow,
  };
}

// ── Breaker coverage (commits 6 and 8) ────────────────────────────────────────────────────────
type Wired = NonNullable<TradingFundHealth['breaker_coverage']>['wired'];
const WIRED_UNKNOWN: Wired = { venue: 'unknown', settles: false, reports_inputs: false };

/**
 * An adapter’s own measurements are believed only when it attests that its fills settle money and
 * reports which inputs it measured (circuit_coverage.go `creditedInputs`). A §12 PAPER venue really
 * does compute slippage over stored fills, and none of it is creditable — its fills cannot lose a
 * naira — so a short gap list next to `settles: false` describes an unconnected build, not a safe
 * fund. Saying so is the whole job of this card.
 */
export function coverageCredited(cov: NonNullable<TradingFundHealth['breaker_coverage']>): boolean {
  return cov.wired.settles && cov.wired.reports_inputs;
}

const MONO = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.72rem' };

/**
 * The money half of the screen. Every cell is rendered from the payload’s own honesty fields, and
 * the three states that are NOT measurements — surface absent, read failed, no baseline — each say
 * so in the cell itself, because a risk table that shows ₦0.00 for a fund nobody could read is the
 * same lie the Go side spent five commits killing.
 */
function MoneyCard({ h }: { h: TradingFundHealth }) {
  const state = classifyMoney(h);
  const breaches = h.money_breaches ?? [];
  const good = state === 'within';
  const bad = state === 'breached';
  const tone = good
    ? { border: '1px solid #bbf7d0', background: '#f0fdf4', color: '#15803d' }
    : bad
      ? { border: '1px solid #fca5a5', background: '#fef2f2', color: '#b91c1c' }
      : { border: '1px solid #fde68a', background: '#fffbeb', color: '#92400e' };
  const chip = state === 'unreported' ? 'not reported'
    : state === 'unreadable' ? 'no verdict'
      : state === 'breached' ? 'over cap'
        : state === 'unobserved' ? 'never observed' : 'within limits';
  const right = <span data-testid="money-summary" style={{ fontSize: '0.78rem', fontWeight: 700, color: tone.color }}>{chip}</span>;

  if (state === 'unreported') {
    return (
      <div data-testid="money-card">
        <Card title="Loss windows — the money the fund may lose" right={right}>
          <div data-testid="money-unreported" style={{ fontSize: '0.8rem', color: '#6b7280', maxWidth: 900 }}>
            This API build does not report the fund’s loss windows, so nothing on this card is a verdict about
            them. The caps live in <code>serverPolicy()</code> (backend/internal/trading/promotion_handler.go)
            and the measurement in <code>wallet.FundRiskState</code>; both reach this screen once the backend
            that answers <code>loss_windows_available</code> is deployed. The gate is still enforcing them —
            this page simply cannot see the numbers.
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div data-testid="money-card">
      <Card title="Loss windows — the money the fund may lose" right={right}>
        <div data-testid="money-state" style={{ ...tone, borderRadius: '0.5rem', padding: '0.6rem 0.8rem', marginBottom: '0.75rem', fontSize: '0.82rem' }}>
          {moneyStateCopy(h, state)}
        </div>

        {state === 'unreadable' && (
          <div data-testid="money-error" style={{ ...MONO, color: '#7f1d1d', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '0.375rem', padding: '0.4rem 0.6rem', marginBottom: '0.75rem', whiteSpace: 'pre-wrap' }}>
            {h.loss_windows_error || 'the live read returned no error string'}
          </div>
        )}

        {breaches.length > 0 && (
          <div data-testid="money-breaches" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            {breaches.map((c) => (
              <span key={c} style={{ padding: '0.1rem 0.55rem', borderRadius: 9999, fontSize: '0.72rem', fontWeight: 700, color: '#b91c1c', background: '#fee2e2', whiteSpace: 'nowrap' }}>{c}</span>
            ))}
          </div>
        )}

        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th()}>Window</th><th style={th()}>Cap</th><th style={th()}>Realised loss, and how it was measured</th><th style={th()}>Net member flow</th>
          </tr></thead>
          <tbody>
            {WINDOWS.map((w) => {
              const cap = h.money_limits_kobo?.[w.key] ?? 0;
              const cell = windowCell(h, w.key);
              const breached = breaches.includes(w.breach);
              const win = h.loss_windows?.[w.key];
              const borrowed = !!win && !win.covered && win.marks > 0;
              return (
                <tr key={w.key} style={breached ? { background: '#fef2f2' } : undefined}>
                  <td style={td()}>
                    <span style={{ fontWeight: 600, color: '#374151' }}>{w.label}</span>
                    <div style={{ fontSize: '0.68rem', color: '#9ca3af' }}><code>{w.span}</code> · <code>{w.breach}</code></div>
                  </td>
                  <td data-testid={`cap-${w.key}`} style={{ ...td(), fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: cap > 0 ? '#374151' : '#92400e' }}>{capText(cap)}</td>
                  <td data-testid={`window-${w.key}`} style={{ ...td(), color: breached ? '#b91c1c' : '#374151' }}>
                    <div style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', fontWeight: breached ? 700 : 400 }}>{cell.value}</div>
                    <div style={{ color: borrowed ? '#92400e' : '#6b7280', fontSize: '0.7rem', maxWidth: 460 }}>{cell.note}</div>
                  </td>
                  <td style={{ ...td(), fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: '#4b5563' }}>{cell.flow}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p style={{ margin: '0.75rem 0 0', fontSize: '0.75rem', color: '#6b7280', maxWidth: 900 }}>
          A loss is signed and never positive: <code>windowLossKobo</code> returns ≤ 0, so a zero reads
          “did not lose” rather than “gained” — profit and a flat fund are the same number on this wire. Flow
          is what members moved, shown apart because the drawdown gate stops on the loss, not the outflow.
        </p>
      </Card>
    </div>
  );
}

/**
 * The breaker census (commits 6 and 8). `configured` is the policy an operator signed off; `measured`
 * is the subset with a live input; `wired` says why the two differ. The venue name is the only thing
 * separating “install an adapter” from “wire the real one”, so it is rendered verbatim and an absent
 * `wired` block is named rather than defaulted to something reassuring.
 */
function CoverageCard({ cov }: { cov?: TradingFundHealth['breaker_coverage'] }) {
  if (!cov) {
    return (
      <div data-testid="coverage-card">
        <Card title="Breaker coverage — which guards can actually fire">
          <div data-testid="coverage-unreported" style={{ fontSize: '0.8rem', color: '#6b7280', maxWidth: 900 }}>
            This API build does not report which circuit breakers have live inputs, so the number of asleep
            guards is unknown here rather than zero. The census is derived from the venue adapter the handler
            holds (<code>circuit_coverage.go</code>) and arrives with the backend that answers
            <code>breaker_coverage</code>.
          </div>
        </Card>
      </div>
    );
  }

  const wired: Wired = (cov as { wired?: Wired }).wired ?? WIRED_UNKNOWN;
  const credited = coverageCredited({ ...cov, wired });
  const nothingWired = wired.venue === 'none';
  const unknownWired = wired.venue === 'unknown';
  const live = new Set(cov.measured);

  return (
    <div data-testid="coverage-card">
      <Card
        title="Breaker coverage — which guards can actually fire"
        right={<span data-testid="coverage-summary" style={{ fontSize: '0.78rem', fontWeight: 700, color: credited ? '#15803d' : '#92400e' }}>{`${cov.measured.length} of ${cov.configured.length} measured`}</span>}
      >
        <div data-testid="coverage-wired" style={{ fontSize: '0.78rem', color: '#4b5563', marginBottom: '0.5rem' }}>
          {unknownWired
            ? 'This API build did not report which adapter it holds, so nothing below is credited from it. '
            : nothingWired
              ? 'No adapter is installed in this build at all, so the census below is the floor the NAV series gives, not a venue’s answer. '
              : <>Derived from the adapter this build holds: <code>{wired.venue}</code>{' · '}</>}
          settles real money: <b data-testid="wired-settles" style={{ color: wired.settles ? '#15803d' : '#b91c1c' }}>{wired.settles ? 'yes' : 'no'}</b>
          {' · reports its own inputs: '}<b data-testid="wired-reports" style={{ color: wired.reports_inputs ? '#15803d' : '#b91c1c' }}>{wired.reports_inputs ? 'yes' : 'no'}</b>
        </div>

        <div data-testid="coverage-credit" style={{ fontSize: '0.78rem', color: credited ? '#4b5563' : '#92400e', background: credited ? '#f0fdf4' : '#fffbeb', border: `1px solid ${credited ? '#bbf7d0' : '#fde68a'}`, borderRadius: '0.5rem', padding: '0.5rem 0.7rem', marginBottom: '0.75rem', maxWidth: 980 }}>
          {credited
            ? 'The adapter’s own numbers are credited: it attests that its fills settle money and reports the inputs it measured, so the live list is what this build can actually enforce — not a threshold waiting for data.'
            : 'The venue’s own numbers are not credited. An adapter counts only when it both attests that its fills settle money and reports the inputs it measured, so the gaps below describe what this build cannot see. A paper venue measures real slippage over real stored fills and still closes nothing, because its fills cannot lose a naira.'}
        </div>

        <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          {cov.configured.map((code) => (
            <span
              key={code}
              data-testid={live.has(code) ? `live-${code}` : undefined}
              style={{ padding: '0.1rem 0.55rem', borderRadius: 9999, fontSize: '0.7rem', fontWeight: 700, whiteSpace: 'nowrap', color: live.has(code) ? '#15803d' : '#92400e', background: live.has(code) ? '#dcfce7' : '#fef3c7' }}
            >
              {code}
            </span>
          ))}
        </div>

        {cov.unmeasured.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={th()}>Guard with no input</th><th style={th()}>What is missing</th></tr></thead>
            <tbody>
              {cov.unmeasured.map((g) => (
                <tr key={g.code} data-testid={`gap-${g.code}`}>
                  <td style={{ ...td(), whiteSpace: 'nowrap' }}><code style={{ color: '#92400e', fontWeight: 600 }}>{g.code}</code></td>
                  <td style={{ ...td(), color: '#4b5563', maxWidth: 640 }}>{g.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {cov.unmeasured.length === 0 && (
          <p style={{ margin: 0, fontSize: '0.78rem', color: '#15803d' }}>Every declared breaker has a live input in this build.</p>
        )}
      </Card>
    </div>
  );
}

export default function TradingFundHealthPage() {
  const { allowed: canView } = useTradingPermission(TRADING_PERMS.auditRead);
  const [health, setHealth] = useState<TradingFundHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setHealth(await getFundHealth()); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const state: FundVerdictState | 'error' = health ? classifyFundHealth(health) : 'error';

  return (
    <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
      <PageHeader
        title="Trading — Fund Integrity"
        subtitle="Does the fund’s money agree with itself — and is it open to deposits right now?"
        action={<button onClick={() => void load()} style={btn()}>Refresh</button>}
      />
      <TradingTabs active="fund" />
      <DisclosureNote>
        An hourly sweep re-pairs the fund’s books and records its verdict. Drift — or a scan
        that could not run — closes the fund to <strong>new deposits</strong>; members can
        still redeem, because the fund’s integrity is the platform’s problem, not a reason to
        trap someone’s money. A clean sweep releases the halt by itself, so nothing here is a
        switch an operator has to remember to turn back on.
      </DisclosureNote>

      {!canView && <PermissionBanner permission={TRADING_PERMS.auditRead} />}
      {error && <p style={{ color: '#dc2626' }}>{error}</p>}

      <StateBlock loading={loading} error={null} empty={false} emptyText="No verdict.">
        {health && (
          <>
            <div
              data-testid="health"
              style={{
                border: `1px solid ${state === 'clean' ? '#bbf7d0' : state === 'halted' ? '#fca5a5' : '#fde68a'}`,
                background: state === 'clean' ? '#f0fdf4' : state === 'halted' ? '#fef2f2' : '#fffbeb',
                color: state === 'clean' ? '#15803d' : state === 'halted' ? '#b91c1c' : '#92400e',
                borderRadius: '0.5rem', padding: '0.7rem 0.9rem', marginBottom: '0.75rem', fontSize: '0.9rem', fontWeight: 600,
              }}
            >
              {state === 'clean' && <>● Fund integrity clean — open to deposits. Last sweep {timeAgo(health.swept_at)}.</>}
              {state === 'halted' && <>● Fund integrity HALTED — new deposits are suspended. Last sweep {timeAgo(health.swept_at)}.</>}
              {state === 'stale' && <>● Fund integrity reads clean, but no sweep has run recently. Last sweep {timeAgo(health.swept_at)}.</>}
              {state === 'no-verdict' && <>● No sweep has run in this process — the fund has never been checked since boot.</>}
            </div>

            {state !== 'clean' && (
              <div
                data-testid="health-alert"
                style={{ border: '1px solid #fda4af', background: '#fff1f2', color: '#9f1239', borderRadius: '0.5rem', padding: '0.7rem 0.9rem', marginBottom: '1.25rem', fontSize: '0.82rem' }}
              >
                {state === 'halted' && (
                  <>
                    <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.78rem', marginBottom: '0.4rem', whiteSpace: 'pre-wrap', color: '#7f1d1d' }}>{health.reason || 'the sentinel reported drift with no reason'}</div>
                    <div>New deposits are suspended until a sweep passes. Redemptions stay open — do not tell an applicant they are blocked by their own KYC; this is the fund.</div>
                    <div style={{ marginTop: '0.35rem', color: '#881337' }}>Reconcile the money behind the axis above, then wait for the next hourly pass: it releases the halt on its own.</div>
                  </>
                )}
                {state === 'stale' && (
                  <>
                    No sweep in over {SENTINEL_STALE_AFTER_MIN / 60} hours (last verdict {timeAgo(health.swept_at)}),
                    so it no longer describes the fund — it describes whenever the sweep last managed to run.
                    Check that the API process started the sentinel (look for
                    <code>[trading] fund sentinel started</code> in the boot log) and that
                    <code>FEATURE_TRADING_ENABLED</code> is on. The Operations console counts this as a Money attention item.
                  </>
                )}
                {state === 'no-verdict' && (
                  <>
                    The sentinel has not swept since this process started. Either the module is enabled but its runner
                    never launched, or the boot sweep is still in flight. Until it reports, the fund stays open to
                    deposits by design — an un-started sentinel must not be mistaken for a clean one, and this row is
                    the reason the dashboard can tell them apart.
                  </>
                )}
              </div>
            )}

            <Card
              title="Last sweep"
              right={<span data-testid="last-sweep" style={{ fontSize: '0.78rem', color: '#6b7280' }}>{health.has_verdict ? `${timeAgo(health.swept_at)} · ${new Date(health.swept_at).toISOString().replace('T', ' ').slice(0, 16)} UTC` : 'no sweep recorded'}</span>}
            >
              <div data-testid="verdict-source" style={{ fontSize: '0.75rem', color: '#6b7280', marginBottom: '0.75rem' }}>
                Answered from the API process that swept. The same verdict is echoed to
                {' '}<code>public.trading_fund_health</code>, which is the row the Operations console counts.
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>
                  <th style={th()}>Pairing axis</th><th style={th()}>Value</th><th style={th()}>What it compares</th>
                </tr></thead>
                <tbody>
                  {AXES.map((a) => {
                    const v = (health[a.key] as number) ?? 0;
                    const dirty = v !== 0;
                    return (
                      <tr key={a.key} data-testid={`axis-${a.key}`} style={dirty ? { background: '#fef2f2' } : undefined}>
                        <td style={td()}>
                          <span style={{ fontWeight: 600, color: dirty ? '#b91c1c' : '#374151' }}>{a.label}</span>
                          <div style={{ fontSize: '0.68rem', color: '#9ca3af' }}><code>{a.key}</code></div>
                        </td>
                        <td style={{ ...td(), fontVariantNumeric: 'tabular-nums', color: dirty ? '#b91c1c' : '#374151', whiteSpace: 'nowrap' }}>{a.fmt(health)}</td>
                        <td style={{ ...td(), color: '#4b5563', maxWidth: 460 }}>{a.meaning}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!anyDrift(health) && (
                <p style={{ margin: '0.75rem 0 0', fontSize: '0.78rem', color: '#6b7280' }}>
                  Every axis is zero. That means the last scan agreed with itself — not that a scan has ever run;
                  the banner above is what distinguishes those.
                </p>
              )}
            </Card>

            <MoneyCard h={health} />
            <CoverageCard cov={health.breaker_coverage} />

            <Card title="NAV history">
              {health.snapshot_error ? (
                <div data-testid="snapshot-error" style={{ border: '1px solid #fde68a', background: '#fffbeb', color: '#92400e', borderRadius: '0.5rem', padding: '0.6rem 0.8rem', fontSize: '0.8rem' }}>
                  <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Last snapshot failed</div>
                  <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.75rem', whiteSpace: 'pre-wrap' }}>{health.snapshot_error}</div>
                  <div style={{ marginTop: '0.35rem', color: '#a16207' }}>
                    This is bookkeeping: the ladder and the drawdown gate read NAV history, so the gap must be
                    closed — but it does not halt the fund and it does not stop deposits.
                  </div>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: '0.8rem', color: '#6b7280' }}>
                  Snapshots are being written on the hourly tick. A failure here is reported without closing the fund.
                </p>
              )}
            </Card>
          </>
        )}
      </StateBlock>
    </div>
  );
}
