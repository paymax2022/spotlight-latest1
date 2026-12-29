/**
 * Block 8 — Referral Service
 *
 * Provides:
 *   getOrCreateCode(userId)          — fetch or generate user's SPOT-XXXXXX code
 *   getReferralSummary(userId)        — code + earnings + referral count
 *   resolveCodeToReferrer(code)       — map share code → referrer user ID
 *   processReferralReward(input)      — credit referrer ₦500 (50,000 kobo), at-most-once
 *   processReferralOutbox()           — drain pending referral.triggered outbox events
 *
 * At-most-once guarantee:
 *   referral_events has UNIQUE(referrer_id, referred_id) + UNIQUE(idempotency_key).
 *   A duplicate insert (same pair or same key) is silently swallowed (23505).
 *
 * Self-referral:
 *   Blocked at DB level (CHECK referrer_id <> referred_id) and in processReferralReward().
 */

import { createAdminClient } from '@/lib/supabase/server';
import { creditWallet } from '@/src/server/wallet/service';

const REFERRAL_REWARD_KOBO = 50_000; // ₦500

// Code generation
// REF-004: this used to generate `SPOT-XXXXXX` (6 chars from a curated
// alphabet, "SPOT-" prefix) while the Go generator writing into the SAME
// finance_referral_codes.code column generated 8 lowercase hex characters —
// two incompatible formats sharing one column, with no shared contract.
// Both generators now use the exact alphabet/length/case already established
// for System B's own referral_links.code by
// uppercase A-Z + digits, omitting every confusable character (O/0, I/1, L,
// S/5, Z/2) because a random code is read aloud and typed back in by hand.
// No prefix — the whole point is one consistent shape regardless of which
// stack issues the code.
const REFERRAL_CODE_ALPHABET = 'ABCDEFGHJKMNPQRTUVWXY346789';
const REFERRAL_CODE_LENGTH = 5;

export function generateCode(): string {
  let code = '';
  for (let i = 0; i < REFERRAL_CODE_LENGTH; i++) {
    code += REFERRAL_CODE_ALPHABET[Math.floor(Math.random() * REFERRAL_CODE_ALPHABET.length)];
  }
  return code;
}

// escapeLikePattern neutralizes Postgres LIKE/ILIKE wildcards (`%`, `_`) and
// the escape character itself (`\`) in a value that is about to be used as an
// ILIKE pattern for what must behave as an exact, case-insensitive match —
// never a substring/wildcard search. Without this, a referral code containing
// `_` (matches any single character) or `%` (matches any run) could match
// rows it has no business matching.
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// getOrCreateCode

export async function getOrCreateCode(userId: string): Promise<string> {
  const supabase = createAdminClient();

  // E2E-FIN-044 counterpart: the Go engine's GetOrCreateLink adopts an OLDER
  // finance_referral_codes row into referral_links — first-minted wins. Mirror
  // it from this side: read BOTH code tables, and when the referral_links row
  // is the older (or only) one its code is canonical — converge
  // finance_referral_codes onto it so every surface (this endpoint, the Go
  // dashboard, and the code resolvers) shows ONE code. Without this a user who
  // touched the Go surface first got a second, divergent code minted here.
  const [{ data: legacyData }, { data: linkData }] = await Promise.all([
    supabase
      .from('finance_referral_codes')
      .select('code, created_at')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('referral_links')
      .select('code, created_at')
      .eq('referrer_id', userId)
      .maybeSingle(),
  ]);
  const legacy = legacyData as { code: string; created_at: string } | null;
  const link = linkData as { code: string; created_at: string } | null;

  if (link && (!legacy || new Date(link.created_at).getTime() < new Date(legacy.created_at).getTime())) {
    if (legacy) {
      // Best-effort convergence (a unique-code collision on the legacy table
      // leaves the row untouched — the canonical code is returned regardless;
      // and when the codes already match this update is a harmless no-op).
      await supabase
        .from('finance_referral_codes')
        .update({ code: link.code })
        .eq('user_id', userId);
    } else {
      // Backfill the legacy row so finance_referral_codes-only readers resolve
      // this code too. ignoreDuplicates: a racing mint wins the insert and the
      // canonical code is returned unchanged.
      await supabase
        .from('finance_referral_codes')
        .upsert({ user_id: userId, code: link.code }, { onConflict: 'user_id', ignoreDuplicates: true });
    }
    return link.code;
  }

  if (legacy) return legacy.code;

  // Generate a unique code — retry on collision (extremely unlikely)
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCode();
    const { error } = await supabase
      .from('finance_referral_codes')
      .insert({ user_id: userId, code });

    if (!error) return code;

    if (error.code === '23505' && error.message.includes('user_id')) {
      const { data: raced } = await supabase
        .from('finance_referral_codes')
        .select('code')
        .eq('user_id', userId)
        .maybeSingle();
      if (raced) return (raced as { code: string }).code;
    }
    if (error.code !== '23505') throw error;
  }

  throw new Error('Failed to generate unique referral code after 5 attempts');
}

