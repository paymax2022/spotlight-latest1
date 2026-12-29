/**
 * CAC registry suite — the widened `/api/finance/business/registry` surface.
 *
 * Two naming rules, both of them load-bearing for a reader of these types:
 *
 *  1. A record that is decoded field-for-field out of CAC keeps CAC's own snake_case keys
 *     (`rc_number`, `entity_name`, `affiliation_type`). The backend does not rename what it did
 *     not author, so `RegistryEntityRecord` below is spelled the way CAC answers.
 *  2. Anything the backend normalises or builds itself — an entity lookup envelope, a quote, a
 *     task, a filing receipt — arrives camelCase, like the rest of this app's API.
 *
 * Money is always an integer in kobo, and the polarity is subtractive: `priceKobo` is the whole
 * amount the merchant pays, `platformFeeKobo` is Spotlight's share carved OUT of it, and the sum is
 * never displayed as a total plus two lines. See src/api/business.api.ts (FeeQuote) for the same
 * rule on the registration rails.
 */

/** Entity-type words the registry reads accept. Unknown words resolve to `company` server-side. */
export type RegistryEntityType = 'company' | 'business_name' | 'lp' | 'llp';

/** The five task engines. Only `bn` and `llc` have application steps; the rest are purchases. */
export type RegistryEngine = 'bn' | 'llc' | 'annual_returns' | 'vrc' | 'lookup';

/** Task lifecycle, matching the CHECK on business_registry_tasks.status. */
export type RegistryTaskStatus =
  | 'draft'
  | 'in_progress'
  | 'awaiting_query'
  | 'paid'
  | 'submitted'
  | 'approved'
  | 'delivered'
  | 'rejected'
  | 'failed'
  | 'cancelled';

/**
 * The twelve priced rails bought through POST /registry/purchases, plus the two registration
 * engines. A key with no admin row fails CLOSED with a 503 that names the key and the screen.
 */
export type PremiumServiceKey =
  | 'single_service'
  | 'status_report'
  | 'generate_tin'
  | 'annual_returns_filing'
  | 'vrc_company'
  | 'vrc_affiliates'
  | 'vrc_share_capital'
  | 'vrc_share_distribution'
  | 'vrc_charges'
  | 'vrc_winding_up'
  | 'vrc_certificate'
  | 'vrc_status_report';

/** CAC's own company record, in CAC's spelling. A `GET /registry/entity` miss is a 404. */
export interface RegistryEntityRecord {
  rc_number?: string;
  entity_name?: string;
  entity_type?: string;
  entity_status?: string;
  address?: string;
  registration_date?: string;
  line_of_business?: string[];
  tin?: string;
  objectives?: string[];
}

/** The normalised envelope the route serves: what was asked, and what CAC holds. */
export interface RegistryEntityLookup {
  rcNumber: string;
  requestedType: RegistryEntityType | string;
  entityType: string;
  /** CAC's own ACTIVE verdict, not a guess from the record being non-empty. */
  active: boolean;
  record: RegistryEntityRecord;
}

/** One company the open name search returned, in CAC's spelling. */
export interface RegistryCompanyHit {
  rc_number?: string;
  entity_name?: string;
  entity_type?: string;
  entity_email_address?: string;
  entity_address?: string;
  incorporation_date?: string;
  objectives?: string[];
}

/** One entity a person is connected to. `affiliation_type` is DIRECTOR / SHAREHOLDER / SECRETARY. */
export interface RegistryAffiliateHit {
  first_name?: string;
  last_name?: string;
  other_name?: string;
  phone_number?: string;
  entity_name?: string;
  entity_number?: string;
  entity_type?: string;
  registration_date?: string;
  address?: string;
  entity_status?: string;
  affiliation_type?: string[];
  nationality?: string;
  /** Date of birth — personal data CAC echoes. Render only where the member is entitled to it. */
  date_of_birth?: string;
}

/** Validation-plane answer: which years CAC still expects before it treats the entity as ACTIVE. */
export interface RegistryOutstandingReturns {
  toBeFiled: number[];
  filledYears: number[];
  pendingYears: number[];
  canProceed: boolean;
}

/** Annual-returns-plane answer: the years to file plus CAC's own fee figure. */
export interface RegistryFilingYears {
  years: string[];
  /** CAC's price for the listed years, in NAIRA. The kobo conversion is `costOfFilingKobo`. */
  costOfFilingNaira: number;
  rcNumber: string;
  entityType: string;
}

/** CAC's cost and the admin-set merchant price, in one read, so a screen never computes a total. */
export interface RegistryAnnualQuote {
  rcNumber: string;
  years: string[];
  /** CAC's own figure, kobo. */
  costKobo: number;
  serviceKey: PremiumServiceKey;
  /** What the merchant pays, kobo, ≥ costKobo. */
  priceKobo: number;
  canProceed: boolean;
}

/** One year of a filing, for the annual_returns purchase rail. */
export interface RegistryAnnualReturnYear {
  financialYear: string;
  netAsset?: number;
  turnOver?: number;
  /** A reference CAC already holds — not the bytes. */
  file?: string;
}

/** Body of POST /registry/purchases. Money path: requires an Idempotency-Key header. */
export interface RegistryPurchaseInput {
  serviceKey: PremiumServiceKey | string;
  /** RC/BN number, or the VRC number for the vrc_* keys. */
  rcNumber: string;
  entityType?: string;
  filings?: RegistryAnnualReturnYear[];
  /** generate_tin only. Sent onward to CAC and never written to the task row. */
  address?: string;
  state?: string;
  lga?: string;
  phone?: string;
  email?: string;
}

/** A registry application or purchase, as stored. */
export interface RegistryTask {
  id: string;
  userId: string;
  engine: RegistryEngine | string;
  serviceKey: string;
  status: RegistryTaskStatus | string;
  /** CAC's reference for the application; only ever created by the server, never by a client body. */
  providerRef?: string;
  subject?: string;
  /** The sanitized draft. Identity digits are masked and files are omitted before it is stored. */
  payload?: Record<string, unknown>;
  priceKobo: number;
  platformFeeKobo: number;
  /** Non-empty once the merchant has paid. This, not `status`, is the paid fact. */
  feeLedgerRef?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

/** A document CAC returned. `base64` is handed out once, in this response only, and never stored. */
export interface RegistryDocument {
  url?: string;
  base64?: string;
  fileName?: string;
  mimeType?: string;
}

/** POST /registry/tasks/:id/steps — one application stage. */
export interface RegistryStepResult {
  task: RegistryTask;
  step: string;
  data?: unknown;
  document?: RegistryDocument;
}

/** POST /registry/:id/submit — the ₦20,000 (BN) / ₦100,000 (LLC) gate. */
export interface RegistrySubmitResult {
  task: RegistryTask;
  /** True when the same Idempotency-Key was replayed: no second charge, and no second filing. */
  replayed: boolean;
  data?: unknown;
}

/** POST /registry/purchases — a priced read or document, charged in the same call. */
export interface RegistryPurchaseReceipt {
  task: RegistryTask;
  replayed: boolean;
  data?: unknown;
  document?: RegistryDocument;
}
