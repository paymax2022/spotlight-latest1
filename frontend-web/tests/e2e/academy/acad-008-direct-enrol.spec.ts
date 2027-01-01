/**
 * ACAD-008 — the web direct-enrolment journey on the Film Academy storefront.
 *
 * Proves Task 10's `DirectEnrolPanel` end to end on the real page
 * (`/service-details/film-academy`): the offer wall card, the inline terms +
 * plan + pay form, the Paystack hand-off, and every post-payment verdict the
 * panel can render — approved, pending→approved without a reload, the
 * `already_enrolled` refusal, an abandoned sheet — plus the states that must
 * never reach a gateway: a malformed 201, a placeholder publishable key, a
 * sold-out offer with no form at all, and a degraded catalogue with no card.
 *
 * WHAT IS REAL HERE, AND WHY IT SPLITS THAT WAY:
 *  - The wall is SERVER-rendered (`app/service-details/film-academy/page.tsx` →
 *    `getAcademyCatalogue()` → `listPublicDirectOffers()`), so no browser-side
 *    `page.route` can put a card on the page: the offers exist as rows. They are
 *    seeded in `beforeAll` and deleted in `afterAll` through the repo's own
 *    fixture idiom (`psql`, used by acad-004..007), with per-run unique ids so
 *    concurrent/repeat runs cannot see each other. This needs the local Supabase
 *    stack to be up; it is NOT faked around — `beforeAll` fails loudly if it is
 *    not reachable.
 *  - Everything the browser itself talks to is stubbed: `GET /api/academy/apply`
 *    (the panel's prefill read), `POST /api/academy/enrol`, `POST
 *    /api/academy/enrol/verify`, and the Paystack popup. No money moves, no Go
 *    backend, no live gateway — the checkout never reaches the database at all,
 *    so the only rows that exist are the fixture ones.
 *
 * THE FAKE GATEWAY: `src/lib/payments/index.ts:124-131` short-circuits
 * `loadPaystackClient()` on `window.PaystackPop`, so an `addInitScript`-defined
 * class is enough — no remote SDK script to stub. The landed call shape (panel
 * :402-440) is `new PaystackPop().newTransaction({ key, email, amount, currency,
 * reference, channels, metadata, onSuccess, onCancel, onError })`. The fake
 * RECORDS the config instead of paying (so the spec can assert the money fields
 * verbatim) and lets the test decide the outcome: `__acad008Succeed()` /
 * `__acad008Close()` invoke the callbacks the panel handed over, which is the
 * learner finishing or abandoning the Paystack sheet.
 *
 * THE SESSION: the panel only needs `authHeaders()` to yield a Bearer token
 * (DirectEnrolPanel.tsx:288-294) — without one a click routes to /login. The
 * browser client is `createBrowserClient(NEXT_PUBLIC_SUPABASE_URL, …)`, which
 * reads the session from the `sb-<project-host-label>-auth-token` cookie
 * (@supabase/supabase-js: `sb-${baseUrl.hostname.split('.')[0]}-auth-token`) in
 * @supabase/ssr's `base64-<base64url(JSON)>` form, and returns it locally while
 * `expires_at` is in the future. So the spec writes that cookie before any page
 * script runs. Deliberate: provisioning a real GoTrue user would add a second
 * live dependency to a spec whose auth path is "the panel believes it is signed
 * in", and the enrol request it authorises is stubbed two lines later anyway.
 * The captured `Authorization`/`Idempotency-Key` headers are asserted, so the
 * claim is checked rather than assumed.
 */
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { psql } from './helpers';

const PAGE_PATH = '/service-details/film-academy';
/** Supabase-less boot of the same lane, for the degraded-wall scenario. */
const DEGRADED_BASE_URL = process.env.E2E_DEGRADED_BASE_URL || 'http://localhost:3102';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';

/** The 201 the panel must charge: kobo straight from the server quote. */
const ENROL_REFERENCE = 'academy-direct-e2e1';
const ENROL_AMOUNT_KOBO = 25000000;
/** Shaped, not filler: `isUsablePublishableKey` halts on `pk_test_xxx` by design. */
const USABLE_TEST_KEY = 'pk_test_academye2efake123';
const PLACEHOLDER_KEY = 'pk_test_xxx';

