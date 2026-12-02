// Mirror of the backend contract:
//   frontend-web/src/features/registration/types.ts (canonical)
//   frontend-web/src/server/registration/store.ts    (draft / step shapes)
// The registration flow is SCHEMA-DRIVEN: the server returns an ordered list of
// `steps`, each with `fields[]` of `RegistrationField`. The mobile wizard renders
// purely from this schema — it must never hardcode the step list or field set.

export type ContestCategory =
  | 'music'
  | 'acting'
  | 'comedy_content'
  | 'dance'
  | 'film_production'
  | 'stem_innovation'
  | 'sme_pitch'
  | 'school_campus'
  | 'open_mic'
  | 'general_reality_show'
  | 'other';

export type ContestType =
  | 'online_contest'
  | 'physical_audition'
  | 'hybrid_contest'
  | 'public_voting_contest'
  // Open Mic's engine type. The web catalog declares this for `open-mic-competition`
  // (src/features/registration/reference-data.ts), and the phone reads the same
  // contest records, so the union has to carry it or a fetched Open Mic contest
  // types as a value the app says cannot exist.
  | 'one_beat_one_verse'
  | 'bootcamp_reality_show'
  | 'housemate_reality_show'
  | 'pitch_competition'
  | 'school_vs_school_contest'
  | 'regional_contest'
  | 'national_contest'
  | 'international_entry';

export type ApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'awaiting_payment'
  | 'payment_failed'
  | 'under_review'
  | 'more_information_requested'
  | 'shortlisted'
  | 'callback_invited'
  | 'approved'
  | 'rejected'
  | 'waitlisted'
  | 'disqualified'
  | 'audition_scheduled'
  | 'selected_for_bootcamp'
  | 'selected_for_public_voting'
  | 'eliminated'
  | 'winner'
  | 'withdrawn';

export type ContestantRole =
  | 'public_user'
  | 'contestant'
  | 'parent_guardian'
  | 'school_representative'
  | 'admin'
  | 'super_admin';

export type RegistrationStepKey =
  | 'account_gate'
  | 'contest_selection'
  | 'personal_information'
  | 'guardian_consent'
  | 'identity_verification'
  | 'talent_profile'
  | 'category_specific'
  | 'media_uploads'
  | 'social_fanbase'
  | 'bootcamp_housemate_readiness'
  | 'medical_welfare_safety'
  | 'emergency_contact'
  | 'character_compliance'
  | 'payment'
  | 'audition_scheduling'
  | 'public_profile_setup'
  | 'legal_consents'
  | 'review_submit';

// Field types the renderer maps to mobile inputs. `password` is reserved for the
// account_gate step (handled by the app's auth, not entered in the wizard).
export type FieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'password'
  | 'date'
  | 'number'
  | 'textarea'
  | 'select'
  | 'checkbox'
  | 'multi_select'
  | 'file'
  | 'url';

export interface RegistrationField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  readOnly?: boolean;
  // Client-side only: the server never sends it. A select whose option list is derived
  // from another field (the LGA list from the state of origin) sets this while its
  // prerequisite is still blank, so the applicant sees an inert box naming what it waits
  // for instead of a sheet with no rows. See utils/localityOptions.ts.
  disabled?: boolean;
  placeholder?: string;
  helpText?: string;
  options?: string[];
  accept?: string;
  maxSizeMb?: number;
  multiple?: boolean;
}

// The server sends `steps` without the `conditional` predicate (it is applied
// server-side in buildRegistrationSteps), so the mobile RegistrationStep is the
// serialisable subset.
export interface RegistrationStep {
  key: RegistrationStepKey;
  title: string;
  description: string;
  fields: RegistrationField[];
}

export interface ContestRegistrationDefinition {
  slug: string;
  title: string;
  contestCategory: ContestCategory;
  contestType: ContestType;
  seasonOrEdition: string;
  regionScope: 'state' | 'regional' | 'national' | 'international';
  isPaid: boolean;
  registrationFeeNgn?: number;
  requiresGuardianConsentForMinors: boolean;
  legalAdultAge: number;
  requiresMedical: boolean;
  requiresBootcampReadiness: boolean;
  supportsVoting: boolean;
  supportsAuditionScheduling: boolean;
  supportsSchoolEntry: boolean;
  supportsGroupEntry: boolean;
  auditionStates?: string[];
  applicantCategories?: string[];
  categoryQuestionSet: ContestCategory;
}

export interface RegistrationDraft {
  id: string;
  reference: string;
  contestSlug: string;
  status: ApplicationStatus;
  role: ContestantRole;
  userId?: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  formData: Record<string, unknown>;
  completionPercent: number;
  currentStep?: RegistrationStepKey;
  fraudFlags: string[];
}

// An approved application becomes a contestant, but until now nothing told the
// applicant: the status screen showed a chip and a withdraw button and stopped.
// GET /api/registration/applications/:id/voting joins the roster entry and the
// contest so the screen can offer contest details, voting and sharing.

export type RegistrationVotingReason =
  | 'not_approved'
  | 'not_promoted'
  | 'no_contest'
  | 'contestant_inactive'
  | 'contest_not_open'
  // Open Mic only: approved, on the roster, contest open — but the artist has
  // not handed in a song, so there is nothing for a voter to hear. The server
  // (`registration-v2/registration-voting.ts`) decides this, the card explains it.
  | 'song_not_submitted';

