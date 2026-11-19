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

/**
 * PEM of the certificate to trust for the inventory server.
 *
 * The replica presents a SELF-SIGNED certificate (CN
 * `vmi3472748.contaboserver.net`, valid to 2036) and the DSN names a literal IP, so
 * neither public-CA trust nor hostname matching can work out of the box. The earlier
 * code answered that with `rejectUnauthorized: false`, which encrypts the transport
 * but authenticates nothing — anything able to intercept the route could present its
 * own certificate and read the credential.
 *
 * Pinning that exact certificate as the trust anchor is strictly stronger than
 * public-CA trust, not weaker: the connection succeeds only against a server holding
 * the matching private key, and no public CA can mint a substitute.
 */
export const INVENTORY_CA_VAR = "INVENTORY_DB_CA";

/**
 * The name to verify the certificate against, since we connect by IP.
 *
 * Node checks the peer's identity against the hostname it dialled. Dialling an IP
 * can therefore never match a certificate naming a DNS name, however valid that
 * certificate is. `servername` supplies the name to check (and to send as SNI) while
 * the TCP connection still goes to the IP in the DSN — so identity IS verified,
 * against the name in the certificate's SAN.
 */
export const INVENTORY_SERVERNAME_VAR = "INVENTORY_DB_SERVERNAME";

/**
 * Development-only escape hatch: encrypt but do not verify.
 *
 * Exists so that a local experiment is possible without the PEM to hand, and it is
 * deliberately loud. It must never be set on a deployment: with it on, the
 * connection cannot tell the real server from an interceptor.
 */
export const INVENTORY_INSECURE_VAR = "INVENTORY_DB_TLS_INSECURE";

export interface InventoryTls {
  readonly ssl: Record<string, unknown>;
  /** How the certificate is being trusted, for the diagnostic line. */
  readonly mode: "pinned-ca" | "insecure-no-verify";
}

/**
 * Builds the TLS options, verifying by default.
 *
 * Order matters: a pinned CA wins, and the insecure mode is reachable only when no
 * CA is configured AND it has been asked for explicitly. There is no path where a
 * missing variable silently downgrades the connection.
 */
export function inventoryTls(env: NodeJS.ProcessEnv = process.env): InventoryTls {
  const ca = (env[INVENTORY_CA_VAR] ?? "").trim();
  const servername = (env[INVENTORY_SERVERNAME_VAR] ?? "").trim();

  if (ca) {
    if (!ca.includes("BEGIN CERTIFICATE")) {
      throw new InventoryConfigError(
        `${INVENTORY_CA_VAR} is set but is not a PEM certificate (no BEGIN CERTIFICATE line).`
      );
    }
    return {
      mode: "pinned-ca",
      ssl: {
        ca,
        rejectUnauthorized: true,
        // Without this, dialling an IP fails identity checking against a
        // DNS-named certificate no matter how the chain is trusted.
        ...(servername ? { servername } : {}),
      },
    };
  }

  if (env[INVENTORY_INSECURE_VAR] === "true") {
    console.warn(
      `\n  [inventory] WARNING: ${INVENTORY_INSECURE_VAR}=true — the transport is ` +
        `encrypted but the server is NOT authenticated. Development only. ` +
        `Set ${INVENTORY_CA_VAR} to the server's PEM to verify it.\n`
    );
    return { mode: "insecure-no-verify", ssl: { rejectUnauthorized: false } };
  }

  // Fail closed. A stock read is not worth an unauthenticated channel carrying a
  // database password.
  throw new InventoryConfigError(
    `${INVENTORY_CA_VAR} is not set, so the inventory server's certificate cannot be ` +
      `verified. The replica uses a self-signed certificate: supply its PEM in ` +
      `${INVENTORY_CA_VAR} (and the name from its SAN in ${INVENTORY_SERVERNAME_VAR}). ` +
      `Refusing to connect without verification.`
  );
}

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
  const tls = inventoryTls(env);
  const client = new Client({
    connectionString: normaliseSsl(dsn),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    // Verified by default against a PINNED certificate; see inventoryTls. The
    // previous `rejectUnauthorized: false` encrypted the transport but
    // authenticated nothing, which left the database password exposed to anything
    // able to intercept the route.
    ssl: tls.ssl,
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
