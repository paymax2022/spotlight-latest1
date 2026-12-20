// @vitest-environment node
/**
 * The console's trading calls and the Go module's registrations must be the SAME set.
 *
 * Why this reads Go source instead of a list. The two halves of this screen are tested
 * separately and always have been: `app/admin/trading/fund/fund-wire.test.tsx` pins the request
 * the page makes, `backend/internal/trading/http_live_db_test.go` drives the routes against a real
 * Postgres. Neither looks at the other file, so the strings that join them lived twice — and this
 * package has the scar: `tradingAdminBase()` used to rebuild the host by hand, dropped `/api` and
 * inverted `admin/trading`, so "every admin call 404'd once the routes went live" (see that
 * function's comment). A literal copied into two places is the defect, not the test's input. So the
 * expected paths here are *parsed* out of `Register`'s own body and their prefixes out of the mount
 * site: rename a route on either side and this file goes red, which is the only way a rename gets
 * caught without a running backend.
 *
 * Both directions matter, and they name different failures:
 *
 *   console → Go   the console asks for a path that is not mounted. The operator sees a page that
 *                  rendered an empty card, because an empty 404 body and a healthy empty payload
 *                  look the same on screen.
 *   Go → console   Go mounts a control the console never calls. That is what was live when this
 *                  test was written: `POST /api/v1/admin/trading/kyc/:id/bypass` (registered with
 *                  perm `trading.kyc.bypass.approve`, which 20261029000200_trading_kyc.sql grants to
 *                  `trading-compliance`) existed while `bypassKyc` threw "no backend endpoint exists
 *                  yet" *before* its own fetch — a dead button, and an audit doc that called the
 *                  refusal correct because it was written when the route did not exist. The last
 *                  case below is that route working again, pinned at the request and response level.
 *
 * The console side is not regexed either: the exported functions are *called* against a stub
 * `fetch`, so what gets compared is the URL the runtime builds — base recovery included — not the
 * URL the source appears to build.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiRoot } from '../config/env';

const REPO = resolve(__dirname, '../../..');
const HANDLER = resolve(REPO, 'backend/internal/trading/handler.go');
const MOUNT = resolve(REPO, 'backend/internal/app/finance_routes.go');

/** `admin.POST("/kyc/:id/bypass", …)` → router var, method, sub-path. */
const REGEX_REGISTRATION = /(?:^|[\s({])(\w+)\.(GET|POST|PUT|PATCH|DELETE)\(\s*"([^"]*)"/g;
/** `tAdmin := r.Group("/api/v1/admin/trading")` → the gin groups a file declares. */
const REGEX_GROUP = /(\w+)\s*:=\s*\w+\.Group\(\s*"([^"]*)"/g;

/** Top-level body of `func Register(...)`, so registrations elsewhere cannot leak in. */
function registerBody(src: string): string {
  const start = src.indexOf('func Register(');
  if (start < 0) throw new Error('handler.go has no `func Register(` — this parser is stale, not the module');
  const end = src.indexOf('\n}', start);
  if (end < 0) throw new Error('handler.go: Register never closes at column 0');
  return src.slice(start, end);
}

/**
 * Bind Register's two `*gin.RouterGroup` parameters to the prefixes of the arguments the mount site
 * passes, positionally — exactly as Go binds them. Reading the call site instead of assuming
 * "the admin one is admin" is the point: swapping those two arguments is a silent mis-mount, and it
 * is the same class of mistake as the base builder that dropped `/api`.
 */
