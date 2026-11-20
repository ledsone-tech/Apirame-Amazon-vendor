/**
 * GET /api/vendor/fbm-opportunities — Module 4, FBM products worth considering for
 * Vendor Central.
 *
 * This is the one Phase 5 endpoint that reads SELLER data on purpose, and the one
 * where mislabelling would be most expensive. Every figure it returns is tagged
 * Seller FBM, and none of it is mixed into a Vendor total. The Vendor side appears
 * only as "do we already sell this 1P", which is the question that decides whether
 * an ASIN is an opportunity at all.
 *
 * THE SCORE IS A RANKING AID, NOT AN ELIGIBILITY DECISION
 * Whether Amazon would accept an ASIN into the Vendor catalogue is Amazon's call and
 * appears in no data we hold. Nothing here is auto-approved; the shortlist is a
 * reading order for a person.
 *
 * PROFIT MARGIN IS ABSENT AND SAYS SO
 * The PDF asks for it. It needs a per-SKU cost, which does not exist in any readable
 * system, so it is excluded from the score rather than modelled into it — a 20%
 * portfolio rate applied to every candidate would move every score equally and add
 * nothing but false precision. Each row names the signals it lacked.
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
import { fetchFbmSales, fetchFbmReturns, fetchListingPrices } from "../../src/server/fbm-source.js";
import { readVendorPeriods } from "../../src/server/vendor-read.js";
import { readResolvedMapping, readStockSnapshots } from "../../src/server/inventory-read.js";
import {
  scoreCandidates,
  shortlist,
  DEFAULT_WEIGHTS,
  type FbmCandidate,
} from "../../src/domain/vendor/fbm-opportunity.js";
import { stockQuerySkus } from "../../src/domain/inventory/stock.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 120 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

/** Candidates considered. The 90-day Amazon window yields ~6,400 distinct ASINs. */
const MAX_CANDIDATES = 1_500;
const MIN_SIGNALS = 2;

const SITE_FOR_MARKET: Record<Market, string> = { UK: "UK", DE: "Germany" };

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

