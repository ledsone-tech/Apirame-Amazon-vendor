/**
 * Phase 5F — performance of the Business Intelligence domain at REAL volume.
 *
 * The figures the endpoints actually handle, taken from the replica on 2026-11-20:
 *   MONTH  19,125 rows over 38 months, 1,115 ASINs   <- Sales Analytics, Returns
 *   DAY    60,673 rows over 93 days,     935 ASINs   <- the weekly view
 *
 * These are MEASUREMENTS, like the Phase 2 baselines, with only loose correctness
 * guards. Wall-clock thresholds would make this flaky on other hardware, and the
 * point is to catch an accidental O(n²) rather than to police milliseconds.
 *
 * What a regression here would look like in production: the endpoint reads its page
 * of rows quickly and then spends seconds aggregating them, so the symptom is a slow
 * dashboard with a healthy database.
 */
import { describe, it, expect } from "vitest";
import { byAsin, seriesByPeriod, totalsFor, bandAsins, previousWindow } from "../../src/domain/vendor/analytics.js";
import { returnsByAsin, returnsByPeriod, risingReturns } from "../../src/domain/vendor/returns.js";
import { classifySales, threeMonthWindow } from "../../src/domain/vendor/no-sales.js";
import { normaliseVendorRows, type RawVendorRow } from "../../src/domain/vendor/normalise.js";
import { scoreCandidates, shortlist, type FbmCandidate } from "../../src/domain/vendor/fbm-opportunity.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

const results: Array<{ scenario: string; rows: number; ms: string }> = [];

function time(label: string, rows: number, fn: () => void, runs = 5): number {
  fn(); // warm up
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)]!;
  results.push({ scenario: label, rows, ms: median.toFixed(1) });
  return median;
}

/** 1,115 ASINs × 38 months, shaped like the real feed. */
function monthCorpus(asins = 1_115, months = 38): VendorPeriod[] {
  const out: VendorPeriod[] = [];
  for (let m = 0; m < months; m++) {
    const year = 2023 + Math.floor((8 + m) / 12);
    const month = ((8 + m) % 12) + 1;
    const start = `${year}-${String(month).padStart(2, "0")}-01`;
    const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    for (let a = 0; a < asins; a++) {
      // A realistic mix: most sell, some report zero, a few report nothing at all.
      const units = a % 17 === 0 ? 0 : a % 29 === 0 ? null : ((a * 7 + m) % 120) + 1;
      out.push({
        asin: `B${String(a).padStart(9, "0")}`,
        periodType: "MONTH",
        startDate: start,
        endDate: end,
        marketplaceId: "A1F83G8C2ARO7P",
        currencyCode: "GBP",
        orderedUnits: units,
        orderedRevenue: units === null ? null : units * 9.38,
        shippedUnits: units,
        shippedCogs: units === null ? null : units * 5.75,
        shippedRevenue: units === null ? null : units * 9.38,
        customerReturns: units === null ? null : Math.floor(units * 0.05),
        lastUpdatedDate: "2026-11-02",
      });
    }
  }
  return out;
}

const MONTHS = monthCorpus();

describe("vendor analytics at production volume", () => {
  it(`totals ${MONTHS.length.toLocaleString("en-GB")} rows`, () => {
    const ms = time("totalsFor (38 months x 1,115 ASINs)", MONTHS.length, () => totalsFor(MONTHS));
    const t = totalsFor(MONTHS);
    expect(t.asins).toBe(1_115);
    expect(t.periods).toBe(38);
    expect(ms).toBeLessThan(5_000);
  });

  it("groups per ASIN", () => {
    const ms = time("byAsin", MONTHS.length, () => byAsin(MONTHS));
    const rows = byAsin(MONTHS);
    expect(rows).toHaveLength(1_115);
    // The guard that matters: grouping must not be quadratic in ASIN count.
    expect(ms).toBeLessThan(10_000);
  });

  it("builds the trend series", () => {
    time("seriesByPeriod", MONTHS.length, () => seriesByPeriod(MONTHS));
    expect(seriesByPeriod(MONTHS)).toHaveLength(38);
  });

  it("bands sellers", () => {
    const ranked = byAsin(MONTHS);
    time("bandAsins", ranked.length, () => bandAsins(ranked));
    const banded = bandAsins(ranked);
    expect(banded).toHaveLength(1_115);
    // Every ASIN lands in exactly one band.
    expect(new Set(banded.map((b) => b.asin)).size).toBe(1_115);
  });

  it("normalises a full sync window", () => {
    // What the scheduled job does every morning: a 3-month MONTH re-read.
    const raw: RawVendorRow[] = MONTHS.slice(0, 1_115 * 3).map((p) => ({
      asin: p.asin,
      report_period: "MONTH",
      start_date: p.startDate,
      end_date: p.endDate,
      marketplace_id: p.marketplaceId,
      currency_code: p.currencyCode,
      ordered_units: p.orderedUnits,
      ordered_revenue: p.orderedRevenue,
      shipped_units: p.shippedUnits,
      shipped_cogs: p.shippedCogs,
      shipped_revenue: p.shippedRevenue,
      customer_returns: p.customerReturns,
      last_updated_date: p.lastUpdatedDate,
      is_period_total: false,
    }));
    const ms = time("normaliseVendorRows (3-month window)", raw.length, () =>
      normaliseVendorRows(raw, { expectMarketplaceId: "A1F83G8C2ARO7P", expectCurrency: "GBP" })
    );
    expect(normaliseVendorRows(raw, { expectMarketplaceId: "A1F83G8C2ARO7P", expectCurrency: "GBP" }).periods).toHaveLength(
      raw.length
    );
    expect(ms).toBeLessThan(5_000);
  });
});

