/**
 * Module 2 — Vendor stock with no sales for three months.
 *
 * THE WHOLE MODULE TURNS ON ONE DISTINCTION
 * "Sold nothing" and "we have no figures" look identical on a screen and lead to
 * opposite actions: one says discount it or run PPC, the other says go and find out
 * why the feed is empty. So the result is a STATE, not a number, and `0` is never
 * used to mean "unknown":
 *
 *   SOLD                  units were shipped in the window
 *   CONFIRMED_ZERO        the ASIN has history, and the window total is a reported 0
 *   NO_SALES_DATA         the ASIN does not appear in the Vendor feed at all
 *   INSUFFICIENT_HISTORY  the ASIN's first period starts after the window does, so
 *                         there has not been three months in which it COULD sell
 *
 * THE REAL POPULATION, measured against the replica on 2026-11-20 for the window
 * 2026-08-01 to 2026-10-31 (1,115 ASINs, and these four sum to it):
 *
 *   SOLD                   861
 *   NO_SALES_DATA          210   history exists, but NO rows at all in the window
 *   CONFIRMED_ZERO          42
 *   INSUFFICIENT_HISTORY     2
 *
 * So a naive report — anything whose three-month sum is zero — would name 252
 * non-sellers when there are 42. It would be wrong about 210 of them, a SIXFOLD
 * overstatement, and every one of those 210 is a product Amazon simply did not
 * report in those months rather than one that failed to sell.
 *
 * (144 ASINs are newer than the window, but 142 of them sold, so only 2 land in
 * INSUFFICIENT_HISTORY. The state is rare today and still worth keeping: it is the
 * difference between a launch and a failure, and the count moves with every launch.)
 *
 * WHICH GRAIN
 * MONTH, always. Daily history begins 2026-08-16, so a three-month window computed
 * from DAY sits on the edge of its own history and reports every older product as a
 * non-seller. See docs/phase5/database-source-map.md.
 */
import type { VendorPeriod } from "./types.js";
import type { DateWindow } from "./analytics.js";
import type { MetricBasis } from "../inventory/cost.js";

export type SalesState = "SOLD" | "CONFIRMED_ZERO" | "NO_SALES_DATA" | "INSUFFICIENT_HISTORY";

export interface SalesClassification {
  readonly asin: string;
  readonly state: SalesState;
  /** Units shipped inside the window; null when nothing was reported. */
  readonly unitsInWindow: number | null;
  /** End date of the most recent period with shipped units, across ALL history. */
  readonly lastSaleDate: string | null;
  /** Days from `lastSaleDate` to `asOf`, or null when it never sold. */
  readonly daysWithoutSales: number | null;
  /** First period the ASIN appears in, across all history. */
  readonly firstPeriodStart: string | null;
  /** Plain-language explanation, shown on screen next to the state. */
  readonly reason: string;
}

export interface ClassifyInput {
  readonly asin: string;
  /** This ASIN's periods — ALL history, not just the window. */
  readonly periods: readonly VendorPeriod[];
  readonly window: DateWindow;
  /** Today, passed in so the result is testable. */
  readonly asOf: string;
}

const DAY_MS = 86_400_000;

function utc(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to) - utc(from)) / DAY_MS);
}

