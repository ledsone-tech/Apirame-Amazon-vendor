/**
 * The browser's Supabase client.
 *
 * Only the two PUBLIC values are used: the project URL and the anon key. Both are
 * compiled into the bundle, which is what `VITE_` means, and both are safe there —
 * the anon key is constrained by row level security, and migration 0002 gives the
 * client no write policy on any business table. A leaked anon key cannot change a
 * shipping decision, because every write goes through `/api/store`, which holds the
 * service-role key server-side.
 *
 * The service-role key must NEVER appear in this file or anywhere under app/.
 *
 * `isSupabaseConfigured()` exists so the dashboard still runs with no backend at
 * all: without the two variables it falls back to LocalStorageAdapter and says so,
 * rather than showing a login screen that cannot work.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

interface ViteEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

const env: ViteEnv = ((import.meta as { env?: ViteEnv }).env ?? {}) as ViteEnv;

const URL_ = (env.VITE_SUPABASE_URL ?? "").trim();
const ANON = (env.VITE_SUPABASE_ANON_KEY ?? "").trim();

/** True when both public values are present, so central mode is possible. */
export function isSupabaseConfigured(): boolean {
  return URL_.length > 0 && ANON.length > 0;
}

/** Why central mode is unavailable, for an honest message on screen. */
export function supabaseConfigNote(): string {
  const missing = [!URL_ && "VITE_SUPABASE_URL", !ANON && "VITE_SUPABASE_ANON_KEY"].filter(Boolean);
  return missing.length
    ? `Central storage is off: ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set. ` +
        `Decisions are being saved in this browser only, so other staff cannot see them.`
    : "";
}

let client: SupabaseClient | null = null;

/**
 * The shared client, created once.
 *
 * `persistSession` keeps the operator signed in across a refresh, which the
 * requirements ask for; `detectSessionInUrl` is off because this app uses no OAuth
 * redirect and leaving it on makes the client parse fragments it should ignore.
 */
export function supabase(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error(
      "Supabase is not configured in this build. " + supabaseConfigNote()
    );
  }
  if (!client) {
    client = createClient(URL_, ANON, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "ledsone-vendor-auth",
      },
    });
  }
  return client;
}

/**
 * The caller's current access token, or null.
 *
 * Every `/api/*` request carries this as a bearer token. Returning null rather than
 * throwing lets a caller decide between "sign in again" and "fall back", which is
 * not a decision this module should make.
 */
export async function accessToken(): Promise<string | null> {
  if (!isSupabaseConfigured()) return null;
  const { data } = await supabase().auth.getSession();
  return data.session?.access_token ?? null;
}
