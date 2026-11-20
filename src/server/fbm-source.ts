/**
 * Server-side READ-ONLY adapter for Amazon FBM (Seller) sales and returns.
 *
 * Module 4 compares what we sell ourselves against what we sell 1P, so this is the
 * one place in Phase 5 that reads SELLER data on purpose. Everything it returns is
 * labelled Seller FBM/FBA by the caller, and none of it may be mixed into a Vendor
 * figure.
 *
 * FOUR THINGS VERIFIED ON THE LIVE REPLICA (2026-11-20) THAT THE SQL DEPENDS ON
 *
 * 1. CHANNEL. Amazon seller accounts are `orders.sub_source_id` 8 ("amazon Ledsone"),
 *    6 ("amazon Dcvoltage") and 9 ("amazon SRM Amazon"). These are the same
 *    sub_sources that appear on `listings.amazon_listings`.
 *
 * 2. MARKET. `orders.market_place` is CHARACTER VARYING while `market_place.id` is
 *    INTEGER, so the join needs an explicit cast or it raises
 *    `operator does not exist: character varying = integer`. UK = 23, DE = 10.
 *
 * 3. CANCELLED ORDERS ARE REAL AND COMMON. Of 26,909 Amazon orders in 90 days, 1,164
 *    are Cancelled and 677 Refunded — 6.8%. Counting them would overstate velocity
 *    on exactly the products most likely to disappoint, so both are excluded.
 *
 * 4. QUANTITIES ARE TEXT. `item_quantity` and `real_qty` are both `character
 *    varying`, and 1,068 of 27,979 rows (3.8%) are blank or non-numeric. A bare
 *    `::int` would error on those; `coalesce(…, 0)` would silently treat them as
 *    zero. So the cast is guarded by a regex and the unreadable rows are COUNTED and
 *    returned, rather than being quietly dropped into the totals as nothing.
 */
import type { QueryFn } from "./inventory-provider.js";

export interface FbmSalesRequest {
  /** `order_management.market_place` ids, e.g. ["23"] for UK. */
  readonly marketPlaceIds: readonly string[];
  /** Amazon seller sub-sources. Defaults to the three verified accounts. */
  readonly subSourceIds?: readonly number[];
  readonly from: string;
  readonly to: string;
  /** Safety ceiling on rows returned. */
  readonly limit?: number;
}

export interface FbmSalesRow {
  readonly asin: string;
  readonly sku: string | null;
  readonly units: number;
  readonly orders: number;
  readonly lastOrderDate: string | null;
}

export interface FbmSalesResult {
  readonly rows: readonly FbmSalesRow[];
  /** Item rows whose quantity could not be read as a number. Reported, not zeroed. */
  readonly unreadableQuantityRows: number;
  readonly excludedStatuses: readonly string[];
}

export const AMAZON_SELLER_SUB_SOURCES = [8, 6, 9] as const;
/** Statuses that must not count as a sale. */
export const EXCLUDED_ORDER_STATUSES = ["Cancelled", "Refunded"] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class FbmRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FbmRequestError";
  }
}

function assertRequest(request: FbmSalesRequest): void {
  if (!ISO_DATE.test(request.from) || !ISO_DATE.test(request.to)) {
    throw new FbmRequestError("from and to must be ISO dates (YYYY-MM-DD).");
  }
  if (request.to < request.from) {
    throw new FbmRequestError(`window ends (${request.to}) before it starts (${request.from}).`);
  }
  if (request.marketPlaceIds.length === 0) {
    throw new FbmRequestError("at least one marketPlaceId is required.");
  }
}

/**
 * FBM units and orders per ASIN.
 *
 * Grain: one row per (asin, real_sku). An ASIN sold under two SKUs returns two rows;
 * the caller aggregates, because which SKU sold is useful for the Vendor conversion
 * question.
 */
export async function fetchFbmSales(
  request: FbmSalesRequest,
  query: QueryFn
): Promise<FbmSalesResult> {
  assertRequest(request);

  const subSources = [...(request.subSourceIds ?? AMAZON_SELLER_SUB_SOURCES)];
  const limit = Math.min(20_000, Math.max(1, request.limit ?? 10_000));

  // `$5::int[]` and `$1::text[]` keep the lists bound rather than interpolated.
  const sql =
    `select oi.item_asin as asin,
            nullif(btrim(coalesce(oi.real_sku, oi.item_sku, '')), '') as sku,
            sum(case when oi.item_quantity ~ '^[0-9]+$' then oi.item_quantity::int else 0 end) as units,
            count(distinct o.id) as orders,
            max(o.order_date)::text as last_order_date,
            sum(case when oi.item_quantity ~ '^[0-9]+$' then 0 else 1 end) as unreadable_qty
       from order_management.order_item_info oi
       join order_management.orders o on o.id = oi.order_id
      where o.sub_source_id = any($1::int[])
        and o.market_place::text = any($2::text[])
        and o.order_date >= $3::date
        and o.order_date <= $4::date
        and o.status is distinct from 'Cancelled'
        and o.status is distinct from 'Refunded'
        and oi.item_asin is not null
        and oi.item_asin <> ''
      group by 1, 2
      order by units desc
      limit $5`;

  const res = await query(sql, [
    subSources,
    [...request.marketPlaceIds],
    request.from,
    request.to,
    limit,
  ]);

  let unreadable = 0;
  const rows: FbmSalesRow[] = [];

  for (const r of res.rows) {
    const row = r as Record<string, unknown>;
    unreadable += Number(row["unreadable_qty"] ?? 0);
    rows.push({
      asin: String(row["asin"] ?? "").trim().toUpperCase(),
      sku: row["sku"] === null || row["sku"] === undefined ? null : String(row["sku"]).trim(),
      units: Number(row["units"] ?? 0),
      orders: Number(row["orders"] ?? 0),
      lastOrderDate: row["last_order_date"] ? String(row["last_order_date"]).slice(0, 10) : null,
    });
  }

  return {
    rows,
    unreadableQuantityRows: unreadable,
    excludedStatuses: EXCLUDED_ORDER_STATUSES,
  };
}