export interface RegistrationVotingContest {
  id: string;
  slug: string | null;
  title: string;
  description: string | null;
  status: string;
  freeVotesPerUser: number;
  /** Integer minor units (kobo). Never a float. */
  paidVoteKobo: number;
  bannerImageUrl: string | null;
  rulesText: string | null;
  opensAt: string | null;
  closesAt: string | null;
}

export interface RegistrationContestBanner {
  title: string;
  description: string | null;
  bannerImageUrl: string | null;
}

export interface RegistrationVotingContestant {
  id: string;
  name: string;
  stageName: string | null;
  photoUrl: string | null;
  category: string | null;
  state: string | null;
  totalVotes: number;
  ranking: number | null;
  isActive: boolean;
  isVerified: boolean;
  status: string | null;
}

export interface RegistrationVoting {
  votable: boolean;
  /**
   * The applicant can already campaign for votes. Weaker than `votable`: it
   * ignores the contest window, because reaching out to contacts before
   * `opens_at` is the only time canvassing helps. Never true without a playable
   * song and an active roster entry — see `votingCta`.
   */
  shareable: boolean;
  /** Why voting is unavailable, so the screen can say something specific. */
  reason: RegistrationVotingReason | null;
  applicationStatus: string;
  contest: RegistrationVotingContest | null;
  contestBanner?: RegistrationContestBanner | null;
  contestant: RegistrationVotingContestant | null;
  /** Relative in-app path; the screen resolves it against the share origin. */
  sharePath: string | null;
  shareText: string | null;
}

export interface RegistrationVotingResponse {
  success: boolean;
  voting: RegistrationVoting;
}

// The Open Mic progress past approval, mirrored from
// frontend-web/src/server/registration-v2/workflow-steps.ts and served by a new
// route (/applications/:id/workflow) because the status route is
// brownfield-protected. Each step is backed by a row that already exists —
// `beat_download_logs` and the edition's entry — so a step with no timestamp of
// its own is simply absent rather than dated by guesswork.
export type WorkflowStepKind =
  | 'beat_downloaded'
  | 'song_uploaded'
  | 'song_submitted'
  | 'song_reviewed';

export interface WorkflowStep {
  id: string;
  kind: WorkflowStepKind;
  label: string;
  /** ISO timestamp, or null for a decision whose time column was never written. */
  at: string | null;
  note?: string;
}

export interface ApplicationWorkflowEdition {
  id: string;
  slug: string;
  title: string;
  description: string;
  status: string;
}

export interface ApplicationWorkflow {
  /** False for every contest that is not an Open Mic edition. */
  isOpenMic: boolean;
  edition: ApplicationWorkflowEdition | null;
  steps: WorkflowStep[];
}

export interface ApplicationWorkflowResponse {
  success: boolean;
  workflow: ApplicationWorkflow;
}

export interface RegistrationStatusEvent {
  id: string;
  applicationId: string;
  oldStatus?: ApplicationStatus;
  newStatus: ApplicationStatus;
  note?: string;
  createdAt: string;
  actorRole: ContestantRole;
}

export interface ContestsResponse {
  success: boolean;
  contests: ContestRegistrationDefinition[];
}

export interface ApplicationsListResponse {
  success: boolean;
  applications: RegistrationDraft[];
}

export interface DraftResponse {
  success: boolean;
  draft: RegistrationDraft;
  steps?: RegistrationStep[];
}

// PATCH save-step returns the draft + the recomputed schema + validation.
export interface SaveStepResponse {
  success: boolean;
  draft: RegistrationDraft;
  steps: RegistrationStep[];
  validation: { isValid: boolean; errors: Record<string, string> };
}

export interface SubmitResponse {
  success: boolean;
  draft: RegistrationDraft;
  message?: string;
}

export interface StatusResponse {
  success: boolean;
  draft: RegistrationDraft;
  timeline: RegistrationStatusEvent[];
}

export interface UploadResponse {
  success: boolean;
  upload: {
    fileName: string;
    fileSize: number;
    mimeType: string;
    storageKey: string;
    storagePath: string;
    previewUrl: string;
  };
}

export type RegistrationPaymentMethod = 'WALLET' | 'PAYSTACK';

export interface InitiateRegistrationPaymentResponse {
  success: boolean;
  transactionId: string;
  reference: string;
  /** Paystack hosted checkout URL — absent for wallet payments (instant). */
  authorizationUrl?: string;
  /** `completed` = wallet settled immediately; `initiated` = awaiting Paystack. */
  status: 'completed' | 'initiated';
}

export interface VerifyRegistrationPaymentResponse {
  success: boolean;
  status: 'PENDING' | 'SUCCESSFUL' | 'FAILED';
  reference: string;
}

// A locally-picked file ready for multipart upload.
export interface PickedUpload {
  uri: string;
  name: string;
  mimeType: string;
}

// Stored value of a `file` field once uploaded — the previewUrl is what the
// backend persists in formData; we keep fileName for display.
export interface UploadedFileValue {
  previewUrl: string;
  fileName: string;
  storageKey?: string;
}