const RUN = randomUUID().slice(0, 8);
const LIVE_AREA = { slug: `acad008-live-${RUN}`, label: `ACAD-008 Direct Area ${RUN}` };
const FULL_AREA = { slug: `acad008-full-${RUN}`, label: `ACAD-008 Full Cohort ${RUN}` };
const RETIRED_AREA = { slug: `acad008-retired-${RUN}`, label: `ACAD-008 Retired Area ${RUN}` };
const LIVE_BATCH = randomUUID();
const FULL_BATCH = randomUUID();
const RETIRED_BATCH = randomUUID();
const LIVE_OFFER = randomUUID();
const FULL_OFFER = randomUUID();
const RETIRED_OFFER = randomUUID();
const SEAT_APPLICATION = randomUUID();
const SEAT_ENROLMENT = randomUUID();
const SEAT_USER = randomUUID();

const LIVE_PRICE_NGN = ENROL_AMOUNT_KOBO / 100; // ₦250,000 — 25000000 kobo
const FULL_PRICE_NGN = 180000;

const LEARNER = {
  id: randomUUID(),
  fullName: `ACAD-008 Learner ${RUN}`,
  email: `acad008-${RUN}@example.test`,
  phone: '08031234567',
};

// ── stub bodies, shaped exactly like the routes ──────────────────────────────
// `successResponse` is flat (src/lib/api/responses.ts:20) and `errorResponse`
// is `{ success:false, error, code }` — the panel reads `code` for its §8 copy.

function enrol201(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    ok: true,
    enrolmentId: `acad008-enrolment-${RUN}`,
    applicationId: `acad008-application-${RUN}`,
    planId: `acad008-plan-${RUN}`,
    paymentId: `acad008-payment-${RUN}`,
    reference: ENROL_REFERENCE,
    amountKobo: ENROL_AMOUNT_KOBO,
    resumed: false,
    paystackPublicKey: USABLE_TEST_KEY,
    ...overrides,
  };
}

const APPLY_BODY = {
  success: true,
  applicant: { full_name: LEARNER.fullName, email: LEARNER.email, phone: LEARNER.phone },
  areas: [],
  intakes: [],
  directOffers: [],
  directOffersDegraded: false,
};

// ── the fake Paystack popup ─────────────────────────────────────────────────

type RecordedCheckout = {
  key: string;
  email: string;
  amount: number;
  currency: string;
  reference?: string;
  channels?: string[];
  metadata?: { custom_fields?: Array<{ variable_name: string; value: string }> };
};

type PaystackHarness = {
  /** How many times the panel reached for a gateway (0 = it halted first). */
  calls: () => Promise<number>;
  /** The config handed to `newTransaction` — the money fields under test. */
  last: () => Promise<RecordedCheckout | null>;
  succeed: () => Promise<void>;
  close: () => Promise<void>;
};

/**
 * Defines `window.PaystackPop` before the bundle loads. The callbacks stay on
 * the recorded config; the test invokes them through `succeed`/`close`, so a
 * scenario decides what the learner did at the sheet.
 */
async function installPaystackFake(page: Page): Promise<PaystackHarness> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__acad008Calls = [];
    w.PaystackPop = function PaystackPop(this: unknown) {
      /* the SDK's constructor takes no options; newTransaction carries them */
    };
    w.PaystackPop.prototype.newTransaction = function newTransaction(opts: any) {
      w.__acad008Calls.push(opts);
    };
    w.PaystackPop.prototype.resumeTransaction = function resumeTransaction() {};
    w.__acad008Succeed = function succeed() {
      const opts = w.__acad008Calls[w.__acad008Calls.length - 1];
      if (!opts || typeof opts.onSuccess !== 'function') return false;
      opts.onSuccess({ reference: opts.reference, id: 1, message: 'Test payment authorisation successful' });
      return true;
    };
    w.__acad008Close = function close() {
      const opts = w.__acad008Calls[w.__acad008Calls.length - 1];
      if (!opts || typeof opts.onCancel !== 'function') return false;
      opts.onCancel();
      return true;
    };
  });

  return {
    calls: () => page.evaluate(() => (window as any).__acad008Calls.length),
    last: () => page.evaluate(() => (window as any).__acad008Calls[(window as any).__acad008Calls.length - 1] ?? null),
    succeed: () =>
      page.evaluate(() => {
        (window as any).__acad008Succeed();
      }),
    close: () =>
      page.evaluate(() => {
        (window as any).__acad008Close();
      }),
  };
}

// ── network stubs ───────────────────────────────────────────────────────────

