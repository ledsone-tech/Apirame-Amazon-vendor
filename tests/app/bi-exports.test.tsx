/**
 * @vitest-environment jsdom
 */
/**
 * Phase 5F — export validation.
 *
 * Brief section 18 requires dashboard exports to be tested. The risk is specific and
 * easy to miss: a caveat that is visible on screen can vanish in the file. "not
 * reported" rendered as an empty CSV cell reads as ZERO in a spreadsheet, and the
 * number then travels into a meeting with nothing attached to say it was never a
 * number at all.
 *
 * So these assert the export CONTENT, not that a download fired.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { SalesAnalytics } from "../../app/src/components/SalesAnalytics.js";
import { NoSales } from "../../app/src/components/NoSales.js";
import { ReturnTracking } from "../../app/src/components/ReturnTracking.js";

vi.mock("../../app/src/supabase.js", () => ({
  accessToken: async () => "test-token",
  supabase: () => ({}),
  isSupabaseConfigured: () => true,
  supabaseConfigNote: () => "",
}));

/** Captures whatever a component hands to URL.createObjectURL. */
let captured = "";

function captureDownloads() {
  captured = "";
  const RealBlob = globalThis.Blob;

  // The Blob CONSTRUCTOR is intercepted rather than URL.createObjectURL, because the
  // parts are available synchronously here. Reading them back through `blob.text()`
  // is a promise, and the assertion then races the component's own click handler.
  class CapturingBlob extends RealBlob {
    constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
      super(parts, options);
      if (String(options?.type ?? "").includes("csv")) {
        captured = parts.map((p) => String(p)).join("");
      }
    }
  }
  globalThis.Blob = CapturingBlob as unknown as typeof Blob;

  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:test" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  // Clicking an <a download> in jsdom would otherwise warn about navigation.
  HTMLAnchorElement.prototype.click = function click() {};

  return () => {
    globalThis.Blob = RealBlob;
  };
}

let restore: () => void;

beforeEach(() => {
  localStorage.clear();
  restore = captureDownloads();
});
afterEach(() => {
  cleanup();
  restore();
  vi.unstubAllGlobals();
});

function mockFetch(payload: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => payload })));
}

async function exportAndRead(): Promise<string> {
  fireEvent.click(screen.getByRole("button", { name: /Export CSV/i }));
  await waitFor(() => expect(captured.length).toBeGreaterThan(0));
  return captured;
}

