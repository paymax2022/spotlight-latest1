// Error-tracking bootstrap. Web variant — Metro resolves this file for
// `--platform web` / `.web` runs and `errorTracking.ts` everywhere else.
//
// The web export has no reason to download the SDK before it can paint, so this
// variant holds no static `@sentry/react-native` import at all: the module only
// ever appears behind `import()`, which keeps it out of the `__common` chunk that
// the shell loads with `defer` (measured 7.88 MB raw / ~484 kB of it attributable
// to Sentry in the 2026-12-16 export).
//
// Two deliberate behaviour differences from native, both accepted:
//
//   1. `init()` runs after the first frame instead of before it. Errors thrown in
//      the first ~1.5 s of a cold web boot are captured by the global
//      `onerror`/`unhandledrejection` handlers the SDK installs at init only if
//      init has already happened; a crash landing in that window is reported by
//      the browser console path, not by a tagged Sentry event. On the web plane
//      the first frame is the splash screen, which cannot crash on user input.
//   2. `wrapRoot` is identity, so there is no Sentry error boundary around the
//      navigator. Without a boundary React already unmounts the tree on an
//      uncaught render error, which is the visible behaviour today (Sentry's
//      default fallback renders `null`); the difference is that the component
//      trace attached to the event is thinner.
//
// If the web plane ever needs parity, wrap the lazy boundary in its own async
// component rather than moving this import back to module scope.
//
// Why screens must use `reportError` rather than importing the SDK themselves
// -----------------------------------------------------------------------------
// Removing the root layout's static import was NOT, on its own, enough. The
// 2026-12-16 before/after exports both carry a 7,875,113-byte `__common` with the
// full SDK inside it. Metro gives a module its own chunk only when a single chunk
// consumes it, so any two screens that statically `import '@sentry/...'` are
// enough to make it shared — and shared is what `__common` means here: it is in
// the deferred script set of index.html, so every route pays for it before paint.
// One static importer is the ceiling on web. This file is the only place the SDK
// is reached, and it reaches it with `import()`.
import type { ComponentType } from 'react';

type Sdk = typeof import('@sentry/react-native');

/** Null until the chunk resolves; reset to null on failure so the next call retries. */
let loaded: Promise<Sdk | null> | null = null;

/**
 * The single place this platform touches the SDK. One in-flight load at most, and
 * `init` always happens before anything can capture, because both live in the same
 * promise chain.
 */
function sdk(): Promise<Sdk | null> {
  if (loaded) return loaded;
  loaded = import('@sentry/react-native')
    .then((Sentry) => {
      Sentry.init({
        dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
        enabled: Boolean(process.env.EXPO_PUBLIC_SENTRY_DSN),
        environment: process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT ?? 'development',
        tracesSampleRate: Number(process.env.EXPO_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? '0.1'),
        sendDefaultPii: false,
      });
      return Sentry as Sdk;
    })
    .catch(() => {
      // A failed chunk fetch (offline, CDN blip) must not strand the app or
      // permanently give up: allow a later call to retry.
      loaded = null;
      return null;
    });
  return loaded;
}

/**
 * Schedules the SDK load. Called from the root layout's module scope, like the
 * native variant, but the work happens off the critical path: idle time when the
 * browser offers it, otherwise a fixed beat after first paint.
 */
export function initErrorTracking(): void {
  if (!process.env.EXPO_PUBLIC_SENTRY_DSN) return; // nothing to report to — skip the download entirely
  type IdleHost = { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void };
  const idle = (globalThis as IdleHost).requestIdleCallback;
  if (typeof idle === 'function') idle(() => void sdk(), { timeout: 4000 });
  else setTimeout(() => void sdk(), 1500);
}

/** Identity on web: see difference (2) in the header comment. */
export function wrapRoot<P extends Record<string, unknown>>(Component: ComponentType<P>): ComponentType<P> {
  return Component;
}

/** Mirrors the native shim's capture context. */
export interface ErrorHint {
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  fingerprint?: string[];
}

/**
 * Report a caught failure without putting the SDK in the boot graph. The chunk is
 * fetched when the first error happens (or at idle, whichever comes first), not on
 * every page load — and with no DSN configured, no bytes move at all.
 *
 * Deliberately fire-and-forget: this runs inside `catch` blocks whose job is to
 * show the user a message, so a slow or failed SDK load must never add an
 * unhandled rejection on top of the original error.
 */
export function reportError(error: unknown, hint?: ErrorHint): void {
  if (!process.env.EXPO_PUBLIC_SENTRY_DSN) return;
  void sdk().then((Sentry) => Sentry?.captureException(error, hint));
}
