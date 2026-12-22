'use client';

/**
 * Shared rides — pool console (WP-F item 1).
 *
 * Deep-linkable from the needs-attention registry: the overview row's AttnHref is
 * `/admin/transport/pools?exceptionOnly=true`, so the filters live in the URL and the
 * first render already applies them.
 *
 * THE QUEUE IS NOT OWNED HERE. "Needs attention" is the backend's answer
 * (GET /admin/overview `overviewSpecs`, group "Travel"); this screen only asks the pool
 * endpoint for the rows IT flags (`exceptionOnly`) and renders `exceptions` verbatim.
 * No client-side exception rule, no derived count, no "looks stuck" heuristic — an
 * invented count on an ops screen is a lie with a number in it.
 *
 * Money columns keep the distinction the brief demands: LOCKED COMMISSION
 * (`quote.commissionKobo`, the platform's cut, column `commission_locked_kobo`) versus
 * RESERVED (`quote.reservedKobo`, the reservation RECORD behind the delta rule, which is
 * not a balance and not money anybody has taken).
 */
import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { colors, thCell, tdCell } from '@/components/ui/vuexy';
import { listPools } from '@/services/poolingAdminService';
import type { AdminPoolRow, PoolState } from '@/types/poolingAdmin';
import { POOL_STATES, exceptionLabel, exceptionSeverity } from '@/types/poolingAdmin';
import {
  PageHeader, Card, Badge, StateNote, AuditedNotice, btn, input,
  Money, StateBadge, usePoolingAccess, POOL_PERMS,
} from './_ui';

