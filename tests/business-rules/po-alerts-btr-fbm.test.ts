/**
 * PHASE 5E — PO alerts (Module 1), BTR tracking (Module 9) and FBM opportunities
 * (Module 4).
 *
 * All three are shaped by the same constraint: the requirements assume an Amazon
 * Vendor Central API we do not have. So each one is tested for what it REFUSES to
 * claim as much as for what it computes.
 */
import { describe, it, expect } from "vitest";
import {
  buildPoAlert,
  furthestStep,
  lifecycleView,
  LifecycleOrderError,
  summarisePoBatch,
  validateLifecycle,
  type PoLineLike,
} from "../../src/domain/po/alerts.js";
import { btrPerformance, compareBtr, type BtrItem } from "../../src/domain/vendor/btr.js";
import {
  scoreCandidates,
  shortlist,
  type FbmCandidate,
} from "../../src/domain/vendor/fbm-opportunity.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

// --- Module 1: PO alerts ----------------------------------------------------

function line(over: Partial<PoLineLike> = {}): PoLineLike {
  return {
    po: "PO-1",
    asin: "B01",
    amazonFc: "BHX4",
    expectedQty: 10,
    unitCost: 5,
    currencyCode: "GBP",
    windowStart: "2026-11-01",
    windowEnd: "2026-11-07",
    ...over,
  };
}

describe("PO batch summary", () => {
  it("totals value per line", () => {
    const s = summarisePoBatch([line(), line({ expectedQty: 4, unitCost: 2.5 })]);
    expect(s.units).toBe(14);
    expect(s.totals).toHaveLength(1);
    expect(s.totals[0]).toMatchObject({ currency: "GBP", value: 60, units: 14 });
  });

  it("NEVER merges two currencies into one figure", () => {
    // The supplied PO sample is 100% EUR while Vendor sales are 100% GBP. There is no
    // exchange rate in this system, and inventing one would fabricate a financial
    // metric, so a mixed batch reports two totals.
    const s = summarisePoBatch([line(), line({ currencyCode: "EUR", unitCost: 10 })]);
    expect(s.totals).toHaveLength(2);
    expect(s.totals.map((t) => t.currency).sort()).toEqual(["EUR", "GBP"]);
    expect(s.totals.some((t) => t.currency === "UNKNOWN")).toBe(false);
  });

  it("buckets a missing currency rather than assuming the others", () => {
    const s = summarisePoBatch([line({ currencyCode: "" })]);
    expect(s.totals[0]!.currency).toBe("UNKNOWN");
  });

  it("spans the widest delivery window across the batch", () => {
    const s = summarisePoBatch([
      line({ windowStart: "2026-11-03", windowEnd: "2026-11-05" }),
      line({ windowStart: "2026-11-01", windowEnd: "2026-11-09" }),
    ]);
    expect(s.windowStart).toBe("2026-11-01");
    expect(s.windowEnd).toBe("2026-11-09");
  });
});

describe("the PO alert is about OUR import, not Amazon", () => {
  const alert = buildPoAlert({
    batchId: 7,
    market: "UK",
    poType: "Weekly",
    filename: "EditLineItems.csv",
    uploadedAt: "2026-11-20T09:00:00Z",
    summary: summarisePoBatch([line(), line({ po: "PO-2" })]),
  });

  it('says "New imported PO", never "New Amazon PO received"', () => {
    // The system has no connection to Vendor Central and cannot know when Amazon
    // issues a PO. Claiming otherwise would be a statement nobody here can stand behind.
    expect(alert.title).toMatch(/^New imported PO/);
    expect(alert.title).not.toMatch(/received|Amazon PO/i);
    expect(String(alert.detail["note"])).toMatch(/no connection to Amazon Vendor Central/i);
  });

  it("is keyed per batch, so re-evaluating updates rather than duplicates", () => {
    const again = buildPoAlert({
      batchId: 7,
      market: "UK",
      poType: "Weekly",
      filename: "EditLineItems.csv",
      uploadedAt: "2026-11-20T09:00:00Z",
      summary: summarisePoBatch([line()]),
    });
    expect(again.dedupeKey).toBe(alert.dedupeKey);
  });

  it("names both currencies in the title when a batch is mixed", () => {
    const mixed = buildPoAlert({
      batchId: 8,
      market: "UK",
      poType: "Weekly",
      filename: "x.csv",
      uploadedAt: "2026-11-20T09:00:00Z",
      summary: summarisePoBatch([line(), line({ currencyCode: "EUR" })]),
    });
    expect(mixed.title).toContain("GBP");
    expect(mixed.title).toContain("EUR");
  });
});