// getReferralSummary

export interface ReferralSummary {
  code: string;
  totalReferrals: number;
  totalEarnedKobo: number;
}

export async function getReferralSummary(userId: string): Promise<ReferralSummary> {
  const supabase = createAdminClient();

  const [code, { data: events }] = await Promise.all([
    getOrCreateCode(userId),
    supabase
      .from('referral_events')
      .select('amount_kobo')
      .eq('referrer_id', userId),
  ]);

  const rows = (events ?? []) as Array<{ amount_kobo: number }>;

  return {
    code,
    totalReferrals:  rows.length,
    totalEarnedKobo: rows.reduce((sum, r) => sum + Number(r.amount_kobo), 0),
  };
}

// resolveCodeToReferrer

export async function resolveCodeToReferrer(code: string): Promise<string | null> {
  const supabase = createAdminClient();
  const normalized = code.trim();
  if (!normalized) return null;
  // REF-002 parity with the Go resolver (referrals.RewardService.resolveCode):
  // the rewards engine's referral_links codes are checked FIRST (exact case —
  // its generators only mint uppercase), then the legacy finance_referral_codes
  // seed case-insensitively (REF-008: rows stored before the uppercase-only
  // unification, and any typed in a different case than stored, were otherwise
  // permanently unresolvable). A link-only code used to be invisible here —
  // signups attributed to the house and outbox rewards skipped with
  // code_not_found even though the code was real.
  const { data: linkData } = await supabase
    .from('referral_links')
    .select('referrer_id')
    .eq('code', normalized)
    .maybeSingle();
  const link = linkData as { referrer_id?: string } | null;
  if (link?.referrer_id) return link.referrer_id;
  const { data } = await supabase
    .from('finance_referral_codes')
    .select('user_id')
    .ilike('code', escapeLikePattern(normalized))
    .maybeSingle();
  return (data as { user_id: string } | null)?.user_id ?? null;
}

// ─── invite link resolution (`/j/<slug>`, fix/invite-link-alias) ────────────
//
// Three reads the `/j/[slug]` route needs. They live here rather than in the route so the
// table preference stays beside `resolveCodeToReferrer`, which encodes the same preference
// in the other direction: `referral_links` is canonical and `finance_referral_codes` is the
// legacy seed. If those two ever disagree, the invite link and the reward engine disagree.

/**
 * approved alias → owning user id.
 *
 * The `status` filter is the approval gate seen from the read side: a request the moment it
 * is filed must NOT resolve, or "admin approves" would be decoration. Alias values are
 * stored lowercase (CHECK in 20273200000000) so the fold happens here rather than relying on
 * a case-insensitive collation.
 */
export async function findApprovedAliasUser(alias: string): Promise<string | null> {
  const supabase = createAdminClient();
  const normalized = alias.trim().toLowerCase();
  if (!normalized) return null;
  const { data, error } = await supabase
    .from('referral_alias_requests')
    .select('user_id')
    .eq('alias', normalized)
    .eq('status', 'approved')
    .maybeSingle();
  if (error || !data) return null;
  return (data as { user_id: string } | null)?.user_id ?? null;
}

/**
 * user id → the code that person is holding now.
 *
 * Read fresh rather than stored on the alias row: an admin can rename a code with
 * `SetLinkCode` after an alias is approved, and a link that kept the old value would credit
 * the rename's victim. Mirrors resolveCodeToReferrer preference order (links first, legacy
 * seed second) so the two directions can never disagree about which code is canonical.
 */
export async function canonicalCodeForUser(userId: string): Promise<string | null> {
  const supabase = createAdminClient();
  const { data: linkData } = await supabase
    .from('referral_links')
    .select('code')
    .eq('referrer_id', userId)
    .maybeSingle();
  const link = linkData as { code?: string } | null;
  if (link?.code) return link.code;
  const { data } = await supabase
    .from('finance_referral_codes')
    .select('code')
    .eq('user_id', userId)
    .maybeSingle();
  return (data as { code?: string } | null)?.code ?? null;
}

/**
 * Counts one open of an alias link.
 *
 * Atomic on purpose: two people opening a posted link in the same second is the ordinary
 * case, and PostgREST has no increment, so the `clicks = clicks + 1` UPDATE ships as a
 * service-role function in the migration. Best-effort — the counter is a display number for
 * the referrer and their reviewer, and a lost increment must never cost the visitor the
 * redirect, so failures are swallowed rather than surfaced.
 */
