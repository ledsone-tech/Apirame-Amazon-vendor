/**
 * POST /api/stock/refresh — live stock for a set of component SKUs.
 *
 * The response shape is the one `app/src/components/StockLoader.tsx` has called
 * since Phase 3 ({ table, at, unmatched }), so deploying this function changes no UI
 * code. Extra diagnostics are additive fields the UI may ignore.
 *
 * ORDER OF OPERATIONS, AND WHY
 *   1. method check          — cheapest rejection first
 *   2. authenticate          — BEFORE the body is trusted and before any connection
 *                              is opened, so an unauthenticated caller can never
 *                              cause a database round trip
 *   3. validate the body     — market and SKUs
 *   4. query, read-only
 *
 * A viewer may read stock: it is reference data, and the role that must not be able
 * to change anything is enforced on the write routes, not here. Nothing on this path
 * writes.
 */
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import { withInventoryQuery } from "../../src/server/db.js";
import { fetchStock, MAX_SKUS } from "../../src/server/inventory-provider.js";
import type { Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs" };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  // A stock figure is per-request and must never be served from a shared cache.
  "cache-control": "no-store",
} as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

interface RefreshBody {
  readonly market?: unknown;
  readonly skus?: unknown;
}

/**
 * Named `POST` export, not `export default`.
 *
 * A default export on Vercel's Node runtime means the `(req, res) => void`
 * signature, and a Response returned from it is ignored - the request then hangs
 * until the 300s timeout rather than failing fast. Named method exports use the Web
 * fetch signature and give method routing for free.
 */
export async function POST(req: Request): Promise<Response> {

  // --- 1. who is calling? -------------------------------------------------
  let user;
  try {
    const env = readAuthEnv();
    user = await authenticate(bearerToken(req.headers), env);
    // Every signed-in, active member of staff may read stock.
    requireAtLeast(user, "viewer");
  } catch (err) {
    const status = statusForError(err);
    return json(
      { error: err instanceof Error ? err.message : "Not authorised." },
      status === 500 ? 401 : status
    );
  }

  // --- 2. what are they asking for? ---------------------------------------
  let body: RefreshBody;
  try {
    body = (await req.json()) as RefreshBody;
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const market = String(body.market ?? "").toUpperCase();
  if (market !== "UK" && market !== "DE") {
    return json({ error: `market must be "UK" or "DE", got ${JSON.stringify(body.market)}.` }, 400);
  }

  if (!Array.isArray(body.skus)) {
    return json({ error: "skus must be an array of strings." }, 400);
  }
  if (body.skus.length === 0) {
    // Not an error: a PO with no mapped SKUs yet asks for nothing. Returning an
    // empty table keeps the UI's single code path.
    return json({ table: {}, at: new Date().toISOString(), isLive: true, unmatched: [] });
  }
  if (body.skus.length > MAX_SKUS) {
    return json(
      { error: `Too many SKUs: ${body.skus.length}. The limit is ${MAX_SKUS} per request.` },
      413
    );
  }

  // --- 3. read, strictly read-only ----------------------------------------
  try {
    const result = await withInventoryQuery((query) =>
      fetchStock({ market: market as Market, skus: body.skus as string[] }, query)
    );

    return json({
      // The contract StockLoader already consumes.
      table: result.snapshot.table,
      at: result.snapshot.at,
      isLive: result.snapshot.isLive,
      unmatched: result.diagnostics.unmatched,
      // Additive. These exist so an operator is told what the query could not do,
      // rather than silently receiving a shorter table than they asked for.
      diagnostics: result.diagnostics,
    });
  } catch (err) {
    // `db.ts` has already stripped the DSN from anything it throws. Re-stringifying
    // an unknown error here would risk putting it back, so only our own message is
    // returned and the detail stays in the server log.
    const message =
      err instanceof Error && err.name.startsWith("Inventory")
        ? err.message
        : "Live stock is temporarily unavailable. Your imported snapshot is still usable.";
    console.error("stock refresh failed:", err instanceof Error ? err.name : "unknown");
    return json({ error: message }, 503);
  }
}