describe("PO lifecycle", () => {
  it("reports four steps in order, with nothing done by default", () => {
    const v = lifecycleView(null);
    expect(v.map((s) => s.step)).toEqual(["accepted", "dispatched", "delivered", "received"]);
    expect(v.every((s) => !s.done)).toBe(true);
    expect(furthestStep(null)).toBeNull();
  });

  it("marks an operator entry as manual, not as Amazon's", () => {
    const v = lifecycleView({ accepted_at: "2026-11-01T00:00:00Z", source: "manual" });
    expect(v[0]!.done).toBe(true);
    expect(v[0]!.source).toBe("manual");
    expect(furthestStep({ accepted_at: "2026-11-01T00:00:00Z" })).toBe("accepted");
  });

  it("allows steps to be skipped, because real POs skip them", () => {
    // A PO is often marked received with nobody having recorded the dispatch.
    expect(() =>
      validateLifecycle({ accepted_at: "2026-11-01T00:00:00Z", received_at: "2026-11-09T00:00:00Z" })
    ).not.toThrow();
    expect(furthestStep({ accepted_at: "2026-11-01T00:00:00Z", received_at: "2026-11-09T00:00:00Z" })).toBe(
      "received"
    );
  });

  it("refuses dates that run backwards rather than silently reordering them", () => {
    // Out-of-order dates are far more often a typo than a real event, and sorting
    // them quietly would hide the mistake.
    expect(() =>
      validateLifecycle({ dispatched_at: "2026-11-09T00:00:00Z", delivered_at: "2026-11-02T00:00:00Z" })
    ).toThrow(LifecycleOrderError);
  });
});

// --- Module 9: BTR ----------------------------------------------------------

function vp(start: string, units: number | null, revenue: number | null = null): VendorPeriod {
  const [y, m] = start.split("-").map(Number);
  return {
    asin: "B01",
    periodType: "MONTH",
    startDate: start,
    endDate: new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).toISOString().slice(0, 10),
    marketplaceId: "A1F83G8C2ARO7P",
    currencyCode: "GBP",
    orderedUnits: units,
    orderedRevenue: revenue,
    shippedUnits: units,
    shippedCogs: null,
    shippedRevenue: revenue,
    customerReturns: 0,
    lastUpdatedDate: null,
  };
}

const ITEM: BtrItem = {
  id: 1,
  asin: "B01",
  sku: "SKU1",
  market: "UK",
  dispatchDate: "2026-09-01",
  dispatchQty: 500,
  note: null,
};

