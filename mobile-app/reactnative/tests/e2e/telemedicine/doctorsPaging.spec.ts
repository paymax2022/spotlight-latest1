import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockPinStatus, seedSession } from '../helpers/auth';
import { users } from '../fixtures/users';
import { mockAmbientRequests, mockModuleVisibility } from '../helpers/common';

/**
 * The telemedicine browse screens must page the doctor catalogue instead of
 * treating the backend's default first 20 rows as the whole list.
 *
 * `GET /api/v1/telemedicine/doctors` answers `{"data": […]}` with no total
 * (backend/internal/telemedicine/handler.go ListDoctors → ginutil.PageParams(c, 20, 0)),
 * so the client's only paging cursor is `offset`, and "this page came back full"
 * is the only signal that another page may exist. These specs pin that contract
 * from the browser side: what the screens SEND, and what they RENDER of it.
 *
 * Everything is route-mocked against the QA fixture user in
 * tests/e2e/fixtures/users.ts — no real account, no live backend.
 */

const TOTAL = 45; // three pages: 20 + 20 + 5, so the short final page is exercised

interface WireDoctor {
  id: string;
  name: string;
  specialty: string;
  bio: string;
  consult_fee_kobo: number;
  rating: number;
  review_count: number;
  experience_years: number;
  is_online: boolean;
  is_available: boolean;
  is_featured: boolean;
}

function wireDoctor(i: number): WireDoctor {
  const n = String(i + 1).padStart(2, '0');
  return {
    id:               `doc-${n}`,
    name:             `Dr Patient ${n}`,
    specialty:        'general',
    bio:              'Consulting from Lagos.',
    consult_fee_kobo: 500_000,
    rating:           Math.round((5 - (i % 10) / 10) * 10) / 10,
    review_count:     40 - i,
    experience_years: 5 + (i % 20),
    is_online:        true,
    is_available:     true,
    is_featured:      false,
  };
}

const CATALOGUE = Array.from({ length: TOTAL }, (_, i) => wireDoctor(i));

/**
 * Serves the catalogue the way the Go handler does — offset slice of `limit`
 * rows, filters applied server-side, no total in the envelope — and records the
 * `limit/offset` each request carried so a spec can assert on the params too.
 */
async function mockDoctorsRoute(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route('**/api/v1/telemedicine/doctors?**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    seen.push(`${q.get('limit')}/${q.get('offset')}/online=${q.get('available_now')}/search=${q.get('search') ?? ''}`);

    let rows = CATALOGUE;
    // handler.go maps available_now to `d.is_online = TRUE` and search to
    // LOWER(name)/LOWER(specialty) LIKE, so the mock honours the same params.
    if (q.get('available_now') === 'true') rows = rows.filter((d) => d.is_online);
    const term = q.get('search');
    if (term) rows = rows.filter((d) => d.name.toLowerCase().includes(term.toLowerCase()));

    const limit  = Number(q.get('limit') ?? 20);
    const offset = Number(q.get('offset') ?? 0);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: rows.slice(offset, offset + limit) }),
    });
  });
  await page.route('**/api/v1/telemedicine/specialties**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  return seen;
}

async function signedInShell(page: Page) {
  // A cold Metro bundle of a route tree takes the better part of a minute, and
  // the trace/video flush happens inside the same budget.
  test.setTimeout(300_000);
  await mockAmbientRequests(page);
  await mockModuleVisibility(page, ['telemedicine']);
  await mockAuth(page, users.funded);
  await mockPinStatus(page, true);
  await seedSession(page, users.funded);
}

// RN-web renders each Text as nested divs, so a text locator can match an
// ancestor as well; `.first()` keeps the assertion on the rendered label.
const onlineLabel = (page: Page) => page.getByText(/^(Showing )?\d+ online$/).first();
const doctorCount = (page: Page) => page.getByText(/^(Showing )?\d+ doctors$/).first();
const cardNamed   = (page: Page, name: string) => page.getByText(name).first();

