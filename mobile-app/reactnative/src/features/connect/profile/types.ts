// Spotlight Connect — Unified Profile types (PRD §10.4 PR-*).
// Self-contained profile slice. Mirrors the agent-owned PrivacyPrefs / ConnectMode
// shapes locally so this slice never hard-depends on those beyond a read-only
// import where convenient. Money is never handled here.
// SAFETY INVARIANTS upheld here (docs/prd/dating/CLAUDE.md):
//  §3 location approximate-by-default — PrivacySettings.locationPrecision defaults
//     to 'approximate'.
//  Romantic (date) vs professional (network) profiles are SEPARATE surfaces —
//     their bios, headlines, intents and photos must NEVER be merged. Each mode
//     has its own ModeProfile and its own visibility wall.

// Re-declared locally so the slice stays self-contained.
export type ConnectMode = 'date' | 'network';

// never blended. `visible` is the per-mode discovery wall (SAFETY: a hidden mode
// is undiscoverable in that surface regardless of the other mode's state).
export interface ModeProfile {
  mode: ConnectMode;
  visible: boolean;
  intent: string;        // romantic intent (date) OR professional intent (network)
  headline: string;
  bio: string;
  photos: string[];
  interests: string[];
}

// is mode-specific lives behind dateProfile / networkProfile.
/** One uploaded photo. `id` is stable across reorders; `status` is the moderation state. */
export interface ProfilePhoto {
  id: string;
  url: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface UnifiedProfile {
  id: string;
  displayName: string;
  age: number;
  /** Details collected at registration, shown on the member's own profile. */
  gender: string;
  city: string;
  /** The member's photos in display order (first = primary), shared by both modes. */
  photoItems: ProfilePhoto[];
  /** Raw saved preferences (e.g. `intent_date`). Sent back merged on edit. */
  preferences: Record<string, unknown>;
  dateProfile: ModeProfile;
  networkProfile: ModeProfile;
  verification: {
    selfie: boolean;
    identity: boolean;
    photo: boolean;
  };
}

// Privacy settings mirror the agent-owned PrivacyPrefs shape (connect.types).
export interface PrivacySettings {
  dateVisible: boolean;
  networkVisible: boolean;
  locationPrecision: 'approximate' | 'precise'; // approximate by default (§3)
  showOnlineStatus: boolean;
  showDistance: boolean;
  readReceipts: boolean;
}

export type VerificationBadgeState = 'verified' | 'pending' | 'unverified';

export interface VerificationBadge {
  kind: 'selfie' | 'identity' | 'photo';
  label: string;
  state: VerificationBadgeState;
  description: string;
}

// Payload for editing one mode's profile. Mode is required so the server can
// never accidentally write date copy into the network profile or vice-versa.
export interface EditProfileInput {
  mode: ConnectMode;
  /** Identity-level fields (shared across modes). Omit to leave unchanged. */
  displayName?: string;
  city?: string;
  gender?: string;
  headline: string;
  bio: string;
  intent: string;
  interests: string[];
}
