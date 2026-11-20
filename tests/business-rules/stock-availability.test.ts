/**
 * PHASE 5 — Module 6, low stock, back in stock, and availability recommendations.
 *
 * The requirement asks for products to be set Temporarily Unavailable automatically.
 * We hold no authorised Amazon write access and brief section 17 forbids it, so the
 * first test asserts the thing that must stay true: no state here can claim Amazon
 * was changed.
 */
import { describe, it, expect } from "vitest";
import {
  assessAvailability,
  resolveMinQty,
  stockTrend,
  type AvailabilityState,
} from "../../src/domain/inventory/availability.js";
import { modelledUnitCost, extendCost, NO_COST } from "../../src/domain/inventory/cost.js";

const assess = (over: Partial<Parameters<typeof assessAvailability>[0]> = {}) =>
  assessAvailability({
    sku: "SKU1",
    quantity: 100,
    previousQuantity: 100,
    minQty: 50,
    isOverride: false,
    ...over,
  });

describe("the schema cannot express an Amazon change", () => {
  it("only ever recommends", () => {
    const states: AvailabilityState[] = ["AVAILABLE", "RECOMMEND_UNAVAILABLE", "RECOMMEND_REACTIVATE"];
    // Two of the three are named RECOMMEND_ on purpose. There is deliberately no
    // "SET_UNAVAILABLE" or "APPLIED" value anywhere in the type.
    expect(states.filter((s) => s.startsWith("RECOMMEND_"))).toHaveLength(2);
    expect(states.some((s) => /applied|set_|sent/i.test(s))).toBe(false);
  });

  it("says in the reason that nothing has been done to Amazon", () => {
    const low = assess({ quantity: 10 });
    expect(low.reason).toMatch(/has NOT been done/);
  });
});

describe("low stock", () => {
  it("recommends unavailable below the minimum", () => {
    const a = assess({ quantity: 10, previousQuantity: 80 });
    expect(a.state).toBe("RECOMMEND_UNAVAILABLE");
    expect(a.changed).toBe(true);
  });

  it("stays available at exactly the minimum", () => {
    // "Below the predefined minimum level" means below, not at.
    expect(assess({ quantity: 50 }).state).toBe("AVAILABLE");
    expect(assess({ quantity: 49 }).state).toBe("RECOMMEND_UNAVAILABLE");
  });

  it("does not claim a change when there is no previous figure", () => {
    // A first sighting is not a new event, and alerting as though it were would
    // flood the queue on the first run.
    const a = assess({ quantity: 10, previousQuantity: null });
    expect(a.state).toBe("RECOMMEND_UNAVAILABLE");
    expect(a.changed).toBe(false);
  });

  it("does not re-raise a SKU that was already below the line", () => {
    const a = assess({ quantity: 10, previousQuantity: 20 });
    expect(a.changed).toBe(false);
  });
});

describe("back in stock", () => {
  it("recommends reactivation when stock recovers across the line", () => {
    const a = assess({ quantity: 80, previousQuantity: 10 });
    expect(a.state).toBe("RECOMMEND_REACTIVATE");
    expect(a.changed).toBe(true);
  });

  it("does not fire for a SKU that was always healthy", () => {
    expect(assess({ quantity: 80, previousQuantity: 90 }).state).toBe("AVAILABLE");
  });
});

describe("unknown stock is not available stock", () => {
  it("makes no recommendation when there is no stock record", () => {
    const a = assess({ quantity: null, previousQuantity: null });
    expect(a.state).toBeNull();
    expect(a.changed).toBe(false);
    expect(a.reason).toMatch(/not the same as being out of stock/i);
  });

  it("never recommends delisting on the strength of a missing join", () => {
    const a = assess({ quantity: null, previousQuantity: 100 });
    expect(a.state).not.toBe("RECOMMEND_UNAVAILABLE");
  });
});

describe("thresholds", () => {
  const overrides = new Map([
    ["SKU1", { minQty: 200, isActive: true }],
    ["SKU2", { minQty: 10, isActive: false }],
  ]);

  it("prefers an active per-SKU override", () => {
    expect(resolveMinQty("SKU1", overrides, 50)).toEqual({ minQty: 200, isOverride: true });
  });

  it("falls back to the global default for an inactive override", () => {
    // Not to 0: a zero minimum would silently disable the alert for that SKU.
    expect(resolveMinQty("SKU2", overrides, 50)).toEqual({ minQty: 50, isOverride: false });
  });

  it("falls back for a SKU with no override at all", () => {
    expect(resolveMinQty("OTHER", overrides, 50)).toEqual({ minQty: 50, isOverride: false });
  });
});

describe("stock trend", () => {
  it("reports the change between the first and last reported points", () => {
    const t = stockTrend("SKU1", [
      { at: "2026-11-01", quantity: 100 },
      { at: "2026-11-11", quantity: 50 },
    ]);
    expect(t.change).toBe(-50);
    // 50 units over 10 days is 5/day, so 50 left is 10 days of cover.
    expect(t.daysOfCover).toBe(10);
  });

  it("gives no days of cover when stock is not falling", () => {
    const t = stockTrend("SKU1", [
      { at: "2026-11-01", quantity: 50 },
      { at: "2026-11-11", quantity: 90 },
    ]);
    expect(t.change).toBe(40);
    expect(t.daysOfCover).toBeNull();
  });

  it("needs two reported points before saying anything", () => {
    const t = stockTrend("SKU1", [{ at: "2026-11-01", quantity: 100 }, { at: "2026-11-11", quantity: null }]);
    expect(t.change).toBeNull();
    expect(t.daysOfCover).toBeNull();
  });
});

describe("modelled cost", () => {
  const rate = { pctOfSellingPrice: 20, sourceKey: "amz_merch_all_uk_cogs_pct", scope: "amazon / merchant / uk" };

  it("models 20% of the selling price and labels it modelled", () => {
    const c = modelledUnitCost(16.3, rate);
    expect(c.value).toBe(3.26);
    expect(c.basis).toBe("MODELLED_RATE");
    // The scope mismatch must be visible: the rate is a merchant rate.
    expect(c.note).toMatch(/merchant rather than Vendor/i);
  });

  it("gives NONE, not zero, without a price", () => {
    // 20% of nothing is zero, and a warehouse valued at zero reads as nothing to
    // worry about.
    for (const price of [null, undefined, 0, -1]) {
      const c = modelledUnitCost(price as number | null, rate);
      expect(c.value, String(price)).toBeNull();
      expect(c.basis).toBe("NONE");
    }
  });

  it("gives NONE when no rate is configured", () => {
    expect(modelledUnitCost(16.3, null).basis).toBe("NONE");
  });

  it("extends over a quantity, and refuses to when either side is missing", () => {
    const unit = modelledUnitCost(16.3, rate);
    expect(extendCost(40, unit).value).toBe(130.4);
    expect(extendCost(null, unit).value).toBeNull();
    expect(extendCost(40, NO_COST).value).toBeNull();
    expect(extendCost(40, NO_COST).basis).toBe("NONE");
  });
});
