/**
 * PHASE 5 — normalising Amazon Vendor (1P) sales.
 *
 * Each test here pins a trap found during discovery against the live replica. They
 * are written as "this wrong number is impossible", not "this function returns 4",
 * because every one of these traps produces a figure that renders perfectly and is
 * false. See docs/phase5/database-source-map.md.
 */
import { describe, it, expect } from "vitest";
import { normaliseVendorRows, type RawVendorRow } from "../../src/domain/vendor/normalise.js";
import { MARKETS } from "../../src/domain/types.js";

const UK = {
  expectMarketplaceId: MARKETS.UK.amazonMarketplaceId,
  expectCurrency: MARKETS.UK.vendorCurrency,
};

function row(over: Partial<Record<string, unknown>> = {}): RawVendorRow {
  return {
    asin: "B000TEST01",
    report_period: "MONTH",
    start_date: "2026-10-01",
    end_date: "2026-10-31",
    marketplace_id: "A1F83G8C2ARO7P",
    currency_code: "GBP",
    ordered_units: 10,
    ordered_revenue: 100,
    shipped_units: 9,
    shipped_cogs: 55,
    shipped_revenue: 90,
    customer_returns: 1,
    last_updated_date: "2026-11-02",
    is_period_total: false,
    ...over,
  };
}

describe("report-total rows are excluded at the boundary", () => {
  it("drops is_period_total rows and counts them", () => {
    const out = normaliseVendorRows(
      [row(), row({ asin: "TOTAL-SENTINEL", is_period_total: true, shipped_revenue: 999_999 })],
      UK
    );

    expect(out.periods).toHaveLength(1);
    expect(out.counts.periodTotalsExcluded).toBe(1);
    // The decisive assertion: the sentinel's revenue is nowhere in the output. Keep
    // it and every revenue total roughly doubles.
    expect(out.periods.map((p) => p.shippedRevenue)).toEqual([90]);
    expect(out.issues.some((i) => i.code === "PERIOD_TOTAL_EXCLUDED")).toBe(true);
  });

  it("recognises every spelling of true a driver might return", () => {
    // Postgres booleans arrive as true, "t", "true" or 1 depending on the driver and
    // whether the row went through JSON. Treating only `true` as true would let a
    // sentinel row through as if it were a product.
    for (const flag of [true, "t", "true", "TRUE", 1, "1"]) {
      const out = normaliseVendorRows([row({ is_period_total: flag })], UK);
      expect(out.periods, `is_period_total=${JSON.stringify(flag)}`).toHaveLength(0);
    }
  });

  it("keeps rows whose flag is any spelling of false", () => {
    for (const flag of [false, "f", "false", 0, "0", null, undefined]) {
      const out = normaliseVendorRows([row({ is_period_total: flag })], UK);
      expect(out.periods, `is_period_total=${JSON.stringify(flag)}`).toHaveLength(1);
    }
  });
});

describe("channel and currency are never mixed", () => {
  it("rejects a row from another marketplace", () => {
    const out = normaliseVendorRows([row({ marketplace_id: "A1PA6795UKMFR9" })], UK);
    expect(out.periods).toHaveLength(0);
    expect(out.issues[0]?.code).toBe("MARKETPLACE_MISMATCH");
  });

  it("rejects a EUR row rather than converting it", () => {
    // There is no exchange rate in this codebase and inventing one would be a
    // fabricated financial figure. Refusing is the correct behaviour.
    const out = normaliseVendorRows([row({ currency_code: "EUR" })], UK);
    expect(out.periods).toHaveLength(0);
    expect(out.issues[0]?.code).toBe("CURRENCY_MISMATCH");
    expect(out.counts.rejected).toBe(1);
  });
});

describe("absent is not zero", () => {
  it("keeps an unreported metric as null, never 0", () => {
    const out = normaliseVendorRows(
      [row({ shipped_units: null, shipped_revenue: "", customer_returns: undefined })],
      UK
    );
    const p = out.periods[0]!;
    // Number("") is 0 in JavaScript. If that leaked through, an ASIN Amazon simply
    // did not report would be indistinguishable from one that sold nothing -- and a
    // no-sales alert would fire on it.
    expect(p.shippedUnits).toBeNull();
    expect(p.shippedRevenue).toBeNull();
    expect(p.customerReturns).toBeNull();
  });

  it("keeps a reported zero as zero", () => {
    const out = normaliseVendorRows([row({ shipped_units: 0, customer_returns: 0 })], UK);
    expect(out.periods[0]!.shippedUnits).toBe(0);
    expect(out.periods[0]!.customerReturns).toBe(0);
  });
});

