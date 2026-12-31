import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/**
 * Server-side Supabase clients. Import only from Route Handlers / Server
 * Components — never from client components.
 *
 * Two flavours:
 * - `createServerSupabaseClient`: acts as the signed-in user (anon key +
 *   session cookies). Row Level Security applies. Use this to identify
 *   the caller (`auth.getUser()`), never trust a user id from the client.
 * - `createServiceSupabaseClient`: service-role key, BYPASSES RLS. Needed
 *   because the gmail_connections token table is revoked from anon and
 *   authenticated roles so tokens can never be selected from the browser.
 *   Every query through this client MUST filter by the authenticated
 *   user's id explicitly. The key is server-only env
 *   (SUPABASE_SERVICE_ROLE_KEY, no NEXT_PUBLIC_ prefix).
 */

// The generated Database type doesn't exist yet in this project, so the
// clients are intentionally untyped (`any` schema); row shapes are
// validated at the repository boundary in lib/gmail/repository.ts.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type ServerSupabaseClient = ReturnType<typeof createServerClient<any>>;
export type ServiceSupabaseClient = ReturnType<typeof createSupabaseClient<any>>;
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function createServerSupabaseClient(): Promise<ServerSupabaseClient> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    );
  }
  const cookieStore = await cookies();
  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            // Enforce hardened flags regardless of library defaults.
            cookieStore.set(name, value, {
              ...options,
              httpOnly: true,
              sameSite: "lax",
              secure: process.env.NODE_ENV === "production",
              path: "/",
            } as never);
          }
        } catch {
          // Called from a Server Component where cookies are read-only;
          // session refresh then happens in middleware/route handlers.
        }
      },
    },
  });
}

export function createServiceSupabaseClient(): ServiceSupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY (and NEXT_PUBLIC_SUPABASE_URL) must be set " +
        "server-side for Gmail token storage. Never expose the service-role " +
        "key to the browser.",
    );
  }
  return createSupabaseClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Resolve the signed-in user from session cookies, or null. */
export async function getAuthenticatedUser(): Promise<{
  id: string;
  email: string | null;
} | null> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return null;
  return { id: user.id, email: user.email ?? null };
}
