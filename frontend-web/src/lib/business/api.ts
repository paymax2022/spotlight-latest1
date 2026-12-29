// Wraps the Go backend's member endpoints exposed under /api/finance/business
// (proxied verbatim by the next.config.mjs rewrite, which forwards the Bearer
// token and Idempotency-Key headers). All responses are shaped `{ data: ... }`
// and are unwrapped here. Money is kobo (minor units) — never float math.
'use client';

import { authFetch } from '@/src/lib/auth/flow';

const BASE = '/api/finance/business';

export type BusinessEntityType = 'business_name' | 'company' | 'incorporated_trustee';
export type BusinessMode = 'verify_existing' | 'register_new';
export type BusinessStatus =
  | 'draft'
  | 'name_check'
  | 'name_reserved'
  | 'registration_submitted'
  | 'under_review'
  | 'registered'
  | 'submitted'
  | 'verified'
  | 'rejected'
  | 'failed';

export interface Proprietor {
  fullName: string;
  role?: string;
  sharePct?: number;
  phone?: string;
  email?: string;
  bvn?: string;
  nin?: string;
}

export interface Business {
  id: string;
  userId: string;
  entityType: BusinessEntityType;
  mode: BusinessMode;
  legalName?: string | null;
  proposedName?: string | null;
  lineOfBusiness?: string | null;
  status: BusinessStatus;
  rcOrBnNumber?: string | null;
  cacReservationRef?: string | null;
  cacRegistrationRef?: string | null;
  verificationSource?: string | null;
  registeredAt?: string | null;
  /** CAC certificate URL — present once registered and CAC has issued the certificate. */
  certificateUrl?: string;
  feeKobo?: number | null;
  feeLedgerRef?: string | null;
  metadata?: Record<string, unknown> | null;
  proprietors?: Proprietor[];
  createdAt?: string;
  updatedAt?: string;
}

export interface NameCheckResult {
  business?: Business;
  available: boolean;
  status?: BusinessStatus;
  reason?: string;
  suggestions?: string[];
}

export interface NameCheckInput {
  proposedName: string;
  lineOfBusiness?: string;
  businessId?: string;
}

export interface VerifyInput {
  rcOrBnNumber: string;
  entityType?: BusinessEntityType;
}

export interface RegisterInput {
  entityType: BusinessEntityType;
  proposedName: string;
  lineOfBusiness?: string;
  address?: string;
  objects?: string;
  documentRefs?: string[];
  proprietors?: Proprietor[];
}

function idempotencyKey(scope: string, id: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `BIZ-${scope}-${id}-${Date.now()}-${random}`;
}

async function unwrap<T>(res: Response): Promise<T> {
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const message =
      payload?.error || payload?.message || payload?.data?.reason || `Request failed (${res.status}).`;
    throw new Error(typeof message === 'string' ? message : 'Request failed.');
  }
  return (payload?.data ?? payload) as T;
}

export async function listMyBusinesses(): Promise<Business[]> {
  const res = await authFetch(`${BASE}/me`, { cache: 'no-store' });
  return unwrap<Business[]>(res);
}

export async function getBusiness(id: string): Promise<Business> {
  const res = await authFetch(`${BASE}/${id}`, { cache: 'no-store' });
  return unwrap<Business>(res);
}

export async function getBusinessStatus(id: string): Promise<Business> {
  const res = await authFetch(`${BASE}/${id}/status`, { cache: 'no-store' });
  return unwrap<Business>(res);
}

// GET /:id/certificate → { data: { certificateUrl } }. Returns 404 with
// { error: 'certificate not available yet' } until CAC has issued it — unwrap()
// throws that message, which callers surface gracefully.
export async function getCertificate(id: string): Promise<{ certificateUrl: string }> {
  const res = await authFetch(`${BASE}/${id}/certificate`, { cache: 'no-store' });
  return unwrap<{ certificateUrl: string }>(res);
}

export async function checkName(input: NameCheckInput): Promise<NameCheckResult> {
  const res = await authFetch(
    `${BASE}/name/check`,
    { method: 'POST', body: JSON.stringify(input) },
    { json: true },
  );
  return unwrap<NameCheckResult>(res);
}