export interface FbmReturnRow {
  readonly asin: string;
  readonly returns: number;
}

/**
 * FBM/FBA returned units per ASIN, from `customer_service.amazon_returns`.
 *
 * THIS TABLE IS SELLER DATA. Verified: `fulfilment` is only ever `fbm` or `fba`
 * across all 17,445 rows, and there is not one Vendor row in it. It is correct to
 * use here, for an FBM return rate, and it must NEVER be used for Vendor returns —
 * which come from `amazon_vendor_sales.customer_returns` instead.
 *
 * `marketplace_id` is NULL on every row, so returns cannot be split by market. The
 * caller is told, and the rate is reported as all-markets rather than pretending to
 * be UK-only.
 */
export async function fetchFbmReturns(
  request: { from: string; to: string; subSourceIds?: readonly number[]; limit?: number },
  query: QueryFn
): Promise<{ rows: readonly FbmReturnRow[]; marketSplitAvailable: false }> {
  if (!ISO_DATE.test(request.from) || !ISO_DATE.test(request.to)) {
    throw new FbmRequestError("from and to must be ISO dates (YYYY-MM-DD).");
  }

  const subSources = [...(request.subSourceIds ?? AMAZON_SELLER_SUB_SOURCES)];
  const limit = Math.min(20_000, Math.max(1, request.limit ?? 10_000));

  const res = await query(
    `select r.asin as asin, sum(coalesce(r.qty, 0)) as returns
       from customer_service.amazon_returns r
      where r.sub_source = any($1::int[])
        and r.request_date >= $2::date
        and r.request_date <= $3::date
        and r.asin is not null
        and r.asin <> ''
      group by 1
      order by returns desc
      limit $4`,
    [subSources, request.from, request.to, limit]
  );

  return {
    rows: res.rows.map((r) => {
      const row = r as Record<string, unknown>;
      return {
        asin: String(row["asin"] ?? "").trim().toUpperCase(),
        returns: Number(row["returns"] ?? 0),
      };
    }),
    // Stated in the type, so a caller cannot assume a split that does not exist.
    marketSplitAvailable: false,
  };
}

/**
 * Current listing price per ASIN for a site, deduplicated.
 *
 * `listings.amazon_listings` holds MANY rows per ASIN — 12+ sites across two seller
 * accounts, with several statuses. A plain join multiplies everything downstream, so
 * this reduces to one row per ASIN with `distinct on`, preferring an Active listing
 * and breaking ties on id so the choice is deterministic.
 */
export async function fetchListingPrices(
  request: { site: string; subSourceIds?: readonly number[]; limit?: number },
  query: QueryFn
): Promise<Map<string, { price: number | null; currency: string | null; status: string | null }>> {
  const subSources = [...(request.subSourceIds ?? AMAZON_SELLER_SUB_SOURCES)];
  const limit = Math.min(50_000, Math.max(1, request.limit ?? 20_000));

  const res = await query(
    `select distinct on (l.asin)
            l.asin, l.price, l.currency, l.status
       from listings.amazon_listings l
      where l.site = $1
        and l.sub_source = any($2::int[])
        and l.asin is not null
        and l.asin <> ''
      order by l.asin, (l.status = 'Active') desc, l.id
      limit $3`,
    [request.site, subSources, limit]
  );

  const out = new Map<string, { price: number | null; currency: string | null; status: string | null }>();
  for (const r of res.rows) {
    const row = r as Record<string, unknown>;
    const asin = String(row["asin"] ?? "").trim().toUpperCase();
    if (!asin) continue;
    const price = row["price"] === null || row["price"] === undefined ? null : Number(row["price"]);
    out.set(asin, {
      price: price !== null && Number.isFinite(price) && price > 0 ? price : null,
      currency: row["currency"] ? String(row["currency"]) : null,
      status: row["status"] ? String(row["status"]) : null,
    });
  }
  return out;
}