type EnrolRequest = { body: Record<string, unknown>; auth: string | null; idempotency: string | null };

async function stubApply(page: Page): Promise<void> {
  await page.route('**/api/academy/apply', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(APPLY_BODY) }),
  );
}

/** One stub for the whole checkout POST; `replies[i]` answers call i (last repeats). */
async function stubEnrol(page: Page, seen: EnrolRequest[], ...replies: Array<{ status: number; body: unknown }>): Promise<void> {
  let i = 0;
  await page.route('**/api/academy/enrol', async (route) => {
    const reply = replies[Math.min(i, replies.length - 1)];
    i += 1;
    // Captured through `allHeaders()` (it lower-cases the names) so the §7
    // contract can be asserted rather than assumed: a Bearer session rode along,
    // and the attempt carried exactly one idempotency key.
    const headers = await route.request().allHeaders();
    seen.push({
      body: route.request().postDataJSON() as Record<string, unknown>,
      auth: headers.authorization ?? null,
      idempotency: headers['idempotency-key'] ?? null,
    });
    await route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body) });
  });
}

/** `verdicts[i]` answers verify call i; the last verdict repeats forever. */
async function stubVerify(page: Page, seen: string[], ...verdicts: string[]): Promise<void> {
  let i = 0;
  await page.route('**/api/academy/enrol/verify', async (route) => {
    const status = verdicts[Math.min(i, verdicts.length - 1)];
    i += 1;
    seen.push(status);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, status }) });
  });
}

/** A learner session @supabase/ssr will read out of the cookie jar. */
async function signInLearner(page: Page): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + 60 * 60 * 24 * 30;
  const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const accessToken = [b64u({ alg: 'none', typ: 'JWT' }), b64u({ sub: LEARNER.id, email: LEARNER.email, role: 'authenticated', iat: nowSec, exp: expiresAt }), 'academy-e2e-signature'].join('.');
  const session = {
    access_token: accessToken,
    refresh_token: `acad008-refresh-${RUN}`,
    id_token: '',
    token_type: 'bearer',
    expires_in: 60 * 60 * 24 * 30,
    expires_at: expiresAt,
    user: { id: LEARNER.id, email: LEARNER.email, aud: 'authenticated', role: 'authenticated', email_confirmed_at: new Date().toISOString() },
  };
  const value = `base64-${Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')}`;
  const name = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
  await page.addInitScript(
    ([cookieName, cookieValue]) => {
      document.cookie = `${cookieName}=${cookieValue}; path=/; SameSite=Lax; Max-Age=2592000`;
    },
    [name, value] as [string, string],
  );
}

// ── selectors ───────────────────────────────────────────────────────────────
// CSS-module class names are hashed (`academy-module__<hash>__offerCard`), so
// the stable handles are: the card's own area label, the panel's `aria-label`,
// and the input ids the panel derives from the offer (`academy-enrol-*-${offerId}`).

function offerCard(page: Page, areaLabel: string) {
  return page.locator('[class*="offerCard"]').filter({ hasText: areaLabel });
}

function panel(page: Page, areaLabel: string) {
  // Scoped through the card: the panel's own text is form copy, not the area
  // label (the label only reaches it via `aria-label`), so filtering the panel
  // by label would never match. One card = one panel at a time.
  return offerCard(page, areaLabel).locator('[class*="offerPanel"]');
}

/** Opens the panel, waits for the prefill read, ticks terms, picks a plan. */
async function startCheckout(page: Page, areaLabel: string, offerId: string, mode: 'full' | 'instalments' = 'full') {
  const card = offerCard(page, areaLabel);
  await card.getByRole('button', { name: /Enrol now/i }).click();
  const form = panel(page, areaLabel);
  const nameInput = form.locator(`[id="academy-enrol-name-${offerId}"]`);
  await expect(nameInput).toHaveValue(LEARNER.fullName);
  await expect(form.locator(`[id="academy-enrol-email-${offerId}"]`)).toHaveValue(LEARNER.email);
  await expect(form.locator(`[id="academy-enrol-phone-${offerId}"]`)).toHaveValue(LEARNER.phone);
  await form.locator('[class*="offerCheckbox"]').check();
  await form.locator(`[name="academy-enrol-mode-${offerId}"][value="${mode}"]`).check();
  return form;
}

async function pressPay(page: Page, form: ReturnType<typeof panel>) {
  await form.getByRole('button', { name: /Pay ₦/ }).click();
}

