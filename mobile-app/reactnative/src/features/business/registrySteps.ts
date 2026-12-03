// One table for every application step the backend exposes, and the draft keys each one reads.
//
// This is deliberately data, not code: the server validates each step on its own (a step that
// needs a field answers 422 naming it), so the client's job is to ask for the right keys BEFORE
// the call rather than to duplicate the rules. Keeping them in one table means a new step is a row
// here plus a switch arm in Go — and a screen that renders either without further work.
//
// `path` is a dotted draft path. mergeDraft on the server overlays the request body on the stored
// draft for that call only, which is how a passport photo reaches CAC without ever being persisted
// (sanitizeDraft replaces files with [omitted:file] before the row is written).

import type { RegistryTask } from '@/types/registry';

export type StepFieldKind = 'text' | 'textarea' | 'number' | 'date' | 'email' | 'phone' | 'select' | 'file' | 'list';

export interface StepField {
  /** Dotted path into the draft, e.g. `proprietor.passport`. */
  path: string;
  label: string;
  kind: StepFieldKind;
  required?: boolean;
  options?: { value: string; label: string }[];
  hint?: string;
  /**
   * True when the value belongs to one call and must not become part of the saved draft — an
   * affiliateKey or pscKey identifies a row on CAC’s side for this edit only, and an RRR is a
   * payment reference, not a company detail. A transient answer is never PATCHed to the task.
   */
  transient?: boolean;
}

export interface RegistryStepDef {
  engine: 'bn' | 'llc';
  step: string;
  label: string;
  blurb: string;
  /** True when the server refuses the step until CAC has issued a transactionRef. */
  needsRef?: boolean;
  /** True when the step hands back a document rather than a record. */
  document?: boolean;
  fields: StepField[];
  /** Orders the rail's steps so the screen reads as a procedure, not a menu. */
  stage: 'prepare' | 'file' | 'aftermath';
}

const GENDER = [
  { value: 'M', label: 'Male' },
  { value: 'F', label: 'Female' },
];

const COMPANY_TYPE = [
  { value: 'PRIVATE_COMPANY_LIMITED_BY_SHARES', label: 'Private, limited by shares' },
  { value: 'PRIVATE_UNLIMITED_COMPANY', label: 'Private, unlimited' },
  { value: 'PUBLIC_COMPANY_LIMITED_BY_SHARES', label: 'Public, limited by shares' },
  { value: 'PUBLIC_UNLIMITED_COMPANY', label: 'Public, unlimited' },
];

const PROPRIETOR_FIELDS: StepField[] = [
  { path: 'proprietor.firstname', label: 'First name', kind: 'text', required: true },
  { path: 'proprietor.surname', label: 'Surname', kind: 'text', required: true },
  { path: 'proprietor.otherName', label: 'Other name', kind: 'text' },
  { path: 'proprietor.gender', label: 'Gender', kind: 'select', options: GENDER },
  { path: 'proprietor.dob', label: 'Date of birth', kind: 'date', hint: 'CAC wants YYYY-MM-DD.' },
  { path: 'proprietor.nationality', label: 'Nationality', kind: 'text' },
  { path: 'proprietor.email', label: 'Email', kind: 'email' },
  { path: 'proprietor.phone', label: 'Phone', kind: 'phone' },
  { path: 'proprietor.state', label: 'State', kind: 'text' },
  { path: 'proprietor.lga', label: 'LGA', kind: 'text' },
  { path: 'proprietor.city', label: 'City / town', kind: 'text' },
  { path: 'proprietor.serviceAddress', label: 'Service address', kind: 'textarea' },
  { path: 'proprietor.streetNumber', label: 'Street number', kind: 'text' },
  { path: 'proprietor.postcode', label: 'Postcode', kind: 'text' },
];

/**
 * The proprietor documents. A business-name submission is refused by the server BEFORE the fee is
 * taken if `passport` or `signature` is missing, because a stored draft can only ever hold a
 * placeholder where the bytes were — so these are attached on the submit call itself. The other two
 * are conditional on the trade, and CAC says so in its own refusal, so they stay optional here.
 */
export const PROPRIETOR_DOC_FIELDS: StepField[] = [
  { path: 'proprietor.passport', label: 'Passport photograph', kind: 'file', required: true, hint: 'Sent to CAC with the submission; never stored on the task.' },
  { path: 'proprietor.signature', label: 'Signature', kind: 'file', required: true },
  { path: 'proprietor.meansOfId', label: 'Means of identification', kind: 'file' },
  { path: 'proprietor.supportingDoc', label: 'Supporting document', kind: 'file' },
];

