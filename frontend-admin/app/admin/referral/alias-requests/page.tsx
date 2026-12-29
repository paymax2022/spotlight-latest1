'use client';

// §7A custom invite-door review queue (INVITE-001). A member REQUESTS a
// /j/<alias> that redirects to their canonical referral code; this screen is
// where an admin decides. Nothing about the decision is money — but the alias
// IS a public namespace, so the panel exists to make the two things visible
// that a decision needs: who is asking (their social handles, claimed reach,
// note) and what the door points at (the requester's canonical code). Follower
// counts are claimed, unverified context — never a gate, and the backend never
// reads them on the money path.
//
// Contract: src/services/referralAliasService.ts →
// backend/internal/referral/invite/alias_handlers.go (bare-JSON queue, one
// decision per POST, 409 wrong_state if a second admin clicks on a row that
// was already decided — the queue reloads and shows the winner's state).

import { useEffect, useState } from 'react';
import {
  listAliasRequests,
  reviewAliasRequest,
  type AliasRequestRow,
  type AliasQueueStatus,
} from '@/services/referralAliasService';
import { ReferralTabs, timeAgo } from '../_ui';
import { Page, PageHeader, Card, Button, Badge, Input, colors, tint, thCell, tdCell } from '@/components/ui/vuexy';

const STATUSES: AliasQueueStatus[] = ['pending', 'approved', 'rejected', 'revoked'];

function statusColor(status: string): string {
  if (status === 'approved') return colors.success;
  if (status === 'rejected' || status === 'revoked') return colors.danger;
  return colors.warning;
}

/** Claimed reach, formatted for a human; absent means the member left it blank. */
function followers(c: number | undefined): string {
  if (c === undefined || c === null) return '—';
  return c.toLocaleString('en-US');
}

