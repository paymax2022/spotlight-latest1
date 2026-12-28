import { createSupabaseClient } from '@/lib/supabase';
import { api } from '@/api/client';
import { mapTransactionFromSupabase } from '@/api/mappers/transaction.mapper';
import { getWallet } from '@/api/wallet.api';
import { dashboardFromHome, isHomePayload, needsWalletFallback } from '@/api/dashboard.aggregate';
import { Transaction } from '@/types/transaction';
import { Wallet } from '@/types/wallet';

export interface DashboardData {
  user: { fullName: string; phone: string };
  wallet: Wallet;
  services: { airtime: boolean; data: boolean; electricity: boolean; cableTv: boolean };
  recentTransactions: Transaction[];
  /** null = the module registry could not be read; [] = it published nothing. See dashboard.aggregate.ts. */
  modules?: string[] | null;
  banners?: Array<{ id: string; imageUrl: string; title?: string; route?: string }>;
}

const TX_SELECT = `
  *,
  biller:utility_billers!biller_id(name),
  product:utility_products!product_id(name)
`.trim();

// No source produced a figure. `balanceUnavailable` is what app/(tabs)/home.tsx:226 renders for
// this case; the 0 below is a placeholder that must never be presented as a balance, because
// ₦0.00 masks money the user actually has (src/api/wallet.api.ts:26). The aggregate path reports
// the same failure the same way via dashboard.aggregate.ts — two paths that disagreed about one
// outage is how a balance becomes a lie.
const UNAVAILABLE_WALLET: Wallet = { balance: 0, currency: 'NGN', ledgerBalance: 0, pendingBalance: 0, balanceUnavailable: true };

export async function getDashboard(): Promise<DashboardData> {
  const supabase = createSupabaseClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  // Auth failure is fatal — caller should redirect to login.
  if (authErr || !user) throw new Error('Not authenticated');

  // Step 7 — one request for the whole first frame. Anything that is not recognisably the
  // aggregate body (older host, 404 envelope, offline server, changed shape) falls through to the
  // three reads below: the aggregate is an optimisation, and a screen must not go blank because
  // an optimisation was unavailable. That is also why the check is structural, not a status code.
  try {
    const res = await api.get('/api/v1/home');
    const body = (res.data?.data ?? res.data) as unknown;
    if (isHomePayload(body)) {
      const data = dashboardFromHome(body, String(user.email ?? ''));
      // The aggregate answers for the wallet only if its wallet section did. getWallet() has an
      // answer the BFF does not: a Supabase read of `wallet_balance` under user_id RLS, taken when
      // the API refuses (wallet flag off, KYC below the gate, Next.js down — src/api/wallet.api.ts:41).
      // Dropping it would turn money the user has into "unavailable", so ask the old way when the
      // aggregate has nothing — one extra request, and only in the case that needs it.
      if (needsWalletFallback(body)) {
        try {
          const fallback = await getWallet();
          if (!fallback.balanceUnavailable) data.wallet = fallback;
        } catch {
          // Neither plane produced a figure; the unavailable state set above stands.
        }
      }
      return data;
    }
  } catch {
    // No aggregate yet — the legacy path below is the answer, not an error.
  }

  // Wallet and transaction fetches are non-fatal: a temporary API outage or
  // unconfigured Next.js server should not block the user from seeing their
  // profile and service grid.
  const [profileRes, walletResult, txRes] = await Promise.allSettled([
    supabase
      .from('user_profiles')
      .select('full_name, phone')
      .eq('id', user.id)
      .maybeSingle(),
    getWallet(),
    supabase
      .from('utility_transactions')
      .select(TX_SELECT)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(5),
  ]);

  const profile  = profileRes.status === 'fulfilled' ? profileRes.value.data : null;
  const wallet   = walletResult.status  === 'fulfilled' ? walletResult.value  : UNAVAILABLE_WALLET;
  const txData   = txRes.status         === 'fulfilled' ? (txRes.value.data ?? []) : [];

  const fullName = String(profile?.full_name ?? user.email ?? '');
  const phone    = String(profile?.phone ?? '');

  return {
    user:               { fullName, phone },
    wallet,
    services:           { airtime: true, data: true, electricity: true, cableTv: true },
    recentTransactions: txData.map(mapTransactionFromSupabase),
  };
}