test.describe('Telemedicine · doctor list paging', () => {
  test('"/services/telemedicine" loads past row 20 with Load more', async ({ page }) => {
    await signedInShell(page);
    const seen = await mockDoctorsRoute(page);

    await page.goto('/services/telemedicine', { waitUntil: 'domcontentloaded' });

    // Page 1 is labelled as a partial window, because a full page came back and
    // the endpoint reports no total — the screen cannot claim there are 45.
    await expect(onlineLabel(page)).toBeVisible({ timeout: 60_000 });
    await expect(onlineLabel(page)).toHaveText('Showing 20 online');
    await expect(cardNamed(page, 'Dr Patient 01')).toBeVisible();
    await expect(cardNamed(page, 'Dr Patient 20')).toBeVisible();
    await expect(page.getByText('Dr Patient 21')).toHaveCount(0);

    const more = page.getByRole('button', { name: 'Load more online doctors' });
    await expect(more).toBeVisible();
    await more.click();
    await expect(onlineLabel(page)).toHaveText('Showing 40 online', { timeout: 30_000 });
    await expect(cardNamed(page, 'Dr Patient 40')).toBeVisible();
    await expect(page.getByText('Dr Patient 41')).toHaveCount(0);

    await more.click();
    // Five rows is a short page, so it is the last one: the button goes away and
    // the count stops hedging with "Showing".
    await expect(onlineLabel(page)).toHaveText('45 online', { timeout: 30_000 });
    await expect(cardNamed(page, 'Dr Patient 45')).toBeVisible();
    await expect(more).toHaveCount(0);

    expect([...new Set(seen)]).toEqual([
      '20/0/online=true/search=',
      '20/20/online=true/search=',
      '20/40/online=true/search=',
    ]);
  });

  test('"…/doctors" pages, and sends its filters to the server', async ({ page }) => {
    await signedInShell(page);
    const seen = await mockDoctorsRoute(page);

    await page.goto('/services/telemedicine/doctors', { waitUntil: 'domcontentloaded' });

    await expect(doctorCount(page)).toBeVisible({ timeout: 60_000 });
    await expect(doctorCount(page)).toHaveText('Showing 20 doctors');

    // Search can no longer happen in memory: the screen holds only the pages it
    // fetched, so the term has to reach Go's c.Query("search").
    const box = page.getByPlaceholder('Search doctors or specialties');
    await box.fill('Patient 4');
    await expect(doctorCount(page)).toHaveText('6 doctors', { timeout: 30_000 });
    await expect(cardNamed(page, 'Dr Patient 40')).toBeVisible();
    await expect(page.getByText('Dr Patient 20')).toHaveCount(0);
    expect(seen.some((s) => s.endsWith('/search=Patient 4'))).toBe(true);

    await box.fill('');
    const more = page.getByRole('button', { name: 'Load more doctors' });
    await expect(more).toBeVisible();
    await more.click();
    await expect(doctorCount(page)).toHaveText('Showing 40 doctors', { timeout: 30_000 });
    await more.click();
    await expect(doctorCount(page)).toHaveText('45 doctors', { timeout: 30_000 });
    await expect(cardNamed(page, 'Dr Patient 45')).toBeVisible();

    const unfiltered = [...new Set(seen.filter((s) => s.endsWith('/search=')))];
    expect(unfiltered).toEqual([
      '20/0/online=null/search=',
      '20/20/online=null/search=',
      '20/40/online=null/search=',
    ]);
  });

  test('"/profile/setup/personal" prefills Contact with the sign-up phone', async ({ page }) => {
    await signedInShell(page);
    // The reported state: the draft stored no phone (the builder renders the
    // field read-only, so it saved empty) and doctor_profiles has none either.
    // The number given at sign-up lives only in user_profiles.phone, which
    // helpers/auth.ts serves as users.funded.phone — "08031234567", un-normalised.
    await page.route('**/api/v1/doctor/profile/draft**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            id:              'prof-1',
            userId:          users.funded.id,
            providerType:    'doctor',
            verification:    'pending',
            isPublished:     false,
            createdAt:       '2026-06-14T00:00:00.000Z',
            updatedAt:       '2026-06-14T00:00:00.000Z',
            feeKobo:         500_000,
            rating:          0,
            reviewCount:     0,
            yearsExperience: 0,
            presence:        'offline',
            timezone:        'Africa/Lagos',
            email:           users.funded.email,
            phone:           null,
            profileDraft:    { draft: { personalInfo: { firstName: '', lastName: '', title: '', email: '', phone: '' } } },
          },
        }),
      });
    });

    await page.goto('/profile/setup/personal', { waitUntil: 'domcontentloaded' });

    // The input shows grouped national digits, so this asserts both that the
    // number arrived in the Contact card and that it was read as a +234 number.
    // (This Playwright build has no getByDisplayValue; the phone input is found
    // by its country sample placeholder.)
    await expect(page.getByPlaceholder('801 234 5678')).toHaveValue('803 123 4567', { timeout: 60_000 });
  });

  test('"/profile/setup/personal" stays empty when the account has no phone', async ({ page }) => {
    await signedInShell(page);
    // Guards the test above from proving nothing: if the card could fill itself
    // from somewhere other than user_profiles.phone it would pass here too. Routes
    // registered later win, so this replaces the row helpers/auth.ts serves.
    await page.route('**/rest/v1/user_profiles**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: users.funded.id, full_name: users.funded.fullName, email: users.funded.email, kyc_status: 'verified' }),
      });
    });
    await page.route('**/api/v1/doctor/profile/draft**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            id: 'prof-1', userId: users.funded.id, providerType: 'doctor', verification: 'pending',
            isPublished: false, createdAt: '2026-06-14T00:00:00.000Z', updatedAt: '2026-06-14T00:00:00.000Z',
            feeKobo: 500_000, rating: 0, reviewCount: 0, yearsExperience: 0, presence: 'offline',
            timezone: 'Africa/Lagos', email: users.funded.email, phone: null,
            profileDraft: { draft: { personalInfo: { firstName: '', lastName: '', title: '', email: '', phone: '' } } },
          },
        }),
      });
    });

    await page.goto('/profile/setup/personal', { waitUntil: 'domcontentloaded' });

    const phone = page.getByPlaceholder('801 234 5678');
    await expect(phone).toBeVisible({ timeout: 60_000 });
    await expect(phone).toHaveValue('');
  });
});
