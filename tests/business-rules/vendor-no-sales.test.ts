/**
 * PHASE 5 — Module 2, three-month no-sales.
 *
 * Every test here guards the same thing from a different angle: that "sold nothing"
 * is never confused with "we have no figures".
 *
 * Measured against the replica on 2026-11-20, for 2026-08-01..2026-10-31: of 1,115
 * Vendor ASINs, 861 SOLD, 210 are NO_SALES_DATA (history exists, but no rows at all
 * in the window), 42 are CONFIRMED_ZERO and 2 are INSUFFICIENT_HISTORY. A naive
 * "three-month sum is zero" report would name 252 non-sellers when there are 42.
 */
import { describe, it, expect } from "vitest";
import {
  buildNoSalesRows,
  classifySales,
  daysBetween,
  threeMonthWindow,
} from "../../src/domain/vendor/no-sales.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

const WINDOW = { from: "2026-08-01", to: "2026-10-31" };
const AS_OF = "2026-11-20";

function month(startDate: string, shippedUnits: number | null): VendorPeriod {
  const [y, m] = startDate.split("-").map(Number);
  const end = new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).toISOString().slice(0, 10);
  return {
    asin: "A",
    periodType: "MONTH",
    startDate,
    endDate: end,
    marketplaceId: "A1F83G8C2ARO7P",
    currencyCode: "GBP",
    orderedUnits: shippedUnits,
    orderedRevenue: null,
    shippedUnits,
    shippedCogs: null,
    shippedRevenue: null,
    customerReturns: 0,
    lastUpdatedDate: null,
  };
}

const classify = (periods: VendorPeriod[]) =>
  classifySales({ asin: "A", periods, window: WINDOW, asOf: AS_OF });

describe("the four states are kept apart", () => {
  it("SOLD when units shipped inside the window", () => {
    const c = classify([month("2026-08-01", 0), month("2026-09-01", 12)]);
    expect(c.state).toBe("SOLD");
    expect(c.unitsInWindow).toBe(12);
  });

  it("CONFIRMED_ZERO when history covers the window and every period reported 0", () => {
    const c = classify([
      month("2026-01-01", 50),
      month("2026-08-01", 0),
      month("2026-09-01", 0),
      month("2026-10-01", 0),
    ]);
    expect(c.state).toBe("CONFIRMED_ZERO");
    expect(c.unitsInWindow).toBe(0);
    expect(c.lastSaleDate).toBe("2026-01-31");
  });

  it("NO_SALES_DATA when the ASIN is absent from the feed entirely", () => {
    const c = classify([]);
    expect(c.state).toBe("NO_SALES_DATA");
    // Crucially NOT 0: there is no basis for saying it sold nothing.
    expect(c.unitsInWindow).toBeNull();
    expect(c.reason).toMatch(/not a confirmed non-seller/i);
  });

  it("NO_SALES_DATA when periods exist but every units figure is unreported", () => {
    const c = classify([month("2026-01-01", 10), month("2026-08-01", null), month("2026-09-01", null)]);
    expect(c.state).toBe("NO_SALES_DATA");
    expect(c.unitsInWindow).toBeNull();
  });

  it("INSUFFICIENT_HISTORY when the ASIN is newer than the window", () => {
    const c = classify([month("2026-09-01", 0), month("2026-10-01", 0)]);
    expect(c.state).toBe("INSUFFICIENT_HISTORY");
    expect(c.firstPeriodStart).toBe("2026-09-01");
    expect(c.reason).toMatch(/has not yet been a full window/i);
  });

  it("checks insufficient history BEFORE declaring a confirmed zero", () => {
    // Order matters. A product launched last month that sold nothing has not failed
    // for three months -- it has not had three months.
    const newProduct = classify([month("2026-10-01", 0)]);
    expect(newProduct.state).toBe("INSUFFICIENT_HISTORY");
    expect(newProduct.state).not.toBe("CONFIRMED_ZERO");
  });

  it("an ASIN that sold BEFORE the window but not during it is a confirmed zero", () => {
    const c = classify([month("2026-05-01", 100), month("2026-08-01", 0), month("2026-09-01", 0)]);
    expect(c.state).toBe("CONFIRMED_ZERO");
    expect(c.lastSaleDate).toBe("2026-05-31");
  });
});

describe("days without sales", () => {
  it("counts from the end of the last period that actually sold", () => {
    const c = classify([month("2026-05-01", 100), month("2026-08-01", 0)]);
    expect(c.lastSaleDate).toBe("2026-05-31");
    expect(c.daysWithoutSales).toBe(daysBetween("2026-05-31", AS_OF));
  });

  it("is null, not a huge number, for something that never sold", () => {
    const c = classify([month("2026-01-01", 0), month("2026-08-01", 0)]);
    expect(c.lastSaleDate).toBeNull();
    expect(c.daysWithoutSales).toBeNull();
  });
});

describe("the three-month window", () => {
  it("ends at the close of the month before this one", () => {
    // The current month is always partial; counting it would let a half-finished
    // month look like a dead one.
    const w = threeMonthWindow("2026-11-20");
    expect(w.from).toBe("2026-08-01");
    expect(w.to).toBe("2026-10-31");
  });

  it("handles a year boundary", () => {
    const w = threeMonthWindow("2026-02-10");
    expect(w.from).toBe("2025-11-01");
    expect(w.to).toBe("2026-01-31");
  });
});

describe("report rows", () => {
  const classifications = [
    classifySales({ asin: "MAPPED", periods: [month("2026-01-01", 0), month("2026-08-01", 0)], window: WINDOW, asOf: AS_OF }),
    classifySales({ asin: "UNMAPPED", periods: [month("2026-01-01", 0), month("2026-08-01", 0)], window: WINDOW, asOf: AS_OF }),
    classifySales({ asin: "NOSTOCK", periods: [month("2026-01-01", 0), month("2026-08-01", 0)], window: WINDOW, asOf: AS_OF }),
  ];
  const skuByAsin = new Map([
    ["MAPPED", "SKU1"],
    ["NOSTOCK", "SKU2"],
  ]);
  const stockBySku = new Map([["SKU1", 40]]);
  const costBySku = new Map([["SKU1", { value: 3.26, basis: "MODELLED_RATE" as const }]]);

  const rows = buildNoSalesRows({ classifications, skuByAsin, stockBySku, costBySku });

  it("values stock when both quantity and cost exist, and says it is modelled", () => {
    const r = rows.find((x) => x.asin === "MAPPED")!;
    expect(r.stockQty).toBe(40);
    expect(r.stockValue).toBe(130.4);
    expect(r.stockValueBasis).toBe("MODELLED_RATE");
  });

  it("reports unknown stock as null, never 0", () => {
    // 26.5% of mapped component SKUs reach no stock row at all. Showing those as 0
    // would turn "we do not know" into "none on hand".
    const r = rows.find((x) => x.asin === "NOSTOCK")!;
    expect(r.stockQty).toBeNull();
    expect(r.stockValue).toBeNull();
    expect(r.stockValueBasis).toBe("NONE");
  });

  it("keeps an unmapped ASIN rather than dropping it", () => {
    const r = rows.find((x) => x.asin === "UNMAPPED")!;
    expect(r.correctSku).toBeNull();
    expect(r.stockQty).toBeNull();
  });

  it("never values stock at zero just because cost is missing", () => {
    const r = rows.find((x) => x.asin === "NOSTOCK")!;
    expect(r.stockValue).not.toBe(0);
  });
});