export default function AliasRequestsPage() {
  const [rows, setRows] = useState<AliasRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<AliasQueueStatus>('pending');
  const [active, setActive] = useState<AliasRequestRow | null>(null);

  async function load(which: AliasQueueStatus = status) {
    setLoading(true); setError(null);
    try { setRows(await listAliasRequests(which)); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(status); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [status]);

  async function revoke(row: AliasRequestRow) {
    setError(null);
    try {
      await reviewAliasRequest({ id: row.id, decision: 'revoke', reason_code: 'revoked_by_admin' });
      await load();
    } catch (e) { setError(String(e)); }
  }

  return (
    <Page>
      <PageHeader
        title="Invite-link aliases"
        subtitle="INVITE-001 / §7A — members request a custom /j/<alias> door that redirects to their own referral code. Nothing is live until it is approved here; an approval publishes a public URL name, so check who is asking before deciding."
      />
      <ReferralTabs active="alias-requests" />

      <Card style={{ marginBottom: 16 }}>
        <label style={{ fontSize: '0.8rem', color: colors.text, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value as AliasQueueStatus)} style={{ textTransform: 'capitalize' }}>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <span style={{ marginLeft: 'auto' }}><Button variant="outline" sm onClick={() => load()}>Refresh</Button></span>
        </label>
      </Card>

      {error && <Card style={{ borderColor: colors.danger }}><p style={{ color: colors.danger, fontSize: 13, margin: 0 }}>{error}</p></Card>}

      <Card style={{ padding: 0, overflow: 'hidden' }}>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: colors.text, padding: '14px 14px 0' }}>Alias requests</h2>
        {loading ? (
          <p style={{ color: colors.muted, fontSize: 13, padding: 14 }}>Loading…</p>
        ) : error ? (
          <p style={{ color: colors.danger, fontSize: 13, padding: 14 }}>{error}</p>
        ) : rows.length === 0 ? (
          <p style={{ color: colors.muted, fontSize: 13, padding: 14 }}>No alias requests in this state.</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 14 }}>
            <thead>
              <tr>
                <th style={thCell}>Alias</th>
                <th style={thCell}>Points at (code)</th>
                <th style={thCell}>Asking as</th>
                <th style={thCell}>Clicks</th>
                <th style={thCell}>Status</th>
                <th style={thCell}>Raised</th>
                <th style={thCell}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={tdCell}><code style={{ fontSize: '0.82rem' }}>/j/{r.alias}</code></td>
                  <td style={tdCell}><code style={{ fontSize: '0.82rem' }}>{r.code || '—'}</code></td>
                  <td style={tdCell}>
                    {(r.payload?.platforms ?? []).length === 0 ? '—' : (
                      <span style={{ fontSize: '0.8rem' }}>
                        {(r.payload?.platforms ?? []).map((p, i) => (
                          <span key={i} style={{ display: 'block' }}>
                            {p.platform}: @{p.handle}
                            {p.followers !== undefined ? ` · ${followers(p.followers)} followers` : ''}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                  <td style={tdCell}>{r.clicks}</td>
                  <td style={tdCell}><Badge text={r.status} color={statusColor(r.status)} /></td>
                  <td style={tdCell}>{timeAgo(r.created_at)}</td>
                  <td style={{ ...tdCell, textAlign: 'right' }}>
                    {r.status === 'pending' && <Button variant="outline" sm onClick={() => setActive(r)}>Review</Button>}
                    {r.status === 'approved' && <Button variant="danger" sm onClick={() => revoke(r)}>Revoke</Button>}
                    {(r.status === 'rejected' || r.status === 'revoked') && (
                      <span style={{ fontSize: '0.75rem', color: colors.muted }}>
                        {r.reason_code ? `(${r.reason_code})` : 'decided'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {active && <ReviewPanel item={active} onClose={() => setActive(null)} onDone={() => { setActive(null); load(); }} />}
    </Page>
  );
}

function ReviewPanel({ item, onClose, onDone }: { item: AliasRequestRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = item.status === 'pending';

  async function decide(decision: 'approve' | 'reject') {
    setBusy(true); setError(null);
    try {
      await reviewAliasRequest({ id: item.id, decision, reason_code: reason.trim() });
      onDone();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  const labelStyle = { display: 'block', fontSize: '0.75rem', fontWeight: 600, color: colors.text, marginBottom: '0.25rem' } as const;

  return (
    <Card style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: colors.text }}>Review /j/{item.alias}</h2>
        <Button variant="outline" sm onClick={onClose}>Close</Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px,1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
        <Field label="Alias door" value={<code>https://www.spotlightng.com/j/{item.alias}</code>} />
        <Field label="Points at (canonical code)" value={<code>{item.code || '— none minted yet'}</code>} />
        <Field label="Requester" value={<code>{item.user_id}</code>} />
        <Field label="Status" value={<Badge text={item.status} color={statusColor(item.status)} />} />
      </div>

      <div style={{ border: `1px solid ${tint(colors.warning, 0.4)}`, background: tint(colors.warning, 0.08), borderRadius: '0.5rem', padding: '0.75rem', marginBottom: '0.75rem' }}>
        <div style={{ fontWeight: 700, color: colors.warning, fontSize: '0.85rem', marginBottom: '0.5rem' }}>Who is asking (claimed, unverified)</div>
        <table style={{ width: '100%', fontSize: '0.8rem', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '0.2rem 0.4rem', color: colors.muted }}>Platform</th>
              <th style={{ textAlign: 'left', padding: '0.2rem 0.4rem', color: colors.muted }}>Handle</th>
              <th style={{ textAlign: 'right', padding: '0.2rem 0.4rem', color: colors.muted }}>Followers</th>
            </tr>
          </thead>
          <tbody>
            {(item.payload?.platforms ?? []).map((p, i) => (
              <tr key={i}>
                <td style={{ padding: '0.2rem 0.4rem', color: colors.text, textTransform: 'capitalize' }}>{p.platform}</td>
                <td style={{ padding: '0.2rem 0.4rem', color: colors.text }}>@{p.handle}</td>
                <td style={{ padding: '0.2rem 0.4rem', color: colors.text, textAlign: 'right' }}>{followers(p.followers)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {item.payload?.note && <p style={{ fontSize: '0.8rem', color: colors.text, margin: '0.5rem 0 0' }}>Note: {item.payload.note}</p>}
      </div>

      {pending && (
        <div style={{ marginBottom: '0.75rem', maxWidth: 560 }}>
          <label style={labelStyle}>Reason code (machine-readable, optional on approve; shown to the member on reject)</label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. impersonation_report / handle_mismatch" />
        </div>
      )}

      {error && <p style={{ color: colors.danger }}>{error}</p>}

      {pending ? (
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem' }}>
          <Button variant="primary" onClick={() => decide('approve')} disabled={busy}>Approve alias</Button>
          <Button variant="danger" onClick={() => decide('reject')} disabled={busy}>Reject</Button>
        </div>
      ) : (
        <p style={{ color: colors.muted, fontSize: '0.85rem' }}>
          Already {item.status}
          {item.reviewed_by ? ` by ${item.reviewed_by}` : ''}
          {item.reviewed_at ? ` · ${timeAgo(item.reviewed_at)}` : ''}.
        </p>
      )}
    </Card>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: 0.3, color: colors.muted, fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: '0.9rem', marginTop: '0.2rem', color: colors.text }}>{value}</div>
    </div>
  );
}
