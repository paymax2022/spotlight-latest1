import { mockAllowed } from '@/config/mockPolicy';
import { Colors } from '@/constants/tokens';

// Live endpoints confirmed reachable (backend/internal/savings/handler.go routes
// for vaults/circles/targets; internal/savings unit tests green) — defaults to
// live so a forgotten flag fails visibly instead of inventing data. Set
// EXPO_PUBLIC_SAVINGS_USE_MOCK=true to force mock locally.
export const USE_MOCK = mockAllowed(process.env.EXPO_PUBLIC_SAVINGS_USE_MOCK, false);

// Savings REST namespace. Backend mounts the savings handler on the finance
// member group at /api/finance/savings/* (backend/internal/app/top5_p1_routes.go).
export const API_BASE = '/api/finance/savings';

// Module-scoped colors built on the base design tokens (never hardcode hex).
export const SavingsColors = {
  brand:    Colors.primary,
  accent:   Colors.secondary,
  ok:       Colors.teal,
  okBg:     Colors.iconBgTeal,
  warn:     Colors.gold,
  warnBg:   Colors.iconBgGold,
  warnText: Colors.onWarning,
  danger:   Colors.error,
  dangerBg: Colors.errorContainer,
  surface:  Colors.surfaceContainerLowest,
  surfaceAlt: Colors.surfaceContainerLow,
  text:     Colors.onSurface,
  muted:    Colors.onSurfaceVariant,
  border:   Colors.outlineVariant,
};

// These strings are surfaced verbatim on the relevant screens.
export const NO_YIELD_DISCLOSURE =
  'Savings vaults earn no interest or returns. Spotlight safely holds your money; ' +
  'your balance only grows from what you put in.';

export const AJO_ROTATION_DISCLOSURE =
  'Ajo / Esusu is peer-to-peer rotational saving. Members fund each other and take ' +
  'turns receiving the pooled payout. Spotlight is the ledger and escrow only — it never ' +
  'lends, guarantees contributions, or pays interest.';

export const GROUP_TARGET_DISCLOSURE =
  'Group targets pool contributions toward a shared goal and earn no interest. ' +
  'Funds are released by the agreed withdrawal rule.';

// Default auto-save frequency options (display only; backend owns the schedule).
export const FREQUENCIES = [
  { value: 'daily',   label: 'Daily' },
  { value: 'weekly',  label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
] as const;

// Money formatting — kobo (minor units) → ₦ string. Mirrors the per-module
// formatNaira convention used across the app (no shared util exists).
export function formatNaira(kobo: number | null | undefined, opts?: { decimals?: boolean }): string {
  const value = (kobo ?? 0) / 100;
  const fractionDigits = opts?.decimals ? 2 : 0;
  return '₦' + value.toLocaleString('en-NG', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

export function formatNairaCompact(kobo: number | null | undefined): string {
  const value = (kobo ?? 0) / 100;
  if (value >= 1_000_000) return '₦' + (value / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (value >= 1_000)     return '₦' + (value / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  return '₦' + value.toLocaleString('en-NG');
}
