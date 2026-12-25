'use client';

/**
 * One pool: the manifest, the arithmetic the row locked, the hold/release trail, and the
 * invites — which is what an operator needs to answer "why does this commuter owe this
 * much?" without SSHing into Postgres.
 *
 * PRIVACY (brief §79). This page renders, for every commuter but the primary: leg
 * distances in metres, area labels, and amounts. It never renders a participant PIN, a
 * token, or an exact address belonging to another commuter. `PoolInvite.url` is in the
 * schema and is deliberately NOT printed: revocation is the admin action, reading
 * somebody's join link is not.
 *
 * THE ARITHMETIC IS A CHECK, NOT A SECOND ENGINE. `poolMath` re-adds the numbers the API
 * returned (integer kobo only) and prints the identities
 *   gross = fare + Σ bonuses   and   net = gross − commission_locked
 * beside the server's own values. Shares are never recomputed here — that arithmetic
 * lives in the Go `pooling` package and the golden fixture is its oracle (design D-11).
 */
import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { colors, thCell, tdCell } from '@/components/ui/vuexy';
import { getPool, getTransportAudit, poolFailureCopy } from '@/services/poolingAdminService';
import type {
  Pool, PoolDetail, PoolParticipantRow, TransportAuditRow,
} from '@/types/poolingAdmin';
import {
  AUDIT_FEED_WINDOW, POOL_PERMS, POOL_VOID_AUDIT_ACTION, auditFeedCapped, exceptionLabel,
  exceptionSeverity, exceptionWhy, poolAuditRows,
} from '@/types/poolingAdmin';
import { checkPoolBalances, splitParticipants } from '@/lib/poolMath';
import {
  PageHeader, Card, Badge, StateNote, AuditedNotice, btn, btnPrimary, btnDisabled,
  Money, KV, StateBadge, dateTime, metres, usePoolingAccess,
} from '../_ui';
import { VoidPoolDialog, voidTerminalState } from '../VoidPoolDialog';

/** A participant's own hold/release lines, taken from what the API returned. */
function participantTrail(p: PoolParticipantRow, detail: PoolDetail) {
  const entries = detail.journalEntries ?? [];
  return entries.filter((e) => !e.participantId || e.participantId === p.id);
}

/**
 * `old_value` / `new_value` are free-form JSONB, so there is no schema to render against.
 * The void writes `{state, reserved_kobo}` → `{state, released_kobo, idempotency_key}`;
 * showing those keys verbatim (and nothing else) is what makes "the reservation went from
 * 145000 to 0" readable without the console inventing a summary sentence the row does not
 * contain. An unreadable payload prints its key count, never a guess.
 */
function auditDelta(row: TransportAuditRow): string {
  const pick = (v: unknown): string => {
    if (v === null || v === undefined) return '—';
    if (typeof v !== 'object') return String(v);
    const keys = ['state', 'reserved_kobo', 'released_kobo'];
    const obj = v as Record<string, unknown>;
    const shown = keys.filter((k) => obj[k] !== undefined).map((k) => `${k}=${String(obj[k])}`);
    return shown.length ? shown.join(', ') : `${Object.keys(obj).length} field(s)`;
  };
  return `${pick(row.old_value)} → ${pick(row.new_value)}`;
}

/**
 * The audit rail, in its own state so a refusal there cannot blank the pool it annotates.
 *
 * `GET /admin/transport/audit` answers with every transport entity's newest 200 events and
 * takes no parameters, so this screen selects this pool's rows out of that window. That is a
 * filter over real returned rows — never a substitute for a read the endpoint does not
 * offer: an empty card therefore says "not in the returned window", which is NOT the same
 * claim as "no audit row was written".
 */
type AuditLoad =
  | { phase: 'loading' }
  | { phase: 'ok'; rows: TransportAuditRow[]; returned: boolean; total: number }
  | { phase: 'error'; title: string; body: string; message: string };

