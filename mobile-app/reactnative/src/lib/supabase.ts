import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteSecureItem, getSecureItem, setSecureItem } from '@/lib/secureStorage';
import { getDevUrl } from '@/lib/devUrl';
import { getActiveServerOverride } from '@/lib/serverProfileStore';
import { AuthNotConfiguredError } from '@/lib/authConfigError';

// A Local server override swaps the URL AND the anon key together: local
// Supabase mints its own tokens, so a local API must never meet the remote one.
const serverOverride = getActiveServerOverride();
const supabaseUrl = getDevUrl(serverOverride?.supabaseUrl ?? (process.env.EXPO_PUBLIC_SUPABASE_URL || ''));
const supabaseAnonKey = serverOverride?.supabaseAnonKey ?? (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '');

let client: SupabaseClient | null = null;

function hasSupabaseConfig() {
  return Boolean(
    supabaseUrl &&
      supabaseAnonKey &&
      !supabaseUrl.includes('placeholder') &&
      !supabaseAnonKey.includes('placeholder'),
  );
}

export function getSupabaseConfigStatus() {
  return {
    hasConfig: hasSupabaseConfig(),
    url: supabaseUrl,
  };
}

/**
 * Returns the shared Supabase client for this bundle's configured plane.
 *
 * Throws AuthNotConfiguredError when the bundle carries no Supabase URL or anon key — a
 * build/configuration problem, never something the person typing did. `utils/errorMapper`
 * matches that error BY NAME and swaps in a sentence they can act on, while the text below
 * stays on the error for the console and any crash reporter. The class lives in
 * `@/lib/authConfigError` so the mapper can be tested against the real throw.
 */
export function createSupabaseClient() {
  if (!hasSupabaseConfig()) {
    throw new AuthNotConfiguredError('Supabase is not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.');
  }

  if (!client) {
    client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        persistSession: true,
        storage: {
          getItem: getSecureItem,
          setItem: setSecureItem,
          removeItem: deleteSecureItem,
        },
      },
    });
  }

  return client;
}
