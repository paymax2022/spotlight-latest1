// Error-tracking bootstrap. Native (iOS/Android) variant.
//
// Why this file exists as a pair with `errorTracking.web.ts`
// (docs/performance/PERFORMANCE_AUDIT.md §5 bullet 1, §8 Step 1 row 2)
// ---------------------------------------------------------------
// `app/_layout.tsx` used to `import * as Sentry from '@sentry/react-native'` at
// module scope and call `Sentry.init()` beside it, and two screens imported the
// SDK directly for `captureException`. Source-map attribution of the 2026-12-16
// export put the `@sentry/*` family at 1,537,259 raw bytes — 7.7 % of a
// 19,972,224-byte bundle that every route paid before it could paint (`@sentry/core`
// alone: 484,235 B).
//
// The measured caution that shapes this file: deleting the root layout's import on
// its own changed nothing. With route splitting on, Metro gives a module its own
// chunk only when ONE chunk consumes it, so the two screens that still imported the
// SDK statically made it shared — and shared is `__common`, which stayed
// byte-for-byte 7,875,113 B. Every importer has to come through this shim, which is
// why the screens use `reportError` below and why
// tests/unit/perf/sentryCriticalPath.spec.ts fails the build on a static import.
//
// The two platforms still need opposite answers:
//
//   · Web pays per byte and per script-eval task, and the boot path is what is
//     slow (LCP 25.9 s, TBT 3,540 ms, mobile preset). Loading the SDK after the
//     first frame is pure gain.
//   · Native ships one static bundle. The `.hbc` contains this module either
//     way — deferring it cannot shrink the artifact, only reorder it — and an
//     Android/iOS launch can crash in the first tick, before any idle callback
//     has run. A crash that reports without `init()` loses the environment, DSN
//     and release tagging that make it actionable. So native keeps the
//     synchronous init and the error boundary exactly as they were.
//
// Nothing about what gets *reported* changes here; only when the SDK is loaded
// on web. `sendDefaultPii: false` stays, because this is a fintech app.
import * as Sentry from '@sentry/react-native';
import type { ComponentType } from 'react';

/** Inert until EXPO_PUBLIC_SENTRY_DSN is set, so local/dev and Expo Go are unaffected. */
export function initErrorTracking(): void {
  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
    enabled: Boolean(process.env.EXPO_PUBLIC_SENTRY_DSN),
    environment: process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT ?? 'development',
    tracesSampleRate: Number(process.env.EXPO_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? '0.1'),
    sendDefaultPii: false, // never auto-attach PII (fintech)
  });
}

/** Root wrapper: Sentry's error boundary plus touch/navigation instrumentation. */
export function wrapRoot<P extends Record<string, unknown>>(Component: ComponentType<P>): ComponentType<P> {
  return Sentry.wrap(Component);
}

/** The subset of Sentry's capture context the app actually uses. */
export interface ErrorHint {
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  fingerprint?: string[];
}

/**
 * Report a caught failure. Feature code calls this instead of importing the SDK:
 * a static `@sentry/*` import in a screen makes the SDK a shared module, and a
 * shared module lands in the `__common` chunk that every web route downloads
 * before it can paint (measured on the 2026-12-16 export). Native already has the
 * SDK loaded by `initErrorTracking()`, so this is a direct call.
 */
export function reportError(error: unknown, hint?: ErrorHint): void {
  Sentry.captureException(error, hint);
}
