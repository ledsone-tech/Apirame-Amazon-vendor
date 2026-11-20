/**
 * PHASE 5 — the vendor sales adapter and its sync window.
 *
 * Both are exercised with an injected fake query, so these run with no database and
 * assert the two things that would otherwise only show up in production: that values
 * are BOUND rather than interpolated, and that the window never silently stops
 * covering the most recent period.
 */
import { describe, it, expect } from "vitest";
import {
  fetchVendorSales,
  fetchCoverage,
  VendorSalesRequestError,
  PAGE_SIZE,
} from "../../src/server/vendor-sales-source.js";
import {
  planSyncWindow,
  SyncWindowError,
  DEFAULT_RESCAN_DAYS,
  addDays,
  startOfMonth,
} from "../../src/domain/vendor/sync-window.js";
import type { QueryFn } from "../../src/server/inventory-provider.js";

/** Records what was asked, and replays canned pages. */
function fakeQuery(pages: Record<string, unknown>[][]) {
  const calls: { sql: string; params: readonly unknown[] }[] = [];
  let page = 0;
  const query: QueryFn = async (sql, params) => {
    calls.push({ sql, params });
    const rows = pages[page] ?? [];
    page++;
    return { rows };
  };
  return { query, calls };
}

const REQUEST = {
  periodType: "MONTH" as const,
  marketplaceId: "A1F83G8C2ARO7P",
  from: "2026-08-01",
  to: "2026-10-31",
};

describe("the adapter binds every value", () => {
  it("never interpolates the window or the marketplace into the SQL", async () => {
    const { query, calls } = fakeQuery([[]]);
    await fetchVendorSales(REQUEST, query);

    const { sql, params } = calls[0]!;
    // The window arrives from a scheduler or an operator-facing endpoint, so it is
    // untrusted input even though it looks like a date.
    expect(sql).not.toContain("A1F83G8C2ARO7P");
    expect(sql).not.toContain("2026-08-01");
    expect(params).toEqual(["MONTH", "A1F83G8C2ARO7P", "2026-08-01", "2026-10-31", PAGE_SIZE, 0]);
  });

  it("orders by the verified-unique key so paging cannot skip or repeat", async () => {
    const { query, calls } = fakeQuery([[]]);
    await fetchVendorSales(REQUEST, query);
    expect(calls[0]!.sql).toMatch(/order by start_date, asin/i);
  });

  it("selects is_period_total rather than filtering it, so the trap stays countable", async () => {
    const { query, calls } = fakeQuery([[]]);
    await fetchVendorSales(REQUEST, query);
    const { sql } = calls[0]!;
    expect(sql).toContain("is_period_total");
    expect(sql).not.toMatch(/where[\s\S]*is_period_total\s*=/i);
  });

  it("names its columns instead of selecting *", async () => {
    const { query, calls } = fakeQuery([[]]);
    await fetchVendorSales(REQUEST, query);
    expect(calls[0]!.sql).not.toContain("select *");
  });
});

describe("the adapter refuses a request it cannot make safely", () => {
  it.each([
    ["an unknown grain", { ...REQUEST, periodType: "WEEK" as never }],
    ["a non-ISO date", { ...REQUEST, from: "01/08/2026" }],
    ["an inverted window", { ...REQUEST, from: "2026-10-31", to: "2026-08-01" }],
    ["no marketplace", { ...REQUEST, marketplaceId: "  " }],
  ])("rejects %s", async (_label, request) => {
    const { query } = fakeQuery([[]]);
    await expect(fetchVendorSales(request, query)).rejects.toThrow(VendorSalesRequestError);
  });
});

describe("paging", () => {
  it("stops on a short page", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => ({ asin: `A${i}` }));
    const { query, calls } = fakeQuery([full, [{ asin: "LAST" }]]);
    const out = await fetchVendorSales(REQUEST, query);

    expect(calls).toHaveLength(2);
    expect(calls[1]!.params[5]).toBe(PAGE_SIZE); // offset advanced
    expect(out.rows).toHaveLength(PAGE_SIZE + 1);
    expect(out.truncated).toBe(false);
  });

  it("reads coverage without the sentinel rows", async () => {
    const { query, calls } = fakeQuery([
      [{ first: "2023-09-01", last: "2026-10-31", last_updated: "2026-11-02" }],
    ]);
    const out = await fetchCoverage("MONTH", "A1F83G8C2ARO7P", query);

    expect(out).toEqual({ first: "2023-09-01", last: "2026-10-31", lastUpdated: "2026-11-02" });
    // Coverage is about real products, so the sentinel totals must be excluded here
    // or history would appear to start wherever Amazon's first total row sits.
    expect(calls[0]!.sql).toMatch(/is_period_total\s*=\s*false/i);
  });
});

describe("the sync window", () => {
  const COVERAGE_FIRST = "2023-09-01";

  it("takes the whole history on a first run", () => {
    const w = planSyncWindow({
      periodType: "MONTH",
      watermark: null,
      coverageFirst: COVERAGE_FIRST,
      today: "2026-11-20",
    });
    expect(w.mode).toBe("backfill");
    expect(w.from).toBe(COVERAGE_FIRST);
    expect(w.to).toBe("2026-11-20");
  });

  it("refuses to guess a start date when the source reports no coverage", () => {
    expect(() =>
      planSyncWindow({
        periodType: "MONTH",
        watermark: null,
        coverageFirst: null,
        today: "2026-11-20",
      })
    ).toThrow(SyncWindowError);
  });

  it("re-reads behind the watermark, because Amazon restates recent periods", () => {
    const w = planSyncWindow({
      periodType: "DAY",
      watermark: "2026-11-16",
      coverageFirst: "2026-08-16",
      today: "2026-11-20",
    });
    expect(w.mode).toBe("incremental");
    // Strictly after the watermark would never pick up a correction to a stored row.
    expect(w.from < "2026-11-16").toBe(true);
    expect(w.from).toBe(addDays("2026-11-16", -DEFAULT_RESCAN_DAYS.DAY));
    expect(w.to).toBe("2026-11-20");
  });

  it("rounds a MONTH window down to the 1st so that month is not excluded", () => {
    const w = planSyncWindow({
      periodType: "MONTH",
      watermark: "2026-10-01",
      coverageFirst: COVERAGE_FIRST,
      today: "2026-11-20",
    });
    // The source filters on start_date, and MONTH rows always start on the 1st, so a
    // mid-month `from` would skip the month it lands in entirely.
    expect(w.from).toBe(startOfMonth(w.from));
    expect(w.from.endsWith("-01")).toBe(true);
  });

  it("never asks for periods earlier than the source holds", () => {
    const w = planSyncWindow({
      periodType: "DAY",
      watermark: "2026-08-18",
      coverageFirst: "2026-08-16",
      today: "2026-11-20",
    });
    expect(w.from).toBe("2026-08-16");
  });

  it("never produces an inverted window when the watermark is ahead of today", () => {
    const w = planSyncWindow({
      periodType: "DAY",
      watermark: "2027-01-01",
      coverageFirst: "2026-08-16",
      today: "2026-11-20",
    });
    expect(w.to >= w.from).toBe(true);
  });

  it("always includes today, so the newest period is never left stale", () => {
    for (const periodType of ["DAY", "MONTH"] as const) {
      const w = planSyncWindow({
        periodType,
        watermark: "2026-11-01",
        coverageFirst: COVERAGE_FIRST,
        today: "2026-11-20",
      });
      expect(w.to, periodType).toBe("2026-11-20");
    }
  });
});
