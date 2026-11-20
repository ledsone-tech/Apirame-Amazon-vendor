/**
 * PHASE 5 — Modules 3 and 5, Vendor returns.
 *
 * The rate itself is structurally safe (numerator and denominator share a row), so
 * these tests concentrate on the two ways the FEATURE could still mislead: inventing
 * a threshold nobody agreed, and flagging noise as a quality problem.
 */
import { describe, it, expect } from "vitest";
import { returnsByAsin, returnsByPeriod, risingReturns } from "../../src/domain/vendor/returns.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

function period(over: Partial<VendorPeriod> = {}): VendorPeriod {
  return {
    asin: "A",
    periodType: "MONTH",
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    marketplaceId: "A1F83G8C2ARO7P",
    currencyCode: "GBP",
    orderedUnits: 100,
    orderedRevenue: 1000,
    shippedUnits: 100,
    shippedCogs: 600,
    shippedRevenue: 1000,
    customerReturns: 5,
    lastUpdatedDate: "2026-11-02",
    ...over,
  };
}

/** n monthly periods for one ASIN, oldest first. */
function months(
  asin: string,
  spec: { shipped: number | null; returned: number | null }[]
): VendorPeriod[] {
  return spec.map((s, i) => {
    const m = String(i + 1).padStart(2, "0");
    return period({
      asin,
      startDate: `2026-${m}-01`,
      endDate: `2026-${m}-28`,
      shippedUnits: s.shipped,
      customerReturns: s.returned,
    });
  });
}

describe("the monthly return report", () => {
  const rows = returnsByPeriod([
    ...months("A", [
      { shipped: 100, returned: 2 },
      { shipped: 100, returned: 4 },
    ]),
  ]);

  it("gives one ascending row per period with its own rate", () => {
    expect(rows.map((r) => r.startDate)).toEqual(["2026-01-01", "2026-02-01"]);
    expect(rows[0]!.returnRatePct).toBe(2);
    expect(rows[1]!.returnRatePct).toBe(4);
  });

  it("reports movement in percentage POINTS, not percent change", () => {
    // 2% to 4% is "up 2 points". Calling it "up 100%" is technically true and
    // reliably misread as the return rate having doubled to 100%.
    expect(rows[1]!.ratePointChange).toBe(2);
  });

  it("has no movement figure for the first period", () => {
    expect(rows[0]!.ratePointChange).toBeNull();
  });

  it("has no rate when nothing shipped, rather than dividing by zero", () => {
    const out = returnsByPeriod(months("A", [{ shipped: 0, returned: 0 }]));
    expect(out[0]!.returnRatePct).toBeNull();
  });

  it("has no rate when Amazon reported nothing", () => {
    const out = returnsByPeriod(months("A", [{ shipped: null, returned: null }]));
    expect(out[0]!.returnRatePct).toBeNull();
    expect(out[0]!.shippedUnits).toBeNull();
  });
});

describe("per-ASIN returns", () => {
  it("puts the worst rate first and sinks ASINs with no rate", () => {
    const out = returnsByAsin([
      ...months("LOW", [{ shipped: 100, returned: 1 }]),
      ...months("HIGH", [{ shipped: 100, returned: 20 }]),
      ...months("UNKNOWN", [{ shipped: null, returned: null }]),
    ]);
    expect(out.map((r) => r.asin)).toEqual(["HIGH", "LOW", "UNKNOWN"]);
    expect(out[0]!.returnRatePct).toBe(20);
    expect(out[2]!.returnRatePct).toBeNull();
  });

  it("counts the periods in which an ASIN had returns", () => {
    const out = returnsByAsin(
      months("A", [
        { shipped: 100, returned: 0 },
        { shipped: 100, returned: 3 },
        { shipped: 100, returned: 1 },
      ])
    );
    expect(out[0]!.periodsWithReturns).toBe(2);
  });
});

describe("rising-returns detection", () => {
  const threshold = { minShippedUnits: 50, risePointsThreshold: 2, recentPeriods: 1 };

  it("raises nothing at all until a threshold is configured", () => {
    // The brief forbids inventing business targets, and none has been supplied
    // (P5-Q5). An empty list plus a stated reason is the honest answer.
    const out = risingReturns(months("A", [{ shipped: 100, returned: 1 }]), null);
    expect(out.configured).toBe(false);
    expect(out.rising).toEqual([]);
    expect(out.note).toMatch(/does not invent a business target/i);
  });

  it("flags an ASIN whose rate rose against its own baseline", () => {
    const out = risingReturns(
      months("A", [
        { shipped: 100, returned: 1 },
        { shipped: 100, returned: 1 },
        { shipped: 100, returned: 6 },
      ]),
      threshold
    );
    expect(out.configured).toBe(true);
    expect(out.rising).toHaveLength(1);
    expect(out.rising[0]!.asin).toBe("A");
    expect(out.rising[0]!.baselineRatePct).toBe(1);
    expect(out.rising[0]!.recentRatePct).toBe(6);
    expect(out.rising[0]!.risePoints).toBe(5);
  });

  it("does not flag a product that is simply always high", () => {
    // Compared with itself, not with a catalogue average: a line that always returns
    // at 8% is a known characteristic, not a new problem.
    const out = risingReturns(
      months("STEADY", [
        { shipped: 100, returned: 8 },
        { shipped: 100, returned: 8 },
        { shipped: 100, returned: 8 },
      ]),
      threshold
    );
    expect(out.rising).toEqual([]);
  });

  it("ignores a spike on tiny volume", () => {
    // 1 return out of 2 units is 50% and means nothing. The volume gate is why a
    // minimum is part of the threshold rather than an afterthought.
    const out = risingReturns(
      months("TINY", [
        { shipped: 100, returned: 1 },
        { shipped: 100, returned: 1 },
        { shipped: 2, returned: 1 },
      ]),
      threshold
    );
    expect(out.rising).toEqual([]);
  });

  it("needs a baseline before it will judge anything", () => {
    const out = risingReturns(months("NEW", [{ shipped: 500, returned: 100 }]), threshold);
    expect(out.rising).toEqual([]);
  });

  it("sorts the biggest rise first", () => {
    const out = risingReturns(
      [
        ...months("SMALL", [
          { shipped: 100, returned: 1 },
          { shipped: 100, returned: 4 },
        ]),
        ...months("BIG", [
          { shipped: 100, returned: 1 },
          { shipped: 100, returned: 15 },
        ]),
      ],
      threshold
    );
    expect(out.rising.map((r) => r.asin)).toEqual(["BIG", "SMALL"]);
  });

  it("states the rule it applied, so a reader can judge the list", () => {
    const out = risingReturns(months("A", [{ shipped: 100, returned: 1 }]), threshold);
    expect(out.note).toContain("50 units");
    expect(out.note).toContain("2 percentage points");
  });
});
