/**
 * The one thing that must be shared between the throw site (src/lib/supabase.ts) and the
 * sentence picked by utils/errorMapper.ts.
 *
 * It lives here, importing nothing, for the same reason serverProfile.ts is split from
 * serverProfileStore.ts: `node --test` can load this file, but not supabase.ts, which pulls
 * in the Supabase client, a react-native URL polyfill and expo-secure-store. Keeping the
 * marker in a leaf module means the contract between "what gets thrown" and "what the user
 * reads" is covered by a test instead of by review.
 */
export const AUTH_NOT_CONFIGURED_NAME = 'AuthNotConfiguredError';

/**
 * Thrown when the bundle carries no Supabase URL or anon key — a build/configuration
 * problem, never something the person typing did. errorMapper swaps in a sentence they can
 * act on; the developer text stays on `error.message` for the console and crash reports.
 */
export class AuthNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = AUTH_NOT_CONFIGURED_NAME;
  }
}
