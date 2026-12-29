// Service for the §7A invite-alias review queue (INVITE-001).
//
// Live-only by design — there is no fixture layer because the queue's whole
// content is a live DECISION surface: an admin approving a row publishes a
// public URL name on behalf of a stranger, and a fixture that "approves"
// something would make the console report a decision it never performed (the
// same reason referralAdminOpsService refuses writes in fixture mode).
//
// Backend contract: backend/internal/referral/invite/alias_handlers.go +
// contracts/openapi.yaml (listInviteAliasRequests / reviewInviteAliasRequest).
// RBAC: referral.alias.view (read), referral.alias.review (decide) — seeded by
// 20273200000001_invite_alias_rbac.sql; an unseeded guard fails closed, so the
// Go constant and the migration must stay in step.

import { apiRoot } from '@/config/env';

function adminBase(): string {
  return `${apiRoot()}/api/referral/admin`;
}

function authHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  return { 'Content-Type': 'application/json' };
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${adminBase()}${path}`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  const j = await res.json();
  return (j?.data ?? j) as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${adminBase()}${path}`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  const j = await res.json();
  return (j?.data ?? j) as T;
}

/** One submitted social-platform entry — reviewer context, never money data. */
export interface AliasPlatformContext {
  platform: string;
  handle: string;
  followers?: number;
}

/** One row of GET /api/referral/admin/alias-requests (bare JSON array). */
export interface AliasRequestRow {
  id: string;
  user_id: string;
  alias: string;
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  payload: { platforms?: AliasPlatformContext[]; note?: string };
  /** The requester's canonical referral code — what the alias door points at. */
  code: string;
  clicks: number;
  reason_code?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export type AliasQueueStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

export async function listAliasRequests(status: AliasQueueStatus = 'pending'): Promise<AliasRequestRow[]> {
  return getJson<AliasRequestRow[]>(`/alias-requests?status=${encodeURIComponent(status)}`);
}

export type AliasDecision = 'approve' | 'reject' | 'revoke';

export async function reviewAliasRequest(input: {
  id: string;
  decision: AliasDecision;
  reason_code?: string;
}): Promise<AliasRequestRow> {
  return postJson<AliasRequestRow>('/alias-requests/review', {
    id: input.id,
    decision: input.decision,
    ...(input.reason_code ? { reason_code: input.reason_code } : {}),
  });
}
