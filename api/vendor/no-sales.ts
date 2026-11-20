/**
 * GET /api/vendor/no-sales — Module 2, Vendor stock with no sales for three months.
 *
 * THE SHAPE OF THE ANSWER
 * Not a list of failures. Four states, kept apart, because "sold nothing" and "we
 * have no figures" lead to opposite actions and look identical once either is
 * rendered as a 0.
 *
 * Measured on the replica on 2026-11-20 for a 2026-08-01..2026-10-31 window: of
 * 1,115 Vendor ASINs, 861 SOLD, 210 have history but NO rows in the window at all
 * (NO_SALES_DATA), 42 are genuine confirmed zeros and 2 are too new to judge. A
 * naive "three-month sum is zero" report would therefore name 252 non-sellers when
 * there are 42 — wrong about 210 of them.
 *
 * MONTH GRAIN, ALWAYS
 * Daily history begins 2026-08-16. A three-month window computed from DAY would sit
 * on the edge of its own history and report every older product as a non-seller.
 *
 * THE STOCK BRIDGE
 * ASIN to stock goes through the Whole Mapping sheet's correct SKU, never through
 * `listings.amazon_listings.sku`. Measured on the same day: the mapping reaches
 * 1,112 of 1,115 ASINs (99.7%) and 774 of 1,053 component SKUs reach a stock record
 * (73.5%), against 150 via the listings join — 5.2x better. The remaining SKUs have
 * NO stock record, which is reported as unknown and never as zero.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import { readVendorPeriods, readVendorFreshness } from "../../src/server/vendor-read.js";
import {
  readCostRate,
  readResolvedMapping,
  readStockSnapshots,
} from "../../src/server/inventory-read.js";
import {
  buildNoSalesRows,
  classifySales,
  threeMonthWindow,
  type SalesClassification,
} from "../../src/domain/vendor/no-sales.js";
import { modelledUnitCost, type MetricBasis } from "../../src/domain/inventory/cost.js";
import { stockQuerySkus } from "../../src/domain/inventory/stock.js";
import { MARKETS, type Market } from "../../src/domain/types.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const MAX_ROWS_OUT = 2_000;

/**
 * Units on hand for a Correct SKU.
 *
 * A Correct SKU can be a combo (`A+B`) or a pack (`ABC2PK`), and inventory is keyed
 * by neither — `stockQuerySkus` expands it into the component SKUs that exist, which
 * is the same expansion the PO workflow and the daily refresh already use. Reusing
 * it is the point: a second expansion would drift from the one under
 * characterisation test.
 *
 * Returns null when NO component has a stock record. A partial match still returns a
 * figure, because knowing one component is empty is useful; the caller is told how
 * many components were found.
 */
function stockForCorrectSku(
  correctSku: string,
  bySku: ReadonlyMap<string, number>
): { qty: number | null; componentsFound: number; componentsWanted: number } {
  const components = stockQuerySkus([correctSku]);
  if (components.length === 0) return { qty: null, componentsFound: 0, componentsWanted: 0 };

  let qty: number | null = null;
  let found = 0;
  for (const c of components) {
    const v = bySku.get(c.trim().toUpperCase());
    if (v === undefined) continue;
    found++;
    qty = (qty ?? 0) + v;
  }
  return { qty, componentsFound: found, componentsWanted: components.length };
}