export const REGISTRY_STEPS: RegistryStepDef[] = [
  // ------------------------------------------------------------------ business name ---------
  {
    engine: 'bn', step: 'compliance', stage: 'prepare', label: 'Name and activity check',
    blurb: 'Free. CAC says whether the proposed name and the line of business are usable, before anything is filed.',
    fields: [{ path: 'advanceCheck', transient: true, label: 'Run the deeper name check', kind: 'select', options: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }], hint: 'Defaults to yes.' }],
  },
  {
    engine: 'bn', step: 'validate', stage: 'prepare', label: 'Validate the application',
    blurb: 'Free. Returns the list of fields CAC will query. A non-empty list moves this task to “awaiting query”, and the update step is how you answer it.',
    fields: [],
  },
  {
    engine: 'bn', step: 'partner', stage: 'prepare', label: 'Add a partner',
    blurb: 'A business name is registered to one proprietor by default. This adds a second person and needs the application to be submitted first.',
    needsRef: true,
    fields: [...PROPRIETOR_FIELDS],
  },
  {
    engine: 'bn', step: 'update', stage: 'aftermath', label: 'Answer CAC’s query',
    blurb: 'Sends the queried fields back with new values. Use the field names exactly as the status step reports them.',
    needsRef: true,
    fields: [],
  },
  {
    engine: 'bn', step: 'status', stage: 'aftermath', document: false, label: 'Check status',
    blurb: 'Reads CAC’s verdict for the submitted application, including any queries and the RC number once issued.',
    needsRef: true,
    fields: [],
  },
  {
    engine: 'bn', step: 'certificate', stage: 'aftermath', document: true, label: 'Download certificate',
    blurb: 'The certificate of registration. Save it from the response — the bytes are handed out once.',
    needsRef: true,
    fields: [{ path: 'rcNumber', label: 'RC / BN number', kind: 'text', hint: 'Taken from the status step once CAC issues it.' }],
  },
  {
    engine: 'bn', step: 'status_report', stage: 'aftermath', document: true, label: 'Download status report',
    blurb: 'CAC’s status report for the registered business name.',
    needsRef: true,
    fields: [{ path: 'rcNumber', label: 'RC / BN number', kind: 'text' }],
  },

  // ------------------------------------------------------------------------- LLC -------------
  {
    engine: 'llc', step: 'categories', stage: 'prepare', label: 'Business categories',
    blurb: 'Free. The list natureOfBusinessCategory must be chosen from.',
    fields: [],
  },
  {
    engine: 'llc', step: 'reserve_name', stage: 'prepare', label: 'Reserve the company name',
    blurb: 'Holds the proposed name with CAC and returns the reservation code that register_company then carries.',
    fields: [
      { path: 'proposedName', label: 'Proposed company name', kind: 'text', required: true },
      { path: 'companyType', label: 'Company type', kind: 'select', options: COMPANY_TYPE },
    ],
  },
  {
    engine: 'llc', step: 'nature_of_business', stage: 'prepare', label: 'Nature of business',
    blurb: 'Lists the natures available inside one category, so the value register_company sends is one CAC recognises.',
    fields: [{ path: 'natureOfBusinessCategory', label: 'Category from the list above', kind: 'text', required: true }],
  },
  {
    engine: 'llc', step: 'generate_objects', stage: 'prepare', label: 'Draft objects of memorandum',
    blurb: 'CAC drafts the memorandum objects from the nature of business. Drafts, not a filing — nothing is charged.',
    fields: [
      { path: 'natureOfBusiness', label: 'Nature of business', kind: 'text', required: true },
      { path: 'count', transient: true, label: 'How many objects to draft', kind: 'number', hint: 'Default 3.' },
    ],
  },
  {
    engine: 'llc', step: 'analyse_objects', stage: 'prepare', label: 'Pre-flight the objects',
    blurb: 'The cheap check that a ₦100,000 submission would otherwise pay to fail: prohibited objects and an under-minimum share capital surface here.',
    fields: [
      { path: 'objectsOfMem', label: 'Objects of memorandum', kind: 'list', required: true, hint: 'One object per line.' },
      { path: 'principalActivityDescription', label: 'Principal activity', kind: 'text' },
    ],
  },
  {
    engine: 'llc', step: 'register_company', stage: 'file', label: 'Register the company',
    blurb: 'Creates the application with CAC and returns the transactionRef every later step uses. Still free — the fee is the final submission.',
    fields: [
      { path: 'companyType', label: 'Company type', kind: 'select', options: COMPANY_TYPE, required: true },
      { path: 'reservationCode', label: 'Reservation code', kind: 'text', hint: 'From reserve_name, if the name was reserved.' },
      { path: 'natureOfBusinessCategory', label: 'Nature of business category', kind: 'text' },
      { path: 'natureOfBusiness', label: 'Nature of business', kind: 'text' },
      { path: 'principalActivityDescription', label: 'Principal activity description', kind: 'textarea' },
      { path: 'companyEmail', label: 'Company email', kind: 'email' },
      { path: 'phoneNumber', label: 'Company phone', kind: 'phone' },
      { path: 'objectsOfMem', label: 'Objects of memorandum', kind: 'list', hint: 'One object per line.' },
      { path: 'companyAddress.registeredAddress.street', label: 'Registered street', kind: 'text' },
      { path: 'companyAddress.registeredAddress.city', label: 'Registered city', kind: 'text' },
      { path: 'companyAddress.registeredAddress.state', label: 'Registered state', kind: 'text' },
      { path: 'companyAddress.registeredAddress.lga', label: 'Registered LGA', kind: 'text' },
      { path: 'companyAddress.registeredAddress.country', label: 'Registered country', kind: 'text' },
      { path: 'supportingDocument', label: 'Supporting document', kind: 'file', hint: 'Required in practice when an object needs regulatory approval.' },
    ],
  },
  {
    engine: 'llc', step: 'get_company', stage: 'file', label: 'Read the company draft',
    blurb: 'CAC’s copy of the application, so the screen can show what is actually on file.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'update_company', stage: 'file', label: 'Amend the company draft',
    blurb: 'Sends only the fields you fill in; CAC applies the keys present and leaves the rest alone.',
    needsRef: true,
    fields: [
      { path: 'companyEmail', label: 'Company email', kind: 'email' },
      { path: 'phoneNumber', label: 'Company phone', kind: 'phone' },
      { path: 'natureOfBusiness', label: 'Nature of business', kind: 'text' },
      { path: 'principalActivityDescription', label: 'Principal activity description', kind: 'textarea' },
    ],
  },
  {
    engine: 'llc', step: 'register_shares', stage: 'file', label: 'Set share capital',
    blurb: 'Allots the authorised shares. A first registration may leave the counts at CAC’s 1 × ₦1 default.',
    needsRef: true,
    fields: [
      { path: 'ordinaryIssuedShare', label: 'Ordinary shares', kind: 'number' },
      { path: 'preferenceIssuedShare', label: 'Preference shares', kind: 'number' },
      { path: 'pricePerShare', label: 'Price per share (₦)', kind: 'number', hint: 'Required whenever a share count changes.' },
    ],
  },
  {
    engine: 'llc', step: 'get_shares', stage: 'file', label: 'Read share capital',
    blurb: 'What CAC holds for the application’s share structure.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'update_shares', stage: 'file', label: 'Change share capital',
    blurb: 'Alters an allotment already registered. Needs the price per share with any changed count.',
    needsRef: true,
    fields: [
      { path: 'ordinaryIssuedShare', label: 'Ordinary shares', kind: 'number' },
      { path: 'preferenceIssuedShare', label: 'Preference shares', kind: 'number' },
      { path: 'pricePerShare', label: 'Price per share (₦)', kind: 'number', required: true },
    ],
  },
  {
    engine: 'llc', step: 'register_individual', stage: 'file', label: 'Add a director or secretary',
    blurb: 'Registers one person against the application. Their service address is what appears on the public record.',
    needsRef: true,
    fields: [
      { path: 'firstname', label: 'First name', kind: 'text', required: true },
      { path: 'surname', label: 'Surname', kind: 'text', required: true },
      { path: 'otherName', label: 'Other name', kind: 'text' },
      { path: 'occupation', label: 'Occupation', kind: 'text' },
      { path: 'nationality', label: 'Nationality', kind: 'text' },
      { path: 'dob', label: 'Date of birth', kind: 'date' },
      { path: 'gender', label: 'Gender', kind: 'select', options: GENDER },
      { path: 'email', label: 'Email', kind: 'email' },
      { path: 'phoneNumber', label: 'Phone', kind: 'phone' },
      { path: 'affiliateType', label: 'Roles', kind: 'list', hint: 'One per line, e.g. DIRECTOR. From CAC’s category list.' },
      { path: 'serviceAddress.street', label: 'Service street', kind: 'text' },
      { path: 'serviceAddress.city', label: 'Service city', kind: 'text' },
      { path: 'serviceAddress.state', label: 'Service state', kind: 'text' },
      { path: 'serviceAddress.lga', label: 'Service LGA', kind: 'text' },
      { path: 'passport', label: 'Passport photograph', kind: 'file' },
      { path: 'signature', label: 'Signature', kind: 'file' },
    ],
  },
  {
    engine: 'llc', step: 'register_corporate', stage: 'file', label: 'Add a corporate shareholder or director',
    blurb: 'A company holding shares or a directorship in the new company.',
    needsRef: true,
    fields: [
      { path: 'rcNumber', label: 'Their RC number', kind: 'text', required: true },
      { path: 'companyName', label: 'Their company name', kind: 'text', required: true },
      { path: 'contactEmail', label: 'Contact email', kind: 'email' },
      { path: 'contactPhoneNumber', label: 'Contact phone', kind: 'phone' },
      { path: 'affiliateType', label: 'Roles', kind: 'list' },
      { path: 'serviceAddress.street', label: 'Service street', kind: 'text' },
      { path: 'serviceAddress.state', label: 'Service state', kind: 'text' },
      { path: 'contactSignature', label: 'Contact signature', kind: 'file' },
    ],
  },
  {
    engine: 'llc', step: 'list_affiliates', stage: 'file', label: 'List affiliates',
    blurb: 'Who is attached to the application, with the affiliateKey each update or delete needs.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'update_affiliate', stage: 'file', label: 'Amend an affiliate',
    blurb: 'Only the fields you fill are sent. The affiliateKey comes from list_affiliates.',
    needsRef: true,
    fields: [
      { path: 'affiliateKey', transient: true, label: 'Affiliate key', kind: 'text', required: true },
      { path: 'firstname', label: 'First name', kind: 'text' },
      { path: 'surname', label: 'Surname', kind: 'text' },
      { path: 'email', label: 'Email', kind: 'email' },
      { path: 'phoneNumber', label: 'Phone', kind: 'phone' },
      { path: 'occupation', label: 'Occupation', kind: 'text' },
    ],
  },
  {
    engine: 'llc', step: 'delete_affiliate', stage: 'file', label: 'Remove an affiliate',
    blurb: 'Detaches a person or company that was added in error.',
    needsRef: true,
    fields: [{ path: 'affiliateKey', transient: true, label: 'Affiliate key', kind: 'text', required: true }],
  },
  {
    engine: 'llc', step: 'register_psc', stage: 'file', label: 'Register a person of significant control',
    blurb: 'Names who ultimately controls the company. Reference an existing affiliate, or describe a new person.',
    needsRef: true,
    fields: [
      { path: 'affiliateKey', transient: true, label: 'Existing affiliate key', kind: 'text', hint: 'Leave blank to register a new person as a PSC in one call.' },
      { path: 'firstname', label: 'First name', kind: 'text' },
      { path: 'surname', label: 'Surname', kind: 'text' },
      { path: 'nationality', label: 'Nationality', kind: 'text' },
      { path: 'dob', label: 'Date of birth', kind: 'date' },
      { path: 'gender', label: 'Gender', kind: 'select', options: GENDER },
      { path: 'email', label: 'Email', kind: 'email' },
      { path: 'phoneNumber', label: 'Phone', kind: 'phone' },
      { path: 'ownsDirectShares', label: 'Owns direct shares', kind: 'select', options: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] },
    ],
  },
  {
    engine: 'llc', step: 'list_psc', stage: 'file', label: 'List persons of significant control',
    blurb: 'The PSC register CAC holds for this application, with each pscKey.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'delete_psc', stage: 'file', label: 'Remove a PSC',
    blurb: 'Takes the pscKey from list_psc.',
    needsRef: true,
    fields: [{ path: 'pscKey', transient: true, label: 'PSC key', kind: 'text', required: true }],
  },
  {
    engine: 'llc', step: 'generate_rrr', stage: 'file', label: 'Get the stamp-duty RRR',
    blurb: 'CAC issues the remittance reference for stamp duty only once the application is approved for it — a refusal here is a stage, not a fault.',
    needsRef: true,
    fields: [{ path: 'phone', label: 'Phone for the RRR', kind: 'phone', hint: 'Defaults to the company phone on the draft.' }],
  },
  {
    engine: 'llc', step: 'verify_rrr', stage: 'file', label: 'Verify the RRR after payment',
    blurb: 'Confirms the stamp-duty payment landed, which is what unblocks the submission.',
    needsRef: true,
    fields: [{ path: 'rrr', transient: true, label: 'Remittance reference', kind: 'text', required: true }],
  },
  {
    engine: 'llc', step: 'status', stage: 'aftermath', label: 'Check status',
    blurb: 'CAC’s current view of the application.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'receipt', stage: 'aftermath', label: 'CAC’s own receipt',
    blurb: 'The registry’s charge breakdown for this application — the figure to reconcile our collected fee against, because LLC charges are not fixed.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'certificate', stage: 'aftermath', document: true, label: 'Download certificate',
    blurb: 'The certificate of incorporation. The bytes appear once, in this response.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'memart', stage: 'aftermath', document: true, label: 'Download MEMART',
    blurb: 'Memorandum and articles of association.',
    needsRef: true, fields: [],
  },
  {
    engine: 'llc', step: 'status_report', stage: 'aftermath', document: true, label: 'Download status report',
    blurb: 'CAC’s status report for the application.',
    needsRef: true, fields: [],
  },
];