export function classifySales(input: ClassifyInput): SalesClassification {
  const { asin, periods, window, asOf } = input;

  // No rows at all. NOT zero — the ASIN is simply absent from the Vendor feed, which
  // usually means it is not sold 1P rather than that it sold nothing.
  if (periods.length === 0) {
    return {
      asin,
      state: "NO_SALES_DATA",
      unitsInWindow: null,
      lastSaleDate: null,
      daysWithoutSales: null,
      firstPeriodStart: null,
      reason:
        "This ASIN does not appear in the Amazon Vendor feed at all, so there is no " +
        "basis for saying whether it sold. It is not a confirmed non-seller.",
    };
  }

  const sorted = [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const firstPeriodStart = sorted[0]!.startDate;

  let lastSaleDate: string | null = null;
  for (const p of sorted) {
    if (p.shippedUnits !== null && p.shippedUnits > 0) {
      if (lastSaleDate === null || p.endDate > lastSaleDate) lastSaleDate = p.endDate;
    }
  }
  const daysWithoutSales = lastSaleDate === null ? null : Math.max(0, daysBetween(lastSaleDate, asOf));

  const inWindow = sorted.filter((p) => p.startDate >= window.from && p.startDate <= window.to);

  // Units in the window, preserving "not reported": null only when EVERY period in
  // the window reported nothing.
  let unitsInWindow: number | null = null;
  for (const p of inWindow) {
    if (p.shippedUnits === null) continue;
    unitsInWindow = (unitsInWindow ?? 0) + p.shippedUnits;
  }

  if (unitsInWindow !== null && unitsInWindow > 0) {
    return {
      asin,
      state: "SOLD",
      unitsInWindow,
      lastSaleDate,
      daysWithoutSales,
      firstPeriodStart,
      reason: `${unitsInWindow} unit(s) shipped in the window.`,
    };
  }

  // The ASIN exists, but not for long enough to have had three months in which to
  // sell. Checked BEFORE declaring a confirmed zero, because the order matters: a
  // product launched last month has not failed to sell for three months.
  if (firstPeriodStart > window.from) {
    return {
      asin,
      state: "INSUFFICIENT_HISTORY",
      unitsInWindow,
      lastSaleDate,
      daysWithoutSales,
      firstPeriodStart,
      reason:
        `Vendor history for this ASIN begins ${firstPeriodStart}, after the window opens ` +
        `(${window.from}). There has not yet been a full window in which it could sell.`,
    };
  }

  // Rows exist and cover the window, but every one of them reported nothing.
  if (unitsInWindow === null) {
    return {
      asin,
      state: "NO_SALES_DATA",
      unitsInWindow: null,
      lastSaleDate,
      daysWithoutSales,
      firstPeriodStart,
      reason:
        "Periods exist for this window but Amazon reported no units figure in any of " +
        "them, so this is missing data rather than a confirmed zero.",
    };
  }

  return {
    asin,
    state: "CONFIRMED_ZERO",
    unitsInWindow: 0,
    lastSaleDate,
    daysWithoutSales,
    firstPeriodStart,
    reason:
      lastSaleDate === null
        ? "Amazon reported zero units shipped throughout the window, and this ASIN has " +
          "never recorded a Vendor sale."
        : `Amazon reported zero units shipped throughout the window. Last sale ${lastSaleDate}.`,
  };
}

/** One row of the No Sales report: a classification plus what we hold in stock. */
export interface NoSalesRow extends SalesClassification {
  /** Correct SKU from the Whole Mapping sheet, or null when the ASIN is unmapped. */
  readonly correctSku: string | null;
  /**
   * Units on hand, or null when no stock record exists. Null is "unknown", NOT zero —
   * 26.5% of mapped component SKUs reach no stock row at all.
   */
  readonly stockQty: number | null;
  /** Value of that stock, and how it was arrived at. Usually MODELLED_RATE. */
  readonly stockValue: number | null;
  readonly stockValueBasis: MetricBasis;
}

export interface BuildRowsInput {
  readonly classifications: readonly SalesClassification[];
  /** ASIN -> correct SKU, from the resolved mapping. */
  readonly skuByAsin: ReadonlyMap<string, string>;
  /** Correct SKU -> units on hand. Absent key means "no stock record". */
  readonly stockBySku: ReadonlyMap<string, number>;
  /** Correct SKU -> unit cost and its basis. Absent means no cost is known. */
  readonly costBySku: ReadonlyMap<string, { value: number; basis: MetricBasis }>;
}

/**
 * Assembles the report rows.
 *
 * Deliberately does NOT filter to "has stock". The caller decides that, because the
 * no-stock rows are useful too — an ASIN with no sales and no stock is a delisting
 * candidate, not an inventory problem.
 */
export function buildNoSalesRows(input: BuildRowsInput): NoSalesRow[] {
  const { classifications, skuByAsin, stockBySku, costBySku } = input;

  return classifications.map((c) => {
    const correctSku = skuByAsin.get(c.asin) ?? null;
    const stockQty = correctSku !== null && stockBySku.has(correctSku) ? stockBySku.get(correctSku)! : null;
    const cost = correctSku !== null ? costBySku.get(correctSku) : undefined;

    // Value needs BOTH a quantity and a cost. Missing either yields NONE rather than
    // a zero, because "£0 of dead stock" reads as nothing to worry about.
    const canValue = stockQty !== null && cost !== undefined;

    return {
      ...c,
      correctSku,
      stockQty,
      stockValue: canValue ? Math.round(stockQty * cost.value * 100) / 100 : null,
      stockValueBasis: canValue ? cost.basis : "NONE",
    };
  });
}

/** The three-month window ending today, aligned to whole months for the MONTH grain. */
export function threeMonthWindow(asOf: string, months = 3): DateWindow {
  const [y, m] = asOf.split("-").map(Number);
  const startIdx = (y ?? 1970) * 12 + ((m ?? 1) - 1) - months;
  const from = `${String(Math.floor(startIdx / 12)).padStart(4, "0")}-${String((startIdx % 12) + 1).padStart(2, "0")}-01`;
  // Ends at the close of the month BEFORE the current one: the current month is
  // always partial, and counting it would let a part-month look like a dead one.
  const endIdx = (y ?? 1970) * 12 + ((m ?? 1) - 1) - 1;
  const endY = Math.floor(endIdx / 12);
  const endM = (endIdx % 12) + 1;
  const to = new Date(Date.UTC(endY, endM, 0)).toISOString().slice(0, 10);
  return { from, to };
}