/** Splits a CSV line, respecting simple double quoting. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

// --- Sales Analytics --------------------------------------------------------

const SALES = {
  market: "UK",
  periodType: "MONTH",
  available: true,
  window: { from: "2026-01-01", to: "2026-10-31" },
  previousWindow: { from: "2025-03-01", to: "2025-12-31" },
  totals: {
    orderedUnits: 8217, orderedRevenue: 83777.46, shippedUnits: 8271,
    shippedRevenue: 83703.87, vendorReceipts: 48067.71, customerReturns: 428,
    returnRatePct: 5.175, currency: "GBP", asins: 2, periods: 10,
  },
  comparison: {},
  series: [],
  asins: [
    {
      asin: "B0REPORTED", band: "best", lastSaleDate: "2026-10-31", periodsWithSales: 10,
      totals: {
        shippedUnits: 411, shippedRevenue: 3062.09, vendorReceipts: 1283.92,
        customerReturns: 25, returnRatePct: 6.083, currency: "GBP", asins: 1, periods: 1,
        orderedUnits: 412, orderedRevenue: 3069.57,
      },
    },
    {
      asin: "B0UNREPORTED", band: "steady", lastSaleDate: null, periodsWithSales: 0,
      totals: {
        shippedUnits: null, shippedRevenue: null, vendorReceipts: null,
        customerReturns: null, returnRatePct: null, currency: "GBP", asins: 1, periods: 1,
        orderedUnits: null, orderedRevenue: null,
      },
    },
  ],
  coverage: { earliestPeriodStart: "2023-09-01", newestPeriodEnd: "2026-10-31", lastUpdatedDate: "2026-11-02", syncedAt: null, partialCurrentPeriod: false },
  lastRun: null,
  metric: { source: "amazon_vendor_sales", grain: "ASIN x calendar month", channel: "Vendor 1P" },
};

describe("Sales Analytics export", () => {
  it("writes 'not reported' rather than leaving a cell blank", async () => {
    mockFetch(SALES);
    render(<StoreProvider><SalesAnalytics /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0UNREPORTED")).toBeTruthy());

    const csv = await exportAndRead();
    const row = csv.split("\r\n").find((l) => l.startsWith("B0UNREPORTED"))!;
    const c = cells(row);

    // A blank cell reads as 0 in Excel. The caveat has to survive the file.
    expect(row).toContain("not reported");
    expect(c.slice(2, 7).some((v) => v.trim() === "")).toBe(false);
    expect(c.slice(2, 7).some((v) => v.trim() === "0")).toBe(false);
  });

  it("exports the same rows the table shows, with a header", async () => {
    mockFetch(SALES);
    render(<StoreProvider><SalesAnalytics /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0REPORTED")).toBeTruthy());

    const csv = await exportAndRead();
    const lines = csv.split("\r\n").filter(Boolean);

    expect(lines[0]).toContain("ASIN");
    expect(lines[0]).toContain("Shipped units");
    expect(lines).toHaveLength(1 + SALES.asins.length);
    expect(lines[1]).toContain("B0REPORTED");
  });

  it("names the currency in the header rather than beside each number", async () => {
    mockFetch(SALES);
    render(<StoreProvider><SalesAnalytics /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0REPORTED")).toBeTruthy());

    const csv = await exportAndRead();
    expect(csv.split("\r\n")[0]).toContain("(GBP)");
    // The value itself must stay numeric so a spreadsheet can total it.
    const row = cells(csv.split("\r\n")[1]!);
    expect(row[3]).toBe("3062.09");
  });
});

// --- No Sales ---------------------------------------------------------------

const NO_SALES = {
  market: "UK",
  available: true,
  asOf: "2026-11-20",
  months: 3,
  window: { from: "2026-08-01", to: "2026-10-31" },
  counts: {
    universe: 3, sold: 0, confirmedZero: 2, noSalesData: 1, insufficientHistory: 0,
    confirmedZeroWithStock: 1, unmappedAsins: 0, withoutStockRecord: 1, withoutPrice: 0, partialStockSkus: 0,
  },
  rows: [
    {
      asin: "B0DEAD", state: "CONFIRMED_ZERO", unitsInWindow: 0, lastSaleDate: "2026-05-31",
      daysWithoutSales: 173, firstPeriodStart: "2024-01-01", reason: "Zero throughout, last sale 2026-05-31.",
      correctSku: "SKU1", stockQty: 40, stockValue: 130.4, stockValueBasis: "MODELLED_RATE",
    },
    {
      asin: "B0NOSTOCK", state: "CONFIRMED_ZERO", unitsInWindow: 0, lastSaleDate: null,
      daysWithoutSales: null, firstPeriodStart: "2024-01-01", reason: "Zero throughout.",
      correctSku: "SKU2", stockQty: null, stockValue: null, stockValueBasis: "NONE",
    },
  ],
  stockAsAt: "2026-11-20T05:30:00Z", stockIsLive: true,
  costRate: { pctOfSellingPrice: 20, sourceKey: "blos:x", scope: "amazon / merchant / uk" },
  unavailable: [],
  metric: { source: "amazon_vendor_sales + mapping_resolved", grain: "ASIN x month", channel: "Vendor 1P" },
};

describe("No Sales export", () => {
  it("carries the modelled basis into the file", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0DEAD")).toBeTruthy());

    // Switch to All so both rows are exported.
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    const csv = await exportAndRead();

    expect(csv.split("\r\n")[0]).toContain("Stock value basis");
    const dead = csv.split("\r\n").find((l) => l.startsWith("B0DEAD"))!;
    // Without this column a reader cannot tell a measured value from a 20% estimate.
    expect(dead).toContain("MODELLED_RATE");
  });

  it("distinguishes unknown stock from unavailable value", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0DEAD")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All" }));

    const csv = await exportAndRead();
    const row = csv.split("\r\n").find((l) => l.startsWith("B0NOSTOCK"))!;
    const c = cells(row);

    // Columns: ASIN, SKU, State, Units in window, Stock qty, Stock value, basis, …
    expect(c[4]).toBe("unknown"); // no stock record
    expect(c[5]).toBe("unavailable"); // therefore nothing to value

    // `Units in window` IS legitimately 0 here — a confirmed zero is a real figure,
    // and the point of the module is that it differs from the two cells above.
    expect(c[3]).toBe("0");
  });

  it("keeps the reason, quoted, so a row explains itself", async () => {
    mockFetch(NO_SALES);
    render(<StoreProvider><NoSales /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0DEAD")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All" }));

    const csv = await exportAndRead();
    expect(csv).toContain("last sale 2026-05-31");
    // Quoted, so a comma in the reason cannot shift every later column.
    expect(csv).toMatch(/,"[^"]*last sale[^"]*"/);
  });
});

// --- Returns ----------------------------------------------------------------

const RETURNS = {
  market: "UK",
  periodType: "MONTH",
  available: true,
  window: { from: "2026-01-01", to: "2026-10-31" },
  summary: {
    shippedUnits: 74141, returnedUnits: 3633, returnRatePct: 4.9,
    currency: "GBP", asins: 2, previousReturnRatePct: 4.1, ratePointChange: 0.8,
  },
  periods: [
    { startDate: "2026-09-01", endDate: "2026-09-30", shippedUnits: 7000, returnedUnits: 140, returnRatePct: 2, ratePointChange: null, asins: 700 },
    { startDate: "2026-10-01", endDate: "2026-10-31", shippedUnits: null, returnedUnits: null, returnRatePct: null, ratePointChange: null, asins: 0 },
  ],
  asins: [
    { asin: "B0HIGH", shippedUnits: 100, returnedUnits: 25, returnRatePct: 25, periodsWithReturns: 3, firstPeriod: "2026-01-01", lastPeriod: "2026-10-31" },
  ],
  alerts: { configured: false, rising: [], note: "No threshold configured." },
  coverage: { partialCurrentPeriod: false, lastUpdatedDate: "2026-11-02", newestPeriodEnd: "2026-10-31" },
  unavailable: [],
  metric: { source: "amazon_vendor_sales", grain: "ASIN x month", channel: "Vendor 1P" },
};

describe("Returns export", () => {
  it("exports both the period report and the per-ASIN table", async () => {
    mockFetch(RETURNS);
    render(<StoreProvider><ReturnTracking /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0HIGH")).toBeTruthy());

    const csv = await exportAndRead();
    expect(csv).toContain("Period start");
    expect(csv).toContain("ASIN,Shipped units");
    expect(csv).toContain("2026-09-01");
    expect(csv).toContain("B0HIGH");
  });

  it("writes 'not reported' for an unreported period", async () => {
    mockFetch(RETURNS);
    render(<StoreProvider><ReturnTracking /></StoreProvider>);
    await waitFor(() => expect(screen.getByText("B0HIGH")).toBeTruthy());

    const csv = await exportAndRead();
    const october = csv.split("\r\n").find((l) => l.startsWith("2026-10-01"))!;
    const c = cells(october);

    // Columns: start, end, Shipped units, Returned units, Return rate %, Change, ASINs
    expect(c[2]).toBe("not reported");
    expect(c[3]).toBe("not reported");
    expect(c[4]).toBe("not reported");

    // The ASIN count is a real 0 — nothing was reported for any ASIN that month —
    // so the row carries both kinds of value, correctly distinguished.
    expect(c[6]).toBe("0");
  });
});
