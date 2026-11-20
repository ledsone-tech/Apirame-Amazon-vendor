/**
 * Turns raw `order_management.amazon_vendor_sales` rows into `VendorPeriod`s.
 *
 * This is where the traps found in discovery are removed — ONCE, at the boundary —
 * rather than guarded in every query that follows. A rule applied in one place can
 * be tested in one place; a rule applied in fourteen queries is a rule that will be
 * forgotten in the fifteenth.
 *
 * WHAT IS REMOVED HERE, AND WHY IT MATTERS
 *   1. `is_period_total` rows. Amazon publishes report totals as rows sharing a
 *      single sentinel ASIN (93 DAY + 38 MONTH of them). Keep them and every revenue
 *      total roughly doubles, with a phantom best-seller at the top of each table.
 *   2. Rows from another marketplace or in another currency. Vendor data is UK/GBP
 *      only today; the day that changes, this must surface as an issue rather than
 *      quietly mixing EUR into a sterling total.
 *   3. Rows that cannot identify themselves — no ASIN, no date, an unknown grain, or
 *      a window that ends before it starts.
 *
 * Pure: no I/O, no clock, no database. Everything it decides is decided from its
 * arguments, so every branch is testable without a connection.
 */
import type {
  VendorDataIssue,
  VendorNormaliseResult,
  VendorPeriod,
  VendorPeriodType,
} from "./types.js";

export interface NormaliseOptions {
  /** The marketplace these rows must belong to, e.g. `A1F83G8C2ARO7P`. */
  readonly expectMarketplaceId: string;
  /** The currency these rows must be in, e.g. `GBP`. */
  readonly expectCurrency: string;
}

/** One raw row as the driver returns it. Deliberately loose. */
export type RawVendorRow = Record<string, unknown>;

const PERIOD_TYPES = new Set<string>(["DAY", "MONTH"]);

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

/**
 * A metric, or null when Amazon did not report one.
 *
 * Note what is NOT done: an unparseable or absent value becomes null, never 0.
 * `Number("")` is 0 in JavaScript, which is exactly the silent corruption the brief
 * warns about — "never silently replace missing data with zero".
 */
function metric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * `Date` and ISO strings both arrive here depending on the driver.
 *
 * THE OFF-BY-ONE THIS AVOIDS — found by running the real sync, not by a test.
 * `pg` parses a DATE column into a JS Date at LOCAL midnight. Calling
 * `.toISOString()` on that converts to UTC, which anywhere east of Greenwich lands
 * on the PREVIOUS day: on a UTC+5:30 machine, 2026-10-01 was stored as 2026-09-30.
 *
 * Nothing was lost and no count was wrong — 19,125 rows went in, every figure
 * correct — so the only symptom was that October contained nothing and September
 * 30th held a month's worth of sales. Reading the LOCAL components matches how the
 * driver built the value, and leaves string inputs untouched.
 */
function isoDate(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return "";
    const y = String(value.getFullYear()).padStart(4, "0");
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(value).trim();
  if (!s) return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? (m[1] as string) : "";
}

/**
 * Postgres `boolean` may arrive as a boolean or as "t"/"true"/1 depending on the
 * driver and whether the row came back through JSON. Treating only `true` as true
 * would let a sentinel row through as a product, so every truthy spelling counts.
 */
function isTrue(value: unknown): boolean {
  if (value === true) return true;
  if (value === 1) return true;
  const s = String(value ?? "").trim().toLowerCase();
  return s === "true" || s === "t" || s === "1";
}