describe("rows that cannot identify themselves are rejected", () => {
  it.each([
    ["no ASIN", { asin: "" }, "MISSING_ASIN"],
    ["unknown grain", { report_period: "WEEK" }, "UNKNOWN_PERIOD_TYPE"],
    ["no start date", { start_date: null }, "MISSING_DATE"],
    ["inverted window", { start_date: "2026-10-31", end_date: "2026-10-01" }, "INVALID_WINDOW"],
  ])("rejects %s", (_label, over, code) => {
    const out = normaliseVendorRows([row(over)], UK);
    expect(out.periods).toHaveLength(0);
    expect(out.issues[0]?.code).toBe(code);
  });
});

describe("source-data problems are surfaced, not swallowed", () => {
  it("warns on negative units but keeps the row", () => {
    const out = normaliseVendorRows([row({ shipped_units: -4 })], UK);
    expect(out.periods).toHaveLength(1);
    expect(out.issues.some((i) => i.code === "NEGATIVE_UNITS")).toBe(true);
  });

  it("warns when returns exceed units shipped in the same period", () => {
    const out = normaliseVendorRows([row({ shipped_units: 2, customer_returns: 5 })], UK);
    expect(out.periods).toHaveLength(1);
    expect(out.issues.some((i) => i.code === "RETURNS_EXCEED_SHIPPED")).toBe(true);
  });

  it("reports a duplicate of the verified-unique key instead of overwriting", () => {
    const out = normaliseVendorRows([row(), row({ shipped_units: 999 })], UK);
    expect(out.periods).toHaveLength(1);
    expect(out.periods[0]!.shippedUnits).toBe(9);
    expect(out.issues.some((i) => i.code === "DUPLICATE_PERIOD")).toBe(true);
  });
});

describe("a DATE from the driver keeps its own day", () => {
  // THE BUG THIS PINS, found by running the real sync and not by any test here.
  //
  // `pg` parses a DATE column into a JS Date at LOCAL midnight. The normaliser used
  // `.toISOString().slice(0, 10)` on it, which converts to UTC and lands on the
  // PREVIOUS day anywhere east of Greenwich. On the UTC+5:30 machine that ran the
  // first sync, all 19,125 rows went in with every figure correct and every date one
  // day early: October 2026 was empty and 2026-09-30 held 8,271 units.
  //
  // The fixtures above all pass dates as STRINGS, which take a different branch, so
  // nothing here could have caught it. These construct the Date the way the driver
  // does — `new Date(y, m, d)` is local midnight, exactly what pg produces.

  it("reads a local-midnight Date as that same calendar day", () => {
    const out = normaliseVendorRows(
      [
        row({
          start_date: new Date(2026, 9, 1), // 1 October 2026, local midnight
          end_date: new Date(2026, 9, 31),
          last_updated_date: new Date(2026, 10, 2),
        }),
      ],
      UK
    );

    const p = out.periods[0]!;
    expect(p.startDate).toBe("2026-10-01");
    expect(p.endDate).toBe("2026-10-31");
    expect(p.lastUpdatedDate).toBe("2026-11-02");
  });

  it("does not drift on a month boundary in any timezone this could run in", () => {
    // The 1st at local midnight is the worst case: every offset east of UTC moves it
    // into the previous month.
    for (const [y, m, d] of [
      [2023, 8, 1], // the start of the vendor feed's history
      [2026, 0, 1],
      [2026, 9, 1],
      [2026, 11, 31],
    ] as const) {
      // end_date moves with start_date, or the window check rejects the row before
      // the date parsing is ever exercised.
      const out = normaliseVendorRows(
        [row({ start_date: new Date(y, m, d), end_date: new Date(y, m, d) })],
        UK
      );
      const expected = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      expect(out.periods[0]?.startDate, `${y}-${m + 1}-${d}`).toBe(expected);
    }
  });

  it("still reads a plain ISO string", () => {
    const out = normaliseVendorRows([row({ start_date: "2026-10-01" })], UK);
    expect(out.periods[0]!.startDate).toBe("2026-10-01");
  });

  it("rejects an unusable Date rather than inventing a day", () => {
    const out = normaliseVendorRows([row({ start_date: new Date("not a date") })], UK);
    expect(out.periods).toHaveLength(0);
    expect(out.issues[0]?.code).toBe("MISSING_DATE");
  });
});

describe("counts reconcile", () => {
  it("read = kept + excluded + rejected", () => {
    const out = normaliseVendorRows(
      [
        row(),
        row({ asin: "B000TEST02" }),
        row({ is_period_total: true }),
        row({ currency_code: "EUR" }),
        row({ asin: "" }),
      ],
      UK
    );
    const { read, kept, periodTotalsExcluded, rejected } = out.counts;
    expect(read).toBe(5);
    expect(kept + periodTotalsExcluded + rejected).toBe(read);
  });
});