export async function reserveName(businessId: string): Promise<Business> {
  const res = await authFetch(
    `${BASE}/name/reserve`,
    { method: 'POST', body: JSON.stringify({ businessId }) },
    { json: true },
  );
  return unwrap<Business>(res);
}

export async function verifyBusiness(input: VerifyInput): Promise<Business> {
  const res = await authFetch(
    `${BASE}/verify`,
    { method: 'POST', body: JSON.stringify(input) },
    { json: true },
  );
  return unwrap<Business>(res);
}

export async function registerBusiness(input: RegisterInput): Promise<Business> {
  const res = await authFetch(
    `${BASE}/register`,
    { method: 'POST', body: JSON.stringify(input) },
    { json: true },
  );
  return unwrap<Business>(res);
}

export async function payBusinessFee(id: string): Promise<Business> {
  // Money mutation — MUST send an Idempotency-Key (CLAUDE.md iron rule). The
  // next.config rewrite forwards this header verbatim to the Go backend.
  const res = await authFetch(
    `${BASE}/${id}/pay-fee`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey('PAY', id) } },
    { json: true },
  );
  return unwrap<Business>(res);
}

export type PaystackInit = { reference: string; authorizationUrl: string; alreadyPaid?: boolean };

/** POST /:id/pay-fee/paystack — start a Paystack checkout for the CAC fee. */
export async function initBusinessFeePaystack(id: string, email?: string): Promise<PaystackInit> {
  const callbackUrl = typeof window !== 'undefined' ? window.location.href : '';
  const res = await authFetch(
    `${BASE}/${id}/pay-fee/paystack`,
    { method: 'POST', body: JSON.stringify({ email: email ?? '', callbackUrl }) },
    { json: true },
  );
  return unwrap<PaystackInit>(res);
}

/** POST /:id/pay-fee/paystack/verify — confirm the Paystack fee payment. */
export async function verifyBusinessFeePaystack(id: string, reference: string): Promise<Business> {
  const res = await authFetch(
    `${BASE}/${id}/pay-fee/paystack/verify`,
    { method: 'POST', body: JSON.stringify({ reference }) },
    { json: true },
  );
  return unwrap<Business>(res);
}

export async function submitBusiness(id: string): Promise<Business> {
  const res = await authFetch(
    `${BASE}/${id}/submit`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey('SUBMIT', id) } },
    { json: true },
  );
  return unwrap<Business>(res);
}

// ── Live pricing (never hardcode a fee in a client) ──────────────────────────
//
// POLARITY: priceKobo is the WHOLE amount the merchant pays. platformFeeKobo is Spotlight's
// share carved OUT of it, and cacFeeKobo is the remainder owed onward to the registry.
// Render priceKobo as the bill and the other two only as a breakdown — presenting
// cacFeeKobo + platformFeeKobo as two additions on top of the bill would overstate it.
//
// Both endpoints fail CLOSED on the money question: an admin who retires a service row drops
// that entity type onto the `default` row, and only when `default` is missing or inactive too
// does the call 503 with a message naming the admin screen. No compiled constant is ever
// consulted for a wired backend, so a client number can never outrun the configured price.

export interface FeeQuote {
  serviceKey: string;
  label: string;
  entityType: string;
  /** Merchant-payable total, kobo. */
  priceKobo: number;
  /** Spotlight's share OF priceKobo, kobo. */
  platformFeeKobo: number;
  /** priceKobo − platformFeeKobo — the pass-through leg, kobo. */
  cacFeeKobo: number;
  paid: boolean;
  feeLedgerRef?: string;
}

export interface PricingView {
  services: Array<{
    serviceKey: string;
    label: string;
    priceKobo: number;
    platformFeeKobo: number;
    isActive: boolean;
  }>;
}

/** GET /:id/fee-quote — what THIS draft costs, by its own entity type, and if it is paid. */
export async function getFeeQuote(id: string): Promise<FeeQuote> {
  const res = await authFetch(`${BASE}/${id}/fee-quote`, { cache: 'no-store' });
  return unwrap<FeeQuote>(res);
}

/** GET /pricing — the active price list (uncached; an admin edit lands on the next read). */
export async function getBusinessPricing(): Promise<PricingView> {
  const res = await authFetch(`${BASE}/pricing`, { cache: 'no-store' });
  return unwrap<PricingView>(res);
}
