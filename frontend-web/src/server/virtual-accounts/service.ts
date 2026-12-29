import { createAdminClient } from '@/lib/supabase/server';
import { ApiError } from '@/src/lib/api/responses';
import { paystackApiBase } from '@/src/server/payments/paystack-base';

export interface VirtualAccountRow {
  id: string;
  user_id: string;
  provider: string;
  customer_code: string | null;
  account_number: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
  currency: string;
  provisioned_at: string;
}

// Read

export async function getVirtualAccount(userId: string): Promise<VirtualAccountRow | null> {
  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from('virtual_accounts')
    .select('*')
    .eq('user_id', userId)
    .eq('provider', 'paystack')
    .eq('currency', 'NGN')
    .maybeSingle();

  if (error) throw new ApiError('Failed to fetch virtual account', 500);
  return data ? (data as unknown as VirtualAccountRow) : null;
}

// Provision

/**
 * Provision-on-read: fetch the user's virtual account, auto-provisioning it
 * first if it doesn't exist yet. Requires KYC tier 1 (enforced by the caller:
 * requireKycTier(userId, 1) — same gate the plain GET already required, so
 * calling this in place of getVirtualAccount widens nothing).
 *
 * This is the actual trigger for provisionVirtualAccount below: nothing else
 * in this codebase calls it. The account never existed until a user's first
 * GET /api/v1/virtual-accounts/me after reaching tier 1 (comment on
 * provisionVirtualAccount describes an admin-approval-time trigger that was
 * never wired — this fixes the same gap without coupling KYC approval, an
 * unrelated admin action, to Paystack's availability).
 */
export async function getOrProvisionVirtualAccount(
  userId: string,
  fallbackEmail?: string,
): Promise<VirtualAccountRow> {
  const existing = await getVirtualAccount(userId);
  if (existing) return existing;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from('user_profiles')
    .select('email, first_name, last_name, full_name')
    .eq('id', userId)
    .maybeSingle();

  const row = (data ?? {}) as Record<string, unknown>;
  const email = (row.email as string) || fallbackEmail;
  if (!email) throw new ApiError('An email address is required to open a virtual account.', 422);

  let firstName = (row.first_name as string) || '';
  let lastName = (row.last_name as string) || '';
  if (!firstName && !lastName) {
    // Split full_name as a fallback so Paystack still gets two non-empty
    // names — a customer record with no name at all is a Paystack rejection,
    // not a graceful degradation, so it must not be reachable.
    const full = ((row.full_name as string) || email.split('@')[0] || 'Spotlight User').trim();
    const parts = full.split(/\s+/);
    firstName = parts[0] || 'Spotlight';
    lastName = parts.slice(1).join(' ') || 'User';
  }

  return provisionVirtualAccount(userId, email, firstName, lastName);
}

/**
 * Provision a Paystack Dedicated Virtual Account for a user.
 * Idempotent — returns the existing account if already provisioned.
 * Requires KYC tier 1 (enforced by the caller: requireKycTier(userId, 1)).
 */
export async function provisionVirtualAccount(
  userId: string,
  userEmail: string,
  firstName: string,
  lastName: string,
): Promise<VirtualAccountRow> {
  const existing = await getVirtualAccount(userId);
  if (existing) return existing;

  const customerCode = await ensurePaystackCustomer(userEmail, firstName, lastName);

  const dvaData = await createPaystackDva(customerCode);

  // Generate id client-side so we can return the row without a post-insert SELECT.
  const supabase = createAdminClient();
  const newId = crypto.randomUUID();
  const provisionedAt = new Date().toISOString();

  const { error } = await supabase.from('virtual_accounts').insert({
    id: newId,
    user_id: userId,
    provider: 'paystack',
    customer_code: customerCode,
    account_number: dvaData.account_number,
    account_name: dvaData.account_name,
    bank_name: dvaData.bank_name,
    bank_code: dvaData.bank_code,
    currency: 'NGN',
    provisioned_at: provisionedAt,
  });

  if (error) {
    if (error.code === '23505') {
      const raced = await getVirtualAccount(userId);
      if (raced) return raced;
    }
    console.error('[virtual-accounts] Failed to save virtual account:', error.message);
    throw new ApiError("We couldn't set up your virtual account right now. Please try again.", 500);
  }

  return {
    id: newId,
    user_id: userId,
    provider: 'paystack',
    customer_code: customerCode,
    account_number: dvaData.account_number,
    account_name: dvaData.account_name,
    bank_name: dvaData.bank_name,
    bank_code: dvaData.bank_code,
    currency: 'NGN',
    provisioned_at: provisionedAt,
  };
}

