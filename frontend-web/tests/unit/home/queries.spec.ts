/**
 * Step 7 — the two reads the aggregate owns, and the one promise the audit actually cares about:
 * no `*` selects.
 *
 * The route spec mocks this module, so nothing else executed these two functions. That matters
 * because the file's whole reason to exist (over reusing `listUserUtilityTransactions`, which
 * selects `*`) is a claim about a string. A guard on a string nobody runs is not a guard.
 *
 * The fake builder records the call chain rather than emulating PostgREST: what is under test is
 * which table, which columns, which filters and what bound the scan — not Supabase's behaviour.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { method: string; args: unknown[] };

const seams = vi.hoisted(() => ({ reply: { data: null as unknown, error: null as unknown }, calls: [] as Call[] }));

// PostgREST builders are thenable — `await query.limit(5)` resolves the query, it does not return
// it. A chain without `then` therefore hands the reader `{}` and every assertion below would be
// proving the fake instead of the code.
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    for (const method of ['from', 'select', 'eq', 'order', 'limit', 'maybeSingle']) {
      chain[method] = (...args: unknown[]) => { seams.calls.push({ method, args }); return chain; };
    }
    chain.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(seams.reply).then(onFulfilled, onRejected);
    return chain;
  },
}));

const argsOf = (method: string) => seams.calls.filter((c) => c.method === method).map((c) => c.args);

async function readProfile(userId = 'user-1') {
  const { readHomeProfile } = await import('@/src/server/home/queries');
  return readHomeProfile(userId);
}

async function readActivity(userId = 'user-1', limit?: number) {
  const { readHomeActivity } = await import('@/src/server/home/queries');
  return readHomeActivity(userId, limit);
}

beforeEach(() => {
  vi.resetModules();
  seams.calls.length = 0;
  seams.reply = { data: null, error: null };
});

describe('readHomeProfile', () => {
  it('asks user_profiles for two named columns and nothing else', async () => {
    seams.reply = { data: { full_name: 'Amara Okafor', phone: '+2348031234567' }, error: null };
    const row = await readProfile();
    expect(argsOf('from')).toEqual([['user_profiles']]);
    expect(argsOf('select')).toEqual([['full_name, phone']]);
    expect(argsOf('eq')).toEqual([['id', 'user-1']]);
    expect(row).toEqual({ full_name: 'Amara Okafor', phone: '+2348031234567' });
  });

  it('selects no star and no KYC columns', async () => {
    await readProfile();
    const select = String(argsOf('select')[0][0]);
    expect(select).not.toContain('*');
    for (const column of ['kyc_document_url', 'kyc_tier', 'internal_note', 'email']) {
      expect({ column, inSelect: select.includes(column) }).toEqual({ column, inSelect: false });
    }
  });

  it('treats an absent profile row as an answer, not an error', async () => {
    seams.reply = { data: null, error: null };
    await expect(readProfile()).resolves.toBeNull();
  });

  it('turns a read failure into a 500 that names no driver detail', async () => {
    seams.reply = { data: null, error: { message: 'connection to pool-7.internal refused' } };
    await expect(readProfile()).rejects.toMatchObject({ status: 500 });
    await expect(readProfile()).rejects.toThrow('Failed to fetch profile.');
  });
});

describe('readHomeActivity', () => {
  const columns = [
    'id', 'category', 'status', 'amount_kobo', 'convenience_fee_kobo',
    'retail_amount_kobo', 'receipt_number', 'created_at',
  ];

  it('reads the joined names the dashboard rows need, with explicit foreign-key hints', async () => {
    seams.reply = { data: [{ id: 'tx-1' }], error: null };
    const rows = await readActivity();
    expect(argsOf('from')).toEqual([['utility_transactions']]);
    const select = String(argsOf('select')[0][0]);
    expect(select).not.toContain('*');
    for (const column of columns) expect(select).toContain(column);
    // `biller` and `product` are ambiguous FK names on this table; without the hint PostgREST
    // resolves them at its own discretion, which is a silent column-substitution, not an error.
    expect(select).toContain('biller:utility_billers!biller_id(name)');
    expect(select).toContain('product:utility_products!product_id(name)');
    expect(rows).toEqual([{ id: 'tx-1' }]);
  });

  it('scopes to the caller, newest first', async () => {
    await readActivity('user-9');
    expect(argsOf('eq')).toEqual([['user_id', 'user-9']]);
    expect(argsOf('order')).toEqual([['created_at', { ascending: false }]]);
  });

  it('bounds the scan at twenty rows whatever the caller asked for', async () => {
    await readActivity();
    // the default is the five rows the screen renders (vitest's toEqual takes no
    // message argument — it belongs in a comment, not a second parameter)
    expect(argsOf('limit')).toEqual([[5]]);

    seams.calls.length = 0;
    await readActivity('user-1', 5000);
    expect(argsOf('limit')).toEqual([[20]]);

    seams.calls.length = 0;
    await readActivity('user-1', -3);
    expect(argsOf('limit')).toEqual([[1]]);

    seams.calls.length = 0;
    await readActivity('user-1', 0);
    // a zero limit is a caller error, not an empty dashboard
    expect(argsOf('limit')).toEqual([[1]]);
  });

  it('selects no column the projection does not render', async () => {
    await readActivity();
    const select = String(argsOf('select')[0][0]);
    for (const column of ['user_id', 'provider_reference', 'raw_provider_response', 'idempotency_key']) {
      expect({ column, inSelect: select.includes(column) }).toEqual({ column, inSelect: false });
    }
  });

  it('answers an error with a 500 and an absent list with an empty array', async () => {
    seams.reply = { data: null, error: { message: 'relation missing' } };
    await expect(readActivity()).rejects.toThrow('Failed to fetch recent activity.');
    seams.reply = { data: null, error: null };
    expect(await readActivity()).toEqual([]);
  });
});
