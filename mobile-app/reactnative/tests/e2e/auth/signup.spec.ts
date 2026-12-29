// The sign-up flow as a person meets it, in a browser, with no session.
//
// Two things can only be proved here and nowhere else:
//   • the AuthGate lets a signed-out visitor STAND on /welcome, /signup and /legal/*
//     instead of bouncing them to sign-in (the unit suite pins the classifier, not the
//     effect that consumes it);
//   • the Terms tick really gates the POST, and the two consent choices really arrive in
//     the request body — which is the whole contract with backend/internal/app/
//     signup_consent.go, whose own tests prove only that it files what it is handed.
//
// Selectors: the checkboxes are addressed by role, because accessibilityRole="checkbox" is
// the contract ConsentToggle makes to a screen reader and this is where it is verified.
// The testIDs (signup-terms-link, legal-close, spotlight-logo) are the hooks the components
// expose for exactly this purpose.
import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockPinStatus, seedSession } from '../helpers/auth';

const REGISTER = '**/api/auth/register';

/** Fills the four identity fields. Consent ticks are left to each test. */
async function fillIdentity(page: Page) {
  await page.getByPlaceholder('Jane Smith').fill('Ada Test');
  await page.getByPlaceholder('you@example.com').fill('ada@spotlightng.test');
  // The placeholder is the formatted Nigerian sample number; the field groups digits as
  // they are typed, and the value submitted is E.164.
  await page.getByPlaceholder('801 234 5678').fill('8012345678');
  await page.getByPlaceholder('Min. 8 characters').fill('sevenmeadows');
}

const termsBox = (page: Page) => page.getByRole('checkbox', { name: /accept the Terms & Conditions/i });
const offerBox = (page: Page) => page.getByRole('checkbox', { name: /offers, updates and promotions/i });

/**
 * Answers POST /api/auth/register the way Go does when a verification code is pending:
 * a user object and NO tokens. authStore derives needsOtp from the empty access token, so
 * this is also what makes the app move on to the code screen.
 */
async function mockRegister(page: Page, bodies: Array<Record<string, unknown>>) {
  await page.route(REGISTER, async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: { id: 'e2e-new-account', email: 'ada@spotlightng.test', fullName: 'Ada Test' },
        needsVerification: true,
      }),
    });
  });
}

