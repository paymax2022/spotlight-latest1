'use client';

/**
 * Shared bits for the shared-rides pooling console. Deliberately a thin layer over the
 * existing transport admin kit (app/admin/mobility/_ui.tsx) rather than a second design
 * system: same cards, same badges, and — the important one — the SAME MONEY FORMATTER.
 * `nairaFull` is the app's kobo→naira display helper; nothing in this section divides by
 * 100 on its own.
 */
import { useEffect, useState } from 'react';
import type { PropsWithChildren, CSSProperties, ReactNode } from 'react';
import { hasPermission, type AuthUser } from '@/features/auth/rbac';
import { featureFlags } from '@/config/feature-flags';
import { colors } from '@/components/ui/vuexy';
import { Badge, nairaFull } from '../../mobility/_ui';

export {
  PageHeader, Card, Badge, StateNote, AuditedNotice, Kpi, MobilityTabs,
  btn, btnPrimary, btnDisabled, input, th, td, naira, nairaFull,
} from '../../mobility/_ui';

/**
 * Slugs seeded by supabase/migrations/20273000000001_transport_pooling_rbac.sql.
 * Reads need `mobility.pooling.view`, the void needs `mobility.pooling.manage`.
 * The Go middleware is the authority; this only decides what to render (the brief's
 * "no client-side-only gating" is satisfied by the proxy-side refusal in
 * app/api/admin-proxy/[...path]/route.ts plus the backend check, not by this object).
 */
export const POOL_PERMS = {
  view: 'mobility.pooling.view',
  manage: 'mobility.pooling.manage',
};

/** The RBAC contract's reads gate; a session with only `manage` is not assumed. */
export function poolingReadPerms(): string[] {
  return [POOL_PERMS.view];
}

/**
 * Access state for a pooling screen. Three answers, not two, because they are three
 * different instructions to the operator:
 *   flag-off  → the feature is not deployed here; say so plainly (no fetch is made)
 *   checking  → the cached session has not been read yet (never flash "denied")
 *   denied    → signed in without mobility.pooling.view → ask a super admin
 */
export type PoolAccess = {
  state: 'checking' | 'flag-off' | 'denied' | 'ok';
  canView: boolean;
  canManage: boolean;
};

export function usePoolingAccess(): PoolAccess {
  // The flag is a build-time constant, so it cannot disagree between renders.
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loaded, setLoaded] = useState(false);
  const flagOn = featureFlags.pooling();

  useEffect(() => {
    if (!flagOn) {
      setLoaded(true);
      return;
    }
    try {
      const raw = localStorage.getItem('spotlight_admin_user');
      if (raw) setUser(JSON.parse(raw) as AuthUser);
    } catch {
      /* an unreadable cache means "not proven yet", which the guard renders as checking */
    } finally {
      setLoaded(true);
    }
  }, [flagOn]);

  if (!flagOn) return { state: 'flag-off', canView: false, canManage: false };
  if (!loaded) return { state: 'checking', canView: false, canManage: false };
  if (!hasPermission(user, POOL_PERMS.view)) return { state: 'denied', canView: false, canManage: false };
  return {
    state: 'ok',
    canView: true,
    canManage: hasPermission(user, POOL_PERMS.manage),
  };
}

/**
 * kobo → "₦1,234.00", with UNKNOWN kept distinct from zero. A null here means the
 * server did not return the field (an OPEN pool has no locked totals yet); printing ₦0
 * would tell an operator the money is settled when nothing has been decided.
 */
export function money(kobo: number | null | undefined): string {
  return typeof kobo === 'number' && Number.isFinite(kobo) ? nairaFull(kobo) : '—';
}

/** "—" is not an amount, so say what it means when an operator hovers it. */
export function moneyTitle(kobo: number | null | undefined): string | undefined {
  return typeof kobo === 'number' ? `${kobo} kobo (integer minor units)` : 'Not returned by the API — unknown, not zero';
}

/**
 * A money cell: the naira the operator reads, plus the raw integer kobo it came from.
 * The kobo line is not decoration — reconciliation against the ledger and against
 * another party's invoice happens in kobo, and a rounded naira cannot be checked.
 */
export function Money({
  kobo,
  strong,
  muted,
  style,
}: PropsWithChildren<{ kobo: number | null | undefined; strong?: boolean; muted?: boolean; style?: CSSProperties }>) {
  return (
    <span style={{ whiteSpace: 'nowrap', ...style }} title={moneyTitle(kobo)}>
      <span style={{ fontWeight: strong ? 700 : 500, color: muted ? colors.muted : colors.text }}>
        {money(kobo)}
      </span>
      {typeof kobo === 'number' ? (
        <span style={{ display: 'block', fontSize: '0.68rem', color: colors.muted }}>{kobo} k</span>
      ) : (
        <span style={{ display: 'block', fontSize: '0.68rem', color: colors.muted }}>unknown</span>
      )}
    </span>
  );
}

/** Leg lengths are metres along the directed route (D-15), never addresses. */
export function metres(m: number | null | undefined): string {
  if (typeof m !== 'number' || !Number.isFinite(m)) return '—';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Uppercase pool/participant states reuse the mobility badge palette. */
export function StateBadge({ state }: { state: string | null | undefined }) {
  return <Badge status={(state ?? 'unknown').toLowerCase()} label={state ?? 'unknown'} />;
}

export function KV({ k, v }: PropsWithChildren<{ k: string; v?: ReactNode }>) {
  return (
    <div style={{ fontSize: '0.8rem', marginBottom: 4 }}>
      <span style={{ color: colors.muted }}>{k}: </span>
      <span style={{ color: colors.text, fontWeight: 600 }}>{v}</span>
    </div>
  );
}
