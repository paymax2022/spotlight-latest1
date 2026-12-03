// Estate Dues / Payments (Block 29) — types + dual mock/live api + constants.
import { mockAllowed } from '@/config/mockPolicy';
import { api } from '@/api/client';
import { Colors } from '@/constants/tokens';
import { generateIdempotencyKey } from '@/utils/idempotency';
import {
  buildDuesCardDirectBody,
  DUES_KEY_RE,
  estateDuesInitiatePath,
  estateDuesStatusPath,
  normalizeDuesStatus,
  type CardDirectStatus,
} from './cardDirect';

export type DuesCategory = 'service_charge' | 'security_levy' | 'waste' | 'water' | 'electricity' | 'rent' | 'facility' | 'penalty' | 'other';
export type InvoiceStatus = 'pending' | 'paid' | 'overdue' | 'waived';

export interface DuesInvoice {
  id: string; estateId: string; residentId: string; category: DuesCategory | string;
  amountKobo: number; dueDate: string; status: InvoiceStatus; createdAt: string;
}
export interface PayResult { success: boolean; alreadyProcessed: boolean; payment: { id: string; amountKobo: number; reference?: string; createdAt: string }; invoice: DuesInvoice; }

// The /api/v1/estate/dues handlers are live: paying debits the wallet through the shared
// ledger primitive (atomic RPC, tier checks, idempotency key) and dues.money-path.spec.ts
// covers it. So this defaults to live: a forgotten flag fails visibly instead of inventing
// invoices or reporting a payment that never moved money. Set EXPO_PUBLIC_DUES_USE_MOCK=true
// to force fixtures locally.
export const USE_MOCK = mockAllowed(process.env.EXPO_PUBLIC_DUES_USE_MOCK, false);

// Dues are served by the resident-scoped frontend-web handlers under
// /api/v1/estate/dues (GET list, POST /{id}/pay). The current resident's
// estate is derived SERVER-SIDE from the auth token
// (frontend-web/src/server/estate/dues.ts → listInvoices/payInvoice), so the
// client never passes an estate ID. PayDues is the money path — Idempotency-Key
// required.
export const DUES_API_BASE = '/api/v1/estate/dues';

export const CATEGORY_META: Record<DuesCategory, { label: string; icon: string }> = {
  service_charge: { label: 'Service Charge', icon: 'Receipt' },
  security_levy:  { label: 'Security Levy',  icon: 'ShieldCheck' },
  waste:          { label: 'Waste',          icon: 'Trash2' },
  water:          { label: 'Water',          icon: 'Droplets' },
  electricity:    { label: 'Electricity',    icon: 'Zap' },
  rent:           { label: 'Rent',           icon: 'KeyRound' },
  facility:       { label: 'Facility',       icon: 'Building2' },
  penalty:        { label: 'Penalty',        icon: 'TriangleAlert' },
  other:          { label: 'Other',          icon: 'FileText' },
};
export const STATUS_META: Record<InvoiceStatus, { label: string; color: string; bg: string }> = {
  pending: { label: 'Pending', color: '#B26B00',      bg: 'rgba(245,158,11,0.12)' },
  paid:    { label: 'Paid',    color: '#16A34A',      bg: 'rgba(22,163,74,0.12)' },
  overdue: { label: 'Overdue', color: Colors.error,   bg: Colors.errorContainer },
  waived:  { label: 'Waived',  color: Colors.outline, bg: Colors.surfaceContainerLow },
};

const D = 86_400_000, iso = (o: number) => new Date(Date.now() + o).toISOString();
const invoices: DuesInvoice[] = [
  { id: 'i1', estateId: 'est_amber_court', residentId: 'res_demo', category: 'service_charge', amountKobo: 7_500_000, dueDate: iso(7 * D), status: 'pending', createdAt: iso(-20 * D) },
  { id: 'i2', estateId: 'est_amber_court', residentId: 'res_demo', category: 'security_levy', amountKobo: 3_000_000, dueDate: iso(-3 * D), status: 'overdue', createdAt: iso(-33 * D) },
  { id: 'i3', estateId: 'est_amber_court', residentId: 'res_demo', category: 'waste', amountKobo: 500_000, dueDate: iso(-40 * D), status: 'paid', createdAt: iso(-70 * D) },
];
const latency = (ms = 300) => new Promise((r) => setTimeout(r, ms));