// ── fixtures (rows only; no money, no Go backend) ───────────────────────────

function seed(): void {
  for (const area of [LIVE_AREA, FULL_AREA, RETIRED_AREA]) {
    psql(
      `insert into academy_interest_areas(slug,label,description,sort_order) values ('${area.slug}','${area.label}','E2E ACAD-008 fixture area',910);`,
    );
  }
  for (const batch of [LIVE_BATCH, FULL_BATCH, RETIRED_BATCH]) {
    psql(
      `insert into academy_batches(id,batch_name,start_date,training_schedule,duration_weeks,status) values ('${batch}','E2E ACAD-008 ${batch.slice(0, 8)}','2027-06-01','weekdays',12,'upcoming');`,
    );
  }
  // capacity > 0 is a CHECK, so a sold-out cohort is capacity 1 with the seat
  // already taken by a paid enrolment — the same arithmetic (capacity − paid)
  // the wall renders, not a hand-written zero.
  psql(
    `insert into academy_direct_offers(id,batch_id,area_slug,enrol_closes_at,capacity,full_pay_price_ngn,allow_instalments,instalments_count,fee_frequency,fee_start_offset_days,is_active,terms_version) values ` +
      `('${LIVE_OFFER}','${LIVE_BATCH}','${LIVE_AREA.slug}',null,12,${LIVE_PRICE_NGN}.00,true,4,'monthly',0,true,'v1'),` +
      `('${FULL_OFFER}','${FULL_BATCH}','${FULL_AREA.slug}',null,1,${FULL_PRICE_NGN}.00,false,null,null,0,true,'v1'),` +
      `('${RETIRED_OFFER}','${RETIRED_BATCH}','${RETIRED_AREA.slug}',null,5,120000.00,false,null,null,0,false,'v1');`,
  );
  // `academy_applications.user_id` FKs to user_profiles, and the seat holder is a
  // paid history row for the seat count, not a login — the column is nullable.
  psql(
    `insert into academy_applications(id,batch_id,full_name,email,phone,status,payment_status,terms_accepted) values ('${SEAT_APPLICATION}','${FULL_BATCH}','ACAD-008 Seat Holder','acad008-seat-${RUN}@example.test','08090000000','approved','paid',true);`,
  );
  psql(
    `insert into academy_self_enrolments(id,user_id,offer_id,batch_id,area_slug,application_id,payment_mode,price_snapshot_ngn,status,paystack_reference,idempotency_key,confirmed_at) values ('${SEAT_ENROLMENT}','${SEAT_USER}','${FULL_OFFER}','${FULL_BATCH}','${FULL_AREA.slug}','${SEAT_APPLICATION}','full',${FULL_PRICE_NGN}.00,'paid','academy-direct-e2e008-seat-${RUN}','acad008-seat-${RUN}',now());`,
  );
}

function cleanup(): void {
  psql(`delete from academy_self_enrolments where id='${SEAT_ENROLMENT}';`);
  psql(`delete from academy_applications where id='${SEAT_APPLICATION}';`);
  psql(`delete from academy_direct_offers where id in ('${LIVE_OFFER}','${FULL_OFFER}','${RETIRED_OFFER}');`);
  psql(`delete from academy_batches where id in ('${LIVE_BATCH}','${FULL_BATCH}','${RETIRED_BATCH}');`);
  psql(`delete from academy_interest_areas where slug in ('${LIVE_AREA.slug}','${FULL_AREA.slug}','${RETIRED_AREA.slug}');`);
}

