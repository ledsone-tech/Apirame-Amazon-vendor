/**
 * PHASE 5 — Module 8, Vendor sales analytics.
 *
 * The headline risk in this module is not an arithmetic slip, it is adding DAY rows
 * to MONTH rows. They overlap in the source, so the result is roughly double and
 * looks entirely plausible. That case is pinned first.
 */
import { describe, it, expect } from "vitest";
import {
  assertSingleGrain,
  bandAsins,
  byAsin,
  compareTotals,
  delta,
  MixedGrainError,
  selectPeriods,
  seriesByPeriod,
  totalsFor,
} from "../../src/domain/vendor/analytics.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

function period(over: Partial<VendorPeriod> = {}): VendorPeriod {
  return {
    asin: "B000TEST01",
    periodType: "MONTH",
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    marketplaceId: "A1F83G8C2ARO7P",
    currencyCode: "GBP",
    orderedUnits: 10,
    orderedRevenue: 100,
    shippedUnits: 10,
    shippedCogs: 55,
    shippedRevenue: 90,
    customerReturns: 1,
    lastUpdatedDate: "2026-11-02",
    ...over,
  };
}

describe("DAY and MONTH are never summed", () => {
  it("throws rather than double-count when grains are mixed", () => {
    const mixed = [period(), period({ periodType: "DAY", endDate: "2026-10-01" })];
    expect(() => totalsFor(mixed)).toThrow(MixedGrainError);
    expect(() => assertSingleGrain(mixed)).toThrow(/double-counts/i);
  });

  it("selectPeriods filters to one grain", () => {
    const rows = [
      period(),
      period({ periodType: "DAY", startDate: "2026-10-05", endDate: "2026-10-05", shippedUnits: 2 }),
    ];
    const month = selectPeriods(rows, "MONTH", { from: "2026-01-01", to: "2026-12-31" });
    expect(month).toHaveLength(1);
    expect(totalsFor(month).shippedUnits).toBe(10);
  });
});

describe("totals", () => {
  it("adds units and money, and derives the return rate from the same rows", () => {
    const t = totalsFor([
      period({ shippedUnits: 100, customerReturns: 5, shippedRevenue: 1000, shippedCogs: 600 }),
      period({
        asin: "B000TEST02",
        shippedUnits: 100,
        customerReturns: 5,
        shippedRevenue: 500,
        shippedCogs: 300,
      }),
    ]);
    expect(t.shippedUnits).toBe(200);
    expect(t.customerReturns).toBe(10);
    expect(t.shippedRevenue).toBe(1500);
    expect(t.vendorReceipts).toBe(900);
    expect(t.returnRatePct).toBe(5);
    expect(t.currency).toBe("GBP");
    expect(t.asins).toBe(2);
  });

  it("returns null, not 0, when nothing was reported", () => {
    const t = totalsFor([period({ shippedUnits: null, shippedRevenue: null, customerReturns: null })]);
    expect(t.shippedUnits).toBeNull();
    expect(t.shippedRevenue).toBeNull();
    expect(t.returnRatePct).toBeNull();
  });

  it("still totals the figures it has when only some are reported", () => {
    const t = totalsFor([period({ shippedUnits: 4 }), period({ asin: "X", shippedUnits: null })]);
    expect(t.shippedUnits).toBe(4);
  });

  it("has no return rate when nothing shipped, rather than dividing by zero", () => {
    const t = totalsFor([period({ shippedUnits: 0, customerReturns: 0 })]);
    expect(t.shippedUnits).toBe(0);
    expect(t.returnRatePct).toBeNull();
  });

  it("reports no currency when rows disagree, rather than labelling a mixed sum", () => {
    // Cannot happen after normalisation, which rejects a foreign currency. Pinned
    // anyway: if it ever did, a total labelled GBP would be a fabricated figure.
    const t = totalsFor([period(), period({ asin: "X", currencyCode: "EUR" })]);
    expect(t.currency).toBeNull();
  });
});

