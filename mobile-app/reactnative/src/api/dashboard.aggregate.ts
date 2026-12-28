/**
 * Step 7 (client half) — the pure mapping from GET /api/v1/home to the dashboard's shape.
 *
 * Split out of dashboard.api.ts for the same reason `isModuleAbsent` is split out of
 * lib/moduleAvailability: the decision is worth testing and the transport is not. This file
 * touches no network, no AsyncStorage and no react-native module, so it runs under
 * `node --test`.
 *
 * Two things it has to get right:
 *
 *   • Accept only a real aggregate. The app points at whichever Next.js host
 *     EXPO_PUBLIC_API_BASE_URL names, and a host that predates /api/v1/home answers 404 (an HTML
 *     page or an error envelope). Reading that as "no transactions, empty name" would blank the
 *     dashboard during a normal deploy, so `isHomePayload` gates the whole path and the caller
 *     falls back to the three legacy reads.
 *   • Never invent a balance. The legacy path used to fill a failed read with a literal ₦0.00,
 *     which is the failure src/api/wallet.api.ts:26 documents against; it now marks the wallet
 *     `balanceUnavailable`, and so does this path. app/(tabs)/home.tsx already knows how to
 *     render that, which is why an unreadable wallet becomes "unavailable" here rather than a
 *     figure. Two paths, one answer, because a screen that can disagree with itself is how a
 *     balance becomes a lie.
 */
import { mapTransactionFromSupabase } from '@/api/mappers/transaction.mapper';
import { mapWalletFromSupabase } from '@/api/mappers/wallet.mapper';
import type { DashboardData } from '@/api/dashboard.api';
import type { Wallet } from '@/types/wallet';

export interface HomeSections {
  profile: string;
  wallet: string;
  activity: string;
  modules: string;
}

/** The body `assembleHome` produces, as it arrives over the wire. */
export interface HomeResponse {
  user?: { fullName?: string; phone?: string } | null;
  wallet?: { available_kobo?: unknown; currency?: unknown } | null;
  recentTransactions?: unknown[];
  modules?: string[] | null;
  sections?: HomeSections;
  degraded?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Structural test, not a field-presence guess: `sections` and a transactions array are what only
 * the aggregate produces, so an older server's `/api/v1/...` answer cannot pass.
 */
export function isHomePayload(value: unknown): value is HomeResponse {
  if (!isRecord(value)) return false;
  const home = value as unknown as HomeResponse;
  return isRecord(home.sections) && Array.isArray(home.recentTransactions) && isRecord(home.user ?? null);
}

/** Kobo in, naira out — one division, by the mapper the direct-Supabase path already uses. */
function walletFromHome(wallet: HomeResponse['wallet']): Wallet {
  if (!needsWalletFallback({ wallet })) {
    return mapWalletFromSupabase(wallet);
  }
  return { balance: 0, currency: 'NGN', ledgerBalance: 0, pendingBalance: 0, balanceUnavailable: true };
}

/**
 * Does this aggregate leave the wallet unanswered?
 *
 * Answering means `available_kobo` is a number: a string "0" or an empty object is the BFF
 * reporting a section that failed, and treating it as a balance is how ₦0.00 gets invented. A
 * real zero is an answer and must NOT trigger another request — the whole point of the aggregate
 * is to remove round trips, and refetching on ₦0.00 would put one straight back.
 */
export function needsWalletFallback(home: HomeResponse): boolean {
  return !isRecord(home.wallet) || typeof home.wallet.available_kobo !== 'number';
}

export function dashboardFromHome(home: HomeResponse, email: string): DashboardData {
  const fullName = String(home.user?.fullName ?? '').trim();
  return {
    user: { fullName: fullName || email, phone: String(home.user?.phone ?? '') },
    wallet: walletFromHome(home.wallet),
    services: { airtime: true, data: true, electricity: true, cableTv: true },
    recentTransactions: (home.recentTransactions ?? []).map(mapTransactionFromSupabase),
    // null = the registry could not be read; [] = it answered "nothing published". Kept distinct
    // so the boot-time visibility read can later be seeded from this response instead of issued.
    modules: Array.isArray(home.modules) ? home.modules.map(String) : null,
  };
}
