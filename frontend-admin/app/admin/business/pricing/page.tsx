'use client';

// Business registry pricing — the admin console for what a CAC registration costs.
//
// WHY THIS PAGE EXISTS: the fee used to be two compiled Go constants, so re-pricing a
// Business Name also re-priced every other entity type and needed a deploy. The amounts now
// live in public.business_registry_prices (migration 20272500000000) and are read live, per
// request, on every money path. Editing a row here changes what the NEXT payment costs.
//
// THE POLARITY, stated where an operator will see it: "Merchant pays" is the WHOLE amount.
// "Spotlight share" is carved OUT of it, not added to it — the remainder is what we pass on to
// the registry. A UI that collected fee + markup would overcharge every merchant by the
// markup, so the row shows the derived remainder and refuses a share larger than the total.

import { useCallback, useEffect, useState } from 'react';
import { Page, PageHeader, Card, Button, Badge, colors, thCell, tdCell } from '@/components/ui/vuexy';
import { readCurrentAdmin } from '@/components/rbac/currentAdmin';
import { hasPermission, type AuthUser } from '@/features/auth/rbac';
import {
  listPrices, setPrice, cacPassThroughKobo, formatNaira, type RegistryPrice,
} from '@/services/businessAdminService';

const PERMISSION = 'business.registry.pricing';

type Draft = { price: string; share: string; active: boolean; reason: string };

const nairaToKobo = (v: string) => Math.round((Number(String(v).replace(/[^0-9.]/g, '')) || 0) * 100);

