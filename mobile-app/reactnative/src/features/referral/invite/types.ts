// Self-contained types for the M-INV-* surfaces (share sheet, share-by-name,
// contact picker, QR, vanity link, contextual share, tracking, nudge, vertical
// picker). Earnings tie to friends' real verified activity (§7), never signups.

export interface SharePayload {
  code: string;
  link: string;
  shortLink: string | null;
  /** Referrer display name (for share-by-name M-INV-02). */
  referrerName: string;
  /** Pre-composed compliant invite message (no income promises). */
  message: string;
}

export type ShareChannel = 'whatsapp' | 'sms' | 'social' | 'copy' | 'more';

export interface InviteContact {
  id: string;
  name: string;
  /** Masked phone for display. */
  phoneMasked: string;
  /** True when this contact already has a Paymax account (cannot re-invite). */
  alreadyJoined: boolean;
}

// ── Custom invite-door alias (INVITE-001) ───────────────────────────────────
// A member REQUESTS a custom /j/<alias> door that redirects to their own
// canonical referral code. Nothing is live until an admin approves it — the
// approval gate is the review queue, so the app only ever shows a STATE here
// and never treats a request as a shareable link before it is approved.

/** The platforms a member can claim a presence on (contract's closed set). */
export type AliasPlatform = 'instagram' | 'facebook' | 'x' | 'youtube' | 'snapchat';

/** One platform entry the member fills in. Followers are optional context. */
export interface AliasPlatformChoice {
  platform: AliasPlatform;
  handle: string;
  followers?: number;
}

export interface AliasRequestInput {
  alias: string;
  platforms: AliasPlatformChoice[];
  note?: string;
}

/** The member-visible state machine: none → pending → approved/rejected; approved → revoked. */
export type AliasStatus = 'none' | 'pending' | 'approved' | 'rejected' | 'revoked';

/**
 * GET /api/v1/referral/invite/alias (bare JSON via the unwrap layer). Empty
 * strings mean "not set" — url is populated ONLY while approved, because
 * before that there is genuinely nothing to open.
 */
export interface AliasStatusPayload {
  status: AliasStatus;
  alias: string;
  url: string;
  clicks: number;
  reason_code?: string | null;
  /** The caller's canonical referral code; an alias never replaces it. */
  code: string;
  submitted_at?: string | null;
  reviewed_at?: string | null;
}

export type ShareContext =
  | 'paid_bill'
  | 'won_contest'
  | 'listed_property'
  | 'sent_money'
  | 'first_savings';

export interface ContextualPrompt {
  context: ShareContext;
  title: string;
  body: string;
  /** Pre-composed compliant message for this moment. */
  message: string;
}

export type FunnelStage =
  | 'invited'
  | 'clicked'
  | 'signed_up'
  | 'kyc'
  | 'activated';

export interface TrackedInvitee {
  id: string;
  name: string;
  channel: ShareChannel;
  stage: FunnelStage;
  invitedAt: string;
  lastActivityAt: string;
  /** Reward in kobo earned from this invitee so far (verified activity only). */
  earnedKobo: number;
  /** True when a nudge can be sent (consented + not yet activated). */
  nudgeable: boolean;
}

export interface NudgeResult {
  ok: boolean;
  /** Set when rate-limited or the invitee opted out. */
  error?: 'rate_limited' | 'opted_out' | 'already_activated';
}

export interface ReferralVertical {
  id: string;
  label: string;
  /** lucide icon name. */
  icon: string;
  blurb: string;
  /** Pre-composed compliant message scoped to this vertical. */
  message: string;
}
