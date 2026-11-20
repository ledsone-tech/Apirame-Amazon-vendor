/**
 * GET /api/stock/availability — Module 6, low stock, back in stock, and internal
 * availability RECOMMENDATIONS.
 *
 * WHAT THIS ENDPOINT DOES NOT DO
 * Requirement 3.6 asks for products to be set Temporarily Unavailable automatically
 * and reactivated when stock returns. Both are writes to a live Amazon listing. We
 * hold no authorised Vendor Central API, and brief section 17 forbids changing
 * Amazon listings. So this computes advice, stores nothing on Amazon, and the
 * response never claims otherwise.
 *
 * It also writes nothing to LEDSone and never alters an operator's Send Qty — the
 * existing stock path is read-only by GRANT and stays that way.
 *
 * WHERE THE FIGURES COME FROM
 * `stock_snapshot` / `stock_snapshot_row`, which the daily refresh already writes.
 * Two snapshots are read, not one: back-in-stock is a TRANSITION, and without the
 * previous figure a first run would report every healthy SKU as newly recovered.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import {
  readGlobalStockLimit,
  readResolvedMapping,
  readStockSnapshots,
  readStockThresholds,
} from "../../src/server/inventory-read.js";
import {
  assessAvailability,
  resolveMinQty,
  stockTrend,
  type AvailabilityAssessment,
} from "../../src/domain/inventory/availability.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const MAX_ROWS_OUT = 3_000;
/** Snapshots read for the history sparkline. */
const HISTORY_DEPTH = 30;

async function build(db: SupabaseClient, market: Market) {
  const [snapshots, thresholds, globalLimit, mapping] = await Promise.all([
    readStockSnapshots(db, market, HISTORY_DEPTH),
    readStockThresholds(db, market),
    readGlobalStockLimit(db),
    readResolvedMapping(db, market),
  ]);

  const current = snapshots[0];
  const previous = snapshots[1];

  if (!current) {
    return {
      hasSnapshot: false,
      assessments: [] as AvailabilityAssessment[],
      counts: null,
      globalLimit,
      stockAsAt: null,
      stockIsLive: null,
      previousAsAt: null,
      history: [] as unknown[],
      snapshotsHeld: 0,
      unmatchedSkuCount: 0,
    };
  }

  // SKU -> the ASINs that resolve to it, so a low-stock row can name the product.
  const asinsBySku = new Map<string, string[]>();
  for (const [asin, m] of mapping) {
    if (!m.correctSku) continue;
    const key = m.correctSku.trim().toUpperCase();
    const list = asinsBySku.get(key);
    if (list) list.push(asin);
    else asinsBySku.set(key, [asin]);
  }

  const assessments: (AvailabilityAssessment & { asins: string[] })[] = [];
  for (const [sku, quantity] of current.bySku) {
    const { minQty, isOverride } = resolveMinQty(sku, thresholds, globalLimit);
    const previousQuantity = previous ? previous.bySku.get(sku) ?? null : null;
    assessments.push({
      ...assessAvailability({ sku, quantity, previousQuantity, minQty, isOverride }),
      asins: asinsBySku.get(sku) ?? [],
    });
  }

  // A threshold set for a SKU that is not in the snapshot at all. Worth surfacing:
  // somebody configured a minimum for something we cannot see, which is usually a
  // typo or a discontinued line, and silently ignoring it hides both.
  const unmatchedThresholds: string[] = [];
  for (const [sku, t] of thresholds) {
    if (t.isActive && !current.bySku.has(sku)) unmatchedThresholds.push(sku);
  }

  const counts = {
    skus: assessments.length,
    belowMinimum: assessments.filter((a) => a.state === "RECOMMEND_UNAVAILABLE").length,
    newlyBelow: assessments.filter((a) => a.state === "RECOMMEND_UNAVAILABLE" && a.changed).length,
    backInStock: assessments.filter((a) => a.state === "RECOMMEND_REACTIVATE").length,
    available: assessments.filter((a) => a.state === "AVAILABLE").length,
    unknown: assessments.filter((a) => a.state === null).length,
    overrides: [...thresholds.values()].filter((t) => t.isActive).length,
    unmatchedThresholds: unmatchedThresholds.length,
  };

  // History for the SKUs that are actually in trouble; a sparkline for 5,000 SKUs
  // would be megabytes nobody looks at.
  const watch = assessments
    .filter((a) => a.state === "RECOMMEND_UNAVAILABLE" || a.state === "RECOMMEND_REACTIVATE")
    .slice(0, 200)
    .map((a) => a.sku);

  const ordered = [...snapshots].reverse(); // oldest first
  const history = watch.map((sku) =>
    stockTrend(
      sku,
      ordered.map((s) => ({ at: s.fetchedAt, quantity: s.bySku.get(sku) ?? null }))
    )
  );

  const order: Record<string, number> = {
    RECOMMEND_UNAVAILABLE: 0,
    RECOMMEND_REACTIVATE: 1,
    AVAILABLE: 3,
  };
  assessments.sort((a, b) => {
    const ao = a.state === null ? 2 : order[a.state] ?? 4;
    const bo = b.state === null ? 2 : order[b.state] ?? 4;
    if (ao !== bo) return ao - bo;
    return (a.quantity ?? 0) - (b.quantity ?? 0);
  });

  return {
    hasSnapshot: true,
    assessments: assessments.slice(0, MAX_ROWS_OUT),
    truncated: assessments.length > MAX_ROWS_OUT,
    counts,
    globalLimit,
    stockAsAt: current.fetchedAt,
    stockIsLive: current.isLive,
    previousAsAt: previous?.fetchedAt ?? null,
    unmatchedSkuCount: current.unmatchedSkuCount,
    unmatchedThresholds: unmatchedThresholds.slice(0, 100),
    history,
    snapshotsHeld: snapshots.length,
  };
}

export async function GET(req: Request): Promise<Response> {
  let env;
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  try {
    const user = await authenticate(bearerToken(req.headers), env);
    requireAtLeast(user, "viewer");
  } catch (err) {
    const status = statusForError(err);
    return json({ error: err instanceof Error ? err.message : "Not authorised." }, status === 500 ? 401 : status);
  }

  const url = new URL(req.url);
  const market = (url.searchParams.get("market") ?? "UK").toUpperCase() as Market;
  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const out = await build(db, market);

    return json({
      market,
      units: MARKETS[market].units,
      ...out,
      // The response says what it is, so no screen has to remember.
      advisory: {
        isAdvisory: true,
        statement:
          "These are internal recommendations. No Amazon listing has been changed and " +
          "none will be: this system holds no authorised Vendor Central write access. " +
          "An operator reviews each recommendation and acts on Amazon themselves.",
      },
      metric: {
        source: "inventory.physical_product_stock via stock_snapshot (ledsone, read-only)",
        grain: "Correct SKU x snapshot",
        channel: "LEDSone warehouse",
        marketplace: null,
        currency: null,
        caveat:
          "Warehouse stock serves every channel, not Vendor alone. A SKU with no stock " +
          "record is reported as unknown, never as zero, and never triggers a recommendation.",
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Availability report failed." }, 500);
  }
}
