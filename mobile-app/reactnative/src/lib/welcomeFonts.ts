// Manrope — the typeface the Spotlight Welcome Kit sets its pre-auth screens in.
//
// The kit ships exactly two cuts (`README.md`: "Manrope is the interface typeface"), and
// `styles.css` only ever declares weight 400 and 700; emphasis is a colour change
// (`em{font-style:normal;color:var(--brand)}`), not a third weight. So this loads two faces and
// no more.
//
// WHY THIS DOES NOT GATE BOOT, UNLIKE src/lib/brandFonts.ts
// `brandFonts.ts` blocks the first paint because Plus Jakarta Sans is the whole app's face.
// These two files are 196,000 B (98,004 + 97,996, measured from the installed package), which on
// the 1.6 Mbps figure in docs/performance/PERFORMANCE_AUDIT.md §3 is roughly a second of extra
// time before a user sees anything at all — and Manrope is only needed by the splash, welcome,
// sign-up, sign-in and legal sheet. So the splash starts the download on mount (its own 1200 ms
// hand-off covers most of it) and the kit screens re-render through useWelcomeFonts() when it
// lands. Between the two, `fontFamily` names an unregistered family, which React Native answers
// with the system font — the documented safe fallback in src/constants/tokens.ts — and every
// style still carries fontWeight, so nothing is unreadable for those few hundred milliseconds.
//
// DEEP PER-WEIGHT IMPORTS, for the reason recorded in brandFonts.ts: the package root requires
// all seven cuts, Metro does not tree-shake, and five of them are unused here.
//
// License: MIT AND OFL-1.1 (see node_modules/@expo-google-fonts/manrope/LICENSE_FONT, the same
// arrangement as the already-shipped @expo-google-fonts/plus-jakarta-sans).
import { useEffect, useState } from 'react';
import { loadAsync } from 'expo-font';
import { Manrope_400Regular } from '@expo-google-fonts/manrope/400Regular';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';

/** Keys are the family names KitFont / KitType reference, so one map registers both. */
const FACES = { Manrope_400Regular, Manrope_700Bold };

let started: Promise<void> | null = null;
let complete = false;

/**
 * Begin loading Manrope. Idempotent: the promise is held, so every kit screen and every remount
 * under StrictMode awaits the same download. A failure is remembered as "done" rather than
 * retried — the fallback is the system font, and re-fetching 196 kB on a bad connection on each
 * screen change is worse than the fallback.
 */
export function preloadWelcomeFonts(): Promise<void> {
  if (!started) {
    started = loadAsync(FACES)
      .then(() => {
        complete = true;
      })
      .catch(() => {
        complete = true;
      });
  }
  return started;
}

/**
 * True once Manrope is registered (or the attempt failed). Kit screens call this so they
 * re-render when the faces arrive; nothing should wait on it to decide whether to paint.
 */
export function useWelcomeFonts(): boolean {
  const [loaded, setLoaded] = useState(complete);

  useEffect(() => {
    if (complete) return;
    let alive = true;
    preloadWelcomeFonts().then(() => {
      if (alive) setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  return loaded;
}
