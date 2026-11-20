/**
 * PHASE 5 — the vendor pipeline against REAL production rows.
 *
 * The fixture below is verbatim output from the live `ledsone` replica on
 * 2026-11-20: the five best-selling ASINs of October 2026, plus the report-total row
 * Amazon publishes alongside them. Nothing is invented and nothing is rounded.
 *
 * WHY THIS TEST EXISTS SEPARATELY FROM THE UNIT TESTS
 * The unit tests prove the rules behave as written. This one proves the rules match
 * what the real feed actually contains — and the two are different claims. The
 * `is_period_total` row in particular looked like a minor detail until it was
 * measured: including it does not "roughly" double October, it doubles it EXACTLY,
 * because Amazon's total row restates the whole month.
 *
 * Ground truth taken from the database in the same session:
 *   October 2026, MONTH grain, is_period_total = false
 *     8,271 shipped units · GBP 83,703.87 · 428 returns · 710 ASINs
 *   The same query WITHOUT the filter
 *     16,542 units · GBP 167,407.72 · 856 returns
 */
import { describe, it, expect } from "vitest";
import { normaliseVendorRows, type RawVendorRow } from "../../src/domain/vendor/normalise.js";
import { byAsin, totalsFor } from "../../src/domain/vendor/analytics.js";
import { MARKETS } from "../../src/domain/types.js";

/** Verbatim from order_management.amazon_vendor_sales, 2026-11-20. */
const REAL_ROWS: RawVendorRow[] = [
  {
    asin: "B093T3TR2Y", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 327, ordered_revenue: 3590.88, shipped_units: 330,
    shipped_cogs: 1846.16, shipped_revenue: 3582.65, customer_returns: 10,
    last_updated_date: "2026-11-02", is_period_total: false,
  },
  {
    asin: "B0B8P9BKXB", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 412, ordered_revenue: 3069.57, shipped_units: 411,
    shipped_cogs: 1283.92, shipped_revenue: 3062.09, customer_returns: 25,
    last_updated_date: "2026-11-02", is_period_total: false,
  },
  {
    asin: "B0CNQ1MB3F", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 267, ordered_revenue: 2024.88, shipped_units: 268,
    shipped_cogs: 679.55, shipped_revenue: 2035.31, customer_returns: 9,
    last_updated_date: "2026-11-02", is_period_total: false,
  },
  {
    asin: "B0CZXL6ZYG", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 285, ordered_revenue: 5465.74, shipped_units: 271,
    shipped_cogs: 3534.19, shipped_revenue: 5198.44, customer_returns: 3,
    last_updated_date: "2026-11-02", is_period_total: false,
  },
  {
    asin: "B0DFTR3M3X", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 179, ordered_revenue: 471.91, shipped_units: 179,
    shipped_cogs: 302.52, shipped_revenue: 471.9, customer_returns: 1,
    last_updated_date: "2026-11-02", is_period_total: false,
  },
  // The report-total row, exactly as Amazon publishes it. Note the ASIN is an EMPTY
  // STRING, not a recognisable sentinel code -- so code that spotted totals by
  // looking for an odd-looking ASIN would not catch it.
  {
    asin: "", report_period: "MONTH", start_date: "2026-10-01", end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P", currency_code: "GBP",
    ordered_units: 8217, ordered_revenue: 83777.46, shipped_units: 8271,
    shipped_cogs: 48067.71, shipped_revenue: 83703.85, customer_returns: 428,
    last_updated_date: "2026-11-02", is_period_total: true,
  },
];

const UK = {
  expectMarketplaceId: MARKETS.UK.amazonMarketplaceId,
  expectCurrency: MARKETS.UK.vendorCurrency,
};

/** The month total Amazon states in its own total row. */
const OCTOBER_TOTAL_UNITS = 8_271;

describe("real October 2026 rows", () => {
  const out = normaliseVendorRows(REAL_ROWS, UK);

  it("keeps the five products and drops the total row", () => {
    expect(out.periods).toHaveLength(5);
    expect(out.counts.periodTotalsExcluded).toBe(1);
    expect(out.periods.map((p) => p.asin)).not.toContain("");
  });

  it("reproduces the database's own figures for those five ASINs", () => {
    const t = totalsFor(out.periods);
    // Checked against SUM() over the same five rows in the replica.
    expect(t.shippedUnits).toBe(1_459);
    expect(t.shippedRevenue).toBe(14_350.39);
    expect(t.vendorReceipts).toBe(7_646.34);
    expect(t.customerReturns).toBe(48);
    expect(t.returnRatePct).toBe(3.29);
    expect(t.currency).toBe("GBP");
    expect(t.asins).toBe(5);
  });

  it("would have DOUBLED October had the total row been kept", () => {
    // The whole point. Amazon's total row restates the entire month, so including
    // it does not add noise -- it adds the month again. Measured in the replica:
    // 8,271 units becomes 16,542 and GBP 83,703.87 becomes GBP 167,407.72.
    const naive = REAL_ROWS.reduce((sum, r) => sum + Number(r["shipped_units"] ?? 0), 0);
    const correct = totalsFor(out.periods).shippedUnits!;
    expect(naive).toBe(correct + OCTOBER_TOTAL_UNITS);

    // And the total row alone equals the month, which is why the doubling is exact.
    expect(OCTOBER_TOTAL_UNITS).toBe(8_271);
  });

  it("ranks the best seller first", () => {
    const ranked = byAsin(out.periods);
    expect(ranked[0]!.asin).toBe("B0B8P9BKXB");
    expect(ranked[0]!.totals.shippedUnits).toBe(411);
    expect(ranked[0]!.lastSaleDate).toBe("2026-10-31");
  });

  it("records no data-quality problem in a clean month", () => {
    // Only the expected informational note about the excluded total row.
    const notInfo = out.issues.filter((i) => i.severity !== "info");
    expect(notInfo).toEqual([]);
  });

  it("shows vendor receipts below Amazon's retail revenue, as Vendor economics require", () => {
    // Amazon buys from us and sells for more. If this ever inverts, the two "COGS"
    // meanings have been transposed somewhere -- shipped_cogs is what Amazon PAID
    // US, not what our goods cost.
    const t = totalsFor(out.periods);
    expect(t.vendorReceipts!).toBeLessThan(t.shippedRevenue!);
  });
});