export default function BusinessRegistryPricingPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState<RegistryPrice[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => { setUser(readCurrentAdmin()); setReady(true); }, []);
  const canEdit = hasPermission(user, PERMISSION);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const list = await listPrices();
      setRows(list);
      setDrafts({}); // drop any half-typed edit so a refresh never saves stale numbers over new ones
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    // The GET itself is gated on business.registry.pricing, so there is nothing to load
    // without it — ask for the permission instead of rendering a 403 as an empty table.
    if (!canEdit) { setLoading(false); setRows([]); return; }
    void load();
  }, [ready, canEdit, load]);

  const draftOf = (p: RegistryPrice): Draft => drafts[p.serviceKey] ?? {
    price: String(p.priceKobo / 100), share: String(p.platformFeeKobo / 100),
    active: p.isActive, reason: '',
  };
  const patch = (p: RegistryPrice, k: keyof Draft, v: string | boolean) =>
    setDrafts((d) => ({ ...d, [p.serviceKey]: { ...draftOf(p), [k]: v } }));

  async function save(p: RegistryPrice) {
    const d = draftOf(p);
    const priceKobo = nairaToKobo(d.price);
    const platformFeeKobo = nairaToKobo(d.share);
    setBusy(p.serviceKey); setError(''); setSaved('');
    try {
      const out = await setPrice({
        // The label is not editable here; it still has to be echoed back because the
        // backend requires a non-empty label on every write (a PUT is an upsert).
        serviceKey: p.serviceKey, label: p.label, priceKobo, platformFeeKobo,
        isActive: d.active, reason: d.reason.trim(),
      });
      setRows((rs) => rs.map((r) => (r.serviceKey === out.serviceKey ? out : r)));
      setDrafts((ds) => { const n = { ...ds }; delete n[out.serviceKey]; return n; });
      setSaved(`${out.label} now ${formatNaira(out.priceKobo)} payable (${formatNaira(cacPassThroughKobo(out))} to the registry, ${formatNaira(out.platformFeeKobo)} to Spotlight).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <Page>
      <PageHeader
        title="Business registry pricing"
        subtitle="What each CAC service costs a merchant. Live and uncached — no deploy, and the next payment sees the new amount."
        actions={<Button onClick={() => void load()} disabled={loading}>{loading ? 'Reloading…' : 'Refresh'}</Button>}
      />
      {!canEdit && (
        <Card>
          <p style={{ margin: 0, fontSize: 13, color: colors.text }}>
            This console needs the <code>{PERMISSION}</code> permission, which is deliberately separate
            from <code>business.registry.review</code>: approving an applicant and setting what applicants
            pay are different jobs. Read-only rows are shown below if your role can load them.
          </p>
        </Card>
      )}

      <Card title="How the three numbers relate">
        <p style={{ margin: 0, fontSize: 13, color: colors.muted, lineHeight: 1.6 }}>
          <strong style={{ color: colors.text }}>Merchant pays</strong> is the whole amount taken from the
          wallet (or charged via Paystack) at the final submission step. <strong style={{ color: colors.text }}>Spotlight
          share</strong> is our revenue <em>carved out of that amount</em>, credited to <code>paymax_revenue</code>.
          The remainder — shown in the last column — is the CAC pass-through payable to <code>provider_clearing</code>.
          Nothing is added on top of the merchant&apos;s price. Already-paid registrations keep the amount frozen on
          their profile (<code>metadata.feeBreakdown</code>), and a merchant mid-Paystack-checkout is verified against
          the amount their checkout was opened at, so an edit here can never move money already taken.
        </p>
      </Card>

      {error && <Card title="Could not complete that"><p style={{ margin: 0, fontSize: 13, color: colors.danger }}>{error}</p></Card>}
      {saved && <Card title="Saved"><p style={{ margin: 0, fontSize: 13, color: colors.success }}>{saved}</p></Card>}

      <Card title="Priced services">
        {loading ? <p style={{ margin: 0, fontSize: 13, color: colors.muted }}>Loading…</p> : (
          rows.length === 0 ? (
            <p style={{ margin: 0, fontSize: 13, color: colors.muted }}>
              No price rows were returned. In fixture mode (<code>NEXT_PUBLIC_BUSINESS_USE_MOCK=true</code>) this
              table is intentionally empty rather than filled with invented money; against a live backend it means
              migration 20272500000000 has not been applied, or your role cannot read <code>/api/business/admin/pricing</code>.
              A registration with no configured price fails closed with 503 — it is never charged a compiled default.
            </p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={thCell}>Service</th>
                    <th style={thCell}>Merchant pays (₦)</th>
                    <th style={thCell}>Spotlight share (₦)</th>
                    <th style={thCell}>→ CAC pass-through</th>
                    <th style={thCell}>Active</th>
                    <th style={thCell}>Reason for change</th>
                    <th style={thCell} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => {
                    const d = draftOf(p);
                    const priceKobo = nairaToKobo(d.price);
                    const shareKobo = nairaToKobo(d.share);
                    const overMarked = shareKobo > priceKobo;
                    const unchanged = priceKobo === p.priceKobo && shareKobo === p.platformFeeKobo && d.active === p.isActive;
                    const canSave = canEdit && !overMarked && d.reason.trim().length > 0 && !unchanged && busy === '';
                    return (
                      <tr key={p.serviceKey}>
                        <td style={tdCell}>
                          <div style={{ fontWeight: 700 }}>{p.label}</div>
                          <div style={{ fontSize: 11, color: colors.muted }}><code>{p.serviceKey}</code></div>
                          <div style={{ fontSize: 11, color: colors.muted }}>
                            last changed {p.updatedAt ? new Date(p.updatedAt).toLocaleString('en-NG') : '—'}
                            {p.updatedBy ? ` by ${p.updatedBy.slice(0, 8)}` : ''}
                            {p.reason ? ` · ${p.reason}` : ''}
                          </div>
                        </td>
                        <td style={tdCell}>
                          <input
                            style={{ width: 110, padding: '6px 8px', border: `1px solid ${colors.inputBorder}`, borderRadius: 6, fontSize: 13 }}
                            value={d.price} inputMode="decimal"
                            onChange={(e) => patch(p, 'price', e.target.value)}
                          />
                        </td>
                        <td style={tdCell}>
                          <input
                            style={{ width: 110, padding: '6px 8px', border: `1px solid ${overMarked ? colors.danger : colors.inputBorder}`, borderRadius: 6, fontSize: 13 }}
                            value={d.share} inputMode="decimal"
                            onChange={(e) => patch(p, 'share', e.target.value)}
                          />
                          {overMarked && <div style={{ fontSize: 11, color: colors.danger, marginTop: 4 }}>share exceeds the merchant&apos;s price</div>}
                        </td>
                        <td style={tdCell}>
                          <span style={{ fontWeight: 700, color: overMarked ? colors.danger : colors.text }}>
                            {overMarked ? '—' : formatNaira(priceKobo - shareKobo)}
                          </span>
                          <div style={{ fontSize: 11, color: colors.muted }}>derived, not editable</div>
                        </td>
                        <td style={tdCell}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <input type="checkbox" checked={d.active} onChange={(e) => patch(p, 'active', e.target.checked)} />
                            <Badge text={d.active ? 'live' : 'retired'} color={d.active ? colors.success : colors.secondary} />
                          </label>
                          <div style={{ fontSize: 11, color: colors.muted, marginTop: 4 }}>
                            {d.active ? 'charges this row' : (p.serviceKey === 'default' ? 'registration falls back to compiled default → 503' : 'falls through to the default row')}
                          </div>
                        </td>
                        <td style={tdCell}>
                          <input
                            style={{ width: 150, padding: '6px 8px', border: `1px solid ${colors.inputBorder}`, borderRadius: 6, fontSize: 13 }}
                            value={d.reason} placeholder="e.g. cac-tariff-2026"
                            onChange={(e) => patch(p, 'reason', e.target.value)}
                          />
                        </td>
                        <td style={tdCell}>
                          <Button
                            variant="primary" sm disabled={!canSave}
                            title={unchanged ? 'no change typed' : !d.reason.trim() ? 'a reason is required for the audit trail' : overMarked ? 'fix the share first' : ''}
                            onClick={() => save(p)}
                          >{busy === p.serviceKey ? 'Saving…' : 'Save'}</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}
      </Card>

      <Card title="Adding a new service key">
        <p style={{ margin: 0, fontSize: 13, color: colors.muted, lineHeight: 1.6 }}>
          The table accepts any <code>service_key</code> matching <code>[a-z0-9]&#123;1,64&#125;</code>, but the
          registration money path only ever asks for <code>bn_registration</code>, <code>llc_registration</code> and
          <code> default</code> — a fourth key is inert until the flow maps an entity type to it, which is a code
          change. That is why this console edits rows and does not offer a create form: an operator should not be
          able to invent a price that silently never applies.
        </p>
      </Card>
    </Page>
  );
}
