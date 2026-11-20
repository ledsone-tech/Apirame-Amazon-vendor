/**
 * @vitest-environment jsdom
 */
/**
 * APP — the Sales Analytics screen (Module 8).
 *
 * These assert the HONESTY properties rather than the layout, because the layout is
 * cheap to change and the honesty properties are the ones that would quietly mislead
 * somebody if they regressed:
 *
 *   - an unreported figure must never render as "0"
 *   - Germany must say there is no Vendor business, not show an empty table
 *   - a partial newest period must be labelled as partial
 *   - the Vendor channel must be stated on screen
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { SalesAnalytics } from "../../app/src/components/SalesAnalytics.js";

vi.mock("../../app/src/supabase.js", () => ({
  accessToken: async () => "test-token",
  supabase: () => ({}),
  isSupabaseConfigured: () => true,
  supabaseConfigNote: () => "",
}));

const UK_PAYLOAD = {
  market: "UK",
  periodType: "MONTH",
  available: true,
  window: { from: "2026-01-01", to: "2026-10-31" },
  previousWindow: { from: "2025-03-01", to: "2025-12-31" },
  totals: {
    orderedUnits: 8217,
    orderedRevenue: 83777.46,
    shippedUnits: 8271,
    shippedRevenue: 83703.87,
    vendorReceipts: 48067.71,
    customerReturns: 428,
    returnRatePct: 5.175,
    currency: "GBP",
    asins: 710,
    periods: 10,
  },
  previousTotals: null,
  comparison: {
    shippedUnits: { current: 8271, previous: 7000, absolute: 1271, percent: 18.2 },
    shippedRevenue: { current: 83703.87, previous: null, absolute: null, percent: null },
  },
  series: [
    { startDate: "2026-09-01", endDate: "2026-09-30", totals: { shippedUnits: 700, shippedRevenue: 7000, currency: "GBP" } },
    { startDate: "2026-10-01", endDate: "2026-10-31", totals: { shippedUnits: 8271, shippedRevenue: 83703.87, currency: "GBP" } },
  ],
  asins: [
    {
      asin: "B0B8P9BKXB",
      band: "best",
      lastSaleDate: "2026-10-31",
      periodsWithSales: 10,
      totals: {
        shippedUnits: 411, shippedRevenue: 3062.09, vendorReceipts: 1283.92,
        customerReturns: 25, returnRatePct: 6.083, currency: "GBP", asins: 1, periods: 1,
        orderedUnits: 412, orderedRevenue: 3069.57,
      },
    },
    {
      // The decisive row: Amazon reported nothing for this ASIN.
      asin: "B000UNREPORTED",
      band: "steady",
      lastSaleDate: null,
      periodsWithSales: 0,
      totals: {
        shippedUnits: null, shippedRevenue: null, vendorReceipts: null,
        customerReturns: null, returnRatePct: null, currency: "GBP", asins: 1, periods: 1,
        orderedUnits: null, orderedRevenue: null,
      },
    },
  ],
  asinsTruncated: false,
  coverage: {
    earliestPeriodStart: "2023-09-01",
    newestPeriodEnd: "2026-10-31",
    lastUpdatedDate: "2026-11-02",
    syncedAt: "2026-11-20T06:00:00Z",
    partialCurrentPeriod: true,
  },
  lastRun: { status: "succeeded", finished_at: "2026-11-20T06:00:10Z", error: null },
  metric: {
    source: "order_management.amazon_vendor_sales (ledsone)",
    grain: "ASIN x calendar month",
    channel: "Vendor 1P",
    marketplace: "A1F83G8C2ARO7P",
    currency: "GBP",
    caveat: "Monthly history begins 2023-09-01. The current month is always partial.",
  },
};

const DE_PAYLOAD = {
  market: "DE",
  periodType: "MONTH",
  available: false,
  reason:
    "LEDSone does not trade Amazon Vendor (1P) in this market, so there is no Vendor " +
    "sales data to report. This is a fact about the business, not a missing feed.",
};

function mockFetch(payload: unknown, ok = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => payload }))
  );
}

function mount() {
  return render(
    <StoreProvider>
      <SalesAnalytics />
    </StoreProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an unreported figure is never shown as zero", () => {
  it("renders 'not reported' for an ASIN Amazon did not report", async () => {
    mockFetch(UK_PAYLOAD);
    mount();

    await waitFor(() => expect(screen.getByText("B000UNREPORTED")).toBeTruthy());

    const row = screen.getByText("B000UNREPORTED").closest("tr")!;
    // "0" and "not reported" lead to opposite actions: one says stop promoting this
    // product, the other says we have no idea yet.
    expect(row.textContent).toContain("not reported");
    expect(row.querySelectorAll("td")[2]!.textContent).not.toBe("0");
  });

  it("still shows real figures for a reported ASIN", async () => {
    mockFetch(UK_PAYLOAD);
    mount();

    await waitFor(() => expect(screen.getByText("B0B8P9BKXB")).toBeTruthy());
    const row = screen.getByText("B0B8P9BKXB").closest("tr")!;
    expect(row.textContent).toContain("411");
    expect(row.textContent).toContain("£3,062.09");
  });

  it("says 'no baseline' rather than inventing a comparison", async () => {
    mockFetch(UK_PAYLOAD);
    mount();
    await waitFor(() => expect(screen.getAllByText(/no baseline/i).length).toBeGreaterThan(0));
  });
});

describe("Germany", () => {
  it("states there is no Vendor business, instead of an empty table", async () => {
    mockFetch(DE_PAYLOAD);
    mount();

    await waitFor(() =>
      expect(screen.getByText(/No Amazon Vendor \(1P\) data for DE/i)).toBeTruthy()
    );
    // The distinction that matters: a fact about the business, not a late feed.
    expect(screen.getByText(/not a missing feed/i)).toBeTruthy();
    expect(document.querySelector("table")).toBeNull();
  });
});

describe("provenance and caveats", () => {
  it("labels the channel as Vendor 1P", async () => {
    mockFetch(UK_PAYLOAD);
    mount();
    await waitFor(() => expect(screen.getAllByText("Vendor 1P").length).toBeGreaterThan(0));
  });

  it("warns that the newest period is incomplete", async () => {
    mockFetch(UK_PAYLOAD);
    mount();
    await waitFor(() =>
      expect(screen.getByText(/newest period is incomplete/i)).toBeTruthy()
    );
  });

  it("shows the source on the heading", async () => {
    mockFetch(UK_PAYLOAD);
    mount();
    await waitFor(() => {
      const chip = document.querySelector(".bi-src") as HTMLElement | null;
      expect(chip?.getAttribute("title")).toContain("amazon_vendor_sales");
    });
  });

  it("surfaces a failed sync rather than silently showing stale figures", async () => {
    mockFetch({
      ...UK_PAYLOAD,
      lastRun: { status: "failed", finished_at: "2026-11-20T06:00:10Z", error: "connection refused" },
    });
    mount();
    await waitFor(() => expect(screen.getByText(/last sync failed/i)).toBeTruthy());
  });
});

describe("errors", () => {
  it("shows the server's message rather than an empty screen", async () => {
    mockFetch({ error: "Sign in to see Vendor sales analytics." }, false);
    mount();
    await waitFor(() =>
      expect(screen.getByText(/Sign in to see Vendor sales analytics/i)).toBeTruthy()
    );
  });
});