async function build(db: SupabaseClient, market: Market, windowDays: number) {
  const to = new Date().toISOString().slice(0, 10);
  const from = daysAgo(windowDays);
  const config = MARKETS[market];

  // One connection, three reads, then released. The replica is shared production
  // infrastructure and this endpoint is the heaviest in Phase 5.
  const { sales, returns, prices } = await withInventoryQuery(async (q) => {
    const sales = await fetchFbmSales(
      { marketPlaceIds: config.marketPlaceIds, from, to, limit: 20_000 },
      q
    );
    const returns = await fetchFbmReturns({ from, to, limit: 20_000 }, q);
    const prices = await fetchListingPrices({ site: SITE_FOR_MARKET[market] }, q);
    return { sales, returns, prices };
  });

  // Vendor presence: has this ASIN sold 1P in the same window?
  const vendorPeriods = config.hasVendorSales
    ? await readVendorPeriods(db, "MONTH", { from: `${from.slice(0, 7)}-01`, to })
    : [];
  const vendorUnitsByAsin = new Map<string, number>();
  for (const p of vendorPeriods) {
    if (p.shippedUnits === null) continue;
    vendorUnitsByAsin.set(p.asin, (vendorUnitsByAsin.get(p.asin) ?? 0) + p.shippedUnits);
  }

  const [mapping, snapshots] = await Promise.all([
    readResolvedMapping(db, market),
    readStockSnapshots(db, market, 1),
  ]);
  const stockBySku = snapshots[0]?.bySku ?? new Map<string, number>();

  const returnsByAsin = new Map<string, number>();
  for (const r of returns.rows) returnsByAsin.set(r.asin, r.returns);

  // Aggregate the (asin, sku) rows to one row per ASIN, keeping the biggest-selling
  // SKU as the representative, since that is the one a conversion would be about.
  const perAsin = new Map<string, { units: number; orders: number; sku: string | null; skuUnits: number }>();
  for (const row of sales.rows) {
    const current = perAsin.get(row.asin) ?? { units: 0, orders: 0, sku: null, skuUnits: -1 };
    current.units += row.units;
    current.orders += row.orders;
    if (row.units > current.skuUnits) {
      current.sku = row.sku;
      current.skuUnits = row.units;
    }
    perAsin.set(row.asin, current);
  }

  const candidates: FbmCandidate[] = [];
  let withoutStock = 0;
  let withoutPrice = 0;

  for (const [asin, agg] of [...perAsin.entries()]
    .sort((a, b) => b[1].units - a[1].units)
    .slice(0, MAX_CANDIDATES)) {
    // Stock through the mapping's Correct SKU and the SAME pack/combo expansion the
    // PO workflow uses, never through a raw listing SKU.
    const correct = mapping.get(asin)?.correctSku ?? null;
    let stockQty: number | null = null;
    if (correct) {
      for (const component of stockQuerySkus([correct])) {
        const v = stockBySku.get(component.trim().toUpperCase());
        if (v !== undefined) stockQty = (stockQty ?? 0) + v;
      }
    }
    if (stockQty === null) withoutStock++;

    const listing = prices.get(asin);
    if (!listing?.price) withoutPrice++;

    const returned = returnsByAsin.get(asin) ?? null;
    const returnRatePct =
      returned !== null && agg.units > 0
        ? Math.round((returned / agg.units) * 1e3) / 10
        : null;

    candidates.push({
      asin,
      sku: correct ?? agg.sku,
      fbmUnits: agg.units,
      fbmOrders: agg.orders,
      stockQty,
      sellingPrice: listing?.price ?? null,
      currency: listing?.currency ?? null,
      returnRatePct,
      vendorUnits: vendorUnitsByAsin.get(asin) ?? null,
    });
  }

  const scored = scoreCandidates(candidates, { days: windowDays, minSignals: MIN_SIGNALS }, DEFAULT_WEIGHTS);
  const list = shortlist(scored);

  return {
    window: { from, to, days: windowDays },
    counts: {
      candidates: candidates.length,
      shortlisted: list.length,
      alreadyVendor: scored.filter((c) => c.eligibility === "ALREADY_VENDOR").length,
      insufficientSignals: scored.filter((c) => c.eligibility === "INSUFFICIENT_SIGNALS").length,
      withoutStock,
      withoutPrice,
      unreadableQuantityRows: sales.unreadableQuantityRows,
    },
    shortlist: list.slice(0, 500),
    excludedStatuses: sales.excludedStatuses,
    returnsMarketSplitAvailable: returns.marketSplitAvailable,
    weights: DEFAULT_WEIGHTS,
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
  const daysRaw = Number(url.searchParams.get("days") ?? 90);
  const windowDays = Number.isFinite(daysRaw) ? Math.min(365, Math.max(7, Math.trunc(daysRaw))) : 90;

  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const out = await build(db, market, windowDays);

    return json({
      market,
      ...out,
      governance: {
        autoApproval: false,
        statement:
          "Nothing here is approved automatically. The score ranks candidates on the " +
          "signals we can measure; whether Amazon would accept an ASIN into the Vendor " +
          "catalogue is Amazon's decision and appears in no data we hold.",
      },
      unavailable: [
        {
          field: "Profit margin",
          reason:
            "No per-SKU cost exists in any readable system, so margin is excluded from " +
            "the score rather than modelled into it. A portfolio rate applied to every " +
            "candidate would move every score equally and add only false precision.",
        },
        {
          field: "Vendor eligibility",
          reason:
            "Whether Amazon would accept an ASIN as a Vendor line is not in any data we " +
            "hold. An FBM SKU is not automatically eligible.",
        },
        ...(out.returnsMarketSplitAvailable === false
          ? [
              {
                field: "Return rate by market",
                reason:
                  "marketplace_id is NULL on every row of customer_service.amazon_returns, " +
                  "so FBM return rates are all-markets and cannot be split to UK or DE.",
              },
            ]
          : []),
      ],
      metric: {
        source: "order_management.orders + order_item_info (Seller) vs amazon_vendor_sales (Vendor 1P)",
        grain: "ASIN over the selected window",
        channel: "Seller FBM",
        marketplace: MARKETS[market].amazonMarketplaceId,
        currency: MARKETS[market].vendorCurrency,
        caveat:
          `Cancelled and Refunded orders are excluded — they are 6.8% of Amazon orders ` +
          `and counting them would overstate velocity on exactly the products most ` +
          `likely to disappoint.`,
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "FBM opportunities failed." }, 500);
  }
}
