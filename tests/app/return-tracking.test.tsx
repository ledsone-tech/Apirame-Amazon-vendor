/**
 * @vitest-environment jsdom
 */
/**
 * APP — the Returns screen (Modules 3 and 5).
 *
 * The two behaviours worth protecting are the ones that depart from the
 * requirements PDF, each because of what the data actually contains:
 * no alerts until somebody configures a threshold, and an explicit statement that
 * return reasons and return value are unavailable.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { ReturnTracking } from "../../app/src/components/ReturnTracking.js";

vi.mock("../../app/src/supabase.js", () => ({
  accessToken: async () => "test-token",
  supabase: () => ({}),
  isSupabaseConfigured: () => true,
  supabaseConfigNote: () => "",
}));

const BASE = {
  market: "UK",
  periodType: "MONTH",
  available: true,
  window: { from: "2026-01-01", to: "2026-10-31" },
  previousWindow: { from: "2025-03-01", to: "2025-12-31" },
  summary: {
    shippedUnits: 74141,
    returnedUnits: 3633,
    returnRatePct: 4.9,
    currency: "GBP",
    asins: 1115,
    previousReturnRatePct: 4.1,
    ratePointChange: 0.8,
  },
  periods: [
    { startDate: "2026-09-01", endDate: "2026-09-30", shippedUnits: 7000, returnedUnits: 140, returnRatePct: 2, ratePointChange: null, asins: 700 },
    { startDate: "2026-10-01", endDate: "2026-10-31", shippedUnits: 8271, returnedUnits: 428, returnRatePct: 5.174, ratePointChange: 3.174, asins: 710 },
  ],
  asins: [
    { asin: "B0HIGHRET", shippedUnits: 100, returnedUnits: 25, returnRatePct: 25, periodsWithReturns: 3, firstPeriod: "2026-01-01", lastPeriod: "2026-10-31" },
    { asin: "B0NODATA", shippedUnits: null, returnedUnits: null, returnRatePct: null, periodsWithReturns: 0, firstPeriod: "2026-01-01", lastPeriod: "2026-10-31" },
  ],
  coverage: { partialCurrentPeriod: true, lastUpdatedDate: "2026-11-02", newestPeriodEnd: "2026-10-31" },
  unavailable: [
    {
      field: "Return reasons",
      reason:
        "Amazon publishes Vendor returns as a count only. The reason and disposition data held " +
        "in customer_service.amazon_returns is Seller (FBM/FBA) data and must not be shown as Vendor returns.",
    },
    { field: "Return value", reason: "There is no per-return monetary field on the Vendor side." },
  ],
  metric: {
    source: "order_management.amazon_vendor_sales (ledsone)",
    grain: "ASIN x calendar month",
    channel: "Vendor 1P",
  },
};

const NO_THRESHOLD = {
  ...BASE,
  alerts: {
    configured: false,
    rising: [],
    note:
      "No rising-returns threshold has been configured, so no alerts are raised. An administrator " +
      "sets the minimum volume and the rise in percentage points; this dashboard does not invent a " +
      "business target.",
  },
};

const WITH_THRESHOLD = {
  ...BASE,
  alerts: {
    configured: true,
    note: "Comparing the last 1 period(s) with everything before them, for ASINs with at least 50 units shipped recently, flagging a rise of 2 percentage points or more.",
    rising: [
      { asin: "B0RISING", recentRatePct: 9, baselineRatePct: 2, risePoints: 7, recentShippedUnits: 200, recentReturnedUnits: 18 },
    ],
  },
};

function mockFetch(payload: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => payload })));
}

function mount() {
  return render(
    <StoreProvider>
      <ReturnTracking />
    </StoreProvider>
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("alerts are not invented", () => {
  it("raises nothing, and explains why, when no threshold is configured", async () => {
    mockFetch(NO_THRESHOLD);
    mount();

    await waitFor(() => expect(screen.getByText(/No alerts are being raised/i)).toBeTruthy());
    expect(screen.getByText(/does not invent a business target/i)).toBeTruthy();
  });

  it("lists rising ASINs once a threshold exists, and states the rule applied", async () => {
    mockFetch(WITH_THRESHOLD);
    mount();

    await waitFor(() => expect(screen.getByText("B0RISING")).toBeTruthy());
    // The reader must be able to judge the list, which means seeing the rule.
    expect(screen.getByText(/at least 50 units shipped/i)).toBeTruthy();
    const row = screen.getByText("B0RISING").closest("tr")!;
    expect(row.textContent).toContain("7");
  });
});

describe("missing data is stated, not left blank", () => {
  it("says return reasons and value are unavailable, and why", async () => {
    mockFetch(NO_THRESHOLD);
    mount();

    await waitFor(() => expect(screen.getByText(/Not available for Vendor returns/i)).toBeTruthy());
    expect(screen.getByText(/Return reasons/)).toBeTruthy();
    // The crucial distinction: the reason data that exists is SELLER data.
    expect(screen.getByText(/Seller \(FBM\/FBA\) data/i)).toBeTruthy();
  });

  it("renders an unreported ASIN as not reported, never 0", async () => {
    mockFetch(NO_THRESHOLD);
    mount();

    await waitFor(() => expect(screen.getByText("B0NODATA")).toBeTruthy());
    const row = screen.getByText("B0NODATA").closest("tr")!;
    expect(row.textContent).toContain("not reported");
  });
});

describe("rate movement", () => {
  it("expresses change in percentage points, not percent change", async () => {
    mockFetch(NO_THRESHOLD);
    mount();

    // 2% to 5.174% is "up 3.174 points". Calling it "up 158%" would be read as the
    // return rate having more than doubled to a catastrophic level.
    await waitFor(() => expect(screen.getAllByText(/3\.174 pts/).length).toBeGreaterThan(0));
  });

  it("warns that a recent period's rate is still settling", async () => {
    mockFetch(NO_THRESHOLD);
    mount();
    await waitFor(() =>
      expect(screen.getByText(/recorded later than the sale it relates to/i)).toBeTruthy()
    );
  });
});