export async function recordAliasClick(alias: string): Promise<void> {
  try {
    const supabase = createAdminClient();
    await supabase.rpc('record_invite_alias_click', { alias: alias.trim().toLowerCase() });
  } catch {
    // Intentionally silent: see above.
  }
}

// processReferralReward

export interface ReferralRewardInput {
  shareCode: string;
  referredUserId: string;
}

export interface ReferralRewardResult {
  rewarded: boolean;
  alreadyRewarded: boolean;
  skipped: boolean;
  reason?: string;
  amountKobo?: number;
}

export async function processReferralReward(
  input: ReferralRewardInput,
): Promise<ReferralRewardResult> {
  const referrerId = await resolveCodeToReferrer(input.shareCode);

  if (!referrerId) {
    return { rewarded: false, alreadyRewarded: false, skipped: true, reason: 'code_not_found' };
  }

  // Self-referral protection
  if (referrerId === input.referredUserId) {
    return { rewarded: false, alreadyRewarded: false, skipped: true, reason: 'self_referral' };
  }

  const idempotencyKey = `referral-reward:${referrerId}:${input.referredUserId}`;

  // Credit referrer via ledger — idempotent
  const creditResult = await creditWallet(referrerId, {
    amountKobo:    REFERRAL_REWARD_KOBO,
    reference:     `REF_${input.shareCode}_${input.referredUserId.slice(0, 8).toUpperCase()}`,
    idempotencyKey,
    description:   `Referral reward for inviting user ${input.referredUserId.slice(0, 8)}`,
    // ADR-040: a referral bonus is platform-funded, not provider money — the
    // counter-leg is an expense, matching the Go referral ledger
    // (DR referral_reward_expense / CR wallet).
    counterAccount: 'referral_reward_expense',
    metadata: {
      share_code:      input.shareCode,
      referred_user_id: input.referredUserId,
      reward_type:     'referral_first_vote',
    },
  });

  if (creditResult.alreadyProcessed) {
    return { rewarded: false, alreadyRewarded: true, skipped: false, amountKobo: REFERRAL_REWARD_KOBO };
  }

  // Record the referral event (at-most-once via UNIQUE constraint)
  const supabase = createAdminClient();
  const { error: eventError } = await supabase.from('referral_events').insert({
    referrer_id:     referrerId,
    referred_id:     input.referredUserId,
    idempotency_key: idempotencyKey,
    amount_kobo:     REFERRAL_REWARD_KOBO,
  });

  if (eventError && eventError.code !== '23505') {
    // Event failed to record but ledger credit already happened — log but don't throw
    console.error('[referrals] Failed to insert referral_event after credit:', eventError.message);
  }

  return { rewarded: true, alreadyRewarded: false, skipped: false, amountKobo: REFERRAL_REWARD_KOBO };
}

// processReferralOutbox — drain pending referral.triggered events

export interface OutboxProcessResult {
  processed: number;
  skipped:   number;
  failed:    number;
}

export async function processReferralOutbox(limit = 50): Promise<OutboxProcessResult> {
  const supabase = createAdminClient();

  // Claim pending events atomically (status → processing)
  const { data: events } = await supabase
    .from('bridge_outbox')
    .select('id, payload')
    .eq('event_type', 'referral.triggered')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(limit);

  if (!events?.length) return { processed: 0, skipped: 0, failed: 0 };

  const ids = (events as Array<{ id: string; payload: Record<string, unknown> }>).map(e => e.id);

  // Mark as processing to prevent concurrent workers from picking the same rows
  await supabase
    .from('bridge_outbox')
    .update({ status: 'processing', attempts: 1 })
    .in('id', ids);

  let processed = 0;
  let skipped   = 0;
  let failed    = 0;

  for (const event of events as Array<{ id: string; payload: Record<string, unknown> }>) {
    const { shareCode, voterId } = event.payload as {
      shareCode?: string;
      voterId?: string;
    };

    if (!shareCode || !voterId) {
      await supabase.from('bridge_outbox').update({ status: 'done' }).eq('id', event.id);
      skipped++;
      continue;
    }

    try {
      const result = await processReferralReward({ shareCode, referredUserId: voterId });

      await supabase
        .from('bridge_outbox')
        .update({ status: 'done', processed_at: new Date().toISOString() })
        .eq('id', event.id);

      if (result.skipped || result.alreadyRewarded) skipped++;
      else processed++;
    } catch (err) {
      await supabase
        .from('bridge_outbox')
        .update({
          status:     'failed',
          last_error: err instanceof Error ? err.message : String(err),
        })
        .eq('id', event.id);
      failed++;
    }
  }

  return { processed, skipped, failed };
}
