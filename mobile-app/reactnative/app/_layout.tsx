import { QueryClient, QueryClientProvider, useQuery, QueryCache, MutationCache } from '@tanstack/react-query';
import { fetchModuleVisibility, MODULE_VISIBILITY_KEY } from '@/features/modules/visibility';
import { visibilityFor } from '@/features/modules/rules';
import {
  moduleKeyForSegments,
  guardAppliesTo,
  MODULE_UNAVAILABLE_ROUTE,
  MODULE_LABELS,
} from '@/features/modules/routeModuleKeys';
import { Stack, useRouter, useSegments, usePathname, useGlobalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AndroidKeyboardAvoider from '@/components/AndroidKeyboardAvoider';
import ToastHost from '@/components/ToastHost';
import ConfirmHost from '@/components/ConfirmHost';
import EmailPromptHost from '@/components/EmailPromptHost';
import HomeMenuHost from '@/components/HomeMenu';
import { Colors } from '@/constants/tokens';
import { useAuthStore } from '@/store/authStore';
import { getPinStatus } from '@/features/transfers/api';
import { requiresTransactionPin } from '@/features/security/moneyRoutes';
import { rememberResume, toParamMap } from '@/lib/resume';
import { useBrandFonts } from '@/lib/brandFonts';
import { usePushNotifications } from '@/lib/push';
import { resetUserScopedState } from '@/lib/resetUserScopedState';
import { useVisitorPushBridge } from '@/features/visitor/hooks/useVisitorPushBridge';
import { useElectionPushBridge } from '@/features/election/hooks/useElectionPushBridge';
import { initErrorTracking, wrapRoot } from '@/lib/errorTracking';
import { isUnauthorized, currentPathForReturn } from '@/lib/authError';
import { promptSignIn } from '@/lib/authRedirect';
import { isLandingRoute, isPreAuthRoute } from '@/lib/authRoutes';
import { useNavigationTelemetry } from '@/features/telemetry/useNavigationTelemetry';

// Error tracking + native crash capture. Inert until EXPO_PUBLIC_SENTRY_DSN is
// set, so local/dev and Expo Go are unaffected.
//
// The call, not the SDK, is imported here: `@/lib/errorTracking` resolves to
// errorTracking.ts (native: synchronous init before the first frame) or
// errorTracking.web.ts (web: the SDK is fetched with import() after first
// paint). Removing the static `@sentry/react-native` import that used to sit at
// this line was necessary but NOT sufficient — two screens also imported the SDK
// statically, and Metro keeps any module with more than one importer in the
// shared `__common` chunk, which every web route defers. All importers now come
// through the shim; tests/unit/perf/sentryCriticalPath.spec.ts fails the build if
// one is added back. See docs/performance/PERFORMANCE_AUDIT.md §5 bullet 1 and §12.
initErrorTracking();

// Keep the native splash visible until the brand font is ready (best-effort).
SplashScreen.preventAutoHideAsync().catch(() => {});

// A DEAD SESSION IS HANDLED ONCE, HERE, FOR EVERY SCREEN.
// 726 screens render the same generic "Couldn't load. Please try again." with a
// Retry button. When the cause is an expired session that button cannot work —
// it resends the same dead token — so the user is offered the one action
// guaranteed to fail and never told the real remedy. Fixing that screen by
// already.
// promptSignIn is throttled, so the several queries a screen fires in parallel
// produce ONE navigation rather than a router.replace storm — a crash this file
// has met before (see the "Maximum update depth exceeded" note below).
const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => { if (isUnauthorized(error)) promptSignIn(); },
  }),
  mutationCache: new MutationCache({
    // A 401 on a write is the same dead session, and arguably worse: the user
    // believes they submitted something.
    onError: (error) => { if (isUnauthorized(error)) promptSignIn(); },
  }),
  defaultOptions: {
    queries: {
      // Never retry a 401. The default retried it once, which cannot succeed and
      // only delays the sign-in prompt by a round trip.
      retry: (failureCount, error) => !isUnauthorized(error) && failureCount < 1,
      staleTime: 30_000,
    },
    mutations: { retry: false },
  },
});

