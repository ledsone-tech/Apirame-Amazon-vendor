/**
 * Server-side READ-ONLY adapter for `order_management.amazon_vendor_sales`.
 *
 * The only place in the application that knows the SQL for Amazon Vendor sales.
 * Like `inventory-provider.ts` it takes an injected `QueryFn` rather than opening a
 * connection, so every branch is testable without a database and the credential
 * handling stays in `db.ts`.
 *
 * WHAT IS VERIFIED (live replica, 2026-11-20)
 *   - This is the ONLY Amazon Vendor (1P) table in the estate. Everything else
 *     named "amazon" there is Seller Central (3P).
 *   - Grain `(report_period, asin, start_date)` is unique: 0 duplicate keys across
 *     all 79,929 rows.
 *   - `marketplace_id` is `A1F83G8C2ARO7P` and `currency_code` is `GBP` for 100% of
 *     rows. Both are still passed as filters rather than assumed, so a second
 *     marketplace appearing shows up as a filter that excludes it, not as a silent
 *     mix of currencies in one total.
 *   - Coverage: MONTH from 2023-09-01, DAY only from 2026-08-16.
 *
 * WHY `is_period_total` IS SELECTED AND NOT FILTERED HERE
 * It would be one word to add to the WHERE clause. It is deliberately not: the rows
 * are dropped during normalisation instead, so the number dropped is COUNTED and
 * recorded as a data-quality issue. Filtering in SQL would make the trap invisible —
 * and a trap nobody can see is one that comes back when somebody writes the next
 * query by hand.
 */
import type { QueryFn } from "./inventory-provider.js";
import type { RawVendorRow } from "../domain/vendor/normalise.js";
import type { VendorPeriodType } from "../domain/vendor/types.js";

/** Rows fetched per round trip. */
export const PAGE_SIZE = 5_000;

/**
 * Hard ceiling for one sync run. The whole table is ~80k rows, so this cannot be hit
 * by a normal window; reaching it means the window was wrong, and stopping is better
 * than pulling the entire history into a serverless function's memory.
 */
export const MAX_ROWS = 200_000;

export interface VendorSalesRequest {
  readonly periodType: VendorPeriodType;
  readonly marketplaceId: string;
  /** Inclusive ISO date; compared against `start_date`. */
  readonly from: string;
  /** Inclusive ISO date; compared against `start_date`. */
  readonly to: string;
}

export interface VendorSalesFetch {
  readonly rows: readonly RawVendorRow[];
  readonly truncated: boolean;
  readonly pages: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class VendorSalesRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VendorSalesRequestError";
  }
}

/**
 * Columns are listed explicitly rather than `select *`.
 *
 * A `*` would change shape the day a column is added upstream, and the normaliser
 * would carry on silently reading the columns it knows. Naming them means an
 * upstream rename fails loudly here instead.
 */
/**
 * DATE columns are cast to text IN SQL, deliberately.
 *
 * `pg` parses a DATE into a JS Date at LOCAL midnight, so a later `.toISOString()`
 * shifts it to the previous day east of Greenwich. The first real sync stored every
 * date one day early because of it — 19,125 rows, every figure correct, every date
 * wrong. Casting here means no Date object is ever constructed, so the timezone of
 * whatever machine runs this cannot affect what is stored. The normaliser also
 * handles Date inputs correctly now; this is the belt, that is the braces.
 */
const COLUMNS = [
  "asin",
  "report_period",
  "start_date::text as start_date",
  "end_date::text as end_date",
  "marketplace_id",
  "currency_code",
  "ordered_units",
  "ordered_revenue",
  "shipped_units",
  "shipped_cogs",
  "shipped_revenue",
  "customer_returns",
  "last_updated_date::text as last_updated_date",
  "is_period_total",
].join(", ");

/**
 * Reads one window of vendor sales, paging until exhausted.
 *
 * Every value is BOUND, never interpolated. The window comes from a scheduler or an
 * operator-facing endpoint, so it is untrusted input even though it looks like a date.
 *
 * The ORDER BY is on the verified-unique key, which makes keyset paging stable: with
 * an unstable sort, `OFFSET` can skip or repeat rows between pages and the totals
 * would be quietly wrong.
 */
export async function fetchVendorSales(
  request: VendorSalesRequest,
  query: QueryFn
): Promise<VendorSalesFetch> {
  if (request.periodType !== "DAY" && request.periodType !== "MONTH") {
    throw new VendorSalesRequestError(
      `periodType must be DAY or MONTH, got ${JSON.stringify(request.periodType)}.`
    );
  }
  if (!ISO_DATE.test(request.from) || !ISO_DATE.test(request.to)) {
    throw new VendorSalesRequestError("from and to must be ISO dates (YYYY-MM-DD).");
  }
  if (request.to < request.from) {
    throw new VendorSalesRequestError(
      `window ends (${request.to}) before it starts (${request.from}).`
    );
  }
  if (!request.marketplaceId.trim()) {
    throw new VendorSalesRequestError("marketplaceId is required.");
  }

  const sql =
    `select ${COLUMNS} ` +
    `from order_management.amazon_vendor_sales ` +
    `where report_period = $1 ` +
    `  and marketplace_id = $2 ` +
    `  and start_date >= $3::date ` +
    `  and start_date <= $4::date ` +
    `order by start_date, asin ` +
    `limit $5 offset $6`;

  const rows: RawVendorRow[] = [];
  let pages = 0;
  let truncated = false;

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await query(sql, [
      request.periodType,
      request.marketplaceId,
      request.from,
      request.to,
      PAGE_SIZE,
      offset,
    ]);
    pages++;
    rows.push(...page.rows);

    if (page.rows.length < PAGE_SIZE) break;
    if (rows.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
  }

  return { rows, truncated, pages };
}

/**
 * The earliest `start_date` present for a grain — the real start of history.
 *
 * Needed because "no sales in this window" and "we hold no data for this window" are
 * different answers, and only the source can tell them apart. DAY begins at
 * 2026-08-16, so a three-month question asked of DAY would be answered from barely
 * three months of history.
 */
export async function fetchCoverage(
  periodType: VendorPeriodType,
  marketplaceId: string,
  query: QueryFn
): Promise<{ first: string | null; last: string | null; lastUpdated: string | null }> {
  const res = await query(
    `select min(start_date)::text as first,
            max(end_date)::text as last,
            max(last_updated_date)::text as last_updated
       from order_management.amazon_vendor_sales
      where report_period = $1 and marketplace_id = $2 and is_period_total = false`,
    [periodType, marketplaceId]
  );
  const row = (res.rows[0] ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v).slice(0, 10));
  return { first: str(row["first"]), last: str(row["last"]), lastUpdated: str(row["last_updated"]) };
}
