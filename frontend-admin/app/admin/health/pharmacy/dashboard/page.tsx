'use client';

import { useEffect, useState } from 'react';
import { getPharmacyDashboard, formatNaira } from '@/services/healthPharmacyAdminService';
import type { PharmacyDashboard } from '@/types/healthAdmin';
import { PharmacyTabs, Kpi, DisclosureNote, StateBlock, timeAgo, pct } from '../../_ui';
import { Page, PageHeader, Card, Button, Badge, colors, thCell, tdCell } from '@/components/ui/vuexy';
import { FixtureBanner } from '../../../_shared/ui';
import { USE_MOCK, USE_MOCK_ENV } from '@/services/healthPharmacyAdminService';

function statusColor(status: string): string {
  const v = status.toLowerCase();
  if (/(reject|fail|block|suspend|invalid|controlled|blocked)/.test(v)) return colors.danger;
  if (/(pending|warn|flag|held|hold|recall)/.test(v)) return colors.warning;
  if (/(approve|verified|active|complete|ok|dispensed|fulfilled)/.test(v)) return colors.success;
  return colors.info;
}

export default function PharmacyDashboardPage() {
  const [data, setData] = useState<PharmacyDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true); setError(null);
    try { setData(await getPharmacyDashboard()); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const maxGmv = data ? Math.max(...data.gmv_trend.map((p) => p.gmv_kobo), 1) : 1;

  return (
    <Page>
      <PageHeader
        title="Pharmacy overview"
        subtitle="Orders, GMV, Rx-verification SLA, credential/catalog governance and held→released payment flow across the PCN-verified pharmacy network."
        actions={<Button variant="outline" onClick={load}>Refresh</Button>}
      />
      <FixtureBanner active={USE_MOCK} envVar={USE_MOCK_ENV} />
      <PharmacyTabs active="overview" />

      <DisclosureNote>
        Spotlight is the marketplace layer — licensed PCN pharmacies dispense (HL-1). Supply is credential-gated
        (HL-2), POM needs a pharmacist-verified e-prescription with server-side dispense-once (HL-3),
        controlled substances are excluded at MVP (HL-4), and only NAFDAC-registered products are listed (HL-5).
        Patient payment is held in escrow and released on delivery/pickup (HL-9). All money is in ₦ (kobo internally).
        <br />
        <strong>PHARMACY-001:</strong> reads the real admin console at <code>/api/health/pharmacy/admin/*</code>.
        The <em>Orders (total)</em>, <em>Orders by state</em> card, <em>Platform revenue (7d)</em> and{' '}
        <em>Pharmacies active</em> cards below are real. Everything else on this page (GMV, Rx-verify SLA, PCN
        review queue, catalog governance, recalls, payouts, held/released/refunded balances, order mix, GMV
        trend, activity feed) is not yet computed by the backend and reads as 0/empty rather than fabricated —
        see <code>healthPharmacyAdminService.ts</code> for the exact mapping.
      </DisclosureNote>

      <StateBlock loading={loading} error={error} empty={!data} emptyText="No dashboard data available.">
        {data && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
              <Kpi label="Orders (total)" value={(data.orders_total ?? 0).toLocaleString('en-NG')} accent={colors.primary} />
              <Kpi label="Platform revenue (7d)" value={formatNaira(data.platform_revenue_kobo_week ?? 0)} accent={colors.success} />
              <Kpi label="Pharmacies active" value={data.pharmacies_active.toLocaleString('en-NG')} sub="APPROVED (HL-2)" />
              <Kpi label="Orders today" value={data.orders_today.toLocaleString('en-NG')} sub={`${data.orders_30d.toLocaleString('en-NG')} orders (30d) — not computed`} accent={colors.primary} />
              <Kpi label="GMV today" value={formatNaira(data.gmv_today_kobo)} sub={`${formatNaira(data.gmv_30d_kobo)} (30d) — not computed`} />
              <Kpi label="Net revenue (30d)" value={formatNaira(data.net_revenue_30d_kobo)} accent={colors.success} sub="not computed" />
              <Kpi label="Take rate" value={pct(data.take_rate)} sub="Net ÷ GMV — not computed" />
              <Kpi label="Avg order value" value={formatNaira(data.avg_order_value_kobo)} sub="not computed" />
              <Kpi label="Rx pending verify" value={data.rx_pending_verification.toLocaleString('en-NG')} sub="HL-3 pharmacist gate — not computed" accent={data.rx_pending_verification > 0 ? colors.warning : undefined} />
              <Kpi label="Rx verify SLA" value={`${data.rx_verify_sla_minutes}m`} sub="not computed" accent={undefined} />
              <Kpi label="PCN pending review" value={data.pcn_pending_review.toLocaleString('en-NG')} sub="HL-2 credential gate — not computed" />
              <Kpi label="Catalog pending" value={data.catalog_pending_governance.toLocaleString('en-NG')} sub="not computed" />
              <Kpi label="Controlled blocked" value={data.controlled_attempts_blocked.toLocaleString('en-NG')} sub="HL-4 excluded at MVP — not computed" />
              <Kpi label="Recalls open" value={data.recalls_open.toLocaleString('en-NG')} sub="not computed" />
              <Kpi label="Payouts KYC hold" value={data.payouts_kyc_hold.toLocaleString('en-NG')} sub="HL-10 payout gate — not computed" />
              <Kpi label="Held balance" value={formatNaira(data.held_balance_kobo)} sub="HL-9 escrow held — not computed" accent={colors.primary} />
              <Kpi label="Released (30d)" value={formatNaira(data.released_30d_kobo)} sub="not computed" />
              <Kpi label="Refunded (30d)" value={formatNaira(data.refunded_30d_kobo)} sub="not computed" />
              <Kpi label="Pharmacies suspended" value={data.pharmacies_suspended.toLocaleString('en-NG')} sub="not computed" />
            </div>

            <Card title="Orders by state (live)">
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={thCell}>State</th><th style={thCell}>Orders</th></tr></thead>
                <tbody>
                  {Object.entries(data.orders_by_state ?? {}).map(([state, count]) => (
                    <tr key={state}>
                      <td style={tdCell}><Badge text={state.replace(/_/g, ' ')} color={statusColor(state)} /></td>
                      <td style={tdCell}>{count.toLocaleString('en-NG')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            <Card title="Order mix (30d) — not computed">
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={thCell}>Type</th><th style={thCell}>Orders</th><th style={thCell}>GMV</th><th style={thCell}>Share</th></tr></thead>
                <tbody>
                  {data.order_mix.map((s) => (
                    <tr key={s.label}>
                      <td style={tdCell}>{s.label}</td>
                      <td style={tdCell}>{s.orders.toLocaleString('en-NG')}</td>
                      <td style={tdCell}>{formatNaira(s.gmv_kobo)}</td>
                      <td style={tdCell}>{pct(s.share_pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            <Card title="GMV vs net revenue (14d) — not computed">
              <p style={{ fontSize: '0.75rem', color: colors.muted, margin: '0 0 0.75rem' }}>GMV (purple) vs net (green)</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {data.gmv_trend.map((p) => {
                  const gmvW = (p.gmv_kobo / maxGmv) * 100;
                  const netW = (p.net_kobo / maxGmv) * 100;
                  return (
                    <div key={p.date} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <span style={{ width: 78, flexShrink: 0, fontSize: '0.72rem', color: colors.muted }}>{p.date.slice(5)}</span>
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <div style={{ height: 10, width: `${gmvW}%`, minWidth: 2, background: colors.primary, borderRadius: 2 }} title={`GMV ${formatNaira(p.gmv_kobo)}`} />
                          <span style={{ fontSize: '0.7rem', color: colors.muted, whiteSpace: 'nowrap' }}>{formatNaira(p.gmv_kobo)}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <div style={{ height: 10, width: `${netW}%`, minWidth: 2, background: colors.success, borderRadius: 2 }} title={`Net ${formatNaira(p.net_kobo)}`} />
                          <span style={{ fontSize: '0.7rem', color: colors.muted, whiteSpace: 'nowrap' }}>{formatNaira(p.net_kobo)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>

            <Card title="Recent activity — not computed">
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={thCell}>Event</th><th style={thCell}>Type</th><th style={thCell}>Ref</th><th style={thCell}>When</th></tr></thead>
                <tbody>
                  {data.activity.map((a) => (
                    <tr key={a.id}>
                      <td style={tdCell}>{a.label}</td>
                      <td style={tdCell}><Badge text={a.kind.replace(/_/g, ' ')} color={statusColor(a.kind)} /></td>
                      <td style={tdCell}><code style={{ fontSize: '0.78rem' }}>{a.ref ?? '—'}</code></td>
                      <td style={tdCell}>{timeAgo(a.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )}
      </StateBlock>
    </Page>
  );
}