function AuthGate({ children }: { children: React.ReactNode }) {
  const { init, initialized, user } = useAuthStore();
  const segments = useSegments();
  const router   = useRouter();
  const pathname = usePathname();
  useNavigationTelemetry(); // flag-gated (EXPO_PUBLIC_NAV_TELEMETRY), best-effort
  // Module publication for this environment. Read once here and shared by the
  // deep-link guard below; the render gates use the same cached query.
  const { data: moduleVisibility, isLoading: moduleVisibilityLoading } = useQuery({
    queryKey: MODULE_VISIBILITY_KEY,
    queryFn: fetchModuleVisibility,
    staleTime: 60_000,
  });
  // gate effect's deps made the effect re-run on every render and storm router.replace
  // during redirects ("Maximum update depth exceeded"). It's only needed to snapshot
  // the resume target, so hold it in a ref and keep it OUT of the dependency array.
  const globalParams = useGlobalSearchParams();
  const globalParamsRef = useRef(globalParams);
  globalParamsRef.current = globalParams;

  useEffect(() => { init(); }, [init]);

  // Register for push + wire deep-link routing once the user is signed in.
  const signedIn = initialized && !!user;
  usePushNotifications(signedIn);
  // Surface visitor + election alerts as local notifications (foreground fallback).
  useVisitorPushBridge(signedIn);
  useElectionPushBridge(signedIn);

  // Transaction-PIN gate: a signed-in user without a 4-digit PIN is blocked on
  // the set-PIN screen until they create one (it must exist before it can be
  // requested/used anywhere). Shares the transfers pin-status query key so the
  // whole app stays in sync once the PIN is set.
  const pinQuery = useQuery({ queryKey: ['transfers', 'pin-status'], queryFn: getPinStatus, enabled: signedIn });
  const pinMissing = signedIn && pinQuery.data?.hasPin === false;

  // When the session ends (expiry or explicit logout: signedIn true → false),
  // drop all cached authenticated data so the next sign-in can't see the previous
  // session's data. The redirect to login is handled by the effect below.
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (wasSignedIn.current && !signedIn) {
      queryClient.clear();
      void resetUserScopedState();
    }
    wasSignedIn.current = signedIn;
  }, [signedIn]);

  useEffect(() => {
    if (!initialized) return;
    const inAuth    = segments[0] === '(auth)';
    // Screens a person with no session is allowed to stand on: the landing flow (splash,
    // welcome, onboarding) and the legal documents. The classifier also covers the cold
    // boot, where segments are still empty and only the address bar knows the route.
    //
    // inPreAuth comes from isPreAuthRoute rather than being spelled out here as
    // `inLanding || inLegal`: the union IS the gate's exemption rule, and restating it in
    // the effect is how the two copies drift apart. inLanding stays separate because the
    // signed-in bounce below must cover the landing screens ONLY — a reader with a session
    // who opened the Terms from Settings is not lost and must not be redirected.
    const inLanding = isLandingRoute(segments, pathname);
    const inPreAuth = isPreAuthRoute(segments, pathname);
    // Module routes are authenticated-user routes that are worth returning to.
    // Exclude pre-auth screens, (auth), and index so returnTo is never circular.
    const isModuleRoute = segments.length > 0 && !inAuth && !inPreAuth;

    if (!user && !inAuth && !inPreAuth) {
      // Pass the current route so login can return the user here after success.
      // COLD BOOT loses this if we rely on segments alone. Deep-linking to
      // /properties while signed out runs this gate before the router has
      // populated segments, so isModuleRoute is false, the else branch fires and
      // the destination is thrown away — the user signs in and lands on the home
      // grid having asked for something else. Observed exactly that: a cold
      // /properties with an expired session redirected to /login with no
      // returnTo. currentPathForReturn() reads the address bar, which is already
      // correct at that moment (and refuses login paths, so this cannot loop).
      const returnTo = isModuleRoute ? '/' + segments.join('/') : currentPathForReturn();
      if (returnTo) {
        router.replace({ pathname: '/(auth)/login', params: { returnTo } } as never);
      } else {
        router.replace('/(auth)/login');
      }
    }
    if (user && inAuth)    router.replace('/(tabs)/home');
    // Close the AuthGate gap: authenticated users on the landing screens (including
    // any URL-conflict fallback where (doctor)/onboarding shows as /onboarding)
    // must always land on the module-grid home. Legal documents are NOT bounced — they
    // are reference material, and a signed-in user opens them from Settings.
    if (user && inLanding) router.replace('/(tabs)/home');

    // Transaction-PIN block: send a PIN-less user to the set-PIN screen when —
    // and only when — they are heading somewhere money moves.
    // This used to fire on EVERY route, so a signed-in user could not read their
    // contest application, an announcement or a lab result without first
    // creating a payment credential they had no immediate use for. Enforcement
    // was never the reason: every wallet debit is checked server-side (403
    // `pin_not_set`), so narrowing this changes when the user is asked, not
    // whether the PIN is required. See features/security/moneyRoutes.ts.
    const onSetPin = segments[0] === 'security'; // only /security/set-pin lives here
    if (user && !inAuth && pinMissing && !onSetPin && requiresTransactionPin(segments)) {
      // Remember where the user was so we can return them after they set the PIN.
      rememberResume({ pathname, params: toParamMap(globalParamsRef.current) });
      router.replace('/security/set-pin');
    }
    // globalParams intentionally omitted (read via ref) — see note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialized, user, segments, router, pinMissing, pathname]);

  // REACHED by a saved link, a push notification or a typed URL. One guard here
  // covers every route via the segment map, rather than 36 per-screen checks.
  // Runs AFTER the auth guard above and skips the auth stack, so the two never
  // fight over navigation. Fails OPEN: while the registry is loading, or if it
  // could not be read, nothing is redirected — the same reasoning as the render
  // gates. Blocking a working screen is worse than leaving one reachable.
  useEffect(() => {
    if (!initialized || !user) return;
    if (moduleVisibilityLoading || !moduleVisibility) return;
    if (!guardAppliesTo(segments)) return;

    const key = moduleKeyForSegments(segments);
    if (!key) return;
    if (visibilityFor(moduleVisibility, key)) return;

    router.replace({
      pathname: MODULE_UNAVAILABLE_ROUTE,
      params: { module: MODULE_LABELS[key] ?? 'This service' },
    } as never);
  }, [initialized, user, segments, router, moduleVisibility, moduleVisibilityLoading]);

  if (!initialized) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background }}>
        <ActivityIndicator size="large" color={Colors.primary} />
      </View>
    );
  }

  return <>{children}</>;
}

