/**
 * Registry API — the widened CAC surface under /api/finance/business/registry.
 *
 * The Next proxy at app/api/finance/[...path] forwards this group verbatim to the Go backend and
 * carries the Bearer token plus Idempotency-Key, so nothing here needs a per-route BFF handler.
 *
 * Three rules this client keeps:
 *
 *  - Money mutations (purchase, submit) generate an Idempotency-Key per ATTEMPT and the server
 *    refuses the call without it. A replay returns the original receipt with `replayed: true`
 *    rather than charging twice, so retrying after a timeout is always safe.
 *  - Reads fail CLOSED. An unconfigured provider is a 503, a number CAC does not know is a 404,
 *    and an unpriced rail is a 503 that names the service key. Treat each as "cannot show an
 *    answer", never as "the answer is empty" — the difference is what stops a merchant paying for
 *    a lookup that never happened.
 *  - A document's `base64` exists only in the response that produced it. The server never stores
 *    bytes, so a screen that shows a PDF must keep it or reopen it through the same rail.
 */
import { api } from '@/api/client';
import { generateIdempotencyKey } from '@/utils/idempotency';
import type {
  PremiumServiceKey,
  RegistryAffiliateHit,
  RegistryAnnualQuote,
  RegistryCompanyHit,
  RegistryEntityLookup,
  RegistryFilingYears,
  RegistryOutstandingReturns,
  RegistryPurchaseInput,
  RegistryPurchaseReceipt,
  RegistryStepResult,
  RegistrySubmitResult,
  RegistryTask,
  RegistryEntityType,
} from '@/types/registry';

const BASE = '/api/finance/business/registry';

type ApiRecord = Record<string, unknown>;

function unwrap<T = unknown>(payload: unknown): T {
  const body = payload as ApiRecord | undefined;
  return ((body?.data ?? body) as T);
}

function str(v: unknown, def = ''): string {
  return typeof v === 'string' ? v : def;
}

function strs(v: unknown): string[] {
  return Array.isArray(v) ? (v as unknown[]).map((x) => String(x)) : [];
}

function nums(v: unknown): number[] {
  return Array.isArray(v) ? (v as unknown[]).map((x) => Number(x) || 0) : [];
}

function bool(v: unknown): boolean {
  return Boolean(v);
}

// --------------------------------------------------------------------- mappers ---------------------

function mapEntityLookup(raw: ApiRecord): RegistryEntityLookup {
  const record = (raw.record ?? {}) as ApiRecord;
  return {
    rcNumber: str(raw.rcNumber),
    requestedType: str(raw.requestedType),
    entityType: str(raw.entityType),
    active: bool(raw.active),
    record: {
      rc_number: str(record.rc_number),
      entity_name: str(record.entity_name),
      entity_type: str(record.entity_type),
      entity_status: str(record.entity_status),
      address: str(record.address),
      registration_date: str(record.registration_date),
      line_of_business: strs(record.line_of_business),
      tin: str(record.tin),
      objectives: strs(record.objectives),
    },
  };
}

function mapCompanyHit(raw: ApiRecord): RegistryCompanyHit {
  return {
    rc_number: str(raw.rc_number),
    entity_name: str(raw.entity_name),
    entity_type: str(raw.entity_type),
    entity_email_address: str(raw.entity_email_address),
    entity_address: str(raw.entity_address),
    incorporation_date: str(raw.incorporation_date),
    objectives: strs(raw.objectives),
  };
}

function mapAffiliateHit(raw: ApiRecord): RegistryAffiliateHit {
  return {
    first_name: str(raw.first_name),
    last_name: str(raw.last_name),
    other_name: str(raw.other_name),
    phone_number: str(raw.phone_number),
    entity_name: str(raw.entity_name),
    entity_number: str(raw.entity_number),
    entity_type: str(raw.entity_type),
    registration_date: str(raw.registration_date),
    address: str(raw.address),
    entity_status: str(raw.entity_status),
    affiliation_type: strs(raw.affiliation_type),
    nationality: str(raw.nationality),
    date_of_birth: str(raw.date_of_birth),
  };
}

