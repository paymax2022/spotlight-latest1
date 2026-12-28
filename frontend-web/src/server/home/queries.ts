/**
 * Step 7 — the two reads the home aggregate owns.
 *
 * These deliberately do NOT reuse `listUserUtilityTransactions()`
 * (src/server/utility/service.ts:1533), even though it is the nearest existing reader of the
 * same table. Two reasons, both visible in that function:
 *
 *   • it selects `*`, which is the exact thing the aggregate is meant to stop shipping;
 *   • it performs no joins, so biller and product names would be missing and the dashboard
 *     rows would lose their labels — the client adds those joins today
 *     (mobile-app/reactnative/src/api/dashboard.api.ts:15-19).
 *
 * Extending that service with a join parameter would change a shared reader used by the
 * transactions screen to serve one screen's needs. A narrow, documented reader here is the
 * smaller blast radius; if the two ever disagree, the columns each one names are the evidence.
 *
 * The column list mirrors what `mapTransactionFromSupabase` reads, not the whole table:
 * `user_id` (already implied by the auth token), `provider_reference`, and the raw provider
 * payload have no place in a screen payload.
 */

import { createAdminClient } from '@/lib/supabase/server';
import { ApiError } from '@/src/lib/api/responses';

const PROFILE_SELECT = 'full_name, phone';

const ACTIVITY_SELECT = [
  'id',
  'category',
  'status',
  'amount_kobo',
  'convenience_fee_kobo',
  'retail_amount_kobo',
  'receipt_number',
  'created_at',
  'biller:utility_billers!biller_id(name)',
  'product:utility_products!product_id(name)',
].join(', ');

/** Two columns only; a missing row is a legitimate answer, so `maybeSingle` is not an error. */
export async function readHomeProfile(userId: string): Promise<Record<string, unknown> | null> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('user_profiles')
    .select(PROFILE_SELECT)
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new ApiError('Failed to fetch profile.', 500);
  return (data as Record<string, unknown> | null) ?? null;
}

/** The five most recent bill payments, joined server-side so the client needs no second query. */
export async function readHomeActivity(
  userId: string,
  limit = 5,
): Promise<Array<Record<string, unknown>>> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('utility_transactions')
    .select(ACTIVITY_SELECT)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 20));
  if (error) throw new ApiError('Failed to fetch recent activity.', 500);
  // Supabase types a select containing embedded resources as an error shape, so this goes
  // through unknown rather than pretending the two overlap.
  return (data as unknown as Array<Record<string, unknown>>) ?? [];
}
