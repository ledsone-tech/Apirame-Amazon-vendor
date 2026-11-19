/**
 * Server-side authentication and authorisation.
 *
 * Two keys, two jobs, and they must not be confused:
 *
 *   SUPABASE_ANON_KEY          safe to publish. Used ONLY to ask Supabase "whose
 *                              access token is this?". Subject to RLS.
 *   SUPABASE_SERVICE_ROLE_KEY  secret, server-only. BYPASSES RLS entirely, so it is
 *                              used for exactly one read here — the caller's row in
 *                              `app_user` — and never handed a value that came from
 *                              the request.
 *
 * WHY THE ROLE IS RE-READ RATHER THAN TAKEN FROM THE TOKEN
 * A JWT claim is minted at sign-in and then frozen. Demote someone from admin to
 * viewer and their existing token still claims admin until it expires. So the role
 * comes from `app_user` on every privileged call, which is what migration 0002 says
 * and the reason the role column lives in the table rather than in app_metadata.
 *
 * FAIL CLOSED
 * Missing configuration, an absent token, an unknown user, a deactivated user and an
 * insufficient role all produce a refusal. There is no branch in this file that
 * grants access because something was undefined.
 */
import { createClient } from "@supabase/supabase-js";

export type AppRole = "admin" | "operator" | "viewer";

/** Ordered by privilege, so `atLeast` can be a comparison rather than a list. */
const ROLE_RANK: Record<AppRole, number> = { viewer: 0, operator: 1, admin: 2 };

export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string;
  readonly role: AppRole;
}

export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor(message = "Sign in to continue.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "Your account does not have permission to do this.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class AuthConfigError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export interface AuthEnv {
  readonly url: string;
  readonly anonKey: string;
  readonly serviceRoleKey: string;
}

/**
 * Reads the Supabase configuration. Throws rather than returning a partial config:
 * a half-configured auth layer is the one thing worse than none, because it looks
 * like it is working.
 */
export function readAuthEnv(env: NodeJS.ProcessEnv = process.env): AuthEnv {
  const url = env.SUPABASE_URL ?? "";
  const anonKey = env.SUPABASE_ANON_KEY ?? "";
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY ?? "";

  const missing = [
    !url && "SUPABASE_URL",
    !anonKey && "SUPABASE_ANON_KEY",
    !serviceRoleKey && "SUPABASE_SERVICE_ROLE_KEY",
  ].filter(Boolean);

  if (missing.length > 0) {
    throw new AuthConfigError(
      `Authentication is not configured on the server (missing: ${missing.join(", ")}). ` +
        `Refusing the request rather than serving it unauthenticated.`
    );
  }
  return { url, anonKey, serviceRoleKey };
}

/** Extracts a bearer token. Accepts only the Authorization header. */
export function bearerToken(headers: {
  get(name: string): string | null | undefined;
}): string {
  const raw = headers.get("authorization") ?? headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(String(raw).trim());
  if (!m || !m[1]) throw new UnauthorizedError("No access token was supplied.");
  return m[1].trim();
}

/**
 * Verifies the caller's token and resolves their current role.
 *
 * `fetchImpl` is injectable so this is testable without a Supabase project; it is
 * the only seam, and it does not change what is enforced.
 */
export async function authenticate(
  token: string,
  env: AuthEnv,
  deps: {
    readonly createClientImpl?: typeof createClient;
  } = {}
): Promise<AuthenticatedUser> {
  const make = deps.createClientImpl ?? createClient;

  // Step 1 — who is this? The anon key is correct here: we are asking Supabase to
  // validate a token, not to read protected data.
  const asCaller = make(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data, error } = await asCaller.auth.getUser(token);
  if (error || !data?.user) {
    // An expired token lands here, which is the common case and must read clearly.
    throw new UnauthorizedError("Your session has expired. Sign in again.");
  }
  const authUserId = data.user.id;

  // Step 2 — what may they do, right now? Service role, because `app_user` is not
  // readable by an unauthorised caller and because the answer must not depend on a
  // claim the caller controls.
  const asServer = make(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: row, error: roleError } = await asServer
    .from("app_user")
    .select("id, email, role, is_active")
    .eq("id", authUserId)
    .maybeSingle();

  if (roleError) {
    throw new AuthConfigError(
      "Could not read your account record. The request was refused rather than assumed."
    );
  }
  if (!row) {
    // Authenticated with Supabase but not an approved member of staff. This is the
    // branch that implements "no open public self-registration": creating an auth
    // user is not enough, an admin must add the app_user row.
    throw new ForbiddenError(
      "Your account is not authorised for this dashboard. Ask an administrator to add you."
    );
  }
  if (!row.is_active) {
    throw new ForbiddenError("Your account has been deactivated.");
  }

  const role = String(row.role) as AppRole;
  if (!(role in ROLE_RANK)) {
    throw new AuthConfigError(`Account has an unrecognised role (${role}).`);
  }

  return { id: String(row.id), email: String(row.email), role };
}

/** Throws unless the user holds `wanted` or a more privileged role. */
export function requireAtLeast(user: AuthenticatedUser, wanted: AppRole): void {
  if (ROLE_RANK[user.role] < ROLE_RANK[wanted]) {
    throw new ForbiddenError(
      `This action needs the ${wanted} role; your account is ${user.role}.`
    );
  }
}

/** Maps any error from this module onto an HTTP status, defaulting to 500. */
export function statusForError(err: unknown): number {
  if (err && typeof err === "object" && "status" in err) {
    const s = Number((err as { status: unknown }).status);
    if (Number.isInteger(s) && s >= 400 && s <= 599) return s;
  }
  return 500;
}
