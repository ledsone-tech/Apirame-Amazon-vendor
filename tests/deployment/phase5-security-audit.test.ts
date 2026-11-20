/**
 * Phase 5F — the security audit, expressed as tests.
 *
 * Brief section 17 lists eight security requirements. A document asserting they hold
 * is worth little once somebody adds a fourteenth endpoint; these assertions run on
 * every commit and fail when a new file breaks the rule.
 *
 * Everything here is STATIC analysis over the source, deliberately. The behavioural
 * half (does a real anon key actually get zero rows?) needs a deployed Supabase
 * project and belongs in `tests/remote/`. These are the checks that can be made
 * without one, and they are the ones a reviewer would otherwise have to make by eye
 * across fourteen files.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const API_DIR = join(ROOT, "api");
const APP_SRC = join(ROOT, "app", "src");
const SERVER_DIR = join(ROOT, "src", "server");

function filesUnder(dir: string, ext: readonly string[], found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) filesUnder(p, ext, found);
    else if (ext.some((e) => name.endsWith(e))) found.push(p);
  }
  return found;
}

const API_FILES = filesUnder(API_DIR, [".ts"]);
const APP_FILES = filesUnder(APP_SRC, [".ts", ".tsx"]);
const SERVER_FILES = filesUnder(SERVER_DIR, [".ts"]);

const read = (p: string) => readFileSync(p, "utf8");
const name = (p: string) => relative(ROOT, p).replace(/\\/g, "/");

/**
 * Source with comments removed.
 *
 * Every check below is about what the CODE does. This file's first draft flagged
 * seven false positives, all of them comments explaining the very rule being
 * checked — `rather than select *`, `the previous rejectUnauthorized: false`,
 * `from inventory.product_images`. A linter that punishes documentation teaches
 * people to delete documentation.
 */
function code(p: string): string {
  return (
    read(p)
      // The repo checks out CRLF on Windows. Without this, `.*$` stops before the
      // trailing \r and the line-comment strip below silently matches nothing —
      // which is exactly how the first draft "passed" comments through as code.
      .replace(/\r/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/(^|\s)\/\/.*$/, "$1"))
      .join("\n")
  );
}

/**
 * Does this line look like SQL?
 *
 * The lookbehind matters: `request.from` and `item.values` contain SQL keywords at a
 * word boundary, so a naive `\bfrom\b` flags an error message as a query. Requiring
 * the keyword not to follow a dot or a word character keeps the check on real SQL.
 */
const SQL_KEYWORD =
  /(?<![.\w])(select|from|where|order\s+by|group\s+by|limit|offset|insert\s+into|values)(?![\w])/i;

/** Endpoints reached by the scheduler rather than a person. */
const CRON_ENDPOINTS = new Set(["api/stock/daily.ts", "api/vendor/sync.ts"]);

