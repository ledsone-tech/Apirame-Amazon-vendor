/**
 * GET /api/stock/daily — the scheduled stock refresh.
 *
 * Reads live stock from the LEDSone replica for every SKU the current PO needs, and
 * stores it as a snapshot per market, so the dashboard opens with figures from this
 * morning rather than whatever was last imported by hand.
 *
 * WHY THIS IS AN ENDPOINT AND NOT A SCRIPT
 * Working out WHICH SKUs to ask for is domain logic: a Correct SKU can be a combo
 * (`A+B`), and a pack (`ABC2PK`) draws on its base SKU's stock. That expansion lives
 * in `src/domain/inventory/stock.ts` and is under characterisation test against the
 * original dashboard. A standalone script could not import it without duplicating
 * it, and a second copy of a rule is a rule that drifts.
 *
 * WHO MAY CALL IT
 * Vercel Cron, with `CRON_SECRET`; or a signed-in member of staff, for a manual
 * run. Both are checked — there is no unauthenticated path, because this opens a
 * connection to the inventory replica.
 *
 * WHAT IT WILL NOT DO
 * Nothing here writes to LEDSone. The role is SELECT-only and the transaction is
 * opened READ ONLY. It also never touches an operator's decisions: a snapshot is
 * reference data, and `resolveBatch` combines stock with decisions rather than
 * deriving one from the other — pinned by
 * tests/business-rules/stock-refresh-preserves-decisions.test.ts.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import { withInventoryQuery } from "../../src/server/db.js";
import { fetchStock } from "../../src/server/inventory-provider.js";
import { putStockSnapshot } from "../../src/server/store-actions.js";
import { stockQuerySkus, rejectedStockQuerySkus } from "../../src/domain/inventory/stock.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 300 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: JSON_HEADERS });

/** Constant-time-ish comparison, so a wrong secret leaks no length information. */
function secretMatches(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * Every SKU the market's current PO could draw stock from.
 *
 * `stockQuerySkus` applies the ORIGINAL dashboard's `/^[A-Z0-9_\-]+$/` guard, which
 * was its injection defence. The provider binds parameters, so that guard is not
 * needed for safety here — and it is wrong as a filter, because real rows in
 * inventory.products contain spaces and lower case. So the rejected set is added
 * back deliberately: dropping a SKU would make its line read as having no stock
 * record, which is indistinguishable on screen from being out of stock.
 */
async function neededSkus(db: SupabaseClient, market: Market): Promise<string[]> {
  const batch = await db
    .from("po_batch")
    .select("id")
    .eq("market", market)
    .eq("is_archived", false)
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (batch.error) throw new Error(`po_batch: ${batch.error.message}`);
  if (!batch.data) return [];

  const asins = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const page = await db
      .from("po_line")
      .select("asin")
      .eq("batch_id", (batch.data as { id: number }).id)
      .range(from, from + 999);
    if (page.error) throw new Error(`po_line: ${page.error.message}`);
    const got = (page.data ?? []) as { asin: string }[];
    for (const r of got) if (r.asin) asins.add(r.asin);
    if (got.length < 1000) break;
  }
  if (asins.size === 0) return [];

  // The resolved mapping: the current sheet with operator corrections layered over
  // it, so a SKU an operator fixed this morning is included.
  const correct = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const page = await db
      .from("mapping_resolved")
      .select("asin, correct_sku")
      .eq("market", market)
      .range(from, from + 999);
    if (page.error) throw new Error(`mapping_resolved: ${page.error.message}`);
    const got = (page.data ?? []) as { asin: string; correct_sku: string | null }[];
    for (const r of got) {
      if (r.correct_sku && asins.has(r.asin)) correct.add(r.correct_sku);
    }
    if (got.length < 1000) break;
  }

  const list = [...correct];
  return [...new Set([...stockQuerySkus(list), ...rejectedStockQuerySkus(list)])];
}

async function refreshMarket(db: SupabaseClient, market: Market, actorId: string) {
  const skus = await neededSkus(db, market);
  if (skus.length === 0) {
    return { market, skipped: "no current PO, or no mapped SKUs on it", skus: 0 };
  }

  const result = await withInventoryQuery((q) => fetchStock({ market, skus }, q));

  const stored = (await putStockSnapshot(
    db,
    { id: actorId, email: "", role: "operator" },
    {
      market,
      table: result.snapshot.table,
      at: result.snapshot.at,
      // True: this came from the database in this request. The import path stores
      // false, and a cached figure is never presented as live.
      isLive: true,
      note: `scheduled daily refresh (${MARKETS[market].units.join(", ")})`,
      unmatchedCount: result.diagnostics.unmatched.length,
    }
  )) as { snapshotId: string; skuCount: number };

  return {
    market,
    snapshotId: stored.snapshotId,
    requested: result.diagnostics.requested,
    matched: result.diagnostics.matched,
    unmatched: result.diagnostics.unmatched.length,
    // Surfaced, not swallowed: an ambiguous fold or a negative quantity is a
    // source-data problem somebody has to look at.
    ambiguous: result.diagnostics.ambiguous.length,
    negative: result.diagnostics.negative.length,
    at: result.snapshot.at,
  };
}

export async function GET(req: Request): Promise<Response> {
  const started = Date.now();

  let env;
  let actorId = "";
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  // --- who is calling? ------------------------------------------------------
  const cronSecret = (process.env.CRON_SECRET ?? "").trim();
  const header = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim() ?? "";
  const isCron = cronSecret !== "" && bearer !== "" && secretMatches(bearer, cronSecret);

  if (!isCron) {
    // Not the scheduler: it has to be a member of staff.
    try {
      const user = await authenticate(bearerToken(req.headers), env);
      requireAtLeast(user, "operator");
      actorId = user.id;
    } catch (err) {
      const status = statusForError(err);
      return json(
        { error: err instanceof Error ? err.message : "Not authorised." },
        status === 500 ? 401 : status
      );
    }
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // A scheduled run has no person behind it, so the snapshot is attributed to an
  // admin account. Without one it is left null rather than invented.
  if (isCron) {
    const admin = await db
      .from("app_user")
      .select("id")
      .eq("role", "admin")
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();
    actorId = admin.data ? String((admin.data as { id: string }).id) : "";
  }

  // --- do the work, per market ---------------------------------------------
  const results: unknown[] = [];
  const failures: { market: string; error: string }[] = [];

  for (const market of ["UK", "DE"] as Market[]) {
    try {
      results.push(await refreshMarket(db, market, actorId));
    } catch (err) {
      // One market failing must not stop the other: a UK outage should not also
      // leave DE on yesterday's figures.
      failures.push({
        market,
        error: err instanceof Error ? err.message : "unknown error",
      });
    }
  }

  const body = {
    ok: failures.length === 0,
    trigger: isCron ? "cron" : "manual",
    ms: Date.now() - started,
    results,
    ...(failures.length ? { failures } : {}),
  };
  // 207 when some markets worked and some did not, so a monitor can tell a partial
  // run from a clean one without parsing the body.
  return json(body, failures.length === 0 ? 200 : results.length ? 207 : 503);
}