export function normaliseVendorRows(
  rows: readonly RawVendorRow[],
  options: NormaliseOptions
): VendorNormaliseResult {
  const periods: VendorPeriod[] = [];
  const issues: VendorDataIssue[] = [];
  const seen = new Set<string>();

  let periodTotalsExcluded = 0;
  let rejected = 0;

  const reject = (
    code: VendorDataIssue["code"],
    entityKey: string,
    detail: string,
    severity: VendorDataIssue["severity"] = "error"
  ) => {
    rejected++;
    issues.push({ severity, code, entity: "period", entityKey, detail });
  };

  for (const row of rows) {
    // (1) Report totals. Excluded first, before anything else can treat the
    // sentinel ASIN as a product.
    if (isTrue(row["is_period_total"])) {
      periodTotalsExcluded++;
      continue;
    }

    const asin = text(row["asin"]).toUpperCase();
    const periodType = text(row["report_period"]).toUpperCase();
    const startDate = isoDate(row["start_date"]);
    const endDate = isoDate(row["end_date"]);
    const key = `${asin}|${periodType}|${startDate}`;

    if (!asin) {
      reject("MISSING_ASIN", key, "row carries no ASIN");
      continue;
    }
    if (!PERIOD_TYPES.has(periodType)) {
      reject(
        "UNKNOWN_PERIOD_TYPE",
        key,
        `report_period ${JSON.stringify(text(row["report_period"]))} is neither DAY nor MONTH`
      );
      continue;
    }
    if (!startDate || !endDate) {
      reject("MISSING_DATE", key, "start_date or end_date is absent or unparseable");
      continue;
    }
    if (endDate < startDate) {
      reject("INVALID_WINDOW", key, `window ends (${endDate}) before it starts (${startDate})`);
      continue;
    }

    // (2) Channel and currency. Never converted, never assumed — a GBP total that
    // quietly absorbed a EUR row is wrong in a way nobody can see on screen.
    const marketplaceId = text(row["marketplace_id"]);
    if (marketplaceId !== options.expectMarketplaceId) {
      reject(
        "MARKETPLACE_MISMATCH",
        key,
        `marketplace ${JSON.stringify(marketplaceId)} is not the expected ` +
          `${JSON.stringify(options.expectMarketplaceId)}`
      );
      continue;
    }
    const currencyCode = text(row["currency_code"]).toUpperCase();
    if (currencyCode !== options.expectCurrency.toUpperCase()) {
      reject(
        "CURRENCY_MISMATCH",
        key,
        `currency ${JSON.stringify(currencyCode)} is not the expected ` +
          `${JSON.stringify(options.expectCurrency)}; refusing to mix currencies`
      );
      continue;
    }

    // (3) Duplicates. The source grain was measured unique, so a duplicate means the
    // source changed shape — worth saying out loud rather than overwriting.
    if (seen.has(key)) {
      reject("DUPLICATE_PERIOD", key, "a row for this (asin, period, start) was already read");
      continue;
    }
    seen.add(key);

    const shippedUnits = metric(row["shipped_units"]);
    const orderedUnits = metric(row["ordered_units"]);
    const customerReturns = metric(row["customer_returns"]);

    // Kept, not dropped: a negative is a real source-data problem somebody has to
    // look at, and discarding the row would hide it.
    if ((shippedUnits !== null && shippedUnits < 0) || (orderedUnits !== null && orderedUnits < 0)) {
      issues.push({
        severity: "warning",
        code: "NEGATIVE_UNITS",
        entity: "asin",
        entityKey: asin,
        detail: `negative units in ${startDate} (ordered ${orderedUnits}, shipped ${shippedUnits})`,
      });
    }

    // Possible legitimately — a return can land in a later period than its sale —
    // but at a single-period level it distorts a return rate, so it is surfaced.
    if (
      shippedUnits !== null &&
      customerReturns !== null &&
      customerReturns > shippedUnits &&
      shippedUnits >= 0
    ) {
      issues.push({
        severity: "warning",
        code: "RETURNS_EXCEED_SHIPPED",
        entity: "asin",
        entityKey: asin,
        detail: `${customerReturns} returned vs ${shippedUnits} shipped in ${startDate}`,
      });
    }

    periods.push({
      asin,
      periodType: periodType as VendorPeriodType,
      startDate,
      endDate,
      marketplaceId,
      currencyCode,
      orderedUnits,
      orderedRevenue: metric(row["ordered_revenue"]),
      shippedUnits,
      shippedCogs: metric(row["shipped_cogs"]),
      shippedRevenue: metric(row["shipped_revenue"]),
      customerReturns,
      lastUpdatedDate: isoDate(row["last_updated_date"]) || null,
    });
  }

  if (periodTotalsExcluded > 0) {
    issues.push({
      severity: "info",
      code: "PERIOD_TOTAL_EXCLUDED",
      entity: "period",
      entityKey: "-",
      detail:
        `${periodTotalsExcluded} report-total row(s) excluded; these are Amazon's own ` +
        `period totals, not products`,
    });
  }

  return {
    periods,
    issues,
    counts: {
      read: rows.length,
      kept: periods.length,
      periodTotalsExcluded,
      rejected,
    },
  };
}
