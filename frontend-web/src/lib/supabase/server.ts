import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { createFallbackSupabaseClient } from '@/lib/supabase/fallbackClient';
import { hasUsableSupabaseConfig } from '@/lib/supabase/runtime';
import { createDeadlineFetch } from '@/lib/supabase/readDeadline';

/**
 * `deadlineAt` is an absolute epoch-ms instant after which this client stops
 * waiting for the database. It is opt-in and deliberately not a default: most
 * callers are admin and money routes, where a slow answer is better than an
 * ambiguous one. It belongs on the reads a public page awaits, so a database that
 * has stopped answering costs the page seconds instead of Cloudflare's ~100 s.
 */
export interface ServerClientOptions {
  deadlineAt?: number;
}

function deadlineOptions(options?: ServerClientOptions) {
  const deadlineAt = options?.deadlineAt;
  if (typeof deadlineAt !== 'number' || !Number.isFinite(deadlineAt)) return {};
  return { global: { fetch: createDeadlineFetch(globalThis.fetch, deadlineAt) } };
}

// Cookie-aware server client — reads the authenticated user's session from
// httpOnly cookies set by Supabase Auth. Use this inside Server Components,
// Route Handlers, and Server Actions that need to identify the calling user.
export async function createClient(options?: ServerClientOptions) {
  if (!hasUsableSupabaseConfig()) {
    return createFallbackSupabaseClient() as unknown as SupabaseClient;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL as string;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string;
  const cookieStore = await cookies();

  return createServerClient(url, anon, {
    ...deadlineOptions(options),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // setAll is called from Server Components where mutation is forbidden.
          // Auth middleware handles the actual cookie refresh.
        }
      },
    },
  }) as unknown as SupabaseClient;
}

// Service-role admin client — bypasses RLS. Only use this for trusted
// server-side operations (admin tasks, background jobs, webhooks).
export function createAdminClient(options?: ServerClientOptions) {
  if (!hasUsableSupabaseConfig()) {
    return createFallbackSupabaseClient() as unknown as SupabaseClient;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL as string;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY as string;
  return createSupabaseClient(url, serviceRole, {
    ...deadlineOptions(options),
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }) as unknown as SupabaseClient;
}
