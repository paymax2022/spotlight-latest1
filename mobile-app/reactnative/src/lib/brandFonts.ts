// Loads Plus Jakarta Sans (the design-system font) via @expo-google-fonts.
//
// Two deliberate choices here, both measured (docs/performance/PERFORMANCE_AUDIT.md §3, §4):
//
// 1. DEEP PER-WEIGHT IMPORTS. The package root (`index.js`) `require`s all 14
//    weight files — including every Italic and the 200/300 cuts — at module scope,
//    and Metro does not tree-shake, so `import { useFonts } from '…/plus-jakarta-sans'`
//    emitted 14 TTF assets (1,342,944 B) into the export (counted in /tmp/perf-base
//    on 2026-12-16; the package ships exactly 14 `.ttf` files). Each weight has its
//    own directory module, so the graph now holds only the faces this app can render
//    — 5 files / 473,952 B in the fixed export.
//
// 2. FOUR EAGER, ONE BACKGROUND. `app/_layout.tsx` gates the first paint on this
//    hook, so every eager weight is a render-blocking download on a simulated
//    1.6 Mbps link (~90 kB ≈ 0.5 s each). The boot routes need exactly these:
//    `/` renders bodyMd/caption (400); `/onboarding` uses 400/600/700;
//    `/login` uses 400/500/600. 800ExtraBold appears only in `Typography.displayLg`
//    on marketing screens, which are never the first frame, so it loads right after
//    mount and its `fontWeight: '800'` in tokens.ts keeps the hierarchy if it lands
//    late. Nothing here changes what a screen asks for — only when it is guaranteed.
//
// Returns `true` once it's safe to render — including on load error, where we
// proceed with the system-font fallback rather than blocking the whole app.
import { useEffect } from 'react';
import { loadAsync } from 'expo-font';
import { useFonts } from '@expo-google-fonts/plus-jakarta-sans/useFonts';
import { PlusJakartaSans_400Regular } from '@expo-google-fonts/plus-jakarta-sans/400Regular';
import { PlusJakartaSans_500Medium } from '@expo-google-fonts/plus-jakarta-sans/500Medium';
import { PlusJakartaSans_600SemiBold } from '@expo-google-fonts/plus-jakarta-sans/600SemiBold';
import { PlusJakartaSans_700Bold } from '@expo-google-fonts/plus-jakarta-sans/700Bold';
import { PlusJakartaSans_800ExtraBold } from '@expo-google-fonts/plus-jakarta-sans/800ExtraBold';

/** Above-the-fold faces: the gate waits for these. */
const EAGER = {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
};

/** Loaded concurrently with the first frame, not gated on it. */
const BACKGROUND = {
  PlusJakartaSans_800ExtraBold,
};

let backgroundRequested = false;

/** True once the render-blocking weights are loaded (or failed → system fallback). */
export function useBrandFonts(): boolean {
  const [loaded, error] = useFonts(EAGER);

  useEffect(() => {
    // `loadAsync` caches by family, so remounts are free; the flag keeps StrictMode
    // double-invocations from starting the same promise twice.
    if (backgroundRequested) return;
    backgroundRequested = true;
    loadAsync(BACKGROUND).catch(() => {
      // Same policy as a failed eager load: Typography's fontWeight still carries
      // the hierarchy, and a missing display weight must not block the app.
      backgroundRequested = false;
    });
  }, []);

  return loaded || !!error;
}