// Lookup by account number (for DVA inbound transfer webhook)

export async function getVirtualAccountByNumber(
  accountNumber: string,
): Promise<VirtualAccountRow | null> {
  const supabase = createAdminClient();

  const { data } = await supabase
    .from('virtual_accounts')
    .select('*')
    .eq('account_number', accountNumber)
    .eq('provider', 'paystack')
    .maybeSingle();

  return data ? (data as unknown as VirtualAccountRow) : null;
}

// Paystack API helpers (DVA-owned, independent of voting module)

function getPaystackSecretKey(): string {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new ApiError('Paystack is not configured', 500);
  return key;
}

async function paystackPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${paystackApiBase()}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getPaystackSecretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    console.error(`[virtual-accounts] Paystack request failed (${path}) [${res.status}]:`, text);

    // A 403 here is not a partner outage. Paystack answers 403
    // `feature_unavailable` — "Dedicated NUBAN is not available for your
    // business" — for an integration that has not been activated for the
    // Dedicated Virtual Account product, and it does so for every
    // `/dedicated_account*` call, in every `preferred_bank` variant, while
    // `/customer` keeps answering 200 with the same secret. That last pair is
    // what makes the distinction worth coding: the key is valid and the network
    // is fine, so 502 "we couldn't reach our banking partner, try again in a
    // moment" sends support toward connectivity and gives the client a Retry
    // button that can never work — retrying cannot change an account setting.
    // 503 is the same "not available in this environment" family the feature
    // flag above already answers with, and unlike 403 it does not collide with
    // requireKycTier's "verify first" signal on the mobile screen.
    let paystackCode = '';
    try {
      paystackCode = String((JSON.parse(text) as { code?: unknown })?.code ?? '');
    } catch {
      // Not JSON (a proxy/gateway body) — fall through to the transient reading.
    }
    if (res.status === 403 || paystackCode === 'feature_unavailable') {
      throw new ApiError(
        'Virtual accounts are not available yet — our banking partner has not enabled dedicated account numbers for this business.',
        503,
        'virtual_accounts_unavailable',
      );
    }

    throw new ApiError("We couldn't reach our banking partner right now. Please try again in a moment.", 502);
  }

  return res.json() as Promise<T>;
}

async function ensurePaystackCustomer(
  email: string,
  firstName: string,
  lastName: string,
): Promise<string> {
  const result = await paystackPost<{ status: boolean; data: { customer_code: string } }>(
    '/customer',
    { email, first_name: firstName, last_name: lastName },
  );

  if (!result.status || !result.data?.customer_code) {
    throw new ApiError('Paystack did not return a customer code', 502);
  }

  return result.data.customer_code;
}

interface DvaResult {
  account_number: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
}

async function createPaystackDva(customerCode: string): Promise<DvaResult> {
  // Paystack's test-mode sandbox only simulates DVA issuance through its own
  // "test-bank" — real partner banks (wema-bank, titan-paystack, ...) 404/reject
  // with "not available in test mode" there, even though they're the correct
  // choice in live mode. Key off the secret key prefix so this self-corrects
  // per environment without needing a separate env var in every deploy.
  //
  // What this line can and cannot do: it chooses a bank. It does not enable the
  // product. Measured 2026-11-29 with the test key, the sandbox answered
  // 403 feature_unavailable for EVERY variant — no `preferred_bank`, `test-bank`,
  // `wema-bank`, `titan-paystack` — and for the read-only `/dedicated_account`
  // and `/dedicated_account/banks` too, while `POST /customer` returned 200 with
  // the same secret. So a bank switch here is never the fix for that 403; the
  // activation is, and `paystackPost` reports the distinction rather than
  // calling it a partner outage. See ADR-003 "Activation precondition".
  const isTestMode = getPaystackSecretKey().startsWith('sk_test_');
  const preferredBank = process.env.PAYSTACK_DVA_BANK ?? (isTestMode ? 'test-bank' : 'wema-bank');

  const result = await paystackPost<{
    status: boolean;
    data: {
      account_number: string;
      account_name: string;
      bank: { name: string; id: number; slug: string };
    };
  }>('/dedicated_account', {
    customer: customerCode,
    preferred_bank: preferredBank,
  });

  if (!result.status || !result.data?.account_number) {
    throw new ApiError('Paystack did not return a virtual account number', 502);
  }

  return {
    account_number: result.data.account_number,
    account_name: result.data.account_name,
    bank_name: result.data.bank.name,
    bank_code: String(result.data.bank.id),
  };
}