function usePoolAudit(id: string, enabled: boolean) {
  const [audit, setAudit] = useState<AuditLoad>({ phase: 'loading' });

  const load = useCallback(async () => {
    if (!enabled) return;
    setAudit({ phase: 'loading' });
    try {
      const feed = await getTransportAudit();
      setAudit({ phase: 'ok', rows: poolAuditRows(feed.rows, id), returned: feed.returned, total: feed.rows.length });
    } catch (e) {
      // The feed is gated on `mobility.view`, not on the pooling slugs, so a pooling reader
      // can legitimately be refused here. Say which permission, and keep the pool visible.
      const f = poolFailureCopy(e, null, 'mobility.view');
      setAudit({
        phase: 'error',
        title: f.title,
        body: `${f.body} The pool itself loaded fine — only its audit trail is unavailable.`,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }, [enabled, id]);

  useEffect(() => {
    void load();
  }, [load]);

  return { audit, reload: load };
}

export default function PoolDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const access = usePoolingAccess();

  const [detail, setDetail] = useState<PoolDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<
    (ReturnType<typeof poolFailureCopy> & { message: string }) | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);

  const load = useCallback(async () => {
    if (access.state !== 'ok') return;
    setLoading(true);
    setFailure(null);
    try {
      setDetail(await getPool(id));
    } catch (e) {
      setDetail(null);
      const f = poolFailureCopy(e, null, POOL_PERMS.view);
      setFailure({ ...f, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [access.state, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const error = failure ? failure.message : null;
  const { audit, reload: reloadAudit } = usePoolAudit(id, access.state === 'ok' && !loading && !error);

  const shell = (
    <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
      <PageHeader
        title="Pool detail"
        subtitle={id}
        action={<Link href="/admin/transport/pools" style={{ ...btn(), textDecoration: 'none', display: 'inline-block' }}>← All pools</Link>}
      />
    </div>
  );

  if (access.state === 'flag-off') {
    return (
      <>
        {shell}
        <StateNote kind="restricted">
          The pooling console is off in this deployment (NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED
          is not &quot;true&quot;). This pool was not fetched.
        </StateNote>
      </>
    );
  }
  if (access.state === 'checking') {
    return (
      <>
        {shell}
        <StateNote kind="loading">Checking your access…</StateNote>
      </>
    );
  }
  if (access.state === 'signed-out') {
    return (
      <>
        {shell}
        <StateNote kind="restricted">
          {/* A-13: no cached profile is a sign-in problem, not a grant problem. */}
          {access.cache === 'unreadable'
            ? 'This console cannot read its cached admin profile, so the pool was not fetched. Sign in again.'
            : 'No admin session is cached in this browser, so this pool was not fetched. Sign in first — nothing here is a permission verdict.'}{' '}
          <Link href="/admin/login" style={{ color: colors.primary }}>Sign in</Link>
        </StateNote>
      </>
    );
  }
  if (access.state === 'denied') {
    return (
      <>
        {shell}
        <StateNote kind="restricted">
          Reading a pool needs <code>{POOL_PERMS.view}</code>, which your signed-in role does
          not have. Nothing was fetched — ask a super admin for the grant, then sign out and
          back in so this screen stops reading a stale profile.
        </StateNote>
      </>
    );
  }
  if (loading) {
    return (
      <>
        {shell}
        <StateNote kind="loading">Loading pool {id.slice(0, 8)}…</StateNote>
      </>
    );
  }
  if (error || !detail) {
    return (
      <>
        {shell}
        {/* Same table the void dialog reads from, so a 403 / 404 / proxy 503 says which it is
            instead of printing a status line (A-14). */}
        {failure ? (
          <StateNote kind="error">
            <strong>{failure.title}</strong> — {failure.body}{' '}
            {failure.action ? (
              <Link href={failure.action.href} style={{ color: colors.primary }}>{failure.action.label}</Link>
            ) : null}
            <span style={{ display: 'block', fontSize: '.72rem', color: colors.muted, marginTop: '.35rem' }}>
              The service said: {failure.message}
            </span>
          </StateNote>
        ) : (
          <StateNote kind="error">The API returned no pool payload.</StateNote>
        )}
        <button type="button" onClick={() => void load()} style={btn()}>Retry</button>
      </>
    );
  }

  const pool: Partial<Pool> = detail.pool ?? {};
  const preTerminal = voidTerminalState(pool.state);
  /**
   * `detail.participants` is the manifest — the field `PoolAdminDetail` declares and the Go
   * view always serialises. The old `?? pool.quote?.participants` fallback is gone (audit
   * A-11): it pointed at a second copy of the same array on a nested object the list rows
   * never carry, so it could only ever mask a genuinely missing manifest.
   */
  const participants = detail.participants ?? [];
  const quote = detail.quote ?? pool.quote;
  const balances = checkPoolBalances(quote, participants, pool.seatsTaken);
  // Same reasoning: `invites` lives on the detail payload, not on `Pool`.
  const invites = detail.invites ?? [];
  const exceptions = detail.exceptions ?? [];
  const primary = participants.find((p) => p.role === 'primary');
  const joiners = participants.filter((p) => p.role !== 'primary');

  return (
    <div style={{ padding: '0.5rem 0.5rem 2rem' }}>
      <PageHeader
        title={`Pool ${pool.id ?? id}`}
        subtitle={`Trip ${pool.tripId ?? '—'} · state version ${typeof pool.stateVersion === 'number' ? pool.stateVersion : '—'}`}
        action={(
          <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
            <button type="button" onClick={() => void load()} style={btn()}>Refresh</button>
            {preTerminal === 'SETTLED' ? (
              <span style={{ fontSize: '.78rem', color: colors.muted }}>
                SETTLED — a commission here leaves through{' '}
                <Link href="/admin/finance/disputes" style={{ color: colors.primary }}>the refund rail</Link>, not a void.
              </span>
            ) : preTerminal === 'CANCELLED' ? (
              <span style={{ fontSize: '.78rem', color: colors.muted }}>
                Already voided — the holds are reversed and the members VOIDED. Who did it, and
                why, is in the <a href="#pool-audit" style={{ color: colors.primary }}>audit card</a> below.
              </span>
            ) : access.canManage ? (
              <button
                type="button"
                onClick={() => setVoiding(true)}
                style={btnPrimary(colors.danger)}
                title="Requires a reason (3–500 chars) and an Idempotency-Key"
              >
                Void pool
              </button>
            ) : (
              <span style={btnDisabled()} title={`Needs ${POOL_PERMS.manage}`}>Void needs {POOL_PERMS.manage}</span>
            )}
          </div>
        )}
      />
      <AuditedNotice text="Void is role-gated (mobility.pooling.manage), needs a reason, and is written to the transport audit log. Reads never change money." />
      {notice ? <StateNote kind="loading">{notice}</StateNote> : null}
      {error ? <StateNote kind="error">{error}</StateNote> : null}

      {exceptions.length > 0 ? (
        <Card title="Needs attention on this pool">
          {exceptions.map((ex, i) => (
            <div key={`${ex.kind}-${i}`} style={{ marginBottom: 6 }}>
              <Badge status={exceptionSeverity(ex) === 'critical' ? 'critical' : 'pending'} label={exceptionLabel(ex.kind)} />
              {ex.detail ? <span style={{ fontSize: '.8rem', color: colors.muted, marginLeft: 6 }}>{ex.detail}</span> : null}
              {exceptionWhy(ex.kind) ? (
                <div style={{ fontSize: '.78rem', color: colors.muted, marginTop: 3, maxWidth: '62ch' }}>{exceptionWhy(ex.kind)}</div>
              ) : null}
              {ex.amountKobo != null ? <span style={{ fontSize: '.78rem', color: colors.muted, marginLeft: 6 }}><Money kobo={ex.amountKobo} /></span> : null}
            </div>
          ))}
          <p style={{ fontSize: '.72rem', color: colors.muted, marginBottom: 0 }}>
            These are the backend&apos;s own exceptions. The console renders what it is told; it
            has no client-side rule that decides a pool is stuck.
          </p>
        </Card>
      ) : null}

      <Card title="Pool">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '.2rem 1rem' }}>
          <KV k="State" v={<StateBadge state={pool.state} />} />
          <KV k="Close reason" v={pool.closeReason ?? '—'} />
          <KV k="Seats" v={`${pool.seatsTaken ?? '—'} of ${pool.seatsTotal ?? '—'} offered (max ${pool.maxSeatsOffered ?? '—'})`} />
          <KV k="Capacity stored" v={pool.capacityRaw == null ? '—' : `${pool.capacityRaw}${pool.capacityIncludesDriver ? ' incl. driver' : ''}`} />
          <KV k="Join deadline" v={dateTime(pool.joinDeadlineAt)} />
          <KV k="Detour ceilings" v={`${metres(pool.maxDetourM)} / ${pool.maxDetourS != null ? `${pool.maxDetourS}s` : '—'}`} />
          <KV k="Bonus rate" v={pool.bonusBps != null ? `${pool.bonusBps} bps (always 2000)` : '—'} />
          <KV k="Commission rule" v={quote?.commissionBps != null ? `${quote.commissionBps} bps${quote.commissionTier ? ` · tier ${quote.commissionTier}` : ''}` : '—'} />
          <KV k="Commuter consented" v={dateTime(pool.consentedAt)} />
          <KV k="Driver consented" v={dateTime(pool.driverConsentedAt)} />
          <KV k="Confirmed" v={dateTime(pool.confirmedAt)} />
          <KV k="state_version" v={typeof pool.stateVersion === 'number' ? pool.stateVersion : '—'} />
        </div>
      </Card>

      <Card title="Arithmetic (integer kobo, straight from the row)">
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.84rem' }}>
            <tbody>
              <ArithRow
                label="F — quoted fare"
                meaning="The solo fare the pool was priced from."
                kobo={balances.fareKobo}
              />
              <ArithRow
                label="Σ bonuses"
                meaning="2000 bps of each joiner's initial; the primary never carries one."
                kobo={balances.bonusSumKobo}
              />
              <ArithRow
                label="gross = F + Σ bonuses"
                meaning="trip_pools_gross_ck. Server value, then the sum the manifest implies."
                kobo={balances.grossKobo}
                check={balances.recomputedGrossKobo}
                strong
              />
              <ArithRow
                label="− commission_locked"
                meaning="The platform's cut of gross. This is the LOCKED COMMISSION."
                kobo={balances.commissionLockedKobo}
                check={balances.recomputedCommissionKobo}
                checkLabel="gross × commission_bps, half-up"
              />
              <ArithRow
                label="net = gross − commission"
                meaning="trip_pools_net_ck."
                kobo={balances.netKobo}
                check={balances.recomputedNetKobo}
                strong
              />
              <ArithRow
                label="reserved (record, not a balance)"
                meaning="trip_pools.reserved_kobo — the delta rule's memory of what was held. NOT the commission and NOT money anybody has taken."
                kobo={balances.reservedKobo}
              />
            </tbody>
          </table>
        </div>

        <div style={{ marginTop: '.8rem', fontSize: '.8rem' }}>
          {balances.violations.length === 0 ? (
            <span style={{ color: colors.success }}>
              The manifest adds up: the locked totals match the participant rows above, and
              the primary + Σ share returns the quoted fare.
            </span>
          ) : (
            <ul style={{ margin: 0, paddingLeft: '1.1rem', color: colors.danger }}>
              {balances.violations.map((v, i) => (
                <li key={`${v.code}-${i}`}>
                  <strong>{v.code}</strong> — {v.message}
                  {v.expectedKobo != null && v.actualKobo != null ? (
                    <span style={{ color: colors.muted }}> (expected {v.expectedKobo}, row says {v.actualKobo})</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
        <p style={{ fontSize: '.72rem', color: colors.muted, marginTop: '.6rem' }}>
          The &quot;check&quot; column re-adds the server&apos;s own numbers in integers. Where it
          disagrees, the row is the authority and the disagreement is the finding — nothing
          here re-shares a fare or recomputes a commission to &quot;fix&quot; a total.
        </p>
      </Card>

      <Card title={`Manifest — ${participants.length} row(s), ${splitParticipants(participants).length} counted for the split`}>
        <p style={{ fontSize: '.76rem', color: colors.muted, marginTop: 0 }}>
          Only APPROVED members count toward the split: A always, plus everyone the driver
          approved or the 30-second wait auto-accepted. Declined and withdrawn rows stay in
          the manifest with their amounts and zero effect. Legs are metres along the
          directed route — an address never reaches this screen.
        </p>
        {participants.length === 0 ? <StateNote kind="empty">The API returned no participant rows.</StateNote> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.8rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', background: colors.headBg }}>
                  <th style={thCell}>Member</th>
                  <th style={thCell}>Role</th>
                  <th style={thCell}>State</th>
                  <th style={thCell}>Leg (pickup → drop)</th>
                  <th style={thCell}>Travelled</th>
                  <th style={thCell}>Initial</th>
                  <th style={thCell}>Share</th>
                  <th style={thCell}>Bonus</th>
                  <th style={thCell}>Due</th>
                  <th style={thCell}>Authorised max</th>
                  <th style={thCell}>Paid by</th>
                  <th style={thCell}>Settled</th>
                </tr>
              </thead>
              <tbody>
                {[...(primary ? [primary] : []), ...joiners].map((p) => (
                  <ParticipantRow key={p.id} p={p} detail={detail} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Hold / release trail"
        right={<span style={{ fontSize: '.72rem', color: colors.muted }}>as the API returns it</span>}
      >
        {(detail.journalEntries ?? []).length === 0 ? (
          <StateNote kind="empty">
            {detail.journalEntries === undefined
              ? 'This endpoint does not return journalEntries yet — the fragment names the field but defines no schema (see /tmp/ride/requests/wpF-journal-entries.md). Nothing is invented here.'
              : 'The API returned no journal entries for this pool.'}
          </StateNote>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.8rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', background: colors.headBg }}>
                  <th style={thCell}>When</th>
                  <th style={thCell}>Operation</th>
                  <th style={thCell}>Amount</th>
                  <th style={thCell}>Member</th>
                  <th style={thCell}>Debit → credit</th>
                  <th style={thCell}>Reference</th>
                  <th style={thCell}>Idempotency key</th>
                  <th style={thCell}>Balanced</th>
                </tr>
              </thead>
              <tbody>
                {(detail.journalEntries ?? []).map((e, i) => (
                  <tr key={`${e.reference ?? 'entry'}-${i}`} style={{ borderTop: `1px solid ${colors.border}` }}>
                    <td style={tdCell}>{dateTime(e.createdAt)}</td>
                    <td style={tdCell}><Badge status={(e.operation ?? 'unknown').toLowerCase()} label={e.operation ?? 'unknown'} /></td>
                    <td style={tdCell}><Money kobo={e.amountKobo} /></td>
                    <td style={{ ...tdCell, fontFamily: 'monospace' }}>{e.participantId ? e.participantId.slice(0, 8) : '—'}</td>
                    <td style={tdCell}>{e.debitAccount ?? '—'} → {e.creditAccount ?? '—'}</td>
                    <td style={{ ...tdCell, fontFamily: 'monospace', fontSize: '.72rem' }}>{e.reference ?? '—'}</td>
                    <td style={{ ...tdCell, fontFamily: 'monospace', fontSize: '.72rem' }}>{e.idempotencyKey ?? '—'}</td>
                    <td style={tdCell}>{e.balanced == null ? '—' : e.balanced ? 'yes' : 'NO'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ fontSize: '.72rem', color: colors.muted, marginBottom: 0 }}>
          A hold with no matching capture at completion is the HOLD_WITHOUT_CAPTURE exception:
          on the cash rail the commission is held from the driver&apos;s wallet at approval
          (D-16), so an unreleased hold short-changes the driver.
        </p>
      </Card>

      {/* AUDIT (A-8). The console has always WRITTEN the void's reason into
          transport_audit_log and has never been able to read it back, which made
          "who voided this, and why" a SQL question. The rail exists —
          GET /api/finance/admin/transport/audit — so this card reads it. Everything below
          is what the endpoint actually returns for this pool: no reconstructed reason, no
          invented actor, and an explicit difference between "no rows in the window" and
          "the feed refused me". */}
      <div id="pool-audit">
        <Card
          title={`Audit — ${audit.phase === 'ok' ? `${audit.rows.length} event(s) for this pool` : 'this pool'}`}
          right={(
            <span style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
              <span style={{ fontSize: '.72rem', color: colors.muted }}>entity_type trip_pool</span>
              <button type="button" onClick={() => void reloadAudit()} style={btn()} disabled={audit.phase === 'loading'}>
                {audit.phase === 'loading' ? 'Loading…' : 'Reload'}
              </button>
            </span>
          )}
        >
          {audit.phase === 'loading' ? <StateNote kind="loading">Reading the transport audit feed…</StateNote> : null}
          {audit.phase === 'error' ? (
            <StateNote kind="error">
              <strong>{audit.title}</strong> — {audit.body}{' '}
              <span style={{ fontSize: '.72rem', color: colors.muted }}>The service said: {audit.message}</span>
            </StateNote>
          ) : null}
          {audit.phase === 'ok' && !audit.returned ? (
            <StateNote kind="error">
              The audit endpoint answered without an <code>audit</code> list, so this deployment
              is not serving the shape this card expects. Nothing is claimed about this pool —
              the void reason lives in <code>transport_audit_log</code> and would have to be
              read there.
            </StateNote>
          ) : null}
          {audit.phase === 'ok' && audit.returned && audit.rows.length === 0 ? (
            <StateNote kind="empty">
              No audit rows for this pool in the feed. That is NOT the same as &quot;nothing was
              written&quot;: the endpoint returns only the {AUDIT_FEED_WINDOW} most recent
              transport events of EVERY entity type ({audit.total} came back this time) and takes
              no filter, so a void older than that window — or one pushed out of it by other
              activity — is simply absent. An operator who needs the full history has to ask for
              a pool-scoped audit read (see the backend request in this work package&apos;s notes).
            </StateNote>
          ) : null}
          {audit.phase === 'ok' && audit.rows.length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.8rem' }}>
                <thead>
                  <tr style={{ textAlign: 'left', background: colors.headBg }}>
                    <th style={thCell}>When</th>
                    <th style={thCell}>Action</th>
                    <th style={thCell}>Admin</th>
                    <th style={thCell}>Reason (as typed)</th>
                    <th style={thCell}>Before → after</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.rows.map((row, i) => (
                    <tr key={`${row.id ?? row.created_at ?? 'audit'}-${i}`} style={{ borderTop: `1px solid ${colors.border}` }}>
                      <td style={tdCell}>{dateTime(row.created_at)}</td>
                      <td style={tdCell}>
                        <Badge
                          status={row.action === POOL_VOID_AUDIT_ACTION ? 'critical' : (row.action ?? 'unknown').toLowerCase()}
                          label={row.action ?? '—'}
                        />
                      </td>
                      <td style={{ ...tdCell, fontFamily: 'monospace' }} title={row.admin_id ?? undefined}>
                        {row.admin_id ? row.admin_id.slice(0, 8) : '—'}
                      </td>
                      <td style={{ ...tdCell, maxWidth: 360 }}>
                        {row.reason ? row.reason : <span style={{ color: colors.muted }} title="The row exists but its reason column is null. This console does not reconstruct what an operator typed.">— no reason stored</span>}
                      </td>
                      <td style={{ ...tdCell, fontFamily: 'monospace', fontSize: '.7rem', color: colors.muted }}>
                        {auditDelta(row)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {audit.phase === 'ok' && audit.returned && auditFeedCapped(audit.total) ? (
            <StateNote kind="empty">
              The feed returned a full 200-row window, so it is certain to be truncated: this
              pool&apos;s rows may be incomplete even where the card shows some. This endpoint
              takes no parameters — a pool-scoped audit read is what would fix that.
            </StateNote>
          ) : null}
          <p style={{ fontSize: '.72rem', color: colors.muted, marginBottom: 0 }}>
            The feed is the transport audit log, newest first, capped at 200 rows and shared by
            every transport entity — this card filters those rows to <code>entity_type =
            trip_pool</code> with an exact <code>entity_id</code> match on this pool. The
            reason column is free text as the operator typed it; the actor is the admin id the
            session presented, not a name, because the feed carries no join to a profile.
          </p>
        </Card>
      </div>

      <Card
        title={`Invites (${invites.length})`}
        right={detail.invites === undefined ? (
          <span style={{ fontSize: '.7rem', color: colors.muted }} title="PoolAdminDetail declares `invites`; this answer did not carry the key, which means an older backend rather than an empty set. Pool rows have never carried it — there is no pool.invites to fall back to.">
            not in this payload yet
          </span>
        ) : null}
      >
        {invites.length === 0 ? <StateNote kind="empty">No invites were issued for this pool.</StateNote> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.8rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', background: colors.headBg }}>
                  <th style={thCell}>Invite</th>
                  <th style={thCell}>Status</th>
                  <th style={thCell}>Expires</th>
                  <th style={thCell}>Accepted</th>
                </tr>
              </thead>
              <tbody>
                {invites.map((iv) => (
                  <tr key={iv.id} style={{ borderTop: `1px solid ${colors.border}` }}>
                    <td style={{ ...tdCell, fontFamily: 'monospace' }}>{iv.id.slice(0, 8)}</td>
                    <td style={tdCell}><StateBadge state={iv.status} /></td>
                    <td style={tdCell}>{dateTime(iv.expiresAt)}</td>
                    <td style={tdCell}>{dateTime(iv.acceptedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ fontSize: '.72rem', color: colors.muted, marginBottom: 0 }}>
          The link itself is never shown. An invite is a name-tag on a pool, not a key: the
          joiner still has to be the account it is bound to.
        </p>
      </Card>

      {voiding ? (
        <VoidPoolDialog
          poolId={pool.id ?? id}
          poolState={pool.state}
          stateVersion={pool.stateVersion}
          seatsTaken={pool.seatsTaken}
          onClose={() => setVoiding(false)}
          onVoided={(released: number | null) => {
            setNotice(`Voided. Reservation released: ${released == null ? 'not reported' : `${released} kobo`}. The ledger rows stay.`);
            setVoiding(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function ArithRow({
  label, meaning, kobo, check, strong, checkLabel,
}: { label: string; meaning: string; kobo: number | null; check?: number | null; strong?: boolean; checkLabel?: string }) {
  const differs = check != null && kobo != null && check !== kobo;
  return (
    <tr style={{ borderTop: `1px solid ${colors.border}` }}>
      <td style={{ ...tdCell, fontWeight: strong ? 700 : 500, whiteSpace: 'nowrap' }}>{label}</td>
      <td style={{ ...tdCell, color: colors.muted, fontSize: '.74rem' }}>{meaning}</td>
      <td style={{ ...tdCell, whiteSpace: 'nowrap' }}><Money kobo={kobo} strong={strong} /></td>
      <td style={{ ...tdCell, whiteSpace: 'nowrap', color: differs ? colors.danger : colors.muted }} title={checkLabel}>
        {check == null ? '—' : `${check} kobo${differs ? ' ≠ row' : ' = row'}`}
      </td>
    </tr>
  );
}

function ParticipantRow({ p, detail }: { p: PoolParticipantRow; detail: PoolDetail }) {
  const trail = participantTrail(p, detail);
  return (
    <>
      <tr style={{ borderTop: `1px solid ${colors.border}` }}>
        <td style={tdCell}>
          <div style={{ fontWeight: 600 }}>{p.displayName ?? p.initials ?? (p.role === 'primary' ? 'Owner (A)' : 'Commuter')}</div>
          <div style={{ fontSize: '.7rem', color: colors.muted, fontFamily: 'monospace' }}>{p.id.slice(0, 8)}</div>
        </td>
        <td style={tdCell}>{p.role}</td>
        <td style={tdCell}>
          <StateBadge state={p.state} />
          {p.decidedBy ? <span style={{ fontSize: '.68rem', color: colors.muted, display: 'block' }}>by {p.decidedBy}</span> : null}
        </td>
        <td style={tdCell}>{metres(p.pickupM)} → {metres(p.dropoffM)}</td>
        <td style={tdCell}>{metres(p.travelledM)}</td>
        <td style={tdCell}><Money kobo={p.initialKobo} /></td>
        <td style={tdCell}><Money kobo={p.shareKobo} /></td>
        <td style={tdCell}><Money kobo={p.bonusKobo} /></td>
        <td style={tdCell}><Money kobo={p.dueKobo} strong /></td>
        <td style={tdCell}><Money kobo={p.authorisedMaxKobo} muted /></td>
        <td style={tdCell}>{p.paymentMethod ?? '—'}</td>
        <td style={tdCell}>{dateTime(p.settledAt)}</td>
      </tr>
      {trail.length > 0 ? (
        <tr style={{ background: colors.headBg }}>
          <td colSpan={12} style={{ ...tdCell, fontSize: '.72rem', color: colors.muted }}>
            Trail:{' '}
            {trail.map((e, i) => (
              <span key={`${e.operation ?? 'x'}-${i}`} style={{ marginRight: 8 }}>
                {e.operation ?? '?'} {typeof e.amountKobo === 'number' ? `${e.amountKobo} k` : '—'}
                {e.reference ? ` (${e.reference})` : ''}
              </span>
            ))}
          </td>
        </tr>
      ) : null}
    </>
  );
}