async function build(db: SupabaseClient, market: Market, asOf: string, months: number) {
  const window = threeMonthWindow(asOf, months);

  // All MONTH history, not just the window: the state depends on when an ASIN FIRST
  // appears, and the last sale date can be years old.
  const allHistory = await readVendorPeriods(db, "MONTH", { from: "1900-01-01", to: asOf });

  const [mapping, snapshots, rate, freshness] = await Promise.all([
    readResolvedMapping(db, market),
    readStockSnapshots(db, market, 1),
    readCostRate(db, market),
    readVendorFreshness(db, "MONTH"),
  ]);

  const byAsin = new Map<string, VendorPeriod[]>();
  for (const p of allHistory) {
    const list = byAsin.get(p.asin);
    if (list) list.push(p);
    else byAsin.set(p.asin, [p]);
  }

  // The universe is every ASIN in the mapping sheet PLUS every ASIN with Vendor
  // history. An ASIN in the feed but absent from the sheet is a mapping gap worth
  // seeing, not a row to drop.
  const universe = new Set<string>([...byAsin.keys(), ...mapping.keys()]);

  const classifications: SalesClassification[] = [];
  for (const asin of universe) {
    classifications.push(
      classifySales({ asin, periods: byAsin.get(asin) ?? [], window, asOf })
    );
  }

  const snapshot = snapshots[0];
  const bySku = snapshot?.bySku ?? new Map<string, number>();

  // Stock and cost, per Correct SKU.
  const skuByAsin = new Map<string, string>();
  const stockBySku = new Map<string, number>();
  const costBySku = new Map<string, { value: number; basis: MetricBasis }>();
  const partialStock = new Map<string, { found: number; wanted: number }>();
  let unmappedAsins = 0;
  let noPriceSkus = 0;

  for (const asin of universe) {
    const m = mapping.get(asin);
    if (!m?.correctSku) {
      unmappedAsins++;
      continue;
    }
    const sku = m.correctSku;
    skuByAsin.set(asin, sku);

    if (!stockBySku.has(sku)) {
      const s = stockForCorrectSku(sku, bySku);
      if (s.qty !== null) stockBySku.set(sku, s.qty);
      if (s.componentsFound > 0 && s.componentsFound < s.componentsWanted) {
        partialStock.set(sku, { found: s.componentsFound, wanted: s.componentsWanted });
      }
    }

    if (!costBySku.has(sku)) {
      const unit = modelledUnitCost(m.fbmPrice, rate);
      if (unit.value !== null) costBySku.set(sku, { value: unit.value, basis: unit.basis });
      else if (m.fbmPrice === null) noPriceSkus++;
    }
  }

  const rows = buildNoSalesRows({ classifications, skuByAsin, stockBySku, costBySku });

  const counts = {
    universe: universe.size,
    sold: rows.filter((r) => r.state === "SOLD").length,
    confirmedZero: rows.filter((r) => r.state === "CONFIRMED_ZERO").length,
    noSalesData: rows.filter((r) => r.state === "NO_SALES_DATA").length,
    insufficientHistory: rows.filter((r) => r.state === "INSUFFICIENT_HISTORY").length,
    confirmedZeroWithStock: rows.filter((r) => r.state === "CONFIRMED_ZERO" && (r.stockQty ?? 0) > 0).length,
    unmappedAsins,
    withoutStockRecord: rows.filter((r) => r.stockQty === null).length,
    withoutPrice: noPriceSkus,
    partialStockSkus: partialStock.size,
  };

  // The alert population: a confirmed zero AND stock we are actually holding. The
  // other states are returned too, so the screen can show why a row is not here.
  const alerting = rows
    .filter((r) => r.state === "CONFIRMED_ZERO" && (r.stockQty ?? 0) > 0)
    .sort((a, b) => (b.stockValue ?? 0) - (a.stockValue ?? 0) || (b.stockQty ?? 0) - (a.stockQty ?? 0));

  const others = rows
    .filter((r) => !(r.state === "CONFIRMED_ZERO" && (r.stockQty ?? 0) > 0))
    .sort((a, b) => (b.daysWithoutSales ?? -1) - (a.daysWithoutSales ?? -1));

  return {
    window,
    counts,
    rows: [...alerting, ...others].slice(0, MAX_ROWS_OUT),
    truncated: rows.length > MAX_ROWS_OUT,
    stockAsAt: snapshot?.fetchedAt ?? null,
    stockIsLive: snapshot?.isLive ?? null,
    costRate: rate,
    freshness,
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
  const monthsRaw = Number(url.searchParams.get("months") ?? 3);
  const months = Number.isFinite(monthsRaw) ? Math.min(24, Math.max(1, Math.trunc(monthsRaw))) : 3;

  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);

  if (!MARKETS[market].hasVendorSales) {
    return json({
      market,
      available: false,
      reason:
        "LEDSone does not trade Amazon Vendor (1P) in this market, so there are no " +
        "Vendor sales against which to judge a non-seller. This is a fact about the " +
        "business, not a missing feed.",
    });
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const asOf = new Date().toISOString().slice(0, 10);
    const out = await build(db, market, asOf, months);

    return json({
      market,
      available: true,
      asOf,
      months,
      ...out,
      // Stated, not implied.
      unavailable: [
        ...(out.costRate === null
          ? [
              {
                field: "Stock value",
                reason:
                  "No cost rate is configured, so stock cannot be valued. No per-SKU " +
                  "measured cost exists in any readable system.",
              },
            ]
          : [
              {
                field: "Stock value is MODELLED",
                reason:
                  `Valued at ${out.costRate.pctOfSellingPrice}% of the sheet's FBM price ` +
                  `(${out.costRate.sourceKey}, scope ${out.costRate.scope}). This is a ` +
                  `portfolio rate, not a measured cost, and its scope is merchant rather ` +
                  `than Vendor. Treat it as an indication of scale, not a valuation.`,
              },
            ]),
      ],
      metric: {
        source: "order_management.amazon_vendor_sales + mapping_resolved + stock_snapshot",
        grain: "ASIN x calendar month",
        channel: "Vendor 1P",
        marketplace: MARKETS[market].amazonMarketplaceId,
        currency: MARKETS[market].vendorCurrency,
        caveat:
          `Window ${out.window.from} to ${out.window.to}, which ends at the close of last ` +
          `month: the current month is always partial and counting it would let a ` +
          `half-finished month look like a dead one.`,
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "No-sales report failed." }, 500);
  }
}
