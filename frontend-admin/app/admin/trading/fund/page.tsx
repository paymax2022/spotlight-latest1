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
 *     empty (migration 20272700000000_trading_fund_health.sql).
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
