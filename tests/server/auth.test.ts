/**
 * Server-side authentication and authorisation.
 *
 * These tests use a STUBBED Supabase client. They prove the decision logic — who is
 * refused, who is allowed, and that the role comes from the database rather than the
 * token. They are NOT evidence that Supabase Auth works against a real project; no
 * Supabase project has been provisioned yet.
 *
 * The property most worth protecting here is that every path fails CLOSED. A missing
 * environment variable, an absent token, an unknown user, a deactivated user and an
 * unrecognised role must each refuse. An auth layer that grants access because
 * something was undefined is worse than no auth layer, because it looks like it works.
 */
import { describe, expect, it } from "vitest";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
  AuthConfigError,
  ForbiddenError,
  UnauthorizedError,
  type AppRole,
  type AuthEnv,
} from "../../src/server/auth.js";

const ENV: AuthEnv = {
  url: "https://example.supabase.co",
  anonKey: "anon-key",
  serviceRoleKey: "service-role-key",
};

const headers = (h: Record<string, string>) => ({
  get: (name: string) => h[name.toLowerCase()] ?? null,
});

/**
 * Builds a stub `createClient`. Records which key each client was made with, so the
 * tests can assert the service-role key is used only for the role lookup.
 */
function stubSupabase(opts: {
  user?: { id: string } | null;
  userError?: unknown;
  row?: { id: string; email: string; role: string; is_active: boolean } | null;
  rowError?: unknown;
}) {
  const keysUsed: string[] = [];
  const createClientImpl = ((_url: string, key: string) => {
    keysUsed.push(key);
    return {
      auth: {
        getUser: async () => ({
          data: opts.user === undefined ? { user: { id: "u1" } } : { user: opts.user },
          error: opts.userError ?? null,
        }),
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.row === undefined
                ? { id: "u1", email: "a@ledsone.test", role: "operator", is_active: true }
                : opts.row,
              error: opts.rowError ?? null,
            }),
          }),
        }),
      }),
    };
  }) as never;
  return { createClientImpl, keysUsed };
}

describe("configuration fails closed", () => {
  it("refuses when any Supabase variable is missing, naming which", () => {
    expect(() => readAuthEnv({ SUPABASE_URL: "x" } as NodeJS.ProcessEnv)).toThrow(AuthConfigError);
    try {
      readAuthEnv({ SUPABASE_URL: "x", SUPABASE_ANON_KEY: "y" } as NodeJS.ProcessEnv);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as Error).message).toContain("SUPABASE_SERVICE_ROLE_KEY");
      // The message must say what is missing, never echo what is present.
      expect((err as Error).message).not.toContain("y");
    }
  });

  it("accepts a complete configuration", () => {
    const env = readAuthEnv({
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_ANON_KEY: "a",
      SUPABASE_SERVICE_ROLE_KEY: "s",
    } as NodeJS.ProcessEnv);
    expect(env.url).toBe("https://x.supabase.co");
  });

  it("a config failure is a 503, not a 200 and not a 401", () => {
    // 503 is the honest answer: the server is misconfigured, the caller did nothing
    // wrong, and retrying with a different token will not help.
    expect(statusForError(new AuthConfigError("x"))).toBe(503);
  });
});

describe("token extraction", () => {
  it("reads a bearer token case-insensitively", () => {
    expect(bearerToken(headers({ authorization: "Bearer abc.def" }))).toBe("abc.def");
    expect(bearerToken(headers({ authorization: "bearer abc" }))).toBe("abc");
  });

  it("refuses a missing, empty or non-bearer Authorization header", () => {
    expect(() => bearerToken(headers({}))).toThrow(UnauthorizedError);
    expect(() => bearerToken(headers({ authorization: "" }))).toThrow(UnauthorizedError);
    expect(() => bearerToken(headers({ authorization: "Basic abc" }))).toThrow(UnauthorizedError);
    expect(() => bearerToken(headers({ authorization: "Bearer " }))).toThrow(UnauthorizedError);
  });

  it("does not accept a token from a query string or cookie", () => {
    // Only the Authorization header is read, so a token cannot be leaked through a
    // URL into logs, a Referer header or browser history.
    expect(() => bearerToken(headers({ cookie: "token=abc" }))).toThrow(UnauthorizedError);
  });
});

