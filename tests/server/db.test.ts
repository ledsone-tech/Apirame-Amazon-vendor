/**
 * Credential handling in the inventory connection layer.
 *
 * The requirement is absolute: "Never expose PostgreSQL credentials, host details or
 * connection strings to browser code or logs." A connection failure is exactly where
 * that leaks, because the natural thing for an error message to do is quote what it
 * tried to connect with — and that message then travels into a log aggregator, a
 * Vercel runtime log, and sometimes an HTTP response body.
 *
 * These tests do not open a connection. They pin the two properties that matter
 * without one: the DSN is never reproduced, and an absent DSN refuses rather than
 * falling back to something.
 */
import { describe, expect, it } from "vitest";
import {
  redactDsn,
  withInventoryQuery,
  InventoryConfigError,
  INVENTORY_DSN_VAR,
} from "../../src/server/db.js";

const SECRET_USER = "stockreader";
const SECRET_PASS = "s3cr3t-p4ssw0rd";
const DSN = `postgres://${SECRET_USER}:${SECRET_PASS}@db.example.internal:5432/ledsone`;

describe("redactDsn", () => {
  it("keeps host, port and database; drops user and password", () => {
    expect(redactDsn(DSN)).toBe("db.example.internal:5432/ledsone");
  });

  it("never reproduces the password or the user", () => {
    const out = redactDsn(DSN);
    expect(out).not.toContain(SECRET_PASS);
    expect(out).not.toContain(SECRET_USER);
    expect(out).not.toContain("@");
  });

  it("defaults the port rather than printing an empty one", () => {
    expect(redactDsn("postgres://u:p@host/db")).toBe("host:5432/db");
  });

  it("does not throw or echo the input on an unparseable DSN", () => {
    // The failure mode to avoid: a catch block that falls back to printing the raw
    // string it could not parse.
    const out = redactDsn("this is not a url but it does have a p4ssw0rd in it");
    expect(out).toBe("<unparseable DSN>");
    expect(out).not.toContain("p4ssw0rd");
  });
});

describe("a missing DSN fails closed", () => {
  it("refuses with a named variable and no value", async () => {
    await expect(
      withInventoryQuery(async () => "never runs", {} as NodeJS.ProcessEnv)
    ).rejects.toThrow(InventoryConfigError);
  });

  it("treats a blank DSN as absent rather than trying to connect", async () => {
    await expect(
      withInventoryQuery(async () => "never runs", {
        [INVENTORY_DSN_VAR]: "   ",
      } as NodeJS.ProcessEnv)
    ).rejects.toThrow(InventoryConfigError);
  });

  it("the refusal names the variable to set, and nothing else", async () => {
    try {
      await withInventoryQuery(async () => "x", {} as NodeJS.ProcessEnv);
      expect.unreachable("should have thrown");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain(INVENTORY_DSN_VAR);
      // It must not hint at a value, a host, or a fallback it might have used.
      expect(message).not.toMatch(/postgres:\/\//);
      expect(message).not.toContain("localhost");
    }
  });

  it("does not run the callback when configuration is missing", async () => {
    // Otherwise a caller could receive an empty-but-successful-looking result, which
    // for stock reads as "everything is out of stock".
    let ran = false;
    await withInventoryQuery(
      async () => {
        ran = true;
        return "x";
      },
      {} as NodeJS.ProcessEnv
    ).catch(() => {});
    expect(ran).toBe(false);
  });
});

describe("the browser can never reach this module", () => {
  it("db.ts is imported only by server code, never by anything under app/", async () => {
    // The provider takes an injected QueryFn precisely so the UI never imports `pg`.
    // If this ever fails, a connection string is one bundler change away from the
    // browser.
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const appSrc = fileURLToPath(new URL("../../app/src", import.meta.url));
    const offenders: string[] = [];

    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name)) continue;
        const text = readFileSync(p, "utf8");
        if (/from\s+["'].*server\/db|require\(["'].*server\/db|from\s+["']pg["']/.test(text)) {
          offenders.push(p);
        }
      }
    };
    walk(appSrc);

    expect(offenders).toEqual([]);
  });
});