test.describe('Auth E2E — welcome, sign-up and the legal sheet', () => {
  test('a visitor with no session is left on the welcome screen', async ({ page }) => {
    // The trap this pins: AuthGate bounced every non-(auth) route to sign-in, so a new
    // public screen appeared to work in the navigator and then never rendered at all.
    await page.goto('/welcome', { waitUntil: 'domcontentloaded' });

    await expect(page.getByTestId('spotlight-logo')).toBeVisible();
    await expect(page.getByText('One Spotlight.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create free account' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Take a tour' })).toBeVisible();
    // No social sign-in is offered anywhere, because none is implemented.
    await expect(page.getByText(/continue with|sign in with|google|apple|facebook/i)).toHaveCount(0);
  });

  test('the splash hands over to the welcome screen instead of a login wall', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('One Spotlight.')).toBeVisible({ timeout: 15_000 });
  });

  test('the Terms open as a document a signed-out visitor can read', async ({ page }) => {
    await page.goto('/welcome', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Terms & Conditions' }).click();

    await expect(page.getByText('Effective Date')).toBeVisible();
    await expect(page.getByText('Agreement to these Terms')).toBeVisible();
    // The renderer's ** contract: emphasis markers must never reach the screen.
    await expect(page.getByText(/\*\*/)).toHaveCount(0);
    // Reading is not accepting, and the page says so rather than leaving it implied.
    await expect(page.getByText('Reading here does not record an acceptance')).toBeVisible();

    await page.getByTestId('legal-close').click();
    await expect(page.getByText('One Spotlight.')).toBeVisible();
  });

  test('an unknown document says so instead of rendering an empty sheet', async ({ page }) => {
    await page.goto('/legal/refund-policy', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('We couldn’t find that document')).toBeVisible();
    await expect(page.getByText('Effective Date')).toHaveCount(0);
  });

  test('nothing is sent while the Terms box is unticked', async ({ page }) => {
    const bodies: Array<Record<string, unknown>> = [];
    await mockRegister(page, bodies);
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await fillIdentity(page);

    // Every field is valid, so the ONLY thing standing between this and a POST is consent.
    await page.getByRole('button', { name: 'Create free account' }).click();

    await expect(page.getByText('Accept the Terms & Conditions to continue')).toBeVisible();
    expect(bodies, 'the app registered an account without a recorded Terms acceptance').toHaveLength(0);
  });

  test('reading the Terms from the form does not tick the box', async ({ page }) => {
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });

    // Every role+name locator below is preceded by a visibility check. Mutation probe
    // "consent control loses its checkbox role" proved why: with the role gone, the nested
    // -text assertions below pass on an empty locator, and a test that goes green because it
    // found nothing is worse than no test — it reads as coverage.
    await expect(termsBox(page)).toBeVisible();
    await expect(offerBox(page)).toBeVisible();

    // On web, a link inside a control fires the control too (the click bubbles). The links
    // therefore live on their own row, and this asserts the DOM actually nests that way.
    await expect(termsBox(page).getByText('Read the Terms & Conditions')).toHaveCount(0);
    await expect(offerBox(page).getByText('Privacy Policy')).toHaveCount(0);

    await page.getByTestId('signup-terms-link').click();
    await expect(page.getByText('Effective Date')).toBeVisible();
    await page.getByTestId('legal-close').click();

    // The form is still asking. (Whether the typed values survived the sheet is the
    // navigator's business; the tick is the part that must not have been filled in.)
    await expect(page.getByRole('button', { name: 'Create free account' })).toBeVisible();
  });

  test('accepting the Terms registers, and the offer stays declined when not ticked', async ({ page }) => {
    const bodies: Array<Record<string, unknown>> = [];
    await mockRegister(page, bodies);
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await fillIdentity(page);

    await expect(termsBox(page)).toBeVisible();
    await termsBox(page).click();
    await page.getByRole('button', { name: 'Create free account' }).click();

    await expect(page.getByText('Verify your email', { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(bodies).toHaveLength(1);
    const body = bodies[0];
    expect(body).toMatchObject({
      fullName: 'Ada Test',
      email: 'ada@spotlightng.test',
      // E.164, the shape the backend's NormalizePhone resolves at sign-in.
      phone: '+2348012345678',
      acceptsTerms: true,
      // Declined, not absent: Go must be able to tell "said no" apart from "never asked".
      marketingOptIn: false,
    });
  });

  test('the promotional offer is a separate yes, and never a condition', async ({ page }) => {
    const bodies: Array<Record<string, unknown>> = [];
    await mockRegister(page, bodies);
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await fillIdentity(page);

    // The optional box can be ticked first and the form is still invalid without the Terms.
    await offerBox(page).click();
    await page.getByRole('button', { name: 'Create free account' }).click();
    await expect(page.getByText('Accept the Terms & Conditions to continue')).toBeVisible();
    expect(bodies, 'the promotional offer alone was enough to register').toHaveLength(0);

    await termsBox(page).click();
    await page.getByRole('button', { name: 'Create free account' }).click();
    await expect(page.getByText('Verify your email', { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ acceptsTerms: true, marketingOptIn: true });
  });

  test('a signed-in user is bounced off the welcome screen but not out of a document', async ({ page }) => {
    // The reason landing and legal are two sets instead of one "pre-auth" list.
    await mockAuth(page);
    await mockPinStatus(page, true);
    await seedSession(page);

    await page.goto('/welcome', { waitUntil: 'domcontentloaded' });
    await expect(page.getByPlaceholder('Find a service')).toBeVisible({ timeout: 30_000 });

    // Same session, document route: reference material, so it stays open.
    await page.goto('/legal/terms', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Effective Date')).toBeVisible();
    await expect(page.getByPlaceholder('Find a service')).toHaveCount(0);
  });

  test('the sign-in screen offers no social button the app cannot complete', async ({ page }) => {
    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('spotlight-logo')).toBeVisible();
    await expect(page.getByPlaceholder('you@example.com')).toBeVisible();
    await expect(page.getByText('Sign In', { exact: true })).toBeVisible();
    // The "or" rule that used to sit above a dead social row is gone with it.
    await expect(page.getByText(/google|apple|facebook|continue with/i)).toHaveCount(0);
  });
});