describe("BTR performance", () => {
  it("reports selling, with sell-through against what was sent", () => {
    const p = btrPerformance({
      item: ITEM,
      periods: [vp("2026-07-01", 10), vp("2026-08-01", 10), vp("2026-09-01", 100), vp("2026-10-01", 50)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    expect(p.state).toBe("SELLING");
    expect(p.after.shippedUnits).toBe(150);
    expect(p.sellThroughPct).toBe(30);
    expect(p.lastSaleDate).toBe("2026-10-31");
  });

  it("flags a dispatch with no sales since", () => {
    const p = btrPerformance({
      item: ITEM,
      periods: [vp("2026-08-01", 40), vp("2026-09-01", 0), vp("2026-10-01", 0)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    expect(p.state).toBe("NO_SALES_SINCE_DISPATCH");
  });

  it("says TOO_EARLY rather than calling a fresh dispatch a failure", () => {
    const p = btrPerformance({
      item: { ...ITEM, dispatchDate: "2026-11-15" },
      periods: [vp("2026-10-01", 20)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    expect(p.state).toBe("TOO_EARLY");
    expect(p.reason).toMatch(/publishes Vendor figures in arrears/i);
  });

  it("distinguishes no data from a confirmed zero", () => {
    const p = btrPerformance({
      item: ITEM,
      periods: [vp("2026-08-01", 40)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    expect(p.state).toBe("NO_SALES_DATA");
  });

  it("excludes a period that straddles the dispatch date", () => {
    // A straddling period mixes pre- and post-dispatch sales and would flatter
    // every item that had been selling beforehand.
    const p = btrPerformance({
      item: { ...ITEM, dispatchDate: "2026-09-15" },
      periods: [vp("2026-09-01", 300), vp("2026-10-01", 10)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    expect(p.after.shippedUnits).toBe(10);
  });

  it("compares like for like, and says when it cannot", () => {
    const p = btrPerformance({
      item: ITEM,
      periods: [vp("2026-07-01", 10), vp("2026-08-01", 20), vp("2026-09-01", 60), vp("2026-10-01", 40)],
      asOf: "2026-11-20",
      minDaysBeforeVerdict: 35,
    });
    const c = compareBtr(p, 2, 2);
    expect(c.unitsBefore).toBe(30);
    expect(c.unitsAfter).toBe(100);
    expect(c.unitsChangePct).toBe(233.3);
    expect(c.likeForLike).toBe(true);
    expect(compareBtr(p, 1, 2).likeForLike).toBe(false);
  });
});

// --- Module 4: FBM opportunities -------------------------------------------

function candidate(over: Partial<FbmCandidate> = {}): FbmCandidate {
  return {
    asin: "B01",
    sku: "SKU1",
    fbmUnits: 100,
    fbmOrders: 90,
    stockQty: 200,
    sellingPrice: 20,
    currency: "GBP",
    returnRatePct: 4,
    vendorUnits: null,
    ...over,
  };
}

const WINDOW = { days: 90, minSignals: 2 };

describe("FBM opportunity scoring", () => {
  it("ranks a strong candidate above a weak one", () => {
    const scored = scoreCandidates(
      [
        candidate({ asin: "STRONG", fbmUnits: 500, stockQty: 400, returnRatePct: 1 }),
        candidate({ asin: "WEAK", fbmUnits: 10, stockQty: 5, returnRatePct: 30 }),
      ],
      WINDOW
    );
    const list = shortlist(scored);
    expect(list[0]!.asin).toBe("STRONG");
    expect((list[0]!.score as number) > (list[1]!.score as number)).toBe(true);
  });

  it("always reports profit margin as a missing signal", () => {
    // Named on every row so its absence is visible, rather than quietly dropping out
    // of the list of what was considered.
    const [c] = scoreCandidates([candidate()], WINDOW);
    expect(c!.missingSignals.join(" ")).toMatch(/profit margin/i);
    expect(c!.missingSignals.join(" ")).toMatch(/no per-SKU cost exists/i);
  });

  it("does not penalise a row for a signal it simply lacks", () => {
    // Re-weighting over the present signals; treating a missing one as zero would
    // punish a product for a gap in OUR data.
    const withPrice = scoreCandidates([candidate({ asin: "A" })], WINDOW)[0]!;
    const noPrice = scoreCandidates([candidate({ asin: "A", sellingPrice: null })], WINDOW)[0]!;
    expect(noPrice.score).not.toBeNull();
    expect(noPrice.confidence).toBeLessThan(withPrice.confidence);
  });

  it("refuses to score when too few signals exist", () => {
    const [c] = scoreCandidates(
      [candidate({ fbmUnits: null, stockQty: null, sellingPrice: null, returnRatePct: null })],
      WINDOW
    );
    expect(c!.score).toBeNull();
    expect(c!.eligibility).toBe("INSUFFICIENT_SIGNALS");
  });

  it("excludes an ASIN already selling 1P", () => {
    const scored = scoreCandidates([candidate({ asin: "ALREADY", vendorUnits: 40 })], WINDOW);
    expect(scored[0]!.eligibility).toBe("ALREADY_VENDOR");
    expect(shortlist(scored)).toHaveLength(0);
  });

  it("never marks anything approved", () => {
    // Eligibility is Amazon's decision and appears in no data we hold, so the only
    // positive state this module can reach is REVIEW.
    const scored = scoreCandidates([candidate()], WINDOW);
    expect(scored[0]!.eligibility).toBe("REVIEW");
    expect(Object.keys(scored[0]!)).not.toContain("approved");
  });

  it("treats a lower return rate as better", () => {
    const scored = scoreCandidates(
      [
        candidate({ asin: "CLEAN", returnRatePct: 1 }),
        candidate({ asin: "RETURNY", returnRatePct: 40 }),
      ],
      WINDOW
    );
    const clean = scored.find((c) => c.asin === "CLEAN")!;
    const returny = scored.find((c) => c.asin === "RETURNY")!;
    expect((clean.score as number) > (returny.score as number)).toBe(true);
  });
});