// payInvoice is a money path with a live handler, so fixture mode refuses loudly instead of
// reporting an invoice paid that never debited a wallet — mirrors frontend-admin's
// crowdfundingAdminService.ts NOT_IN_FIXTURE_MODE pattern.
const notInFixtureMode = (action: string) =>
  new Error(`${action} is unavailable in fixture mode: this app will not report a payment it did not make. Set EXPO_PUBLIC_DUES_USE_MOCK=false to send this against the live backend.`);
const idem = (k?: string) => ({ headers: { 'Idempotency-Key': k ?? generateIdempotencyKey() } });

export async function listInvoices(): Promise<DuesInvoice[]> {
  if (USE_MOCK) {
    await latency();
    const now = Date.now();
    return invoices.slice().map((i) => (i.status === 'pending' && +new Date(i.dueDate) < now ? { ...i, status: 'overdue' as InvoiceStatus } : { ...i }))
      .sort((a, b) => +new Date(a.dueDate) - +new Date(b.dueDate));
  }
  const { data } = await api.get<DuesInvoice[]>(DUES_API_BASE); return data;
}
export async function payInvoice(id: string, idempotencyKey: string): Promise<PayResult> {
  if (USE_MOCK) throw notInFixtureMode('Paying dues');
  const { data } = await api.post<PayResult>(`${DUES_API_BASE}/${id}/pay`, {}, idem(idempotencyKey)); return data;
}

// ---------------------------------------------------------------------------
// Card-direct rail (Paystack-funded, NO wallet leg).
//
// usePurchasePayment's built-in card option tops the wallet up and then spends
// it. That is not what "Pay with Card" means here: this rail charges the INVOICE
// through Paystack, server-initialized, and never moves wallet money — so it is
// wired as the `onCard` escape hatch, the same shape food/mobility/services use.
// Go owns the money: QuoteDuesInvoice + the frozen intent amount, verified
// against the charge before the payment row is written (amount_mismatch /
// refund otherwise). See ./cardDirect.ts for the contract and the pure helpers.
// ---------------------------------------------------------------------------

export interface DuesPaystackIntent {
  reference: string;
  authorizationUrl: string;
  accessCode?: string;
  amountKobo: number;
}

export interface DuesPaystackStatus extends CardDirectStatus {
  paymentId?: string;
}

/** The Go handler answers {"data": …} through the BFF proxy; the wallet handlers answer bare. */
const unwrap = <T>(res: { data: { data?: T } & T }): T => (res.data?.data ?? res.data) as T;

export async function initiateDuesPaystack(req: {
  estateId: string;
  invoiceId: string;
  idempotencyKey: string;
  email?: string;
}): Promise<DuesPaystackIntent> {
  // Fixture mode refuses rather than reporting a card payment it did not make —
  // same doctrine as payInvoice above.
  if (USE_MOCK) throw notInFixtureMode('Paying dues by card');
  if (!DUES_KEY_RE.test(req.idempotencyKey)) {
    throw new Error(`Idempotency key must match ${DUES_KEY_RE} (the server rejects anything else).`);
  }
  const { data } = await api.post<{ data?: DuesPaystackIntent } & DuesPaystackIntent>(
    estateDuesInitiatePath(req.estateId, req.invoiceId),
    buildDuesCardDirectBody({ email: req.email }),
    idem(req.idempotencyKey),
  );
  const intent = unwrap<DuesPaystackIntent>({ data });
  if (!intent?.authorizationUrl) throw new Error('Paystack did not return a payment URL.');
  return intent;
}

export async function getDuesPaystackStatus(estateId: string, reference: string): Promise<DuesPaystackStatus> {
  if (USE_MOCK) throw notInFixtureMode('Checking a card payment');
  const { data } = await api.get<{ data?: DuesPaystackStatus } & DuesPaystackStatus>(
    estateDuesStatusPath(estateId, reference),
  );
  return normalizeDuesStatus(unwrap<DuesPaystackStatus>({ data }));
}