function RootLayout() {
  const fontsReady = useBrandFonts();

  useEffect(() => {
    if (fontsReady) SplashScreen.hideAsync().catch(() => {});
  }, [fontsReady]);

  // Hold on the native splash until the brand font resolves (or fails → fallback).
  if (!fontsReady) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider>
        <StatusBar style="dark" backgroundColor={Colors.background} />
        <AuthGate>
          <AndroidKeyboardAvoider>
          <Stack screenOptions={{ headerShown: false }} initialRouteName="index">
            <Stack.Screen name="index" />
            <Stack.Screen name="welcome" />
            <Stack.Screen name="onboarding" />
            {/* Terms & Privacy open as a sheet over the screen that linked to them —
                sign-up while signed out, Settings once signed in. Registered here rather
                than left to the file-based default so the modal presentation is a
                property of the app, not of whichever route happened to link first. */}
            <Stack.Screen name="legal/[doc]" options={{ presentation: 'modal' }} />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="(doctor)" />
            <Stack.Screen name="services" />
            <Stack.Screen name="food" />
            <Stack.Screen name="fx" />
            <Stack.Screen name="mobility" />
            <Stack.Screen name="crypto" />
            <Stack.Screen name="stocks" />
            <Stack.Screen name="invest-onboarding" />
            <Stack.Screen name="learn" />
            <Stack.Screen name="invest-settings" />
            <Stack.Screen name="invest-ai" />
            <Stack.Screen name="spotlight-wealth" />
            <Stack.Screen name="fractionalre" />
            <Stack.Screen name="admin" />
            <Stack.Screen name="realtor" />
            <Stack.Screen name="property" />
            <Stack.Screen name="wallet" />
            <Stack.Screen name="voting" />
            <Stack.Screen name="registration" />
            <Stack.Screen name="investment" />
            <Stack.Screen name="kyc" />
            <Stack.Screen name="security" />
            <Stack.Screen name="visitor" />
            <Stack.Screen name="guard" />
            <Stack.Screen name="election" />
            <Stack.Screen name="meetings" />
            <Stack.Screen name="tasks" />
            <Stack.Screen name="announcements" />
            <Stack.Screen name="emergencies" />
            <Stack.Screen name="repairs" />
            <Stack.Screen name="facilities" />
            <Stack.Screen name="documents" />
            <Stack.Screen name="vendors" />
            <Stack.Screen name="dues" />
            <Stack.Screen name="properties" />
            <Stack.Screen name="ai-notes" />
            <Stack.Screen name="finance" />
            <Stack.Screen name="estate-admin" />
            <Stack.Screen name="vendor-portal" />
            <Stack.Screen name="estate-notifications" />
            <Stack.Screen name="reports" />
            <Stack.Screen name="estate-settings" />
            <Stack.Screen name="(merchant)" />
            <Stack.Screen name="profile" />
            <Stack.Screen name="featured" />
          </Stack>
          </AndroidKeyboardAvoider>
        </AuthGate>
        {/* Overlay sits above the navigator so toasts survive screen changes. */}
        <ToastHost />
        {/* Web renderer for confirmAsync/alertAsync (no-op on native). */}
        <ConfirmHost />
        {/* "Enter your email" prompt for checkouts the backend answers email_required. */}
        <EmailPromptHost />
        {/* Global "back to the module grid" hamburger + sheet. Above the
            navigator for the same reason as the toasts: it must outlive screen
            changes, and the floating fallback needs to sit over any screen. */}
        <HomeMenuHost />
      </SafeAreaProvider>
    </QueryClientProvider>
  );
}

// Wraps the root with Sentry's error boundary + touch/navigation instrumentation.
// Identity on web — see difference (2) in src/lib/errorTracking.web.ts.
export default wrapRoot(RootLayout);
