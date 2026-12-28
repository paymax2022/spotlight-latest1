'use client';

/**
 * Shared rides — pool console (WP-F item 1).
 *
 * Deep-linkable from the needs-attention registry: the overview row's AttnHref is
 * `/admin/transport/pools?exceptionOnly=true`, so the filters live in the URL and the
 * first render already applies them.
 *
 * THE QUEUE IS NOT OWNED HERE. "Needs attention" is the backend's answer
 * (GET /admin/overview `overviewSpecs`, group "Travel"); this screen asks the pool endpoint
 * for the rows IT flags (`exceptionOnly`) and prints the server's own `exceptionCount`
 * beside them. No client-side exception rule, no derived count, no "looks stuck" heuristic —
 * an invented count on an ops screen is a lie with a number in it. (It used to read a
 * per-row `exceptions` array that the list projection never sends, which made the column
 * permanently blank; the array exists on the DETAIL read, where the kinds and severities
 * are rendered.)
 *
 * WHAT THE LIST ACTUALLY CARRIES. `PoolAdminRow` is the `PoolView` built with
 * `poolView(nil)` plus `settlementSummary` and `exceptionCount`, and `PoolView.Quote` is
 * `json:"quote,omitempty"` — so no list row has a `quote` and the locked-commission /
 * reserved pair CANNOT be shown here. Those two columns are on the detail page's Arithmetic
 * card, which reads them from the detail's own `quote`. What the list does send is money:
 * `settlementSummary.settledKobo` and `outstandingKobo` (= locked minus captured), which is
 * what these columns show now — chosen over deleting the money pair entirely, and over
 * rendering two permanent em-dashes. The follow-up backend ask (WP-D's file, so recorded in
 * the WP-F report rather than as a request note nobody reads): put `commission_locked_kobo`
 * and `reserved_kobo` on the LIST row, which already selects both columns in `poolRowCols`.
 *
 * MONEY: integer kobo throughout, formatted by the shared `Money` cell, with "—" kept
 * distinct from 0 (null here means the server's own read failed, not that the pool owes
 * nothing).
 */
import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { colors, thCell, tdCell } from '@/components/ui/vuexy';
import { listPools, poolFailureCopy } from '@/services/poolingAdminService';
import type { AdminPoolRow, PoolState } from '@/types/poolingAdmin';
import { POOL_STATES, POOL_PERMS, exceptionCountCell } from '@/types/poolingAdmin';
import {
  PageHeader, Card, Badge, StateNote, AuditedNotice, btn, input,
  Money, StateBadge, usePoolingAccess,
} from './_ui';

type Load =
  | { phase: 'loading' }
  | { phase: 'ok'; rows: AdminPoolRow[]; truncated: boolean; pages: number; limit: number | null }
  | { phase: 'error'; message: string; title: string; body: string; action?: { href: string; label: string }; retry: boolean };