describe("authentication", () => {
  it("resolves an active approved user", async () => {
    const { createClientImpl } = stubSupabase({});
    const user = await authenticate("tok", ENV, { createClientImpl });
    expect(user).toEqual({ id: "u1", email: "a@ledsone.test", role: "operator" });
  });

  it("refuses an expired or invalid token with 401", async () => {
    const { createClientImpl } = stubSupabase({ user: null, userError: { message: "jwt expired" } });
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(UnauthorizedError);
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(/expired/i);
  });

  it("refuses a Supabase user with no app_user row — this is the no-self-registration rule", async () => {
    // Anyone who can create a Supabase auth user would otherwise be in. Membership
    // is the app_user row, which only an admin can create.
    const { createClientImpl } = stubSupabase({ row: null });
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(ForbiddenError);
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(/not authorised/i);
  });

  it("refuses a deactivated user even with a valid token", async () => {
    const { createClientImpl } = stubSupabase({
      row: { id: "u1", email: "a@b.c", role: "admin", is_active: false },
    });
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(/deactivated/i);
  });

  it("refuses an unrecognised role rather than defaulting to one", async () => {
    const { createClientImpl } = stubSupabase({
      row: { id: "u1", email: "a@b.c", role: "superuser", is_active: true },
    });
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(AuthConfigError);
  });

  it("refuses when the role lookup itself fails, rather than assuming", async () => {
    const { createClientImpl } = stubSupabase({ rowError: { message: "boom" } });
    await expect(authenticate("tok", ENV, { createClientImpl })).rejects.toThrow(AuthConfigError);
  });

  it("reads the role from the database, not from the token", async () => {
    // The stub's token says nothing about a role; the row says operator. A JWT claim
    // is frozen at sign-in, so a demoted admin would keep admin until expiry if the
    // claim were trusted.
    const { createClientImpl, keysUsed } = stubSupabase({
      row: { id: "u1", email: "a@b.c", role: "viewer", is_active: true },
    });
    const user = await authenticate("tok", ENV, { createClientImpl });
    expect(user.role).toBe("viewer");

    // The anon key validates the token; the service-role key does the row lookup.
    // Both are used, in that order, and the service-role key is never the one
    // handling the caller's token.
    expect(keysUsed).toEqual([ENV.anonKey, ENV.serviceRoleKey]);
  });
});

describe("role gates", () => {
  const user = (role: AppRole) => ({ id: "u", email: "e", role });

  it("admin passes every gate", () => {
    for (const w of ["viewer", "operator", "admin"] as AppRole[]) {
      expect(() => requireAtLeast(user("admin"), w)).not.toThrow();
    }
  });

  it("operator may act as an operator but not an admin", () => {
    expect(() => requireAtLeast(user("operator"), "operator")).not.toThrow();
    expect(() => requireAtLeast(user("operator"), "viewer")).not.toThrow();
    expect(() => requireAtLeast(user("operator"), "admin")).toThrow(ForbiddenError);
  });

  it("viewer may only view", () => {
    expect(() => requireAtLeast(user("viewer"), "viewer")).not.toThrow();
    expect(() => requireAtLeast(user("viewer"), "operator")).toThrow(ForbiddenError);
    expect(() => requireAtLeast(user("viewer"), "admin")).toThrow(ForbiddenError);
  });

  it("a refusal says which role is needed and which the account holds", () => {
    try {
      requireAtLeast(user("viewer"), "operator");
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as Error).message).toContain("operator");
      expect((err as Error).message).toContain("viewer");
    }
  });

  it("maps refusals onto the right HTTP statuses", () => {
    expect(statusForError(new UnauthorizedError())).toBe(401);
    expect(statusForError(new ForbiddenError())).toBe(403);
    // An unknown error must not become a 200 or a 403; it is a server fault.
    expect(statusForError(new Error("something else"))).toBe(500);
    expect(statusForError("not an error at all")).toBe(500);
  });
});
