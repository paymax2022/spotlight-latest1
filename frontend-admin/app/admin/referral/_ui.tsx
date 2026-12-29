'use client';

import Link from 'next/link';
import type { CSSProperties, PropsWithChildren, ReactNode } from 'react';
import { colors, tint } from '@/components/ui/vuexy';
import { formatNaira } from '@/services/referralAdminOpsService';

// Shared presentational helpers for the Referral console — matches the Connect /
// Realtor admin light-card inline-style convention. RA2 imports from this file
// via relative path, so everything it needs is exported here.

export const card = (): CSSProperties => ({ border: `1px solid ${colors.border}`, borderRadius: '0.5rem', padding: '1rem', background: colors.card, boxShadow: '0 1px 3px rgba(47,43,61,0.06)' });
export const btn = (): CSSProperties => ({ padding: '0.35rem 0.8rem', borderRadius: '0.375rem', border: `1px solid ${colors.inputBorder}`, background: colors.card, color: colors.text, cursor: 'pointer', fontSize: '0.85rem' });
export const btnPrimary = (): CSSProperties => ({ ...btn(), border: `1px solid ${colors.primary}`, background: colors.primary, color: '#fff', fontWeight: 600 });
export const btnDanger = (): CSSProperties => ({ ...btn(), border: `1px solid ${colors.danger}`, background: colors.card, color: colors.danger, fontWeight: 600 });
export const th = (): CSSProperties => ({ padding: '0.4rem 0.5rem', fontWeight: 600, textAlign: 'left', color: colors.muted, fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: 0.3 });
export const td = (): CSSProperties => ({ padding: '0.55rem 0.5rem', color: colors.text, fontSize: '0.85rem', borderTop: `1px solid ${colors.border}` });
export const input = (): CSSProperties => ({ padding: '0.4rem 0.55rem', border: `1px solid ${colors.inputBorder}`, borderRadius: '0.375rem', fontSize: '0.85rem', width: '100%', boxSizing: 'border-box', background: colors.card, color: colors.text });
export const label = (): CSSProperties => ({ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: colors.text, marginBottom: '0.25rem' });

/**
 * What the console prints where the API gave no value.
 *
 * Each referral admin route answers a specific struct, and several table columns
 * and KPIs are wider than that struct (see the field comments in
 * src/types/referralAdminOps.ts). A blank cell reads as "none / zero / clean" and
 * a ₦0.00 on a payout, risk or funding screen is a positive claim the backend
 * never made; an em-dash is the only honest rendering of "this endpoint does not
 * report it".
 */
export const NOT_REPORTED = '—';

/** Kobo that the API did not send renders as an em-dash, never as ₦0.00. */
export function money(kobo: number | null | undefined): string {
  return kobo == null ? NOT_REPORTED : formatNaira(kobo);
}

/** A string column the route does not answer. */
export function textOrDash(value: string | null | undefined): string {
  return value == null || value === '' ? NOT_REPORTED : value;
}

/** A rate the route does not compute: `0.041` prints 4.1%, absent prints a dash. */
export function pctOrDash(ratio: number | null | undefined, digits = 1): string {
  return ratio == null ? NOT_REPORTED : `${(ratio * 100).toFixed(digits)}%`;
}

const STATUS_COLORS: Record<string, string> = {
  // generic
  open: colors.warning, pending: colors.warning,
  active: colors.success, approved: colors.success,
  resolved: colors.success, eligible: colors.success,
  paid: colors.success, closed: colors.secondary,
  ended: colors.secondary, draft: colors.secondary,
  rejected: colors.danger, clawed_back: colors.danger,
  // severity-style
  low: colors.secondary, normal: colors.info,
  high: colors.warning, critical: colors.danger,
  // campaign / reward extras
  scheduled: colors.info, paused: colors.warning,
  throttled: colors.warning, earned: colors.info,
  vesting: '#7c3aed', house: '#7c3aed',
};

