/**
 * The ONLY file that touches the inventory database connection string.
 *
 * Kept tiny on purpose. Everything that could leak a credential — reading the
 * environment, building a client, formatting an error — happens here, so reviewing
 * the credential handling means reviewing one short file rather than a call graph.
 *
 * RULES THIS FILE ENFORCES
 *   1. The DSN is read from the environment at call time and never returned,
 *      logged, or attached to an error. `redactDsn` exists so that a diagnostic can
 *      say WHICH host failed without saying who connected to it.
 *   2. Inventory access is read-only. The role is read-only by GRANT
 *      (`dbhub_readonly`: INSERT/UPDATE/DELETE all false, verified 2026-11-19), and
 *      on top of that every transaction is opened READ ONLY, so a future change that
 *      accidentally sends a write fails at the server rather than succeeding
 *      quietly if the GRANTs are ever loosened.
 *   3. A connection is per-invocation and always released. A module-level pool in a
 *      serverless function outlives the request unpredictably; the query is 21-120 ms,
 *      so a fresh connection is the simpler correct choice.
 *
 * NEVER import this from anything under app/ — that is browser code, and the bundler
 * would be asked to resolve `pg`. The provider takes an injected QueryFn precisely so
 * the UI and the tests never reach this file.
 */
// `pg` is CommonJS. A named import (`import { Client } from "pg"`) type-checks and
// bundles, but throws "Named export 'Client' not found" when the file is loaded as
// real ESM — which is how a Vercel Node function can end up running. The default
// import plus destructure works under both, so the runtime cannot decide this for us.
import pg from "pg";
const { Client } = pg;
import type { QueryFn } from "./inventory-provider.js";

/** Environment variable holding the read-only inventory DSN. */
export const INVENTORY_DSN_VAR = "INVENTORY_DATABASE_URL";

export class InventoryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryConfigError";
  }
}

export class InventoryUnavailableError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = "InventoryUnavailableError";
  }
}

/**
 * `postgres://user:pass@host:5432/db` -> `host:5432/db`.
 * Safe to put in a log line or an error message; useless to an attacker.
 */
export function redactDsn(dsn: string): string {
  try {
    const u = new URL(dsn);
    return `${u.hostname}:${u.port || "5432"}${u.pathname}`;
  } catch {
    return "<unparseable DSN>";
  }
}

function readDsn(env: NodeJS.ProcessEnv = process.env): string {
  const dsn = env[INVENTORY_DSN_VAR];
  if (!dsn || !dsn.trim()) {
    // Fail closed, and say what to set without hinting at a value.
    throw new InventoryConfigError(
      `${INVENTORY_DSN_VAR} is not set. Live stock is unavailable until the ` +
        `read-only inventory DSN is configured as a server-side environment variable.`
    );
  }
  return dsn;
}

/** Statement timeout. A stock refresh that takes this long has already failed. */
const STATEMENT_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 8_000;

/**
 * Makes the `ssl` option below actually decide.
 *
 * `pg` 8.13+ reads `sslmode` out of the connection string and treats `require`,
 * `prefer` and `verify-ca` as aliases for `verify-full` — and that takes precedence
 * over the `ssl` object passed to the Client. The replica presents a self-signed
 * certificate, so a DSN carrying `?sslmode=require` fails with
 * `self-signed certificate` however the client is configured. Found by connecting,
 * not by reading: the first attempt failed exactly that way.
 *
 * So the mode is stripped and re-stated with `uselibpqcompat=true`, which restores
 * libpq semantics where `require` means "encrypt, do not verify the issuer" — which
 * is what `rejectUnauthorized: false` already asks for. The transport stays
 * encrypted; the server is not authenticated. That trade-off is acceptable for an
 * inventory SELECT over a private link and must not be copied anywhere that carries
 * more than that.
 *
 * Returns the DSN unchanged if it cannot be parsed, so a malformed value still
 * fails in the connect path with a redacted message rather than here.
 */
export function normaliseSsl(dsn: string): string {
  try {
    const u = new URL(dsn);
    u.searchParams.delete("sslmode");
    u.searchParams.delete("ssl");
    u.searchParams.set("uselibpqcompat", "true");
    u.searchParams.set("sslmode", "require");
    return u.toString();
  } catch {
    return dsn;
  }
}

/**
 * Runs `fn` with a read-only query function bound to a fresh connection.
 *
 * The connection is always closed, including when `fn` throws, so a failed refresh
 * cannot leak a socket into the next invocation.
 */
export async function withInventoryQuery<T>(
  fn: (query: QueryFn) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const dsn = readDsn(env);
  const client = new Client({
    connectionString: normaliseSsl(dsn),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    // The managed replica terminates plaintext connections. `rejectUnauthorized` is
    // false because the server presents a self-signed certificate; that is a
    // deliberate, documented trade-off rather than an oversight, and it is the same
    // posture the existing read-only tooling uses. It encrypts the transport but
    // does not authenticate the server, so it must not be copied to a path that
    // carries anything more sensitive than an inventory SELECT.
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
  } catch (err) {
    // The DSN must not reach the message: a connection error is exactly where a
    // library is most tempted to echo what it tried to connect with.
    throw new InventoryUnavailableError(
      `Could not reach the inventory database (${redactDsn(dsn)}). Live stock is ` +
        `unavailable; the last imported snapshot is still usable.`,
      err
    );
  }

  try {
    // Belt and braces over the read-only GRANTs: the server itself now refuses a
    // write for the life of this transaction.
    await client.query("begin transaction read only");

    const query: QueryFn = async (sql, params) => {
      const res = await client.query(sql, params as unknown[]);
      return { rows: res.rows as Record<string, unknown>[] };
    };

    const out = await fn(query);
    await client.query("commit");
    return out;
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      /* the connection is being discarded anyway */
    }
    if (err instanceof InventoryConfigError || err instanceof InventoryUnavailableError) throw err;
    throw new InventoryUnavailableError(
      `Inventory query failed against ${redactDsn(dsn)}.`,
      err
    );
  } finally {
    // `end()` can itself throw on an already-broken socket; that must not mask the
    // real error above.
    await client.end().catch(() => {});
  }
}
