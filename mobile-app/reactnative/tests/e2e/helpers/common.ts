import { Page } from '@playwright/test';

/**
 * Stub the ambient endpoints every signed-in screen fires in the background.
 *
 * Why this exists: the axios interceptor in src/api/client.ts signs the user
 * out on ANY 401 (that's what kept bouncing earlier suites to /login). Module
 * hubs don't depend on these responses, but they MUST NOT hit the real proxy
 * with the seeded fake session — a 401 mid-test kills the screen under test.
 *
 * Cover these in every module spec; add module-specific mocks on top.
 */
export async function mockAmbientRequests(page: Page) {
  await page.route('**/api/v1/utility/logos**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { services: [] } }),
    });
  });

  // AuthGate push bridges (useVisitorPushBridge / useElectionPushBridge).
  await page.route('**/api/v1/visitor/notifications**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/api/v1/elections/active**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  // Provider capabilities — fetched by ProviderRouteGuard in app/(doctor)/_layout.tsx
  // (and the other provider groups) on EVERY screen under that layout, including the
  // profile-builder steps, which the guard itself lets through without waiting. The
  // answer decides nothing for an open path, so an unmocked call is pure risk: against
  // a reachable backend the seeded fake token gets 401, and src/api/client.ts turns any
  // 401 into a sign-out. Proven from a retained trace: two 401s from
  // /api/finance/health/provider-portal/me, then POST /auth/v1/logout?scope=local, then
  // the page snapshot showed the sign-in form where /profile/setup/personal should be.
  //
  // Empty means "this fixture user owns no approved provider business", which is true.
  // A spec that needs a portal overrides it — routes registered later win.
  await page.route('**/api/finance/health/provider-portal/me**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { capabilities: [] } }),
    });
  });

  // Saved payout beneficiaries — fetched by any PaymentActionScreen.
  await page.route('**/api/v1/beneficiaries', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { beneficiaries: [] } }),
    });
  });

  // Home-grid ambient queries. These are fired by home widgets and MUST NOT
  // 401 against a seeded fake session — the axios 401 interceptor signs the
  // user out, which kills the screen under test mid-flow (observed as the
  // home grid rendering, then the test timing out when a trailing 401 bounces
  // the SPA to /login). Mock them to empty-but-200 to stay inert.
  // Two shapes, not one: the /api routes above are read as `body.data`, while a
  // Supabase list read expects the JSON ARRAY itself. utility_transactions is
  // fetched by src/api/dashboard.api.ts, which maps over the rows it gets back —
  // fulfilled with this object body the dashboard query rejected, so every
  // loginAs() landing rendered "Could not load dashboard" and a hero card
  // showing ₦0.00 for a user whose fixture balance is ₦150,000.00.
  for (const url of [
    '**/api/finance/events/my/tickets**',
    '**/api/finance/events**',
    '**/api/v1/landing/placements**',
    '**/api/media/banners/**',
    '**/api/v1/wallet/balance**',
  ]) {
    await page.route(url, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [], items: [], events: [], placements: [], tickets: [], balance: 0 }),
      });
    });
  }

  await page.route('**/rest/v1/utility_transactions**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
}

/**
 * Stub the bank list that the transfers screens and PaymentActionScreen fetch.
 *
 * Send Money asks for it even on the wallet→wallet segment, so it belongs with the
 * other ambient calls: a build whose mocks are off (src/config/mockPolicy.ts returns
 * false from `mockAllowed` once EXPO_PUBLIC_APP_ENV is staging/production, which is how
 * the local Metro can be configured) really sends it, and the fake seeded token comes
 * back 401 — which the axios interceptor turns into a sign-out
 * (`401 → POST /auth/v1/logout?scope=local → /login`). Two transfer specs died on
 * exactly that, proven from their traces: the walk stalled waiting for 'Continue'
 * because the screen had already been replaced by the sign-in form.
 */
export async function mockBankList(page: Page) {
  await page.route('**/api/v1/transfers/banks**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { banks: [] } }),
    });
  });
}

/**
 * Pin the published-module registry for gated surfaces.
 *
 * The root-layout guard (app/_layout.tsx → moduleKeyForSegments) reads
 * GET /api/v1/modules/visibility and redirects gated routes (/mobility →
 * 'transport', /stays → 'stays', /fractionalre → 'realtor') to
 * /module-unavailable when the registry answers WITHOUT the key; the
 * /property hub filters its pillars on the same answer. The call is
 * skipAuthRedirect and fails OPEN when the registry is unreachable — but a
 * live registry answering a list that lacks the key is a real redirect, so
 * specs for gated surfaces stub the answer rather than trust the backend.
 */
export async function mockModuleVisibility(page: Page, modules: string[]) {
  await page.route('**/api/v1/modules/visibility**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: { environment: 'e2e', modules, comingSoon: [] },
      }),
    });
  });
}