function PoolList() {
  const access = usePoolingAccess();
  const router = useRouter();
  const sp = useSearchParams();

  const state = (sp.get('state') || '') as PoolState | '';
  const tripId = sp.get('tripId') || '';
  const exceptionOnly = sp.get('exceptionOnly') === 'true';

  const [load, setLoad] = useState<Load>({ phase: 'loading' });

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(sp.toString());
    if (v) next.set(k, v);
    else next.delete(k);
    router.replace(`/admin/transport/pools${next.toString() ? `?${next}` : ''}`);
  };

  const loadRows = useCallback(async () => {
    // Nothing is fetched before the flag+permission gate says this console exists for
    // the deployment and the session. The backend still decides per request.
    if (access.state !== 'ok') return;
    setLoad({ phase: 'loading' });
    try {
      const out = await listPools({ state: state || undefined, tripId: tripId || undefined, exceptionOnly });
      setLoad({ phase: 'ok', rows: out.pools, truncated: out.truncated, pages: out.pages, limit: out.limit });
    } catch (e) {
      // Same mapping the void dialog uses (audit A-14): the proxy's 503 FEATURE_DISABLED and
      // a 403 are different instructions from "the request failed", and a list with a raw
      // string and no Retry sends the operator to reload the browser. The slug named in a 403
      // sentence is the one THIS call needs — the pool list is gated on view, not manage.
      const f = poolFailureCopy(e, null, POOL_PERMS.view);
      setLoad({
        phase: 'error',
        message: e instanceof Error ? e.message : String(e),
        title: f.title,
        body: f.body,
        action: f.action,
        retry: f.retry !== 'never',
      });
    }
  }, [access.state, state, tripId, exceptionOnly]);

  useEffect(() => {
    void loadRows();
  }, [loadRows]);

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
  if (access.state === 'signed-out') {
    return (
      <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
        <PageHeader title="Shared rides" subtitle="Pool console for trip sharing (pooling)." />
        <StateNote kind="restricted">
          {/* A-13: this used to say "ask a super admin", which is the wrong instruction for
              somebody who simply has no session. Go is still the authority; this only picks
              the sentence. */}
          {access.cache === 'unreadable'
            ? 'This console cannot read its cached admin profile, so it has not loaded any pools. Sign in again — the permission itself is checked on every request, so nothing was guessed.'
            : 'No admin session is cached in this browser, so pools were not loaded. Sign in first — this is not a permission problem, and asking a super admin for a grant will not help until there is a session.'}{' '}
          <Link href="/admin/login" style={{ color: colors.primary }}>Sign in</Link>
        </StateNote>
      </div>
    );
  }
  if (access.state === 'denied') {
    return (
      <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
        <PageHeader title="Shared rides" subtitle="Pool console for trip sharing (pooling)." />
        <StateNote kind="restricted">
          This view needs <code>{POOL_PERMS.view}</code>, which your signed-in role does not
          have. Pools are not loaded — ask a super admin for pooling read access. (If you were
          granted it since signing in, sign out and back in: this sentence comes from a cached
          profile, and the server re-checks on every request.)
        </StateNote>
      </div>
    );
  }

  const rows = load.phase === 'ok' ? load.rows : [];

  return (
    <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
      <PageHeader
        title="Shared rides — pools"
        subtitle="Every trip pool, its settlement money, and the backend's own attention count. This table is read-only; a void is on the pool detail page."
        action={(
          <div style={{ display: 'flex', gap: '.5rem' }}>
            <button
              type="button"
              onClick={() => void loadRows()}
              style={btn()}
              disabled={load.phase === 'loading'}
            >
              {load.phase === 'loading' ? 'Loading…' : 'Refresh'}
            </button>
            <Link href="/admin/mobility" style={{ ...btn(), textDecoration: 'none', display: 'inline-block' }}>Mobility</Link>
          </div>
        )}
      />
      <AuditedNotice text={`Voiding a pool needs ${POOL_PERMS.manage}, carries a required reason, and is written to the transport audit log.`} />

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

      {load.phase === 'error' ? (
        <StateNote kind="error">
          <strong>{load.title}</strong> — {load.body}{' '}
          {load.retry ? (
            <button type="button" onClick={() => void loadRows()} style={{ ...btn(), marginLeft: '.4rem' }}>Retry</button>
          ) : null}
          {load.action ? (
            <Link href={load.action.href} style={{ color: colors.primary, marginLeft: '.5rem' }}>{load.action.label}</Link>
          ) : null}
          <span style={{ display: 'block', fontSize: '.72rem', color: colors.muted, marginTop: '.35rem' }}>
            The service said: {load.message}
          </span>
        </StateNote>
      ) : null}
      {load.phase === 'loading' ? <StateNote kind="loading">Loading pools…</StateNote> : null}
      {load.phase === 'ok' && load.rows.length === 0 ? (
        <StateNote kind="empty">
          {exceptionOnly
            ? 'The API reports no pools needing attention with these filters.'
            : 'No pools match these filters.'}
        </StateNote>
      ) : null}

      {/* Paging (A-7). The endpoint pages at `limit` (max 200) and answers `nextCursor`, so
          the console follows it until null. What it cannot know is WHY the server stopped —
          the list 200 has no reason field — so the only claim made here is the one the wire
          supports: rows exist beyond what was fetched. */}
      {load.phase === 'ok' && load.truncated ? (
        <StateNote kind="error">
          This list is INCOMPLETE: the server kept offering another page and the console
          stopped after {load.pages} page(s) of {load.limit ?? 'the default'} rows. Narrow the
          filters (state, or trip id) rather than reading this as the whole queue. The pooling
          list answer carries no field explaining the truncation, so nothing here can either.
        </StateNote>
      ) : null}

      {rows.length > 0 ? (
        <Card title={`Pools (${rows.length} returned${load.phase === 'ok' && load.pages > 1 ? ` over ${load.pages} page(s)` : ''})`}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.82rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', background: colors.headBg }}>
                  <th style={thCell}>Pool</th>
                  <th style={thCell}>Trip</th>
                  <th style={thCell}>State</th>
                  <th style={thCell}>Seats</th>
                  <th style={thCell}>Settled in</th>
                  <th style={thCell}>Commission outstanding</th>
                  <th style={thCell}>Settlement</th>
                  <th style={thCell}>v</th>
                  <th style={thCell}>Needs attention</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const sum = r.settlementSummary ?? {};
                  const attn = exceptionCountCell(r.exceptionCount);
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
                      {/* Money the LIST response really sends. `settlementSummary.settledKobo`
                          is the sum of settled participants' dues; null means the aggregate
                          read failed, which is not the same as ₦0 settled. */}
                      <td style={tdCell} title={sum.settledKobo == null ? 'Participants with a settlement row, in kobo. Not returned: the member aggregate read failed.' : undefined}>
                        <Money kobo={sum.settledKobo} />
                      </td>
                      {/* `outstandingKobo` is the contract's own definition: locked MINUS
                          captured. It is the closest the list comes to the locked commission
                          without a detail read, and it says so rather than claiming to be it. */}
                      <td style={tdCell} title="settlementSummary.outstandingKobo = commission locked minus captured (contract definition). null = the ledger read failed, not zero. The locked/reserved pair itself lives on the pool detail's Arithmetic card.">
                        <Money kobo={sum.outstandingKobo} muted />
                      </td>
                      <td style={tdCell}>
                        {sum.settlementState ? (
                          <StateBadge state={String(sum.settlementState)} />
                        ) : (
                          <span style={{ color: colors.muted }} title="settlementSummary.settlementState was not returned — unknown, not &quot;none settled&quot;">—</span>
                        )}
                      </td>
                      <td style={tdCell} title="state_version — the optimistic-concurrency token the void's idempotency key is derived from">
                        {typeof r.stateVersion === 'number' ? r.stateVersion : '—'}
                      </td>
                      <td style={tdCell} title={attn.title}>
                        {attn.badge ? (
                          <Badge status={attn.badge} label={attn.text} />
                        ) : (
                          <span style={{ color: attn.known ? colors.muted : colors.danger }}>{attn.text}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: '.72rem', color: colors.muted, marginTop: '.75rem' }}>
            &quot;Settled in&quot; is what participants have paid
            (settlementSummary.settledKobo); &quot;Commission outstanding&quot; is the platform&apos;s
            locked commission minus what the ledger has captured
            (settlementSummary.outstandingKobo). The LOCKED COMMISSION itself
            (commission_locked_kobo) and the reservation record (reserved_kobo) are NOT in the
            list answer — the list rows carry no `quote` — so they are on the pool detail
            page, which reads them from its own quote. &quot;—&quot; means the API did not
            return it, which is not the same as 0.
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