export function Badge({ status, label: lbl }: { status: string; label?: string }) {
  const c = STATUS_COLORS[status] ?? colors.secondary;
  return <span style={{ display: 'inline-block', padding: '0.1rem 0.5rem', borderRadius: 9999, fontSize: '0.72rem', fontWeight: 600, color: c, background: tint(c, 0.12), textTransform: 'capitalize', whiteSpace: 'nowrap' }}>{lbl ?? status.replace(/_/g, ' ')}</span>;
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', gap: '1rem', flexWrap: 'wrap' }}>
      <div>
        <h1 style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0, color: colors.text }}>{title}</h1>
        {subtitle ? <p style={{ color: colors.muted, margin: '0.25rem 0 0', fontSize: '0.85rem', maxWidth: 760 }}>{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Card({ title, children, right }: PropsWithChildren<{ title?: string; right?: ReactNode }>) {
  return (
    <div style={{ ...card(), marginBottom: '1.25rem' }}>
      {title ? (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
          <h2 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: colors.text }}>{title}</h2>
          {right}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export function Kpi({ label: lbl, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div style={{ border: `1px solid ${colors.border}`, borderRadius: '0.5rem', padding: '0.85rem 1rem', background: colors.card, boxShadow: '0 1px 3px rgba(47,43,61,0.06)' }}>
      <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: 0.3, color: colors.muted, fontWeight: 600 }}>{lbl}</div>
      <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: '0.25rem', color: accent ?? colors.text }}>{value}</div>
      {sub ? <div style={{ fontSize: '0.75rem', color: colors.muted, marginTop: '0.15rem' }}>{sub}</div> : null}
    </div>
  );
}

export function ReferralTabs({ active }: { active: string }) {
  const tabs = [
    { href: '/admin/referral/dashboard', label: 'Overview', key: 'dashboard' },
    { href: '/admin/referral/campaigns', label: 'Campaigns', key: 'campaigns' },
    { href: '/admin/referral/rewards', label: 'Rewards & Ledger', key: 'rewards' },
    // REF-007: System C (flat ₦500 vote-triggered reward) has no console of
    // its own — hosted here for discoverability, clearly labeled as separate
    // from this tab list's System A rewards above.
    { href: '/admin/referral/vote-rewards', label: 'Vote Rewards (₦500 flat)', key: 'vote-rewards' },
    { href: '/admin/referral/attribution', label: 'Attribution', key: 'attribution' },
    { href: '/admin/referral/alias-requests', label: 'Invite aliases', key: 'alias-requests' },
    { href: '/admin/referral/house', label: 'House ledger', key: 'house' },
    { href: '/admin/referral/config', label: 'Config', key: 'config' },
  ];
  return (
    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '1.25rem', borderBottom: `1px solid ${colors.border}`, paddingBottom: '0.5rem' }}>
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} style={{ textDecoration: 'none', padding: '0.35rem 0.7rem', borderRadius: '0.375rem', fontSize: '0.85rem', fontWeight: 600, color: active === t.key ? '#fff' : colors.text, background: active === t.key ? colors.primary : colors.bg }}>{t.label}</Link>
      ))}
    </div>
  );
}

// Standard loading / empty / error placeholders so every list page is consistent.
export function StateBlock({ loading, error, empty, emptyText = 'No records found.', children }: PropsWithChildren<{ loading: boolean; error: string | null; empty: boolean; emptyText?: string }>) {
  if (loading) return <p style={{ color: colors.muted }}>Loading…</p>;
  if (error) return <p style={{ color: colors.danger }}>{error}</p>;
  if (empty) return <p style={{ color: colors.muted }}>{emptyText}</p>;
  return <>{children}</>;
}

export function timeAgo(isoStr: string | null | undefined): string {
  // Several referral routes answer no timestamp at all (ledger.Entry carries the
  // state-change columns only when the row was written by the reward engine).
  // Unparsed, `Date.now() - new Date(undefined)` is NaN and the cell prints
  // "in NaNd" — a number the backend never sent.
  if (isoStr == null || isoStr === '') return NOT_REPORTED;
  const at = new Date(isoStr).getTime();
  if (Number.isNaN(at)) return NOT_REPORTED;
  const diff = Date.now() - at;
  const past = diff >= 0;
  const h = Math.floor(Math.abs(diff) / 3_600_000);
  if (h < 1) return 'just now';
  if (h < 24) return past ? `${h}h ago` : `in ${h}h`;
  const d = Math.floor(h / 24);
  return past ? `${d}d ago` : `in ${d}d`;
}

/**
 * Loader failures are shown to an operator, not to a console.
 *
 * `String(error)` prefixes a sentence the page already explains with
 * "Error: " and a UUID-ish reward id in the middle of it, which reads as a
 * stack trace. The message alone is the honest, complete sentence the service
 * wrote (see NO_BACKEND_YET in src/services/referralAdminService.ts).
 */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * A count or ratio the route does not return.
 *
 * `0` on a growth or leaderboard screen is a measurement ("nobody completed
 * this"), so an absent value must not collapse into it; `undefined` is printed
 * as "undefined" and NaN as "NaN", which an operator reads as a live figure.
 */
export function numOrDash(value: number | null | undefined, digits?: number): string {
  if (value == null || Number.isNaN(value)) return NOT_REPORTED;
  return digits == null ? value.toLocaleString('en-NG') : value.toFixed(digits);
}