function groups(): { byParam: Map<string, string>; admin: string; member: string } {
  const handler = readFileSync(HANDLER, 'utf8');
  const start = handler.indexOf('func Register(');
  const sig = handler.slice(start, handler.indexOf(') (', start));
  const params = sig.match(/(\w+(?:\s*,\s*\w+)*)\s+\*gin\.RouterGroup/);
  if (!params) throw new Error('Register takes no *gin.RouterGroup params — this parser is stale');
  const names = params[1].split(/\s*,\s*/);
  if (names.length !== 2) throw new Error(`expected 2 group params, parsed ${JSON.stringify(names)}`);

  const mountSrc = readFileSync(MOUNT, 'utf8');
  const call = mountSrc.match(/trading\.Register\(\s*(\w+)\s*,\s*(\w+)/);
  if (!call) throw new Error('finance_routes.go never calls trading.Register(group, group, …) — stale parser');
  const declared = new Map<string, string>();
  for (const m of mountSrc.matchAll(REGEX_GROUP)) declared.set(m[1], m[2]);

  const byParam = new Map<string, string>();
  names.forEach((n, i) => {
    const prefix = declared.get(call[i + 1]);
    if (!prefix) throw new Error(`mount arg ${call[i + 1]} for param ${n} is not a declared .Group() in finance_routes.go`);
    byParam.set(n, prefix);
  });
  const values = [...byParam.values()];
  const admin = values.find((v) => v.includes('/admin/trading'));
  const member = values.find((v) => v.endsWith('/trading') && !v.includes('/admin/'));
  if (!admin || !member) throw new Error(`trading groups not found, mounted at ${JSON.stringify(values)}`);
  return { byParam, admin, member };
}

/** Every route Register mounts on the ADMIN group, as `METHOD /full/path` with `:param` segments. */
function goAdminRoutes(): Set<string> {
  const { byParam, admin } = groups();
  const out = new Set<string>();
  for (const m of registerBody(readFileSync(HANDLER, 'utf8')).matchAll(REGEX_REGISTRATION)) {
    const prefix = byParam.get(m[1]);
    if (!prefix) continue; // a different receiver (r, e, v1) belongs to another module
    if (prefix !== admin) continue; // the member group belongs to the mobile app
    out.add(`${m[2]} ${prefix}${m[3]}`);
  }
  if (!out.has(`GET ${admin}/fund/health`)) throw new Error(`parsed ${out.size} admin routes and none is fund/health — parser broken`);
  return out;
}

/** Concrete ids the service interpolates; each maps back onto Go's `:id`. */
const USER_ID = 'usr_9f2a';
const STRATEGY_ID = 'trend-btc-v1';

/**
 * The 15 exported calls of tradingAdminService, with arguments that satisfy its own client-side
 * validation (maker≠checker, written reason, in-window TTL, signed-off ladder rung) so a refusal on
 * input can never be mistaken for a refusal on transport — three of these functions throw before
 * they fetch, and a test that trips that guard would report a missing route that is really a missing
 * field.
 */
const CALLS: Array<[name: string, args: unknown[]]> = [
  ['getFundHealth', []],
  ['listReviewQueue', []],
  ['getKycCase', [USER_ID]],
  ['startReview', [USER_ID]],
  ['approveKyc', [USER_ID, 'id_verified']],
  ['rejectKyc', [USER_ID, 'doc_mismatch']],
  ['bypassKyc', [USER_ID, { checker_id: 'adm_chk', reason: 'audited exception', ttl_days: 7, exposure_cap_kobo: 500_000 }]],
  ['listBypassRegister', []],
  ['listPromotions', []],
  ['getPromotion', [STRATEGY_ID]],
  ['registerStrategy', [STRATEGY_ID]],
  ['setReadiness', [STRATEGY_ID, { validation_passed: true, track_record_days: 140, circuit_tripped: false }]],
  ['promoteStrategy', [STRATEGY_ID, { to_stage: 'live', maker_id: 'adm_maker', risk_signed_off: true, legal_signed_off: true }]],
  ['demoteStrategy', [STRATEGY_ID, { to_stage: 'paper', reason: 'drawdown control' }]],
  ['haltStrategy', [STRATEGY_ID, 'manual halt during incident']],
];

describe('trading admin console ↔ Go registrations agree on every route', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('the mount site is what this parser thinks it is (a vacuous green is worse than no lane)', () => {
    const g = groups();
    expect(g.admin).toBe('/api/v1/admin/trading');
    expect(g.member).toBe('/api/v1/trading');
    expect(goAdminRoutes().size).toBeGreaterThanOrEqual(CALLS.length);
  });

  it('every call the console makes is a route Go registers', async () => {
    const seen = await collectClientCalls();
    const mounted = goAdminRoutes();
    const invented = seen.filter((c) => !mounted.has(c));
    expect(
      invented,
      `the console asks for routes the module never mounts (prod 404 with an empty body): ${invented.join(', ')}`,
    ).toEqual([]);
  });

  it('every admin route Go registers is one the console actually calls', async () => {
    const seen = new Set(await collectClientCalls());
    const unclaimed = [...goAdminRoutes()].filter((r) => !seen.has(r));
    expect(
      unclaimed,
      `Go mounts admin routes this console never calls — either wire the control or say here why it stays dark: ${unclaimed.join(', ')}`,
    ).toEqual([]);
  });
});