describe("returns at production volume", () => {
  it("builds the period report", () => {
    time("returnsByPeriod", MONTHS.length, () => returnsByPeriod(MONTHS));
    expect(returnsByPeriod(MONTHS)).toHaveLength(38);
  });

  it("builds the per-ASIN report", () => {
    time("returnsByAsin", MONTHS.length, () => returnsByAsin(MONTHS));
    expect(returnsByAsin(MONTHS)).toHaveLength(1_115);
  });

  it("evaluates rising returns across every ASIN", () => {
    const threshold = { minShippedUnits: 50, risePointsThreshold: 2, recentPeriods: 1 };
    const ms = time("risingReturns", MONTHS.length, () => risingReturns(MONTHS, threshold));
    expect(risingReturns(MONTHS, threshold).configured).toBe(true);
    expect(ms).toBeLessThan(10_000);
  });
});

describe("no-sales classification at production volume", () => {
  it("classifies every ASIN against its whole history", () => {
    const window = threeMonthWindow("2026-11-20");
    const byAsinMap = new Map<string, VendorPeriod[]>();
    for (const p of MONTHS) {
      const list = byAsinMap.get(p.asin);
      if (list) list.push(p);
      else byAsinMap.set(p.asin, [p]);
    }

    const ms = time("classifySales x 1,115", MONTHS.length, () => {
      for (const [asin, periods] of byAsinMap) {
        classifySales({ asin, periods, window, asOf: "2026-11-20" });
      }
    });

    const states = new Set<string>();
    for (const [asin, periods] of byAsinMap) {
      states.add(classifySales({ asin, periods, window, asOf: "2026-11-20" }).state);
    }
    // The corpus is built to contain all of sold / zero / unreported.
    expect(states.size).toBeGreaterThan(1);
    expect(ms).toBeLessThan(10_000);
  });

  it("computes a comparison window instantly", () => {
    time("previousWindow", 1, () => previousWindow({ from: "2026-01-01", to: "2026-10-31" }, "MONTH"));
    expect(previousWindow({ from: "2026-09-01", to: "2026-11-30" }, "MONTH")).toEqual({
      from: "2026-06-01",
      to: "2026-08-31",
    });
  });
});

describe("FBM scoring at production volume", () => {
  it("scores the full candidate set", () => {
    // 6,392 distinct ASINs sold through FBM in 90 days; the endpoint caps at 1,500.
    const candidates: FbmCandidate[] = Array.from({ length: 1_500 }, (_, i) => ({
      asin: `B${String(i).padStart(9, "0")}`,
      sku: `SKU${i}`,
      fbmUnits: (i * 13) % 500,
      fbmOrders: (i * 11) % 400,
      stockQty: i % 7 === 0 ? null : (i * 17) % 900,
      sellingPrice: i % 11 === 0 ? null : ((i * 3) % 90) + 5,
      currency: "GBP",
      returnRatePct: i % 5 === 0 ? null : (i % 40) / 2,
      vendorUnits: i % 9 === 0 ? 40 : null,
    }));

    const ms = time("scoreCandidates + shortlist", candidates.length, () =>
      shortlist(scoreCandidates(candidates, { days: 90, minSignals: 2 }))
    );

    const list = shortlist(scoreCandidates(candidates, { days: 90, minSignals: 2 }));
    expect(list.length).toBeGreaterThan(0);
    // Already-Vendor ASINs are excluded from the shortlist entirely.
    expect(list.every((c) => (c.vendorUnits ?? 0) === 0)).toBe(true);
    expect(ms).toBeLessThan(5_000);
  });
});

describe("summary", () => {
  it("prints the measurements", () => {
    const pad = (s: string, n: number) => s.padEnd(n);
    const lines = [
      "",
      "  Phase 5 BI domain — median of 5 runs",
      "  " + "-".repeat(62),
      `  ${pad("scenario", 38)}${pad("rows", 10)}ms`,
      "  " + "-".repeat(62),
      ...results.map(
        (r) => `  ${pad(r.scenario, 38)}${pad(r.rows.toLocaleString("en-GB"), 10)}${r.ms}`
      ),
      "",
    ];
    console.log(lines.join("\n"));
    expect(results.length).toBeGreaterThan(5);
  });
});
