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
  inventoryTls,
  InventoryConfigError,
  INVENTORY_DSN_VAR,
  INVENTORY_CA_VAR,
  INVENTORY_SERVERNAME_VAR,
  INVENTORY_INSECURE_VAR,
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

describe("TLS is verified, not merely encrypted", () => {
  const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

  it("refuses to connect when no certificate is configured", () => {
    // The replica's certificate is self-signed and the DSN names an IP, so nothing
    // verifies out of the box. The old answer was `rejectUnauthorized: false`, which
    // encrypts the transport but authenticates nothing — anything able to intercept
    // the route could present its own certificate and read the database password.
    // Failing closed is the only safe default.
    expect(() => inventoryTls({} as NodeJS.ProcessEnv)).toThrow(InventoryConfigError);
    expect(() => inventoryTls({} as NodeJS.ProcessEnv)).toThrow(/INVENTORY_DB_CA/);
  });

  it("pins the certificate and VERIFIES it when the PEM is supplied", () => {
    const tls = inventoryTls({
      [INVENTORY_CA_VAR]: PEM,
      [INVENTORY_SERVERNAME_VAR]: "vmi3472748.contaboserver.net",
    } as NodeJS.ProcessEnv);

    expect(tls.mode).toBe("pinned-ca");
    expect(tls.ssl.rejectUnauthorized).toBe(true);
    // Trimmed, because an env var routinely arrives with trailing whitespace and a
    // stray newline must not stop the certificate parsing.
    expect(tls.ssl.ca).toBe(PEM.trim());
    expect(String(tls.ssl.ca)).toContain("BEGIN CERTIFICATE");
    // Required because the connection dials an IP: Node checks identity against the
    // name it dialled, which can never match a DNS-named certificate.
    expect(tls.ssl.servername).toBe("vmi3472748.contaboserver.net");
  });

  it("rejects a CA value that is not a certificate", () => {
    expect(() =>
      inventoryTls({ [INVENTORY_CA_VAR]: "not a pem" } as NodeJS.ProcessEnv)
    ).toThrow(/not a PEM certificate/);
  });

  it("the insecure mode needs an explicit opt-in and cannot happen by omission", () => {
    // Reachable only when asked for by name, and never as a fallback from a missing
    // variable. Development only.
    expect(() =>
      inventoryTls({ [INVENTORY_INSECURE_VAR]: "false" } as NodeJS.ProcessEnv)
    ).toThrow(InventoryConfigError);

    const tls = inventoryTls({ [INVENTORY_INSECURE_VAR]: "true" } as NodeJS.ProcessEnv);
    expect(tls.mode).toBe("insecure-no-verify");
    expect(tls.ssl.rejectUnauthorized).toBe(false);
  });

  it("a pinned CA wins over the insecure flag", () => {
    // So that a stray INVENTORY_DB_TLS_INSECURE left in an environment cannot
    // downgrade a properly configured deployment.
    const tls = inventoryTls({
      [INVENTORY_CA_VAR]: PEM,
      [INVENTORY_INSECURE_VAR]: "true",
    } as NodeJS.ProcessEnv);
    expect(tls.mode).toBe("pinned-ca");
    expect(tls.ssl.rejectUnauthorized).toBe(true);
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
