/**
 * @vitest-environment jsdom
 */
/**
 * APP — PO Alerts (1), FBM Opportunities (4) and BTR Tracking (9).
 *
 * All three screens describe things the requirements assume an Amazon API would
 * provide. These tests check the wording and the refusals, because that is where a
 * regression would quietly turn an honest screen into a misleading one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { StoreProvider } from "../../app/src/state/store.js";
import { PoAlerts } from "../../app/src/components/PoAlerts.js";
import { FbmOpportunities } from "../../app/src/components/FbmOpportunities.js";
import { BtrTracking } from "../../app/src/components/BtrTracking.js";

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

// --- Module 1 ---------------------------------------------------------------

const PO = {
  market: "UK",
  batches: [
    {
      batchId: 7,
      poType: "Weekly",
      filename: "EditLineItems.csv",
      uploadedAt: "2026-11-20T09:00:00Z",
      summary: {
        poNumbers: ["PO-1", "PO-2"],
        lineCount: 517,
        asinCount: 304,
        fcCount: 17,
        units: 4200,
        totals: [
          { currency: "EUR", value: 31000.5, lines: 400, units: 3200 },
          { currency: "GBP", value: 9000.25, lines: 117, units: 1000 },
        ],
        windowStart: "2026-11-24",
        windowEnd: "2026-11-30",
      },
      alert: {
        title: "New imported PO — 2 POs, 517 lines, EUR 31,000.50 + GBP 9,000.25",
        severity: "high",
        dedupeKey: "PO_IMPORTED:UK:7",
        eventId: 11,
        firstSeenAt: "2026-11-20T09:00:05Z",
        isRead: false,
      },
    },
  ],
  labelling: {
    statement:
      "These alerts are raised when an operator imports a PO file. This system has no connection to Amazon Vendor Central and cannot detect when Amazon issues a PO.",
  },
  lifecycle: {
    steps: ["accepted", "dispatched", "delivered", "received"],
    statement:
      "Acceptance, dispatch, delivery and receiving are Amazon-side states that appear in no source we hold.",
  },
};

describe("PO Alerts", () => {
  it('says "imported", never "received from Amazon"', async () => {
    mockFetch(PO);
    render(<StoreProvider><PoAlerts /></StoreProvider>);

    await waitFor(() => expect(screen.getByText(/New imported PO/)).toBeTruthy());
    expect(screen.queryByText(/New Amazon PO received/i)).toBeNull();
    expect(screen.getByText(/no connection to Amazon Vendor Central/i)).toBeTruthy();
  });

  it("shows two currencies separately and never adds them", async () => {
    mockFetch(PO);
    render(<StoreProvider><PoAlerts /></StoreProvider>);

    // The figures appear both in the alert title and in the value block, hence getAll.
    await waitFor(() => expect(screen.getAllByText(/EUR 31,000.50/).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/GBP 9,000.25/).length).toBeGreaterThan(0);
    expect(screen.getByText(/shown separately, never added/i)).toBeTruthy();
  });

  it("explains that Amazon-side status is unavailable", async () => {
    mockFetch(PO);
    render(<StoreProvider><PoAlerts /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/are not available from Amazon/i)).toBeTruthy()
    );
  });

  it("says plainly when nothing has been imported", async () => {
    mockFetch({ market: "UK", batches: [] });
    render(<StoreProvider><PoAlerts /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/No PO imports for UK/i)).toBeTruthy());
  });
});

// --- Module 4 ---------------------------------------------------------------

const FBM = {
  market: "UK",
  window: { from: "2026-08-22", to: "2026-11-20", days: 90 },
  counts: {
    candidates: 1500, shortlisted: 420, alreadyVendor: 180,
    insufficientSignals: 12, withoutStock: 300, withoutPrice: 95,
    unreadableQuantityRows: 1068,
  },
  shortlist: [
    {
      asin: "B0STRONG", sku: "SKU1", fbmUnits: 500, fbmOrders: 400, stockQty: 900,
      sellingPrice: 24.99, currency: "GBP", returnRatePct: 1.2, vendorUnits: null,
      score: 92.4, confidence: 1, missingSignals: ["profit margin (no per-SKU cost exists in any readable system)"],
      reasons: ["500 FBM units in 90 days."], eligibility: "REVIEW",
    },
    {
      asin: "B0THIN", sku: null, fbmUnits: 80, fbmOrders: 70, stockQty: null,
      sellingPrice: null, currency: null, returnRatePct: null, vendorUnits: null,
      score: 61.0, confidence: 0.25,
      missingSignals: ["stock on hand", "selling price", "FBM return rate", "profit margin (no per-SKU cost exists in any readable system)"],
      reasons: ["80 FBM units in 90 days."], eligibility: "REVIEW",
    },
  ],
  excludedStatuses: ["Cancelled", "Refunded"],
  governance: {
    autoApproval: false,
    statement: "Nothing here is approved automatically. Whether Amazon would accept an ASIN into the Vendor catalogue is Amazon's decision and appears in no data we hold.",
  },
  unavailable: [
    { field: "Profit margin", reason: "No per-SKU cost exists in any readable system." },
    { field: "Vendor eligibility", reason: "An FBM SKU is not automatically eligible." },
  ],
  metric: { source: "orders + order_item_info", grain: "ASIN over the window", channel: "Seller FBM" },
};

describe("FBM Opportunities", () => {
  it("badges the data as Seller FBM, not Vendor", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);
    // This is the one BI screen built from Seller data; mislabelling it would be the
    // most expensive error available.
    await waitFor(() => expect(screen.getAllByText("Seller FBM").length).toBeGreaterThan(0));
  });

  it("states that nothing is approved automatically", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);
    // Said twice on purpose: once as the banner heading, once in the statement.
    await waitFor(() =>
      expect(screen.getAllByText(/Nothing here is approved automatically/i).length).toBeGreaterThan(0)
    );
    expect(screen.getByText(/An FBM SKU is not automatically eligible/i)).toBeTruthy();
  });

  it("shows how many signals each score rests on", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);

    await waitFor(() => expect(screen.getByText("B0STRONG")).toBeTruthy());
    // A score of 92 on four signals and 61 on one are different claims.
    expect(screen.getByText("B0STRONG").closest("tr")!.textContent).toContain("4 of 4");
    expect(screen.getByText("B0THIN").closest("tr")!.textContent).toContain("1 of 4");
  });

  it("names profit margin as excluded, with the reason", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/What the score does not include/i)).toBeTruthy());
    expect(screen.getByText(/No per-SKU cost exists in any readable system/i)).toBeTruthy();
  });

  it("reports unreadable quantities as unreadable, not as zero", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/counted as unreadable, not as zero/i)).toBeTruthy()
    );
  });

  it("says cancelled orders are excluded", async () => {
    mockFetch(FBM);
    render(<StoreProvider><FbmOpportunities /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/Cancelled and Refunded orders are excluded/i)).toBeTruthy());
  });
});

// --- Module 9 ---------------------------------------------------------------

const BTR = {
  market: "UK",
  available: true,
  asOf: "2026-11-20",
  counts: { items: 3, selling: 1, noSales: 1, tooEarly: 1, noData: 0 },
  minDaysBeforeVerdict: 35,
  performance: [
    {
      item: { id: 1, asin: "B0SELLING", sku: "SKU1", dispatchDate: "2026-09-01", dispatchQty: 500, note: null },
      state: "SELLING", daysSinceDispatch: 80,
      after: { shippedUnits: 150, shippedRevenue: 1500, currency: "GBP" },
      before: { shippedUnits: 20, shippedRevenue: 200, currency: "GBP" },
      unitsPerDay: 1.875, sellThroughPct: 30, lastSaleDate: "2026-10-31",
      reason: "150 unit(s) shipped since dispatch.",
      comparison: { unitsBefore: 20, unitsAfter: 150, unitsChangePct: 650, likeForLike: true, periodsBefore: 2, periodsAfter: 2 },
    },
    {
      item: { id: 2, asin: "B0FRESH", sku: null, dispatchDate: "2026-11-15", dispatchQty: 300, note: null },
      state: "TOO_EARLY", daysSinceDispatch: 5,
      after: { shippedUnits: null, shippedRevenue: null, currency: null },
      before: { shippedUnits: 10, shippedRevenue: 100, currency: "GBP" },
      unitsPerDay: null, sellThroughPct: null, lastSaleDate: null,
      reason: "Dispatched 5 day(s) ago. A verdict is offered after 35 days, because Amazon publishes Vendor figures in arrears.",
      comparison: { unitsBefore: 10, unitsAfter: null, unitsChangePct: null, likeForLike: false, periodsBefore: 1, periodsAfter: 0 },
    },
  ],
  unavailable: [
    {
      field: "Remaining inventory at Amazon",
      reason: "We hold our own warehouse stock, not Amazon's, and there is no feed for theirs.",
    },
  ],
  metric: { source: "btr_item + amazon_vendor_sales", grain: "ASIN x month", channel: "Vendor 1P" },
};

describe("BTR Tracking", () => {
  it("says membership is recorded, not derived", async () => {
    mockFetch(BTR);
    render(<StoreProvider><BtrTracking /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/recorded by staff, not derived/i)).toBeTruthy()
    );
    expect(screen.getByText(/returns no hits/i)).toBeTruthy();
  });

  it("does not call a fresh dispatch a failure", async () => {
    mockFetch(BTR);
    render(<StoreProvider><BtrTracking /></StoreProvider>);

    await waitFor(() => expect(screen.getByText("B0FRESH")).toBeTruthy());
    const row = screen.getByText("B0FRESH").closest("tr")!;
    expect(row.textContent).toContain("Too early to judge");
    expect(row.textContent).not.toContain("No sales since dispatch");
  });

  it("marks a before/after that is not like for like", async () => {
    mockFetch(BTR);
    render(<StoreProvider><BtrTracking /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/not\s+like for like/i)).toBeTruthy()
    );
  });

  it("does not pretend to know Amazon's remaining stock", async () => {
    mockFetch(BTR);
    render(<StoreProvider><BtrTracking /></StoreProvider>);
    await waitFor(() =>
      expect(screen.getByText(/Remaining inventory at Amazon/i)).toBeTruthy()
    );
    expect(screen.getByText(/no feed for theirs/i)).toBeTruthy();
  });

  it("explains the empty registry rather than showing a blank table", async () => {
    mockFetch({
      market: "UK",
      available: true,
      registryEmpty: true,
      items: [],
      reason: "No BTR items have been registered. BTR membership cannot be derived from any system we can read.",
    });
    render(<StoreProvider><BtrTracking /></StoreProvider>);
    await waitFor(() => expect(screen.getByText(/No BTR dispatches registered yet/i)).toBeTruthy());
  });
});