function mapFilingYears(raw: ApiRecord): RegistryFilingYears {
  return {
    years: strs(raw.years),
    costOfFilingNaira: Number(raw.costOfFilingNaira ?? 0) || 0,
    rcNumber: str(raw.rcNumber),
    entityType: str(raw.entityType),
  };
}

export function mapRegistryTask(raw: ApiRecord): RegistryTask {
  return {
    id: str(raw.id),
    userId: str(raw.userId),
    engine: str(raw.engine),
    serviceKey: str(raw.serviceKey),
    status: str(raw.status),
    providerRef: str(raw.providerRef) || undefined,
    subject: str(raw.subject) || undefined,
    payload: (raw.payload as Record<string, unknown> | undefined) ?? undefined,
    priceKobo: Number(raw.priceKobo ?? 0) || 0,
    platformFeeKobo: Number(raw.platformFeeKobo ?? 0) || 0,
    feeLedgerRef: str(raw.feeLedgerRef) || undefined,
    lastError: str(raw.lastError) || undefined,
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

/** A task is paid when the ledger reference exists — `status` alone can lag behind the money. */
export function isRegistryTaskPaid(task?: RegistryTask | null): boolean {
  return Boolean(task?.feeLedgerRef);
}

/** The pass-through leg, derived the same way the server derives it: price − platform share. */
export function registryCacCreditKobo(task: RegistryTask): number {
  return Math.max(0, task.priceKobo - task.platformFeeKobo);
}

function mapQuote(raw: ApiRecord): RegistryAnnualQuote {
  return {
    rcNumber: str(raw.rcNumber),
    years: strs(raw.years),
    costKobo: Number(raw.costKobo ?? 0) || 0,
    serviceKey: str(raw.serviceKey) as PremiumServiceKey,
    priceKobo: Number(raw.priceKobo ?? 0) || 0,
    canProceed: bool(raw.canProceed),
  };
}

function mapOutstanding(raw: ApiRecord): RegistryOutstandingReturns {
  return {
    toBeFiled: nums(raw.toBeFiled),
    filledYears: nums(raw.filledYears),
    pendingYears: nums(raw.pendingYears),
    canProceed: bool(raw.canProceed),
  };
}

// ----------------------------------------------------------------------- reads ---------------------

export interface EntityLookupQuery {
  rc: string;
  type?: RegistryEntityType | string;
}

/**
 * GET /entity — what CAC holds for an RC/BN number. With `type` lp|llp this is also the only way
 * to read a partnership: registration of LP/LLP is not offered by the documented API, so the
 * server refuses those engines and answers lookups.
 *
 * A 404 here is the feature, not a failure: it means CAC has no such number.
 */
export async function lookupEntity(q: EntityLookupQuery): Promise<RegistryEntityLookup> {
  const res = await api.get(`${BASE}/entity`, {
    params: { rc: q.rc.trim(), type: q.type || undefined },
  });
  return mapEntityLookup(unwrap<ApiRecord>(res.data));
}

/** GET /entity/by-tin — the reverse read. */
export async function lookupEntityByTin(tin: string): Promise<RegistryEntityLookup> {
  const res = await api.get(`${BASE}/entity/by-tin`, { params: { tin: tin.trim() } });
  return mapEntityLookup(unwrap<ApiRecord>(res.data));
}

export interface AffiliateSearchInput {
  /** Both names are REQUIRED: CAC documents no phone-only search, and a phone only narrows one. */
  firstName: string;
  lastName: string;
  otherName?: string;
  rc?: string;
  phone?: string;
  email?: string;
  gender?: string;
  nationality?: string;
  limit?: number;
}

/** GET /affiliates — "what is this person connected to". */
export async function searchAffiliates(q: AffiliateSearchInput): Promise<RegistryAffiliateHit[]> {
  const res = await api.get(`${BASE}/affiliates`, {
    params: {
      firstName:   q.firstName.trim(),
      lastName:    q.lastName.trim(),
      otherName:   q.otherName?.trim() || undefined,
      rc:          q.rc?.trim() || undefined,
      phone:       q.phone?.trim() || undefined,
      email:       q.email?.trim() || undefined,
      gender:      q.gender || undefined,
      nationality: q.nationality?.trim() || undefined,
      limit:       q.limit || undefined,
    },
  });
  const data = unwrap<ApiRecord[]>(res.data);
  return Array.isArray(data) ? data.map(mapAffiliateHit) : [];
}

export interface CompanySearchInput {
  name?: string;
  /** CAC's search mode word, e.g. fuzzy|exact. Left to the server's default when omitted. */
  searchType?: string;
  type?: RegistryEntityType | string;
  rc?: string;
  address?: string;
  limit?: number;
}

/** GET /companies — the open company name search. */
export async function searchCompanies(q: CompanySearchInput): Promise<RegistryCompanyHit[]> {
  const res = await api.get(`${BASE}/companies`, {
    params: {
      name:       q.name?.trim() || undefined,
      searchType: q.searchType || undefined,
      type:       q.type || undefined,
      rc:         q.rc?.trim() || undefined,
      address:    q.address?.trim() || undefined,
      limit:      q.limit || undefined,
    },
  });
  const data = unwrap<ApiRecord[]>(res.data);
  return Array.isArray(data) ? data.map(mapCompanyHit) : [];
}

/** GET /line-of-business — the registered sectors, as plain strings. */
export async function lineOfBusiness(rc: string, type?: string): Promise<string[]> {
  const res = await api.get(`${BASE}/line-of-business`, {
    params: { rc: rc.trim(), type: type || undefined },
  });
  return strs(unwrap<unknown>(res.data));
}

/** GET /annual-returns/outstanding — the validation plane. Free, read-only, no money. */
export async function outstandingReturns(rc: string, type?: string): Promise<RegistryOutstandingReturns> {
  const res = await api.get(`${BASE}/annual-returns/outstanding`, {
    params: { rc: rc.trim(), type: type || undefined },
  });
  return mapOutstanding(unwrap<ApiRecord>(res.data));
}

/** GET /annual-returns/years — which years, and what CAC charges for them. */
export async function filingYears(rc: string, type?: string): Promise<RegistryFilingYears> {
  const res = await api.get(`${BASE}/annual-returns/years`, {
    params: { rc: rc.trim(), type: type || undefined },
  });
  return mapFilingYears(unwrap<ApiRecord>(res.data));
}

/** GET /annual-returns/quote — CAC's cost and the merchant price together. */
export async function annualReturnsQuote(rc: string, type?: string): Promise<RegistryAnnualQuote> {
  const res = await api.get(`${BASE}/annual-returns/quote`, {
    params: { rc: rc.trim(), type: type || undefined },
  });
  return mapQuote(unwrap<ApiRecord>(res.data));
}

// --------------------------------------------------------------------- purchases -------------------

/**
 * POST /purchases — one priced rail, charged in the same call.
 *
 * The debit is two ledger legs (the CAC credit and Spotlight's platform fee), and an unaffordable
 * wallet refuses before anything is sent to CAC. `replayed` is the idempotent answer: the same
 * key returns the original receipt, so a retry after a timeout never files or pays twice.
 */
export async function purchase(input: RegistryPurchaseInput): Promise<RegistryPurchaseReceipt> {
  const res = await api.post(
    `${BASE}/purchases`,
    {
      serviceKey: input.serviceKey,
      rcNumber:   input.rcNumber.trim(),
      entityType: input.entityType || undefined,
      filings:    input.filings && input.filings.length ? input.filings : undefined,
      address:    input.address?.trim() || undefined,
      state:      input.state?.trim() || undefined,
      lga:        input.lga?.trim() || undefined,
      phone:      input.phone?.trim() || undefined,
      email:      input.email?.trim() || undefined,
    },
    { headers: { 'Idempotency-Key': generateIdempotencyKey() } },
  );
  const data = unwrap<ApiRecord>(res.data);
  return {
    task:     mapRegistryTask((data.task ?? {}) as ApiRecord),
    replayed: bool(data.replayed),
    data:     data.data,
    document: (data.document as RegistryPurchaseReceipt['document']) ?? undefined,
  };
}

// ----------------------------------------------------------------------- tasks ---------------------

/** GET /tasks — the caller's own applications and purchases, newest first. */
export async function listTasks(limit?: number): Promise<RegistryTask[]> {
  const res = await api.get(`${BASE}/tasks`, { params: { limit: limit || undefined } });
  const data = unwrap<ApiRecord[]>(res.data);
  return Array.isArray(data) ? data.map(mapRegistryTask) : [];
}

/** POST /tasks — open a BN or LLC draft. LP and LLP are refused: they are lookup-only. */
export async function createTask(engine: 'bn' | 'llc', application: Record<string, unknown>): Promise<RegistryTask> {
  const res = await api.post(`${BASE}/tasks`, { engine, application });
  return mapRegistryTask(unwrap<ApiRecord>(res.data));
}

/** GET /tasks/:id — one owned task. Someone else's id answers 404, the same as a missing one. */
export async function getTask(id: string): Promise<RegistryTask> {
  const res = await api.get(`${BASE}/tasks/${encodeURIComponent(id)}`);
  return mapRegistryTask(unwrap<ApiRecord>(res.data));
}

/** PATCH /tasks/:id — autosave draft fields. BVN/NIN arrive masked; files are dropped. */
export async function patchTask(id: string, patch: Record<string, unknown>): Promise<RegistryTask> {
  const res = await api.patch(`${BASE}/tasks/${encodeURIComponent(id)}`, patch);
  return mapRegistryTask(unwrap<ApiRecord>(res.data));
}

/**
 * POST /tasks/:id/steps — run one documented stage.
 *
 * BN:  compliance, validate, partner, update, status, certificate, status_report.
 * LLC: reserve_name, generate_objects, analyse_objects, categories, nature_of_business,
 *      register_company, get_company, update_company, register_shares, get_shares,
 *      update_shares, register_individual, register_corporate, list_affiliates,
 *      update_affiliate, delete_affiliate, register_psc, list_psc, update_psc, delete_psc,
 *      generate_rrr, verify_rrr, status, certificate, memart, status_report, receipt.
 *
 * `data` overrides the stored draft for this call only, which is how a passport photo or a
 * signature reaches CAC without ever being persisted.
 */
export async function runStep(
  id: string,
  step: string,
  data?: Record<string, unknown>,
): Promise<RegistryStepResult> {
  const res = await api.post(`${BASE}/tasks/${encodeURIComponent(id)}/steps`, { step, data });
  const out = unwrap<ApiRecord>(res.data);
  return {
    task:     mapRegistryTask((out.task ?? {}) as ApiRecord),
    step:     str(out.step, step),
    data:     out.data,
    document: (out.document as RegistryStepResult['document']) ?? undefined,
  };
}

/**
 * POST /tasks/:id/submit — the money gate: ₦20,000 for a business name, ₦100,000 for an LLC,
 * both read from the admin-editable price table at the moment of the call and snapshotted onto
 * the task. An admin edit changes the next submission, never one already paid for.
 *
 * `application` is the draft for this call only, and for a business name it must carry the
 * proprietor’s passport and signature as base64: the stored row keeps a placeholder where those
 * bytes were (sanitizeDraft never persists a file), so the server refuses a submission that arrives
 * without them — before the debit — rather than charging for a filing CAC will query. The values
 * are not written to the task and never logged.
 */
export async function submitTask(id: string, application?: Record<string, unknown>): Promise<RegistrySubmitResult> {
  const res = await api.post(
    `${BASE}/tasks/${encodeURIComponent(id)}/submit`,
    application ?? {},
    { headers: { 'Idempotency-Key': generateIdempotencyKey() } },
  );
  const data = unwrap<ApiRecord>(res.data);
  return {
    task:     mapRegistryTask((data.task ?? data) as ApiRecord),
    replayed: bool(data.replayed),
    data:     data.data,
  };
}