function PoolList() {
  const access = usePoolingAccess();
  const router = useRouter();
  const sp = useSearchParams();

  const state = (sp.get('state') || '') as PoolState | '';
  const tripId = sp.get('tripId') || '';
  const exceptionOnly = sp.get('exceptionOnly') === 'true';

  const [rows, setRows] = useState<AdminPoolRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(sp.toString());
    if (v) next.set(k, v);
    else next.delete(k);
    router.replace(`/admin/transport/pools${next.toString() ? `?${next}` : ''}`);
  };

  const load = useCallback(async () => {
    // Nothing is fetched before the flag+permission gate says this console exists for
    // the deployment and the session. The backend still decides per request.
    if (access.state !== 'ok') return;
    setLoading(true);
    setError(null);
    try {
      const out = await listPools({ state: state || undefined, tripId: tripId || undefined, exceptionOnly });
      setRows(out.pools);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [access.state, state, tripId, exceptionOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  if (access.state === 'flag-off') {
    return (
      <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
        <PageHeader title="Shared rides" subtitle="Pool console for trip sharing (pooling)." />
        <StateNote kind="restricted">
          The pooling console is off in this deployment
          (NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED is not "true"; the backend gate is
          FEATURE_RIDE_POOLING_ENABLED). Nothing is loaded, and the nav entry is hidden too.
        </StateNote>
      </div>
    );
  }
  if (access.state === 'checking') {
    return (
      <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
        <PageHeader title="Shared rides" subtitle="Pool console for trip sharing (pooling)." />
        <StateNote kind="loading">Checking your access…</StateNote>
      </div>
    );
  }
  if (access.state === 'denied') {
    return (
      <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
        <PageHeader title="Shared rides" subtitle="Pool console for trip sharing (pooling)." />
        <StateNote kind="restricted">
          This view needs <code>{POOL_PERMS.view}</code>, which your role does not have.
          Pools are not loaded — ask a super admin for pooling read access.
        </StateNote>
      </div>
    );
  }

  return (
    <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
      <PageHeader
        title="Shared rides — pools"
        subtitle="Every trip pool, its locked money, and the settlement state behind it. Read-only except the void."
        action={(
          <div style={{ display: 'flex', gap: '.5rem' }}>
            <button type="button" onClick={() => void load()} style={btn()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
            <Link href="/admin/mobility" style={{ ...btn(), textDecoration: 'none', display: 'inline-block' }}>Mobility</Link>
          </div>
        )}
      />
      <AuditedNotice text="Voiding a pool needs mobility.pooling.manage, carries a required reason, and is written to the transport audit log." />

      <Card title="Filter">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '.75rem', alignItems: 'end' }}>
          <label style={{ fontSize: '.8rem', color: colors.muted }}>
            Pool state
            <select value={state} onChange={(e) => setParam('state', e.target.value)} style={{ ...input(), marginTop: 4 }}>
              <option value="">All states</option>
              {POOL_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={{ fontSize: '.8rem', color: colors.muted }}>
            Trip id (uuid)
            <input
              value={tripId}
              onChange={(e) => setParam('tripId', e.target.value)}
              placeholder="0f0e… exact match"
              style={{ ...input(), marginTop: 4 }}
            />
          </label>
          <label style={{ fontSize: '.8rem', color: colors.text, display: 'flex', alignItems: 'center', gap: '.4rem' }}>
            <input type="checkbox" checked={exceptionOnly} onChange={(e) => setParam('exceptionOnly', e.target.checked ? 'true' : '')} />
            Needs attention only
            <span style={{ color: colors.muted, fontSize: '.72rem' }}>(exceptionOnly — the backend&apos;s own flag, not a client-side guess)</span>
          </label>
        </div>
      </Card>

      {error ? <StateNote kind="error">{error}</StateNote> : null}
      {!error && loading && rows === null ? <StateNote kind="loading">Loading pools…</StateNote> : null}
      {!error && rows !== null && rows.length === 0 ? (
        <StateNote kind="empty">
          {exceptionOnly
            ? 'The API reports no pools needing attention with these filters.'
            : 'No pools match these filters.'}
        </StateNote>
      ) : null}

      {rows && rows.length > 0 ? (
        <Card title={`Pools (${rows.length} returned)`}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.82rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', background: colors.headBg }}>
                  <th style={thCell}>Pool</th>
                  <th style={thCell}>Trip</th>
                  <th style={thCell}>State</th>
                  <th style={thCell}>Seats</th>
                  <th style={thCell}>Locked commission</th>
                  <th style={thCell}>Reserved</th>
                  <th style={thCell}>Settlement</th>
                  <th style={thCell}>v</th>
                  <th style={thCell}>Needs attention</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const q = r.quote ?? {};
                  return (
                    <tr key={r.id} style={{ borderTop: `1px solid ${colors.border}` }}>
                      <td style={tdCell}>
                        <Link href={`/admin/transport/pools/${r.id}`} style={{ color: colors.primary, fontWeight: 600 }}>
                          {r.id.slice(0, 8)}
                        </Link>
                      </td>
                      <td style={{ ...tdCell, fontFamily: 'monospace' }} title={r.tripId}>{r.tripId.slice(0, 8)}</td>
                      <td style={tdCell}>
                        <StateBadge state={r.state} />
                        {r.closeReason ? <span style={{ fontSize: '.7rem', color: colors.muted, display: 'block' }}>{r.closeReason}</span> : null}
                      </td>
                      <td style={tdCell} title="seats_taken counts APPROVED members only">
                        {typeof r.seatsTaken === 'number' ? r.seatsTaken : '—'} / {typeof r.seatsTotal === 'number' ? r.seatsTotal : '—'}
                      </td>
                      {/* The platform's cut, locked at CONFIRMED — NOT the reservation. */}
                      <td style={tdCell}><Money kobo={q.commissionKobo} /></td>
                      {/* Reservation RECORD: the delta rule's memory, not a balance. */}
                      <td style={tdCell}><Money kobo={q.reservedKobo} muted /></td>
                      <td style={tdCell}>
                        {r.settlementSummary?.settlementState ? (
                          <StateBadge state={String(r.settlementSummary.settlementState)} />
                        ) : (
                          <span style={{ color: colors.muted }} title="settlementSummary is not defined in the fragment (wpF-settlement-summary.md)">—</span>
                        )}
                      </td>
                      <td style={tdCell} title="state_version — the optimistic-concurrency token the void's idempotency key is derived from">
                        {typeof r.stateVersion === 'number' ? r.stateVersion : '—'}
                      </td>
                      <td style={tdCell}>
                        {(r.exceptions ?? []).length === 0 ? (
                          <span style={{ color: colors.muted }}>—</span>
                        ) : (
                          (r.exceptions ?? []).map((ex, i) => (
                            <div key={`${ex.kind}-${i}`} style={{ marginBottom: 2 }}>
                              <Badge
                                status={exceptionSeverity(ex) === 'critical' ? 'critical' : 'pending'}
                                label={exceptionLabel(ex.kind)}
                              />
                              {ex.detail ? <span style={{ fontSize: '.7rem', color: colors.muted, marginLeft: 4 }}>{ex.detail}</span> : null}
                            </div>
                          ))
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: '.72rem', color: colors.muted, marginTop: '.75rem' }}>
            &quot;Locked commission&quot; is what the platform keeps (commission_locked_kobo);
            &quot;Reserved&quot; is the reservation record on the pool row
            (reserved_kobo) — a hold the delta rule remembers, not money anybody has taken.
            Both are shown in naira with the exact integer kobo underneath. &quot;—&quot; means
            the API did not return it, which is not the same as 0.
          </p>
        </Card>
      ) : null}
    </div>
  );
}

export default function PoolListPage() {
  return (
    <Suspense fallback={<div style={{ padding: '1rem', color: colors.muted }}>Loading pools…</div>}>
      <PoolList />
    </Suspense>
  );
}
