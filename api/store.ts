/**
 * POST /api/store — every authoritative write, behind one authorisation check.
 *
 * The browser cannot write these tables directly: migration 0002 enables RLS with
 * no client write policy, which is verified from outside by
 * supabase/verify/remote/authz-probe.mjs. So a write arrives here, the caller is
 * authenticated, their role is re-read from `app_user` (never taken from a JWT
 * claim, which freezes at sign-in), and only then does the service-role key touch
 * the database.
 *
 * ORDER MATTERS: authenticate before parsing the body, and authorise the specific
 * action before running it. An unauthenticated caller must not be able to make the
 * server do work, and a viewer must not reach an operator's handler.
 */
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
  type AuthEnv,
  type AuthenticatedUser,
} from "../src/server/auth.js";
import { ACTIONS, ACTION_ROLE, StoreError } from "../src/server/store-actions.js";
import { createClient } from "@supabase/supabase-js";

export const config = { runtime: "nodejs" };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

/**
 * Exported as a NAMED METHOD, not as `export default`.
 *
 * On Vercel's Node runtime a DEFAULT export is treated as the classic
 * `(req, res) => void` signature, so a `Response` returned from it is silently
 * IGNORED - the function then never writes a reply and the request hangs until the
 * 300-second runtime timeout. That is exactly what the first deployment did: every
 * /api/store call sat open for five minutes and curl reported HTTP 000.
 *
 * A named `POST` export opts into the Web fetch signature, where the returned
 * Response is the reply. It also gives method routing for free: a GET now gets 405
 * from the platform instead of reaching this code.
 */
export async function POST(req: Request): Promise<Response> {

  // --- 1. authenticate ----------------------------------------------------
  let user: AuthenticatedUser;
  let env: AuthEnv;
  try {
    env = readAuthEnv();
    user = await authenticate(bearerToken(req.headers), env);
  } catch (err) {
    const status = statusForError(err);
    return json(
      { error: err instanceof Error ? err.message : "Not authorised." },
      status === 500 ? 401 : status
    );
  }

  // --- 2. what is being asked? -------------------------------------------
  let body: { action?: unknown };
  try {
    body = (await req.json()) as { action?: unknown };
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const action = String(body.action ?? "");
  const handler = ACTIONS[action];
  const needed = ACTION_ROLE[action];
  if (!handler || !needed) {
    // Names the valid actions rather than leaving a caller guessing, and reveals
    // nothing that authenticating did not already.
    return json(
      { error: `Unknown action ${JSON.stringify(action)}.`, actions: Object.keys(ACTIONS) },
      400
    );
  }

  // --- 3. authorise THIS action ------------------------------------------
  try {
    requireAtLeast(user, needed);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Forbidden." }, 403);
  }

  // --- 4. run it ----------------------------------------------------------
  // The service-role key bypasses RLS, which is precisely why it is only reachable
  // after the three steps above.
  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const result = await (handler as (d: typeof db, u: typeof user, b: unknown) => Promise<unknown>)(
      db,
      user,
      body
    );
    return json({ ok: true, action, ...(result as object) });
  } catch (err) {
    if (err instanceof StoreError) {
      // A conflict carries the current row so the UI can show what it lost to.
      return json({ error: err.message, ...(err.payload ?? {}) }, err.status);
    }
    // Never echo an unknown error: it may carry a connection string or a key.
    console.error(`store action ${action} failed:`, err instanceof Error ? err.name : "unknown");
    return json({ error: "The change could not be saved. Nothing was written." }, 500);
  }
}