/**
 * A matching path is half the contract. `rp(kyc.PermBypassApprove)` answers `400 invalid body` the
 * moment a JSON key drifts from the struct Go binds, and the page reads the reply — so this pins the
 * two strings that cannot be seen from a route table: the body the maker sends and the body Go
 * returns. Both literals are copied from `handler.go` (`AdminBypass`), not invented here.
 */
describe('the wired bypass control speaks Go’s body and ack, not just its path', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('bypassKyc reaches the wire and resolves to the {success,status} ack', async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', 'false');
    const sent: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => ({ success: true, status: 'BYPASSED' }) };
    }));
    const mod = await import('./tradingAdminService');
    const input = { checker_id: 'adm_chk', reason: 'audited exception', ttl_days: 7, exposure_cap_kobo: 500_000 };

    const ack = await mod.bypassKyc(USER_ID, input);

    // Used to be zero: the throw sat above the fetch, so the route was unreachable from this client.
    expect(sent, 'bypassKyc must issue exactly one request').toHaveLength(1);
    expect(sent[0].url).toBe(`${apiRoot()}/api/v1/admin/trading/kyc/${USER_ID}/bypass`);
    expect(sent[0].init?.method).toBe('POST');
    expect(JSON.parse(String(sent[0].init?.body))).toEqual(input);
    // `TradingWriteAck`, because that is the whole body: Go answers with the status it applied and
    // the caller reloads the record. A function typed `Promise<TradingKycRecord>` here would let the
    // page write {success,status} into case state and render "KYC — undefined".
    expect(ack).toEqual({ success: true, status: 'BYPASSED' });
  });

  it('fixture mode still refuses it, without a request', async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', 'true');
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const mod = await import('./tradingAdminService');

    await expect(mod.bypassKyc(USER_ID, { checker_id: 'adm_chk', reason: 'audited exception', ttl_days: 7 }))
      .rejects.toThrow(/fixture mode/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

/**
 * Live mode (NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK=false) so no branch returns a fixture and the URLs
 * come from the real builder. Responses are empty-but-ok: this measures the request, and every
 * function is allowed to throw on the unparseable body — the call has already been recorded.
 */
async function collectClientCalls(): Promise<string[]> {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv('NEXT_PUBLIC_TRADING_ADMIN_USE_MOCK', 'false');
  const seen: Array<{ url: string; method: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET' });
    return { ok: true, status: 200, json: async () => ({}) };
  }));
  const mod = await import('./tradingAdminService');
  for (const [name, args] of CALLS) {
    const fn = (mod as Record<string, unknown>)[name];
    if (typeof fn !== 'function') throw new Error(`tradingAdminService exports no ${name}()`);
    await Promise.resolve().then(() => (fn as (...a: unknown[]) => unknown)(...args)).catch(() => undefined);
  }
  const root = apiRoot();
  return seen.map((c) => {
    if (!c.url.startsWith(root)) throw new Error(`${c.url} is not under the admin proxy base ${root}`);
    const path = c.url.slice(root.length).split('?')[0].replace(USER_ID, ':id').replace(STRATEGY_ID, ':id');
    return `${c.method} ${path}`;
  });
}
