/**
 * @vitest-environment jsdom
 */
/**
 * APP — No Sales (Module 2) and Stock Availability (Module 6).
 *
 * Both screens exist to make a distinction that disappears the moment anything is
 * rendered as `0`:
 *   - a product too new to judge is not a non-seller
 *   - a SKU with no stock record is not a SKU with no stock
 *   - a recommendation is not something that has been done to Amazon
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { NoSales } from "../../app/src/components/NoSales.js";
import { StockAvailability } from "../../app/src/components/StockAvailability.js";

vi.mock("../../app/src/supabase.js", () => ({
  accessToken: async () => "test-token",
  supabase: () => ({}),
  isSupabaseConfigured: () => true,
  supabaseConfigNote: () => "",
}));

function mockFetch(payload: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => payload })));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// --- No Sales ---------------------------------------------------------------

const NO_SALES = {
  market: "UK",
  available: true,
  asOf: "2026-11-20",
  months: 3,
  window: { from: "2026-08-01", to: "2026-10-31" },
  // The real population measured on the replica, 2026-11-20. These four sum to 1,115.
  counts: {
    universe: 1115,
    sold: 861,
    confirmedZero: 42,
    noSalesData: 210,
    insufficientHistory: 2,
    confirmedZeroWithStock: 17,
    unmappedAsins: 3,
    withoutStockRecord: 279,
    withoutPrice: 60,
    partialStockSkus: 12,
  },
  rows: [
    {
      asin: "B0DEADSTOCK", state: "CONFIRMED_ZERO", unitsInWindow: 0,
      lastSaleDate: "2026-05-31", daysWithoutSales: 173, firstPeriodStart: "2024-01-01",
      reason: "Amazon reported zero units shipped throughout the window. Last sale 2026-05-31.",
      correctSku: "SKU1", stockQty: 40, stockValue: 130.4, stockValueBasis: "MODELLED_RATE",
    },
    {
      asin: "B0BRANDNEW", state: "INSUFFICIENT_HISTORY", unitsInWindow: 0,
      lastSaleDate: null, daysWithoutSales: null, firstPeriodStart: "2026-10-01",
      reason: "Vendor history for this ASIN begins 2026-10-01, after the window opens (2026-08-01).",
      correctSku: "SKU2", stockQty: 500, stockValue: null, stockValueBasis: "NONE",
    },
    {
      asin: "B0NOSTOCKREC", state: "CONFIRMED_ZERO", unitsInWindow: 0,
      lastSaleDate: null, daysWithoutSales: null, firstPeriodStart: "2024-01-01",
      reason: "Amazon reported zero units shipped throughout the window.",
      correctSku: "SKU3", stockQty: null, stockValue: null, stockValueBasis: "NONE",
    },
  ],
  stockAsAt: "2026-11-20T05:30:00Z",
  stockIsLive: true,
  costRate: { pctOfSellingPrice: 20, sourceKey: "blos:amz_merch_all_uk_cogs_pct", scope: "amazon / merchant / uk" },
  unavailable: [
    {
      field: "Stock value is MODELLED",
      reason: "Valued at 20% of the sheet's FBM price. This is a portfolio rate, not a measured cost, and its scope is merchant rather than Vendor.",
    },
  ],
  metric: { source: "amazon_vendor_sales + mapping_resolved + stock_snapshot", grain: "ASIN x calendar month", channel: "Vendor 1P" },
};

describe("No Sales", () => {
  it("does not call a brand-new product a non-seller", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);

    // The default filter is alerts, so the new product must NOT be in it.
    await waitFor(() => expect(screen.getByText("B0DEADSTOCK")).toBeTruthy());
    expect(screen.queryByText("B0BRANDNEW")).toBeNull();
  });

  it("counts the four states separately", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    // The labels appear on the tiles and on the filter buttons, hence getAllByText.
    await waitFor(() => expect(screen.getAllByText(/Too new to judge/i).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/No sales data/i).length).toBeGreaterThan(0);

    // The figures that matter: 210 ASINs have no rows in the window at all, against
    // only 42 genuine confirmed zeros. A naive report would merge them and name 252
    // non-sellers -- wrong about 210 of them.
    expect(screen.getByText("210")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
  });

  it("alerts only on a confirmed zero that also has stock", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);

    await waitFor(() => expect(screen.getByText("B0DEADSTOCK")).toBeTruthy());
    // Confirmed zero but NO stock record -- not an inventory problem, so not an alert.
    expect(screen.queryByText("B0NOSTOCKREC")).toBeNull();
  });

  it("marks a modelled stock value as modelled, inline", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);

    await waitFor(() => expect(screen.getByText("B0DEADSTOCK")).toBeTruthy());
    const row = screen.getByText("B0DEADSTOCK").closest("tr")!;
    expect(row.textContent).toContain("£130.40");
    // The caveat has to survive a screenshot, so it is next to the number.
    expect(row.textContent).toContain("modelled");
  });

  it("reports how much of the answer rests on gaps", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/have no stock record \(shown as unknown, never as zero\)/i)).toBeTruthy()
    );
  });

  it("offers actions as a checklist, not as per-product advice", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/Suggested actions/i)).toBeTruthy());
    expect(screen.getByText(/reads as analysis/i)).toBeTruthy();
  });
});

// --- Stock Availability -----------------------------------------------------

const AVAILABILITY = {
  market: "UK",
  hasSnapshot: true,
  globalLimit: 50,
  stockAsAt: "2026-11-20T05:30:00Z",
  stockIsLive: true,
  previousAsAt: "2026-11-19T05:30:00Z",
  unmatchedSkuCount: 4,
  unmatchedThresholds: ["GONE1"],
  snapshotsHeld: 12,
  counts: {
    skus: 900, belowMinimum: 23, newlyBelow: 5, backInStock: 2,
    available: 860, unknown: 15, overrides: 7, unmatchedThresholds: 1,
  },
  assessments: [
    {
      sku: "SKULOW", state: "RECOMMEND_UNAVAILABLE", quantity: 10, previousQuantity: 80,
      minQty: 50, isOverride: false, changed: true,
      reason: "10 unit(s) on hand is below the minimum of 50 (global default). Recommend marking it temporarily unavailable on Amazon — this has NOT been done.",
      asins: ["B01", "B02"],
    },
    {
      sku: "SKUBACK", state: "RECOMMEND_REACTIVATE", quantity: 120, previousQuantity: 10,
      minQty: 50, isOverride: true, changed: true,
      reason: "Stock has recovered to 120 unit(s). Recommend reactivating the listing on Amazon — this has NOT been done.",
      asins: ["B03"],
    },
    {
      sku: "SKUUNKNOWN", state: null, quantity: null, previousQuantity: null,
      minQty: 50, isOverride: false, changed: false,
      reason: "No stock record for this SKU, so availability cannot be assessed. This is not the same as being out of stock, and no recommendation is made.",
      asins: [],
    },
  ],
  history: [{ sku: "SKULOW", points: [], change: -70, daysOfCover: 1.4 }],
  advisory: {
    isAdvisory: true,
    statement: "These are internal recommendations. No Amazon listing has been changed.",
  },
  metric: { source: "inventory.physical_product_stock via stock_snapshot", grain: "Correct SKU x snapshot", channel: "LEDSone warehouse" },
};

describe("Stock Availability", () => {
  it("states that nothing has been changed on Amazon", async () => {
    mockFetch(AVAILABILITY);
    render(<StoreProvider><StockAvailability /></StoreProvider>);

    await waitFor(() => expect(screen.getByText(/internal recommendations/i)).toBeTruthy());
    expect(screen.getByText(/No Amazon listing has been changed/i)).toBeTruthy();
  });

  it("labels states as recommendations, never as applied", async () => {
    mockFetch(AVAILABILITY);
    render(<StoreProvider><StockAvailability /></StoreProvider>);

    await waitFor(() => expect(screen.getByText("SKULOW")).toBeTruthy());
    const row = screen.getByText("SKULOW").closest("tr")!;
    expect(row.textContent).toContain("Recommend unavailable");
    expect(row.textContent).not.toMatch(/\bset unavailable\b|\bapplied\b/i);
  });

  it("shows a SKU with no stock record as unknown, and makes no recommendation", async () => {
    mockFetch(AVAILABILITY);
    render(<StoreProvider><StockAvailability /></StoreProvider>);

    // It is not in "needs attention" at all, which is the point: a missing join must
    // not produce a delisting recommendation.
    await waitFor(() => expect(screen.getByText("SKULOW")).toBeTruthy());
    expect(screen.queryByText("SKUUNKNOWN")).toBeNull();
    // Counted and offered as a filter, so the unknowns are visible as a population
    // even though none of them produces a recommendation.
    expect(screen.getAllByText(/Stock unknown/i).length).toBeGreaterThan(0);
  });

  it("surfaces a per-SKU minimum that points at a SKU we cannot see", async () => {
    mockFetch(AVAILABILITY);
    render(<StoreProvider><StockAvailability /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/refer to a SKU not in the snapshot/i)).toBeTruthy()
    );
  });

  it("says days of cover is an indicator, not a forecast", async () => {
    mockFetch(AVAILABILITY);
    render(<StoreProvider><StockAvailability /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/indicator, not a forecast/i)).toBeTruthy());
  });

  it("explains that back-in-stock needs two snapshots", async () => {
    mockFetch({ ...AVAILABILITY, previousAsAt: null });
    render(<StoreProvider><StockAvailability /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/it is a transition/i)).toBeTruthy());
  });

  it("says so plainly when no snapshot exists yet", async () => {
    mockFetch({ market: "UK", hasSnapshot: false });
    render(<StoreProvider><StockAvailability /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/No stock snapshot has been taken/i)).toBeTruthy());
  });
});
