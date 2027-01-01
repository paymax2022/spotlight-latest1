// A minimal chainable stand-in for the Supabase client, shared by the academy
// gate tests. Filters run in memory; a table listed in `failing` answers every
// read with an error so fail-closed paths can be exercised.
import type { createAdminClient } from '@/lib/supabase/server';

export type Row = Record<string, unknown>;

export function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const updates: Array<{ table: string; patch: Row }> = [];
  const inserts: Array<{ table: string; row: Row }> = [];
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const rpcHandlers: Record<string, (args: Row) => { data: unknown; error: { message: string } | null }> = {};
  let serial = 0;
  const db = {
    updates,
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      let countOnly = false;
      const error = failing.includes(table) ? { message: `${table} unavailable` } : null;
      const result = () => {
        if (error) return { data: null, count: null, error };
        return countOnly ? { count: rows.length, error: null } : { data: rows, error: null };
      };
      const builder = {
        select(_cols: string, opts?: { count?: string; head?: boolean }) {
          countOnly = !!opts?.head;
          return builder;
        },
        update(patch: Row) { updates.push({ table, patch }); return builder; },
        upsert(patch: Row) { updates.push({ table, patch }); return Promise.resolve({ error: null }); },
        eq(col: string, val: unknown) { rows = rows.filter((r) => r[col] === val); return builder; },
        in(col: string, vals: unknown[]) { rows = rows.filter((r) => vals.includes(r[col])); return builder; },
        not(col: string, operator: string, val: unknown) {
          if (operator === 'is' && val === null) {
            rows = rows.filter((r) => r[col] !== null && r[col] !== undefined);
          } else if (operator === 'eq') {
            rows = rows.filter((r) => r[col] !== val);
          }
          return builder;
        },
        order(col: string) {
          rows.sort((a, b) => Number(a[col] ?? 0) - Number(b[col] ?? 0));
          return builder;
        },
        insert(payload: Row | Row[]) {
          if (error) return builder;
          const added = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
            id: `${table}-${++serial}`, created_at: new Date(0).toISOString(), ...r,
          }));
          tables[table] = [...(tables[table] ?? []), ...added];
          added.forEach((row) => inserts.push({ table, row }));
          rows = added;
          return builder;
        },
        single() {
          return Promise.resolve(
            error ? { data: null, error } : rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: `fakeDb: expected 1 row, got ${rows.length}` } },
          );
        },
        maybeSingle() {
          return Promise.resolve(error ? { data: null, error } : { data: rows[0] ?? null, error: null });
        },
        then(resolve: (v: unknown) => void) { resolve(result()); },
      };
      return builder;
    },
  };
  (db as Row).rpc = async (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    const h = rpcHandlers[fn];
    return h ? h(args) : { data: null, error: null };
  };
  (db as Row).inserts = inserts;
  (db as Row).rpcCalls = rpcCalls;
  (db as Row).setRpc = (fn: string, h: (args: Row) => { data: unknown; error: { message: string } | null }) => { rpcHandlers[fn] = h; };
  return db as unknown as ReturnType<typeof createAdminClient> & {
    updates: typeof updates; inserts: typeof inserts; rpcCalls: typeof rpcCalls;
    setRpc: (fn: string, h: (args: Row) => { data: unknown; error: { message: string } | null }) => void;
  };
}