describe("every API endpoint authenticates", () => {
  it.each(API_FILES.map((f) => [name(f), f] as const))("%s requires a caller", (label, file) => {
    const src = read(file);
    // `api/store.ts` and friends may authenticate through a helper, so the check is
    // for the authenticate call rather than a particular shape.
    const authenticates = /\bauthenticate\s*\(/.test(src);
    const cronGuarded = /CRON_SECRET/.test(src) && /secretMatches\s*\(/.test(src);

    expect(
      authenticates || cronGuarded,
      `${label} has no authenticate() call and no CRON_SECRET guard. Every endpoint ` +
        `either identifies a person or proves it is the scheduler.`
    ).toBe(true);
  });

  it("scheduled endpoints check the secret AND still accept a signed-in operator", () => {
    for (const label of CRON_ENDPOINTS) {
      const src = read(join(ROOT, label));
      expect(/CRON_SECRET/.test(src), `${label} must read CRON_SECRET`).toBe(true);
      // A scheduler-only endpoint cannot be run by hand when something goes wrong at
      // 06:00, so both paths exist -- but the manual one is still authenticated.
      expect(/requireAtLeast\s*\(/.test(src), `${label} must still gate manual runs`).toBe(true);
    }
  });

  it("compares the scheduler secret without leaking its length", () => {
    for (const label of CRON_ENDPOINTS) {
      const src = read(join(ROOT, label));
      expect(/diff \|= /.test(src), `${label} should use the constant-time-ish compare`).toBe(true);
    }
  });
});

describe("writes are gated harder than reads", () => {
  const writeHandlers = API_FILES.filter((f) =>
    /export async function (POST|PUT|PATCH|DELETE)\b/.test(code(f))
  );

  /**
   * Endpoints whose write handler intentionally admits a viewer, with the reason.
   *
   * These are REVIEWED EXCEPTIONS, not oversights, and listing them here is the
   * point: adding a new one means editing this file and justifying it, rather than
   * quietly shipping a viewer-writable endpoint.
   */
  const VIEWER_WRITE_EXCEPTIONS: Record<string, string> = {
    "api/stock/refresh.ts":
      "Refreshes stock and stores a snapshot. A snapshot is reference data, not an " +
      "operational decision, and refreshing it changes no quantity, no decision and " +
      "nothing in LEDSone. Deliberate Phase 4 choice, documented in the handler.",
    "api/store.ts":
      "Dispatches by action; the role is per action via ACTION_ROLE, asserted " +
      "separately below. A literal role here would be wrong.",
  };

  it("there is at least one write endpoint to check", () => {
    expect(writeHandlers.length).toBeGreaterThan(0);
  });

  it.each(writeHandlers.map((f) => [name(f), f] as const))(
    "%s requires operator or above",
    (label, file) => {
      if (VIEWER_WRITE_EXCEPTIONS[label]) {
        expect(VIEWER_WRITE_EXCEPTIONS[label]!.length).toBeGreaterThan(40);
        return;
      }
      const src = code(file);
      // Split at the first write handler so a GET's `viewer` check cannot satisfy this.
      const idx = src.search(/export async function (POST|PUT|PATCH|DELETE)\b/);
      const writeHalf = src.slice(idx);
      expect(
        /requireAtLeast\([^)]*"(operator|admin)"/.test(writeHalf),
        `${label}: a business write must require operator or admin, not viewer.`
      ).toBe(true);
    }
  );

  it("every business decision in ACTION_ROLE needs an operator", () => {
    const src = code(join(SERVER_DIR, "store-actions.ts"));
    const block = /export const ACTION_ROLE[^{]*\{([\s\S]*?)\n\};/.exec(src)?.[1] ?? "";
    const entries = [...block.matchAll(/(\w+)\s*:\s*"(viewer|operator|admin)"/g)].map((m) => ({
      action: m[1]!,
      role: m[2]!,
    }));

    expect(entries.length, "ACTION_ROLE should be readable").toBeGreaterThan(5);

    // The only actions a viewer may perform, each because it changes no business
    // state: a stock snapshot is reference data, and settings are the user's own.
    const ALLOWED_VIEWER_ACTIONS = new Set(["putStockSnapshot", "putSettings"]);
    const unexpected = entries.filter((e) => e.role === "viewer" && !ALLOWED_VIEWER_ACTIONS.has(e.action));

    expect(
      unexpected.map((e) => e.action),
      "a new viewer-writable action was added without review"
    ).toEqual([]);
  });
});

describe("the browser bundle cannot reach a credential", () => {
  const FORBIDDEN = [
    "INVENTORY_DATABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "serviceRoleKey",
    "CRON_SECRET",
    "INVENTORY_DB_CA",
  ];

  it.each(FORBIDDEN)("app/ never mentions %s", (secret) => {
    const offenders = APP_FILES.filter((f) => read(f).includes(secret)).map(name);
    expect(
      offenders,
      `${secret} appears in browser code. Vite inlines what it can reach, and the ` +
        `anon key is public by design -- a server secret beside it is not.`
    ).toEqual([]);
  });

  it("app/ never imports the server database module", () => {
    // db.ts pulls in `pg`; importing it from the browser would both break the bundle
    // and drag the credential-handling code into it.
    const offenders = APP_FILES.filter((f) => /from\s+["'][^"']*server\/db\.js["']/.test(read(f))).map(name);
    expect(offenders).toEqual([]);
  });

  it("app/ never imports a server-only source adapter", () => {
    const offenders = APP_FILES.filter((f) =>
      /from\s+["'][^"']*(vendor-sales-source|fbm-source|inventory-provider|vendor-store|inventory-read|vendor-read)\.js["']/.test(
        read(f)
      )
    ).map(name);
    expect(offenders).toEqual([]);
  });
});

describe("LEDSone stays read-only", () => {
  /** Files that may open a connection to the replica. */
  const REPLICA_READERS = SERVER_FILES.filter((f) =>
    /order_management\.|inventory\.|listings\.|customer_service\./.test(code(f))
  );

  it("source adapters exist and are the only place with replica SQL", () => {
    expect(REPLICA_READERS.length).toBeGreaterThan(0);
    // The UI and the domain must contain no SQL at all against the replica.
    const leaked = [...APP_FILES, ...filesUnder(join(ROOT, "src", "domain"), [".ts"])].filter((f) =>
      /\b(from|join)\s+(order_management|inventory|listings|customer_service)\./i.test(code(f))
    );
    expect(leaked.map(name), "SQL against the replica belongs in src/server only").toEqual([]);
  });

  it.each(REPLICA_READERS.map((f) => [name(f), f] as const))(
    "%s issues no write statement against the replica",
    (label, file) => {
      const writes = code(file).match(
        /\b(insert\s+into|update\s+\w+\s+set|delete\s+from|truncate|drop\s+table|alter\s+table)\b/gi
      );
      expect(writes ?? [], `${label} appears to write to the replica`).toEqual([]);
    }
  );

  it("every replica transaction is opened read only", () => {
    const db = code(join(SERVER_DIR, "db.ts"));
    expect(db).toContain("begin transaction read only");
  });
});

describe("SQL is parameterised", () => {
  const SQL_FILES = SERVER_FILES.filter((f) => /\bselect\b/i.test(code(f)));

  it.each(SQL_FILES.map((f) => [name(f), f] as const))(
    "%s interpolates no VALUE into a SQL string",
    (label, file) => {
      const lines = code(file).split("\n");
      const suspicious = lines.filter((l) => {
        if (!/\$\{/.test(l)) return false;
        // Only lines that are actually SQL. An error message mentioning "window ends
        // (${request.to}) before it starts (${request.from})" is not a query, and
        // flagging it would train people to ignore this test.
        if (!SQL_KEYWORD.test(l)) return false;
        // A SHOUTING_CASE module constant is a fixed column list, not a caller's
        // value -- `select ${COLUMNS}` cannot carry an injection. Anything else can.
        const interpolations = [...l.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]!.trim());
        return interpolations.some((expr) => !/^[A-Z][A-Z0-9_]*$/.test(expr));
      });

      expect(
        suspicious,
        `${label} builds SQL from a non-constant expression. Values must be bound ($1, $2, …).`
      ).toEqual([]);
    }
  );

  it("every bound query passes its values as parameters", () => {
    // A query with a $1 placeholder must also hand the driver an array.
    for (const f of SQL_FILES) {
      const src = code(f);
      if (!/\$1\b/.test(src)) continue;
      expect(/query\(\s*[\s\S]{0,4000}?,\s*\[/.test(src), `${name(f)} uses $1 but passes no array`).toBe(true);
    }
  });

  it("named columns rather than select *", () => {
    const offenders = SERVER_FILES.filter((f) => /select\s+\*/i.test(code(f))).map(name);
    expect(
      offenders,
      "A `select *` changes shape when a column is added upstream, and the reader " +
        "carries on reading the columns it knows."
    ).toEqual([]);
  });
});

describe("bounded by construction", () => {
  const PAGING_READERS = SERVER_FILES.filter((f) => /\.range\(|limit \$|limit \d/i.test(read(f)));

  it("every paging reader has a row ceiling", () => {
    for (const f of PAGING_READERS) {
      const src = read(f);
      const bounded = /MAX_ROWS|MAX_SKUS|MAX_CANDIDATES|limit\s*\$|\blimit\s+\d/i.test(src);
      expect(bounded, `${name(f)} pages without a ceiling`).toBe(true);
    }
  });

  it("the replica connection carries a statement timeout", () => {
    const db = code(join(SERVER_DIR, "db.ts"));
    expect(/statement_timeout/.test(db)).toBe(true);
    expect(/connectionTimeoutMillis/.test(db)).toBe(true);
  });
});

describe("TLS to the replica is verified, not merely encrypted", () => {
  const db = code(join(SERVER_DIR, "db.ts"));

  it("fails closed when no CA is configured", () => {
    expect(db).toContain("Refusing to connect without verification");
  });

  it("the insecure mode needs an explicit opt-in and warns", () => {
    expect(/INVENTORY_DB_TLS_INSECURE/.test(db)).toBe(true);
    expect(/console\.warn/.test(db)).toBe(true);
  });

  it("never hardcodes rejectUnauthorized: false outside that escape hatch", () => {
    // Comments discuss the setting at length -- that is the documentation, not the
    // behaviour. Only live code counts, and there must be exactly one occurrence,
    // inside the branch somebody has to opt into.
    const occurrences = code(join(SERVER_DIR, "db.ts")).match(/rejectUnauthorized:\s*false/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it("verifies by default", () => {
    expect(code(join(SERVER_DIR, "db.ts"))).toContain("rejectUnauthorized: true");
  });
});

describe("errors never carry the credential", () => {
  it("db.ts redacts the DSN in every message it raises", () => {
    const db = code(join(SERVER_DIR, "db.ts"));
    expect(db).toContain("redactDsn");
    // A connection error is exactly where a library is most tempted to echo what it
    // tried to connect with.
    const raises = db.match(/new InventoryUnavailableError\([\s\S]{0,400}?\)/g) ?? [];
    expect(raises.length).toBeGreaterThan(0);
    for (const r of raises) {
      expect(/redactDsn\(dsn\)/.test(r), `an error is raised without redacting: ${r.slice(0, 120)}`).toBe(true);
    }
  });
});

describe("migrations carry RLS for every table they add", () => {
  const MIGRATIONS = filesUnder(join(ROOT, "supabase", "migrations"), [".sql"]);
  const all = MIGRATIONS.map(read).join("\n");

  it("every created table is also RLS-enabled somewhere", () => {
    const created = [...all.matchAll(/create table (\w+)/gi)].map((m) => m[1]!.toLowerCase());
    const enabled = new Set(
      [...all.matchAll(/alter table (\w+)\s+enable row level security/gi)].map((m) => m[1]!.toLowerCase())
    );
    const missing = created.filter((t) => !enabled.has(t));
    expect(missing, "a table without RLS is reachable through PostgREST").toEqual([]);
  });

  it("the mapping view keeps security_invoker after being replaced", () => {
    // 0004 fixed a real bypass here and warned a later CREATE OR REPLACE would undo
    // it. 0007 is that migration. CHECK 13 proves it at runtime; this proves the
    // statement is present at all.
    const replaced = (all.match(/create or replace view mapping_resolved/gi) ?? []).length;
    const reasserted = (all.match(/alter view mapping_resolved set \(security_invoker = true\)/gi) ?? []).length;
    expect(reasserted).toBeGreaterThanOrEqual(replaced - 1);
    expect(all).toMatch(/revoke all on mapping_resolved from anon/i);
  });
});