export function stepsFor(engine: string): RegistryStepDef[] {
  const e = engine === 'bn' || engine === 'llc' ? engine : null;
  return e ? REGISTRY_STEPS.filter((s) => s.engine === e) : [];
}

export const STAGE_LABEL: Record<RegistryStepDef['stage'], string> = {
  prepare: 'Before filing',
  file: 'Build the application',
  aftermath: 'After submission',
};

// --------------------------------------------------------------------- draft paths -----------

/** Reads a dotted path out of a loose draft object; '' when absent or not a scalar. */
export function getPath(draft: unknown, path: string): unknown {
  let cur: unknown = draft;
  for (const seg of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Text value for an input, whatever scalar the draft happens to hold. */
export function textAt(draft: unknown, path: string): string {
  const v = getPath(draft, path);
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => String(x)).join('\n');
  return '';
}

/** Writes a dotted path into a shallow-copied draft tree (never mutates the stored object). */
export function setPath<T extends Record<string, unknown>>(draft: T, path: string, value: unknown): T {
  const segs = path.split('.');
  const root: Record<string, unknown> = { ...draft };
  let cur = root;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const next = cur[segs[i]];
    const clone = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {};
    cur[segs[i]] = clone;
    cur = clone;
  }
  cur[segs[segs.length - 1]] = value;
  return root as T;
}