describe("per-ASIN performance", () => {
  const rows = [
    period({ asin: "A", shippedUnits: 50 }),
    period({ asin: "B", shippedUnits: 10, startDate: "2026-09-01", endDate: "2026-09-30" }),
    period({ asin: "B", shippedUnits: 0 }),
    period({ asin: "C", shippedUnits: 0, startDate: "2026-09-01", endDate: "2026-09-30" }),
    period({ asin: "C", shippedUnits: 0 }),
  ];

  it("ranks by shipped units and totals per ASIN", () => {
    const out = byAsin(rows);
    expect(out.map((r) => r.asin)).toEqual(["A", "B", "C"]);
    expect(out[0]!.totals.shippedUnits).toBe(50);
    expect(out[1]!.totals.shippedUnits).toBe(10);
    expect(out[2]!.totals.shippedUnits).toBe(0);
  });

  it("reports the last period in which something actually sold", () => {
    const out = byAsin(rows);
    // B sold in September and shipped nothing in October, so its last sale is the
    // END of the September period, not the latest period it appears in.
    expect(out.find((r) => r.asin === "B")!.lastSaleDate).toBe("2026-09-30");
    expect(out.find((r) => r.asin === "C")!.lastSaleDate).toBeNull();
    expect(out.find((r) => r.asin === "C")!.periodsWithSales).toBe(0);
  });

  it("sorts ASINs with unreported units last, not as if they were zero", () => {
    const out = byAsin([period({ asin: "A", shippedUnits: null }), period({ asin: "B", shippedUnits: 0 })]);
    expect(out.map((r) => r.asin)).toEqual(["B", "A"]);
  });
});

describe("trend series", () => {
  it("returns one ascending point per period", () => {
    const out = seriesByPeriod([
      period({ startDate: "2026-10-01", endDate: "2026-10-31", shippedUnits: 5 }),
      period({ asin: "X", startDate: "2026-10-01", endDate: "2026-10-31", shippedUnits: 5 }),
      period({ startDate: "2026-09-01", endDate: "2026-09-30", shippedUnits: 3 }),
    ]);
    expect(out.map((p) => p.startDate)).toEqual(["2026-09-01", "2026-10-01"]);
    expect(out[1]!.totals.shippedUnits).toBe(10);
  });
});

describe("period comparison", () => {
  it("gives absolute and percent change", () => {
    const d = delta(120, 100);
    expect(d.absolute).toBe(20);
    expect(d.percent).toBe(20);
  });

  it("has no percent change against a zero or missing baseline", () => {
    expect(delta(10, 0).percent).toBeNull();
    expect(delta(10, null).percent).toBeNull();
    expect(delta(null, 10).absolute).toBeNull();
  });

  it("compares two windows", () => {
    const current = totalsFor([period({ shippedUnits: 120, shippedRevenue: 1200 })]);
    const previous = totalsFor([period({ shippedUnits: 100, shippedRevenue: 1000 })]);
    const c = compareTotals(current, previous);
    expect(c.shippedUnits.percent).toBe(20);
    expect(c.shippedRevenue.absolute).toBe(200);
  });
});

describe("banding", () => {
  const rows = byAsin(
    Array.from({ length: 10 }, (_, i) =>
      period({ asin: `A${i}`, shippedUnits: (10 - i) * 10 })
    ).concat([period({ asin: "ZERO", shippedUnits: 0 }), period({ asin: "NULL", shippedUnits: null })])
  );

  it("calls a reported zero a non-seller", () => {
    const banded = bandAsins(rows);
    expect(banded.find((r) => r.asin === "ZERO")!.band).toBe("none");
  });

  it("never calls an unreported ASIN a non-seller", () => {
    // "We have no figure" is not "it did not sell". Banding it `none` would put a
    // product on a non-sellers list on the strength of missing data.
    const banded = bandAsins(rows);
    expect(banded.find((r) => r.asin === "NULL")!.band).not.toBe("none");
  });

  it("puts the strongest sellers in best and the weakest in slow", () => {
    const banded = bandAsins(rows);
    expect(banded.find((r) => r.asin === "A0")!.band).toBe("best");
    expect(banded.find((r) => r.asin === "A9")!.band).toBe("slow");
  });

  it("never puts one ASIN in both bands", () => {
    const banded = bandAsins(rows, { bestFraction: 0.9, slowFraction: 0.9 });
    const counts = new Map<string, number>();
    for (const r of banded) counts.set(r.asin, (counts.get(r.asin) ?? 0) + 1);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    expect(banded.filter((r) => r.band === "best").length).toBeGreaterThan(0);
  });
});
