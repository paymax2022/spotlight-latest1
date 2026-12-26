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
import { featureFlags } from '@/config/feature-flags';
import { colors } from '@/components/ui/vuexy';
import {
  ADMIN_USER_CACHE_KEY,
  poolAccessFromCache,
  type PoolAccess,
  type PoolAccessState,
} from '@/types/poolingAdmin';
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
 *
 * Declared in src/types/poolingAdmin.ts, next to the resolver that consumes it, so the
 * console has one spelling of each slug rather than two that can drift apart.
 */
export { POOL_PERMS } from '@/types/poolingAdmin';

/**
 * Access state for a pooling screen. Five answers, not two, because they are five different
 * instructions to the operator — and because `denied` used to swallow the logged-out case
 * (audit A-13), telling an operator who was simply not signed in to go ask a super admin for
 * a grant they already had:
 *   flag-off   → the feature is not deployed here; say so plainly (no fetch is made)
 *   checking   → the cache has not been read yet (never flash a refusal)
 *   signed-out → no readable cached profile: the action is to SIGN IN
 *   denied     → a real profile without mobility.pooling.view: ask for the grant
 *   ok         → the profile carries the read slug
 *
 * The decision itself is `poolAccessFromCache` in src/types/poolingAdmin.ts — pure, and
 * pinned by src/types/poolingAdmin.test.ts. This hook is only the localStorage read.
 * None of it is authz: a hand-edited cache buys nothing, because Go answers every request
 * on its own, and the refusal that follows is mapped by `poolFailureKind` into the same
 * honest sentence.
 */
export function usePoolingAccess(): PoolAccess {
  // The flag is a build-time constant, so it cannot disagree between renders.
  const [access, setAccess] = useState<PoolAccess>({ state: 'checking', canView: false, canManage: false, cache: 'unknown' });
  const flagOn = featureFlags.pooling();

  useEffect(() => {
    let raw: string | null | undefined;
    try {
      raw = localStorage.getItem(ADMIN_USER_CACHE_KEY);
    } catch {
      // Storage can be denied (private mode, blocked cookies). That is "no readable
      // profile", which is the sign-in branch — not a permission denial.
      raw = undefined;
    }
    setAccess(poolAccessFromCache({ flagOn, raw }));
  }, [flagOn]);

  if (!flagOn) return { state: 'flag-off', canView: false, canManage: false, cache: 'unknown' };
  return access;
}

export type { PoolAccess, PoolAccessState };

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

/**
 * The badge parts for a pool / participant / invite / settlement state, kept pure so a test can
 * pin it without a render.
 *
 * Two jobs, both born from rank 13 of the 2026-12-25 audit. Until the backend wrote IN_TRIP, no
 * console row could ever ask for it, and the generic `Badge` answered an unlisted status with the
 * raw token in a `capitalize` span: a riding pool would have read "In_trip", underscore and all,
 * in the muted fallback colour, next to a green "Confirmed" and a red "Open".
 *
 *   label  — the wire token with its underscore turned into a word boundary. The console works in
 *            the state vocabulary (the detail page prints `state_version` beside it), so the token
 *            stays recognisable; it simply stops being a constant.
 *   status — the nearest key in the shared mobility palette, so pooling does not grow a second
 *            colour system. OPEN is a waiting room, not an incident, which is why it does not get
 *            the palette's `open` (that key is red for tickets); IN_TRIP rides the same green the
 *            trip lane uses for `in_progress`.
 */
export function poolBadgeParts(state: string | null | undefined): { status: string; label: string } {
  const token = (state?.trim() || 'unknown').toLowerCase();
  const as: Record<string, string> = {
    open: 'requested',
    confirmed: 'confirmed',
    in_trip: 'in_progress',
    settled: 'completed',
    cancelled: 'cancelled',
    voided: 'cancelled',
  };
  return { status: as[token] ?? token, label: token.replace(/_/g, ' ') };
}

/** Uppercase pool/participant states reuse the mobility badge palette. */
export function StateBadge({ state }: { state: string | null | undefined }) {
  const { status, label } = poolBadgeParts(state);
  return <Badge status={status} label={label} />;
}

export function KV({ k, v }: PropsWithChildren<{ k: string; v?: ReactNode }>) {
  return (
    <div style={{ fontSize: '0.8rem', marginBottom: 4 }}>
      <span style={{ color: colors.muted }}>{k}: </span>
      <span style={{ color: colors.text, fontWeight: 600 }}>{v}</span>
    </div>
  );
}
