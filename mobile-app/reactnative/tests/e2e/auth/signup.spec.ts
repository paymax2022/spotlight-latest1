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

  test('the dial states the calling code once', async ({ page }) => {
    // Found in the visual pass rather than by any locator: src/lib/phone/phone.ts keeps the plus
    // inside the value ("+234"), and the kit's `.dial` label prefixed another one, so the field read
    // "++234". Nothing that matches the number entry can see the prefix, and the screen is the one a
    // new member reads most.
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });

    const dial = page.getByTestId('signup-phone-country');
    await expect(dial).toBeVisible();
    await expect(dial).toContainText('+234');
    await expect(dial).not.toContainText('++');
  });

  /**
   * Counts the glass circle of styles.css:71 (`.topline .round{background:#18132154;
   * border:1px solid #ffffff56}`) on the rendered page. Both halves are required because the
   * token pair is what makes that circle recognisable, and it is the only place in the app
   * besides the welcome screen's round buttons that uses it — so on a form screen, a hit is
   * either a real back control or a placeholder wearing its chrome.
   */
  const glassCircles = (page: Page) =>
    page.evaluate(() => {
      // `*` rather than `div`: react-native-web renders a Pressable that has an onPress as a
      // `<button>`, so a div-only scan sees the placeholder ring on /login and misses the real
      // control on /signup — which is the wrong way round for a test whose first half exists to
      // prove the scan can find a circle at all. Indexed loop, not for-of: this tsconfig's DOM lib
      // omits dom.iterable, so NodeListOf has no Symbol.iterator (TS2488).
      const nodes = document.querySelectorAll('*');
      let hits = 0;
      for (let i = 0; i < nodes.length; i += 1) {
        const cs = getComputedStyle(nodes[i]);
        if (cs.backgroundColor === 'rgba(24, 19, 33, 0.33)' && parseFloat(cs.borderTopWidth) > 0) hits += 1;
      }
      return hits;
    });

  test('the header paints a glass circle only where it is a button', async ({ page }) => {
    // AuthScreenWrapper draws the kit's `wrap()` topline, and the kit gives every form screen a
    // back chevron because its prototype only ever pushes. This app cannot: every real arrival at
    // /login is a router.replace — sign-out (app/fx/settings, app/(tabs)/profile), the session
    // expiry in app/_layout.tsx:161, the AuthGate states — so a chevron there returns the person to
    // the protected screen that sent them away, which bounces them straight forward again. Login
    // therefore passes no showBack. What it must not do is keep the button's ring without the
    // button: an empty glass circle reads as a control that is merely slow.
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('auth-back')).toBeVisible();
    // Counted here first so the login assertion below cannot pass by finding nothing.
    expect(await glassCircles(page), 'the back button lost the glass chrome the kit gives it').toBe(1);

    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Welcome back.')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('auth-back')).toHaveCount(0);
    expect(await glassCircles(page), 'the sign-in header paints an empty circle where there is no back button').toBe(0);
  });

  test('the pre-auth screens carry no floating home-menu button', async ({ page }) => {
    // app/_layout.tsx:307 mounts <HomeMenuHost/>, which paints a white 40px hamburger at
    // `top: insets.top + 52, right: 20` on every route src/components/HomeMenu.tsx does not
    // suppress. Found in the visual pass: it landed on the top-right of the welcome hero — over the
    // collage, next to nothing, and offering "Main home" to a person who has no account — and again
    // on the Terms sheet, beside the sheet's own close control. The kit draws neither.
    //
    // The route is addressed by its accessible name rather than a testID because the button is not
    // this redesign's control to name; the assertion is that it is absent.
    const menu = (page: Page) => page.getByRole('button', { name: 'Open navigation menu' });

    await page.goto('/welcome', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('One Spotlight.')).toBeVisible({ timeout: 30_000 });
    await expect(menu(page)).toHaveCount(0);

    await page.goto('/legal/terms', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Effective Date')).toBeVisible({ timeout: 30_000 });
    await expect(menu(page)).toHaveCount(0);
  });

  test('reading the Terms from the form does not tick the box', async ({ page }) => {
    const bodies: Array<Record<string, unknown>> = [];
    await mockRegister(page, bodies);
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });

    // Every role+name locator below is preceded by a visibility check. Mutation probe
    // "consent control loses its checkbox role" proved why: with the role gone, the nested
    // -text assertions below pass on an empty locator, and a test that goes green because it
    // found nothing is worse than no test — it reads as coverage.
    await expect(termsBox(page)).toBeVisible();
    await expect(offerBox(page)).toBeVisible();

    // On web, a link inside a control fires the control too (the click bubbles). The kit does nest
    // its links inside the consent sentence, so what has to be proved is the other half: that the
    // sentence is a *sibling* of the box, and neither document link sits inside either checkbox.
    //
    // aria-checked is deliberately not asserted. KitConsent sets accessibilityState={{checked}},
    // and react-native-web 0.21 forwards only the flat `accessibilityChecked` prop into
    // createDOMProps (modules/createDOMProps/index.js:168), so toBeChecked() would compare an
    // attribute the build never renders — green for the wrong reason, twice over.
    await expect(termsBox(page).getByTestId('signup-terms-link')).toHaveCount(0);
    await expect(termsBox(page).getByTestId('signup-privacy-link')).toHaveCount(0);
    await expect(offerBox(page).getByTestId('signup-terms-link')).toHaveCount(0);

    // Identity filled first, so the acceptance tick is the only thing between this press and a real
    // register call. That makes "the box is still unticked" observable as behaviour rather than as an
    // ARIA property: reading the document must leave the form still refusing to submit.
    await fillIdentity(page);
    await page.getByTestId('signup-terms-link').click();
    await expect(page.getByText('Effective Date')).toBeVisible();
    await page.getByTestId('legal-close').click();

    await page.getByRole('button', { name: 'Create free account' }).click();
    // (Whether the typed values survived the sheet is the navigator's business; either way the Terms
    // error is the one that proves the tick never happened.)
    await expect(page.getByText('Accept the Terms & Conditions to continue')).toBeVisible();
    expect(bodies, 'opening the Terms from the form ticked the acceptance box').toHaveLength(0);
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
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    // The "or" rule that used to sit above a dead social row is gone with it.
    await expect(page.getByText(/google|apple|facebook|continue with/i)).toHaveCount(0);
  });

  test('the welcome screen really paints in the app’s own face', async ({ page }) => {
    // The pre-auth screens are built to the kit but set in the product’s typeface:
    // src/constants/welcomeKit.ts takes KitFont from BRAND_FONT_FAMILIES, src/lib/brandFonts.ts hands
    // expo-font the per-weight files, and app/_layout.tsx holds the first paint until they resolve.
    // None of that proves a browser ever got the bytes. On web each face becomes an injected
    // `@font-face{font-family:"PlusJakartaSans_700Bold";src:url(...)}` plus a FontFaceSet entry, and the
    // failure mode is silent and total: loadAsync rejects, the gate counts that as ready, and every
    // pre-auth screen renders in the system font while the tokens still name a face nobody loaded —
    // which is how a redesign of one app ends up looking like two. A unit test cannot see it, because
    // what would have to be caught is a network response: Metro serves node_modules fonts through
    // /assets/?unstable_path=..., and an asset route that stops recognising them yields HTML (200, the
    // app shell) where a font belongs.
    await page.goto('/welcome', { waitUntil: 'domcontentloaded' });

    // exact, because the title's ancestor divs contain the same words; first, because that ancestor
    // chain is exactly what react-native-web renders, so a plain locator would be ambiguous.
    const hero = page.getByText('One Spotlight.', { exact: true }).first();
    await expect(hero).toBeVisible({ timeout: 30_000 });

    const asked = await hero.evaluate((node) => {
      const cs = getComputedStyle(node);
      return {
        // KitType.heroTitle names the bold cut. This proves the token reached the DOM — not that a
        // face answers to it, which is what the status poll and the metrics below are for.
        family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
        weight: cs.fontWeight,
      };
    });

    // document.fonts.check() is deliberately absent here. It was the first version of this assertion
    // and it passed against a build whose bold face was a .webp photo, which is check()'s contract
    // rather than a fluke: it answers whether the text can be painted with the fonts available, and an
    // unknown family hands the glyphs to the fallback, which is always available. Measured on that
    // build, the blunter truth was that expo-font emits no @font-face for a non-font asset at all, so
    // the family never entered the font set. load() resolves with the faces matching the requested
    // family, so an absent family reads "no-face", a failed one "error" or "load-rejected", and only a
    // decoded font reads "loaded". The poll exists because expo-font requests the faces from an effect,
    // so on a cold Metro a face can still be "loading" the moment the hero paints;
    // document.fonts.ready would not settle that, since it resolves ahead of a face requested later.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const read = async (shorthand: string) => {
              try {
                const list = await document.fonts.load(shorthand);
                return list.map((face) => face.status).join('+') || 'no-face';
              } catch {
                return 'load-rejected';
              }
            };
            return {
              bold: await read('700 40px "PlusJakartaSans_700Bold"'),
              regular: await read('400 16px "PlusJakartaSans_400Regular"'),
            };
          }),
        { timeout: 15_000, message: 'a brand cut never reached the browser as a loaded font' },
      )
      .toEqual({ bold: 'loaded', regular: 'loaded' });

    // Status alone is a state read, so the same claim is tested behaviourally: a family the browser
    // cannot render resolves through to the last-resort font, and the span below then measures the
    // width of the default face. Two different typefaces of different design do not set a 30-character
    // string to the same pixel width, so equality means the declared family is not on screen.
    const metrics = await page.evaluate(() => {
      const probe = 'Spotlight 12890 quip fjord Wizard';
      const width = (font: string) => {
        const s = document.createElement('span');
        s.textContent = probe;
        s.style.cssText = `position:absolute;left:-9999px;white-space:nowrap;font:${font}`;
        document.body.appendChild(s);
        const w = s.getBoundingClientRect().width;
        s.remove();
        return w;
      };
      return { brand: width('700 40px "PlusJakartaSans_700Bold"'), fallback: width('700 40px sans-serif') };
    });

    expect(asked.family, 'the hero is not styled with the bold brand cut the kit token names').toBe('PlusJakartaSans_700Bold');
    expect(asked.weight, 'the hero does not render at the 700 weight the kit sets').toBe('700');
    expect(metrics.brand, 'the brand 700 measures the same as the fallback font: it is not the face on screen').not.toBe(
      metrics.fallback,
    );
  });
});
