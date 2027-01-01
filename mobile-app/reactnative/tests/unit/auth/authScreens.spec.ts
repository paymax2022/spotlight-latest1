// The auth screens' contract with the rest of the flow, pinned at the source level.
//
// This repo has no component-render harness for screens (see the note in
// tests/unit/auth/errorMapper.spec.ts's siblings: units test pure modules, Playwright
// tests rendered behaviour). These assertions are the cheap half: they fail immediately
// when a redesign deletes the affordance the backend, the gate, or the e2e suite depends
// on — a consent field that stopped being sent, a route the AuthGate no longer knows is
// public, a checkbox that lost its role.
//
// What they deliberately do NOT claim: that the screens look right, or that ticking a box
// actually unblocks a button. tests/e2e/auth/signup.spec.ts does that in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const src = (rel: string) => fs.readFileSync(path.join(APP, rel), 'utf8');

// Comments on these screens explain the design; matching inside them would let a
// commented-out affordance pass as a live one.
const code = (rel: string) =>
  src(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('the logo on the auth screens is the shipping brand mark, not a placeholder', () => {
  const logo = code('src/components/SpotlightLogo.tsx');
  // assets/images/adaptive-icon.png is the transparent Spotlight "S" the stores ship
  // (committed in #214/#215). The old AuthScreenWrapper drew two nested Views and called
  // it a logo.
  assert.match(logo, /assets\/images\/adaptive-icon\.png/);
  assert.match(logo, /accessibilityLabel=[^\n]*Spotlight/);
  // The e2e suite addresses the mark by this hook; renaming it breaks the browser test.
  assert.match(logo, /testID="spotlight-logo"/);
  assert.doesNotMatch(code('src/components/AuthScreenWrapper.tsx'), /logoInner/, 'placeholder logo Views are still on the auth shell');
  // The kit lockup, not a bare mark: `.logo` pairs the artwork with the word at -1.3px (styles.css:145).
  assert.match(code('src/components/AuthScreenWrapper.tsx'), /<KitLogo/);
  // …and the lockup still draws the shipping mark, so the testID and the accessibilityLabel above —
  // which the e2e suite addresses — stay reachable through it.
  assert.match(code('src/components/welcome/KitLogo.tsx'), /<SpotlightLogo/);
});

test('the splash hands over to the welcome screen and says Spotlight', () => {
  const splash = code('app/index.tsx');
  assert.match(splash, /router\.replace\('\/welcome'\)/);
  assert.match(splash, /<KitLogo/);
  assert.doesNotMatch(splash, /Paymax/, 'the super-app is Spotlight; the splash named the wrong brand');
});

test('the onboarding carousel ends at the welcome screen', () => {
  assert.match(code('app/onboarding.tsx'), /'\/welcome'/);
});

test('the welcome screen offers the three things a visitor can do, and no social login', () => {
  const welcome = code('app/welcome.tsx');
  assert.match(welcome, /\/\(auth\)\/signup/);
  assert.match(welcome, /\/\(auth\)\/login/);
  assert.match(welcome, /\/onboarding/);
  assert.match(welcome, /\/legal\/terms/);
  assert.match(welcome, /\/legal\/privacy/);
  assert.doesNotMatch(welcome, /Google|Apple|Facebook/i);
});

test('sign-up collects email and phone before the password', () => {
  const signup = code('app/(auth)/signup.tsx');
  const at = (needle: RegExp) => signup.search(needle);
  // The rendered tag, not the identifier: a bare /PhoneNumberInput/ is satisfied by an
  // unused import while the field itself is a plain text box or missing entirely.
  const email    = at(/<KitField\s+label="Email address"/);
  // `tone="welcome"` is the opt-in that gives the dial its kit geometry; without it the phone row
  // keeps the app-wide blue pill and the redesign is incomplete on the field that matters most.
  const phone    = at(/<PhoneNumberInput\s+tone="welcome"\s+label="Phone number"/);
  const password = at(/<KitField\s+label="Password"/);
  assert.ok(email > 0 && phone > 0 && password > 0, 'all three fields are on the form');
  assert.ok(email < password, 'email comes before the password');
  assert.ok(phone < password, 'phone comes before the password');
  // The stored value is E.164 — the same shape the backend's NormalizePhone resolves at
  // sign-in, so an account can always be found by the number it was created with.
  assert.match(signup, /onChange=\{\(\{ e164, nsn \}\) => field\.onChange\(e164 \|\| nsn\)\}/);
});

test('sign-up gates submission on the Terms tick and records both choices', () => {
  const signup = code('app/(auth)/signup.tsx');
  assert.match(signup, /acceptsTerms/, 'the Terms choice is not sent to the backend');
  assert.match(signup, /marketingOptIn/, 'the promotional-offer choice is not sent to the backend');
  // The tick must block the action, not merely decorate it: an unchecked box that still
  // registers is an unprovable consent. Validated in the schema rather than in the submit
  // handler, so a keyboard Enter cannot walk around it.
  assert.match(signup, /acceptsTerms:\s*z\.boolean\(\)\.refine/, 'the Terms tick is not a validation requirement');
  // tests/e2e/auth/signup.spec.ts asserts this sentence verbatim in the browser.
  assert.match(signup, /'Accept the Terms & Conditions to continue'/, 'the tick error copy moved');
  // …and the marketing choice must NOT be one. Bundling it makes the Terms acceptance
  // coerced and the opt-in worthless.
  assert.match(signup, /marketingOptIn:\s*z\.boolean\(\),/, 'the promotional offer is required');
  // Both rows render through the kit control, inside the block that owns `.consent`'s rhythm. Each
  // is named by its testID because `<KitConsent` is also the prefix of `<KitConsentBlock`, so a
  // count of the tag alone would pass with one row missing.
  assert.match(signup, /<KitConsentBlock[\s\S]*testID="signup-terms"[\s\S]*testID="signup-marketing"/);
  assert.match(signup, /\/legal\/terms/, 'the Terms label does not open the document');
  assert.match(signup, /\/legal\/privacy/, 'the Privacy link does not open the document');
});

test('neither auth screen offers a social login it cannot complete', () => {
  for (const rel of ['app/(auth)/signup.tsx', 'app/(auth)/login.tsx', 'app/welcome.tsx']) {
    assert.doesNotMatch(code(rel), /\bGoogle\b|\bApple\b|\bFacebook\b/, `${rel}: social sign-in wording survived`);
  }
});

test('the consent control is a checkbox a screen reader and the browser can see', () => {
  const toggle = code('src/components/ConsentToggle.tsx');
  assert.match(toggle, /accessibilityRole="checkbox"/);
  assert.match(toggle, /accessibilityState=\{\{ checked/);
  assert.match(toggle, /onPress=\{\(\) => onToggle\(!checked\)\}/, 'tapping the box does not change its state');
  // A red box with no sentence is not an explanation: the reason has to be readable text,
  // and the role="checkbox" alone cannot carry it.
  assert.match(toggle, /error \?\s*\(\s*<Text/, 'the validation reason is never shown as text');
});

test('the kit consent row keeps the same contract with the box drawn differently', () => {
  const row = code('src/components/welcome/KitConsent.tsx');
  assert.match(row, /accessibilityRole="checkbox"/);
  assert.match(row, /accessibilityState=\{\{ checked \}\}/);
  assert.match(row, /onPress=\{toggle\}/, 'tapping the box does not change its state');
  assert.match(row, /error \?\s*\(\s*<Text/, 'the validation reason is never shown as text');
  // The kit's sentence is split into spans (the document links live inside it), so the box needs the
  // whole sentence as its accessible name or it announces "checkbox, not checked" and nothing else.
  assert.match(row, /accessibilityLabel=\{name\}/);
  assert.match(row, /accessibilityLabel \?\? \(typeof label === 'string' \? label : undefined\)/);
  // Reading a document must never tick the box. The kit's row is a <label>, where any click inside it
  // toggles; here the toggling Pressable closes before the sentence starts, so a link in that
  // sentence can only navigate. Proof in the browser: signup.spec.ts "reading the Terms does not tick".
  assert.match(row, /<\/Pressable>\s*<Text style=\{\[styles\.label/);
});

test('the pre-auth surface draws with kit tokens and none of the shared controls', () => {
  // The blast-radius rule: PrimaryButton (931 importers), TextInputField (305) and ConsentToggle
  // (also app/health/consent) are left alone. If one reappears here the redesign is only half done —
  // and if a kit file starts importing the app theme, the tokens stop being the source of truth.
  const surfaces = [
    'src/components/AuthScreenWrapper.tsx',
    'src/components/welcome/KitButton.tsx',
    'src/components/welcome/KitField.tsx',
    'src/components/welcome/KitCode.tsx',
    'src/components/welcome/KitConsent.tsx',
    'src/components/welcome/KitDone.tsx',
    'src/components/welcome/KitLink.tsx',
    'src/components/LegalDocument.tsx',
    'app/(auth)/signup.tsx',
    'app/(auth)/login.tsx',
    'app/(auth)/verify-otp.tsx',
    'app/(auth)/forgot-password.tsx',
    'app/(auth)/reset-code.tsx',
    'app/(auth)/reset-password.tsx',
    'app/legal/[doc].tsx',
    'app/welcome.tsx',
    'app/index.tsx',
  ];
  for (const rel of surfaces) {
    const body = code(rel);
    assert.doesNotMatch(body, /<PrimaryButton|<TextInputField|<ConsentToggle/, `${rel}: a shared control is still on the pre-auth path`);
    assert.doesNotMatch(body, /\bColors\.|\bSpacing\.|\bTypography\./, `${rel}: styles a hard-coded value instead of a welcomeKit token`);
  }
});

test('the pre-auth surface asks for no typeface the app does not ship', () => {
  // There used to be a second font loader here: src/lib/welcomeFonts.ts pulled two Manrope cuts from
  // @expo-google-fonts/manrope and every kit shell called useWelcomeFonts() so the download started on
  // mount. It is gone because the screens no longer ask for Manrope — the family is the app's own, and
  // app/_layout.tsx gates the entire tree on useBrandFonts() returning (line 231: `if (!fontsReady)
  // return null`), so 400/500/600/700 exist before any route under it renders. Re-adding a loader here
  // would buy a re-render and ~196 KB of TTFs for a face nothing draws, and would be the tell that the
  // pre-auth screens have drifted back into looking like a different product than the home grid.
  const files = [
    'src/constants/welcomeKit.ts',
    'src/components/AuthScreenWrapper.tsx',
    'src/components/PhoneNumberInput.tsx',
    'src/components/welcome/KitButton.tsx',
    'src/components/welcome/KitCode.tsx',
    'src/components/welcome/KitDone.tsx',
    'app/index.tsx',
    'app/welcome.tsx',
    'app/legal/[doc].tsx',
  ];
  for (const rel of files) {
    // code() strips comments, which is where the handoff's own typeface is legitimately named.
    assert.doesNotMatch(code(rel), /manrope|welcomeFonts/i, `${rel} still requests the kit's typeface`);
  }
  assert.equal(fs.existsSync(path.join(APP, 'src/lib/welcomeFonts.ts')), false, 'welcomeFonts.ts came back');
  assert.doesNotMatch(src('package.json'), /@expo-google-fonts\/manrope/, 'the Manrope package is still a dependency');
  assert.doesNotMatch(src('package-lock.json'), /@expo-google-fonts\/manrope/, 'the lockfile still carries Manrope');
  // The gate this all rests on. Without it the pre-auth screens are back to racing a download.
  const layout = code('app/_layout.tsx');
  assert.match(layout, /const fontsReady = useBrandFonts\(\);/, 'the root stopped asking for the brand faces');
  assert.match(layout, /if \(!fontsReady\) return null;/, 'the root no longer waits on them before it paints');
  assert.match(code('src/constants/welcomeKit.ts'), /BRAND_FONT_FAMILIES\['400'\]/, 'the kit tokens no longer take the family from the app theme');
});

test('the legal modal is a route the AuthGate knows is public', () => {
  const layout = code('app/_layout.tsx');
  assert.match(layout, /<Stack\.Screen name="welcome" \/>/);
  assert.match(layout, /<Stack\.Screen name="legal\/\[doc\]" options=\{\{ presentation: 'modal' \}\} \/>/);
  // The gate must ASK the classifier who is exempt. An inline list is how the next public
  // screen gets bounced to sign-in the week it ships — and importing the helper while
  // computing something else is exactly the hole a name-only match cannot see.
  assert.match(layout, /const inPreAuth = isPreAuthRoute\(segments, pathname\);/, 'the gate stopped consulting the route classifier');
  assert.match(layout, /if \(!user && !inAuth && !inPreAuth\)/, 'the signed-out redirect no longer honours the exemption');
  // A signed-in reader is bounced from the landing screens ONLY. Widen that to the whole
  // pre-auth set and opening the Terms from Settings throws you back to the home grid.
  assert.match(layout, /if \(user && inLanding\)/);
  assert.doesNotMatch(layout, /if \(user && inPreAuth\)/, 'signed-in users are bounced out of the legal modal');
});

test('the legal renderer turns ** emphasis into bold runs', () => {
  const view = code('src/components/LegalDocument.tsx');
  assert.match(view, /split\(['"]\*\*['"]\)/, 'emphasis markers would print literally');
  assert.match(view, /fontFamily|fontWeight/, 'bold runs are styled');
});

test('the consent fields reach the API layer and the store', () => {
  const api = code('src/api/auth.api.ts');
  // The request BODY, not the payload interface. `acceptsTerms: boolean` in the parameter
  // type satisfies a bare identifier match while the field is quietly left out of the POST
  // — which is the failure mode that matters, because Go reads an absent field the same way
  // it reads a declined one and the consent ledger would record nothing.
  assert.match(api, /acceptsTerms:\s*payload\.acceptsTerms,/, 'the Terms choice is not sent to the backend');
  assert.match(api, /marketingOptIn:\s*payload\.marketingOptIn,/, 'the promotional-offer choice is not sent to the backend');
  const store = code('src/store/authStore.ts');
  assert.match(store, /acceptsTerms:\s*boolean/, 'the store signature lost the Terms choice');
  assert.match(store, /marketingOptIn:\s*boolean/, 'the store signature lost the promotional-offer choice');
});