/**
 * Turns a step sheet's answers into the body of POST /tasks/:id/steps.
 * Empty strings are dropped (an empty `natureOfBusiness` would overwrite a value CAC holds),
 * 'list' fields become string arrays, 'true'/'false' strings become booleans, and numbers become
 * numbers. A file field arrives here already as base64.
 */
export function buildStepBody(values: Record<string, string>, fields: StepField[]): Record<string, unknown> {
  let body: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = values[f.path];
    if (raw == null) continue;
    if (f.kind === 'list') {
      const arr = raw.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!arr.length) continue;
      body = setPath(body, f.path, arr);
      continue;
    }
    const v = raw.trim();
    if (!v) continue;
    if (f.kind === 'number') {
      const n = Number(v);
      if (Number.isFinite(n)) body = setPath(body, f.path, n);
      continue;
    }
    if (f.kind === 'select' && (v === 'true' || v === 'false')) {
      body = setPath(body, f.path, v === 'true');
      continue;
    }
    body = setPath(body, f.path, v);
  }
  return body;
}

/** True when every required field of a step has an answer in the draft or the sheet. */
export function stepReady(def: RegistryStepDef, values: Record<string, string>): boolean {
  return def.fields.every((f) => !f.required || (values[f.path] ?? '').trim() !== '');
}

/** The BN update step's `updates {field: value}` map, from paired inputs. */
export function buildUpdates(pairs: { key: string; value: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const k = p.key.trim();
    if (k) out[k] = p.value;
  }
  return out;
}

/** Which service key prices an engine's submission — used for the live price card. */
export function registrationPriceKey(task: Pick<RegistryTask, 'engine'>): string {
  return task.engine === 'llc' ? 'llc_registration' : 'bn_registration';
}