test.describe('ACAD-008 web direct-enrolment journey', () => {
  test.beforeAll(async () => {
    const reachable = await fetch(`${SUPABASE_URL}/rest/v1/academy_direct_offers?select=id&limit=1`, {
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '', Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY || ''}` },
    })
      .then((r) => r.ok)
      .catch(() => false);
    if (!reachable) {
      throw new Error(
        `ACAD-008 needs the local Supabase stack at ${SUPABASE_URL}: the direct-offer wall is server-rendered, so its fixtures are rows. Start the local stack (supabase start / docker) and re-run — nothing here is faked around it.`,
      );
    }
    seed();
  });

  test.afterAll(() => {
    cleanup();
  });

  test('browse → offer card → terms + full pay → Paystack success → verify approved → dashboard link', async ({
    page,
  }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    const verified: string[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201() });
    await stubVerify(page, verified, 'approved');
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const card = offerCard(page, LIVE_AREA.label);
    await expect(card).toBeVisible();
    await expect(card.locator('[class*="offerMeta"]')).toContainText('12 seats left');
    await expect(card.locator('[class*="offerPrice"]')).toContainText(String(LIVE_PRICE_NGN.toLocaleString('en-NG')));
    // A retired offer is the server's filter to apply, not the page's to hide.
    await expect(offerCard(page, RETIRED_AREA.label)).toHaveCount(0);

    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await expect(form.getByRole('button', { name: /Pay ₦250,000/ })).toBeEnabled();
    await pressPay(page, form);

    // The server-served key and the server-frozen quote reach the gateway verbatim.
    await expect.poll(() => gateway.calls(), { timeout: 15_000 }).toBe(1);
    const config = await gateway.last();
    expect(config?.key).toBe(USABLE_TEST_KEY);
    expect(config?.amount).toBe(ENROL_AMOUNT_KOBO);
    expect(config?.reference).toBe(ENROL_REFERENCE);
    expect(config?.currency).toBe('NGN');
    expect(config?.email).toBe(LEARNER.email);
    expect(Array.isArray(config?.channels) && (config?.channels as string[]).length).toBeGreaterThan(0);
    expect((config?.metadata?.custom_fields ?? []).map((f) => f.variable_name)).toEqual(
      expect.arrayContaining(['plan_id', 'installment_number', 'purpose']),
    );
    // §7 contract: a Bearer session and one idempotency key per attempt.
    expect(enrol[0]?.auth).toContain('Bearer ');
    expect(enrol[0]?.idempotency).toBeTruthy();
    expect(enrol[0]?.body).toMatchObject({
      batchId: LIVE_BATCH,
      areaSlug: LIVE_AREA.slug,
      paymentMode: 'full',
      fullName: LEARNER.fullName,
      email: LEARNER.email,
      phone: LEARNER.phone,
      termsVersion: 'v1',
    });

    await gateway.succeed();
    await expect(page.getByText('Confirmed — open your dashboard.')).toBeVisible({ timeout: 15_000 });
    const dashboard = page.getByRole('link', { name: /Open your dashboard/i });
    await expect(dashboard).toHaveAttribute('href', '/film-academy/dashboard');
    expect(verified).toEqual(['approved']);
  });

  test('pending verify shows the spinner card, then an approved verify flips the link in without a reload', async ({
    page,
  }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    const verified: string[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201() });
    // First read says the webhook has not landed; the next one settles it.
    await stubVerify(page, verified, 'pending', 'approved');
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await pressPay(page, form);
    await expect.poll(() => gateway.calls()).toBe(1);
    await gateway.succeed();

    // `[role="status"]` is the pending card itself. Its head <p> carries the same
    // sentence but has no role, so this stays one match where the class-contains
    // form would also catch `…__offerResultHead`.
    const pending = page.locator('[role="status"]').filter({ hasText: 'Confirming your payment' });
    await expect(pending).toBeVisible();
    await expect(pending.locator('[class*="offerSpinner"]')).toBeVisible();
    await expect(pending).toContainText(`Reference: ${ENROL_REFERENCE}`);
    // The reference the learner would quote to admissions is the server's.
    expect(enrol[0]?.body?.paymentMode).toBe('full');

    // Prove the flip happens in the same document: a marker on `window` cannot
    // survive a reload. The panel also wakes on visibilitychange (its tab-return
    // path), which is the re-verify the rails rely on instead of a page refresh.
    await page.evaluate(() => {
      (window as any).__acad008NoReload = 'alive';
    });
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.getByText('Confirmed — open your dashboard.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: /Open your dashboard/i })).toHaveAttribute('href', '/film-academy/dashboard');
    expect(await page.evaluate(() => (window as any).__acad008NoReload)).toBe('alive');
    expect(verified).toEqual(['pending', 'approved']);
  });

  test('enrol 409 already_enrolled → classroom copy, and the gateway is never opened', async ({ page }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    const verified: string[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, {
      status: 409,
      body: { success: false, error: 'You are already enrolled — open your classroom.', code: 'already_enrolled' },
    });
    await stubVerify(page, verified, 'approved');
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await pressPay(page, form);

    await expect(page.getByText('You are already enrolled')).toBeVisible();
    await expect(page.getByText(/go to your classroom instead of paying again/i)).toBeVisible();
    const classroom = page.getByRole('link', { name: /Go to your classroom/i });
    await expect(classroom).toHaveAttribute('href', '/film-academy/dashboard');
    expect(await gateway.calls()).toBe(0);
    expect(verified).toEqual([]);
  });

  test('a sold-out offer is an inert statement: disabled button, no terms form, no POST', async ({ page }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201() });
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const card = offerCard(page, FULL_AREA.label);
    await expect(card).toBeVisible();
    await expect(card.locator('[class*="offerMeta"]')).toContainText('Sold out');

    const cta = card.getByRole('button', { name: 'Sold out' });
    await expect(cta).toBeVisible();
    await expect(cta).toBeDisabled();
    await expect(card.locator(`[id="academy-enrol-name-${FULL_OFFER}"]`)).toHaveCount(0);
    await expect(card.locator('[class*="offerCheckbox"]')).toHaveCount(0);
    expect(await gateway.calls()).toBe(0);
    expect(enrol).toEqual([]);
  });

  test('a malformed 201 halts before the gateway opens and quotes what it can', async ({ page }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    await stubApply(page);
    // amountKobo that is not a number: nothing was priced, so nothing may charge.
    await stubEnrol(page, enrol, { status: 201, body: enrol201({ amountKobo: 'NaN' }) });
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await pressPay(page, form);

    await expect(
      page.getByText(/the checkout did not come back with a usable amount and reference/i),
    ).toBeVisible();
    await expect(page.getByText(`Your reference is ${ENROL_REFERENCE}`, { exact: false })).toBeVisible();
    expect(await gateway.calls()).toBe(0);

    // Second attempt, second shape of the same class of bug: a reference that is
    // the literal string 'undefined' is no reference at all, so the copy must
    // send the learner to support instead of quoting a fake one.
    await page.unroute('**/api/academy/enrol');
    await stubEnrol(page, enrol, {
      status: 201,
      body: enrol201({ reference: 'undefined', amountKobo: ENROL_AMOUNT_KOBO }),
    });
    await pressPay(page, form);
    await expect(page.getByText(/Please contact support before trying to pay again/i)).toBeVisible();
    expect(await gateway.calls()).toBe(0);
  });

  test('a placeholder publishable key in the 201 halts the flow before any popup', async ({ page }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201({ paystackPublicKey: PLACEHOLDER_KEY }) });
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await pressPay(page, form);

    await expect(page.getByText('The payment gateway is not configured. Please contact admissions.')).toBeVisible();
    expect(await gateway.calls()).toBe(0);
  });

  test('an abandoned Paystack sheet returns to the form with nothing charged', async ({ page }) => {
    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    const verified: string[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201() });
    await stubVerify(page, verified, 'approved');
    await signInLearner(page);

    await page.goto(PAGE_PATH);
    const form = await startCheckout(page, LIVE_AREA.label, LIVE_OFFER, 'full');
    await pressPay(page, form);
    await expect.poll(() => gateway.calls()).toBe(1);
    await expect(page.getByRole('button', { name: /Waiting for Paystack/i })).toBeVisible();

    await gateway.close();
    await expect(page.getByText('Payment closed — nothing was charged. You can try again.')).toBeVisible();
    // Same attempt: the idempotency key survives, so a retry replays the order.
    await pressPay(page, form);
    await expect.poll(() => gateway.calls()).toBe(2);
    expect(enrol[1]?.idempotency).toBe(enrol[0]?.idempotency);
    expect(verified).toEqual([]);
  });

  test('a degraded catalogue reads as its own note, with no card and no CTA', async ({ page, request }) => {
    const up = await request
      .get(`${DEGRADED_BASE_URL}/`)
      .then((r) => r.ok())
      .catch(() => false);
    test.skip(!up, `ACAD-008 degraded case needs the Supabase-less boot of the lane at ${DEGRADED_BASE_URL} (E2E_DEGRADED_BASE_URL)`);

    const gateway = await installPaystackFake(page);
    const enrol: EnrolRequest[] = [];
    await stubApply(page);
    await stubEnrol(page, enrol, { status: 201, body: enrol201() });
    await signInLearner(page);

    await page.goto(`${DEGRADED_BASE_URL}${PAGE_PATH}`);
    await expect(page.getByText('Live enrolment offers are temporarily unavailable.')).toBeVisible();
    await expect(page.locator('[class*="offerCard"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Enrol now/i })).toHaveCount(0);
    expect(enrol).toEqual([]);
    expect(await gateway.calls()).toBe(0);
  });
});
