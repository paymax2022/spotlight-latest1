# Spotlight Welcome Kit — reference copy

`kit-styles.css` is a verbatim copy of `styles.css` from the **Spotlight_Welcome_Kit** handoff
folder, taken on 2026-12-29. Nothing in the app imports or executes it.

    sha256 styles.css  f13d63cbc02c7907165f1f97965453378c98a4b10252abdbb8f2882c4880503d
    sha256 app.js      637fe0549125fe5eca937ee60d79c16b58dc62adbfb80484ec87ceb9430c167d

## Why it is here

The pre-auth redesign (`app/index.tsx`, `app/welcome.tsx`, `app/(auth)/*`, `app/legal/[doc].tsx`)
copies its colours, type scale, geometry and motion from **concept 4 "Signature"** of that kit.
Every number the app uses lives in `src/constants/welcomeKit.ts` with the stylesheet rule quoted
above it, so a designer can check a value without the handoff folder on disk.

`tests/unit/auth/welcomeKit.spec.ts` parses this file and asserts the tokens still agree with it.
Without the copy checked in, that test could only compare a constant with itself.

## What the app does NOT take from the kit

- The four-point mark. `README.md` calls it pre-final artwork; the app keeps `SpotlightLogo`.
- `app.js` demo furniture: the concept switcher, the theme toggle, "Fill sample details",
  "Use demo code 426 819", and the "Interactive demo · Use fictional details only" note. `QA.md`
  asks for these to be removed in a shipping build.
- Phone *or* Email `.tabs`. Spotlight registers both an email address and a phone number, so
  `app/(auth)/signup.tsx` renders two `.field`s with the kit's own field geometry.
- The `#phone.dark` palette (line 17) and the other concepts' overrides (lines 86-123): the app
  ships the default purple theme only, with no toggle.

## Updating it

Replace the file only when a new kit handoff arrives, then run
`npx tsx --test tests/unit/auth/welcomeKit.spec.ts` and fix `welcomeKit.ts` to match. Re-record the
hash above. `assets/images/welcome/{life,events}.webp` are the kit's own photography sprites and
must be replaced in the same commit if the sheet layout changes — `KitSheet` in `welcomeKit.ts`
encodes the cell grid.
