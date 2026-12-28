/**
 * Step 7 — the pure half of the aggregated startup request.
 *
 * A route that awaits four reads can do that in two ways. The tempting one is
 * `Promise.all` + throw, which is a behaviour regression: the dashboard today runs
 * `Promise.allSettled` (mobile-app/reactnative/src/api/dashboard.api.ts:32) precisely so a
 * dead wallet API still leaves the user their name and their recent activity. So the route
 * settles each read and hands the results here, and this module owns two decisions:
 *
 *   • how a partially-failed dashboard is described (per-section status, never a blank body),
 *   • what leaves the server at all (a named projection, never the row a `*` select produced).
 *
 * Keeping that apart from the I/O is what makes both testable without a database.
 *
 * Field names follow the client's existing mappers (`mapTransactionFromSupabase`,
 * `mapWalletFromSupabase`) on purpose: an aggregate that renames columns needs a second
 * change in the app to be worth anything, and money keys in particular must not be
 * re-scaled here — `mapWalletFromSupabase` divides kobo by 100 for display, and a second
 * division on the server is an order-of-magnitude bug on a balance the user trusts.
 */

/** The outcome of one read: a value, or the reason there isn't one. */
export type Settled<T> = { status: 'ok'; value: T } | { status: 'failed'; reason: string };

export type HomeSection = 'profile' | 'wallet' | 'activity' | 'modules';
export type SectionState = 'ok' | 'failed';

export interface HomeUser {
  fullName: string;
  phone: string;
}

/** Kobo, exactly as `wallet_balance` reports it. `account_id` is deliberately not carried. */
export interface HomeWallet {
  available_kobo: number;
  currency: string | null;
}

export interface HomeTransaction {
  id: string;
  category: string | null;
  status: string;
  amount_kobo: number;
  convenience_fee_kobo: number | null;
  retail_amount_kobo: number | null;
  receipt_number: string | null;
  created_at: string;
  biller: { name: string } | null;
  product: { name: string } | null;
}

export interface HomePayload {
  user: HomeUser;
  /** null means "could not be read" or "no wallet row" — never ₦0.00. */
  wallet: HomeWallet | null;
  recentTransactions: HomeTransaction[];
  /** null means the registry answer is unknown; [] means it answered "nothing published". */
  modules: string[] | null;
  sections: Record<HomeSection, SectionState>;
  degraded: boolean;
}

type Row = Record<string, unknown> | null;

export interface HomeInputs {
  user: { id: string; email?: string | null };
  profile: Settled<Row>;
  wallet: Settled<Row>;
  activity: Settled<Row[]>;
  /** A Set when the registry answered with a list; null when the read succeeded but gave no list. */
  modules: Settled<Set<string> | string[] | null>;
}

function text(row: Row, key: string): string | null {
  const v = row?.[key];
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

function number(row: Row, key: string): number | null {
  const v = row?.[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** An embedded join comes back as an object (or an array of them from a to-many). */
function joined(row: Row, key: string): { name: string } | null {
  const v = row?.[key];
  const one = Array.isArray(v) ? v[0] : v;
  if (!one || typeof one !== 'object') return null;
  const name = text(one as Row, 'name');
  return name ? { name } : null;
}

function projectProfile(profile: Settled<Row>, email: string): HomeUser {
  const row = profile.status === 'ok' ? profile.value : null;
  // dashboard.api.ts:51 — a profile with no name greets with the email. The fallback belongs
  // to the screen, not to the outage, so it applies whether the row is empty or absent.
  const fullName = (text(row, 'full_name') || '').trim() || email;
  return { fullName, phone: text(row, 'phone') || '' };
}

function projectWallet(wallet: Settled<Row>): HomeWallet | null {
  if (wallet.status !== 'ok' || !wallet.value) return null;
  const available = number(wallet.value, 'available_kobo');
  // A row with no readable balance is not a balance of zero.
  if (available === null) return null;
  return { available_kobo: available, currency: text(wallet.value, 'currency') };
}

function projectActivity(activity: Settled<Row[]>): HomeTransaction[] {
  if (activity.status !== 'ok') return [];
  return activity.value.map((row) => ({
    id: text(row, 'id') ?? '',
    category: text(row, 'category'),
    status: text(row, 'status') ?? '',
    amount_kobo: number(row, 'amount_kobo') ?? 0,
    convenience_fee_kobo: number(row, 'convenience_fee_kobo'),
    retail_amount_kobo: number(row, 'retail_amount_kobo'),
    receipt_number: text(row, 'receipt_number'),
    created_at: text(row, 'created_at') ?? '',
    biller: joined(row, 'biller'),
    product: joined(row, 'product'),
  }));
}

function projectModules(modules: Settled<Set<string> | string[] | null>): string[] | null {
  if (modules.status !== 'ok' || modules.value === null) return null;
  // Set or array — the registry client hands back a Set, a route may hand back a list.
  return [...modules.value];
}

export function assembleHome(inputs: HomeInputs): HomePayload {
  const { profile, wallet, activity, modules } = inputs;
  const sections: Record<HomeSection, SectionState> = {
    profile: profile.status,
    wallet: wallet.status,
    activity: activity.status,
    modules: modules.status,
  };
  const email = inputs.user.email ?? '';

  return {
    user: projectProfile(profile, email),
    wallet: projectWallet(wallet),
    recentTransactions: projectActivity(activity),
    modules: projectModules(modules),
    sections,
    degraded: Object.values(sections).some((state) => state === 'failed'),
  };
}
