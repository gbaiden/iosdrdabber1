import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Lazily-created Supabase client.
 *
 * The import is dynamic on purpose: supabase-js is a large dependency, and
 * someone who never turns on Social should never download it. Keeping the
 * only runtime reference inside getSupabase() is what lets Vite split it into
 * its own chunk. A static `import { createClient }` at the top of this file
 * would quietly undo that, so the type import below is deliberately
 * `import type` and nothing else.
 */

const URL: string | undefined = import.meta.env.VITE_SUPABASE_URL;
const ANON_KEY: string | undefined = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** False when .env.local is missing or incomplete, so the UI can say so. */
export function isSocialConfigured(): boolean {
  return Boolean(URL && ANON_KEY);
}

let clientPromise: Promise<SupabaseClient> | null = null;

export function getSupabase(): Promise<SupabaseClient> {
  if (!URL || !ANON_KEY) {
    return Promise.reject(
      new Error(
        "Social isn't configured. Add VITE_SUPABASE_URL and " +
          "VITE_SUPABASE_ANON_KEY to .env.local and restart the dev server.",
      ),
    );
  }

  if (!clientPromise) {
    clientPromise = import("@supabase/supabase-js").then(({ createClient }) =>
      createClient(URL, ANON_KEY, {
        auth: {
          // Namespaced so it can't collide with anything else on the origin,
          // and matches the switch2_ convention used everywhere else.
          storageKey: "switch2_social_auth",
          persistSession: true,
          autoRefreshToken: true,
          // No magic links or OAuth redirects anywhere in this feature, and
          // leaving it on makes the Capacitor webview parse every URL it opens.
          detectSessionInUrl: false,
        },
      }),
    );
  }

  return clientPromise;
}
