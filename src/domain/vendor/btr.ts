/**
 * Module 9 — BTR product sales tracking.
 *
 * WHY THIS NEEDS A REGISTRY AT ALL
 * A search of every column in every schema for `%btr%` returns ZERO hits. BTR
 * membership cannot be derived from anything we can read, and the brief explicitly
 * forbids assuming every transfer to Amazon is a BTR event. So a person records the
 * dispatch, and everything downstream is then genuinely sourced: once a dispatch
 * date exists, the before/after comparison, the velocity and the no-sales signal all
 * come from `amazon_vendor_sales` around that date.
 *
 * WHAT STAYS UNAVAILABLE EVEN WITH A REGISTRY
 * "Remaining inventory" in the PDF means stock held AT AMAZON. We hold our own
 * warehouse stock, not Amazon's, and there is no feed for theirs. The module reports
 * what was dispatched and what has sold since; it does not subtract one from the
 * other and call the result Amazon's shelf, because returns, damages and Amazon's
 * own movements all sit in that gap.
 */
import type { VendorPeriod } from "./types.js";
import { totalsFor, type VendorTotals } from "./analytics.js";

export interface BtrItem {
  readonly id: number | string;
  readonly asin: string;
  readonly sku: string | null;
  readonly market: string;
  /** ISO date the stock was sent. Recorded by a person. */
  readonly dispatchDate: string;
  readonly dispatchQty: number;
  readonly note: string | null;
}

/**
 * How a BTR item is performing.
 *
 * `TOO_EARLY` is a real answer, not a placeholder: judging a dispatch before Amazon
 * has published a full period that contains it would mean reading an empty month as
 * a failure. Vendor data also runs about four days behind.
 */
export type BtrState = "SELLING" | "NO_SALES_SINCE_DISPATCH" | "TOO_EARLY" | "NO_SALES_DATA";

export interface BtrPerformance {
  readonly item: BtrItem;
  readonly state: BtrState;
  readonly daysSinceDispatch: number;
  /** Periods wholly after the dispatch date. */
  readonly after: VendorTotals;
  /** The same number of periods immediately before it, for a like-for-like read. */
  readonly before: VendorTotals;
  /** Units shipped since dispatch per day, or null when nothing is reported. */
  readonly unitsPerDay: number | null;
  /** Units sold since dispatch as a share of the quantity sent. */
  readonly sellThroughPct: number | null;
  readonly lastSaleDate: string | null;
  readonly reason: string;
}

const DAY_MS = 86_400_000;

function utc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export interface BtrInput {
  readonly item: BtrItem;
  /** The ASIN's periods, any grain but all the same one. */
  readonly periods: readonly VendorPeriod[];
  readonly asOf: string;
  /**
   * Days after dispatch before a verdict is offered. Supplied by the caller — this
   * module does not invent a business target. A sensible value is one reporting
   * period plus Amazon's ~4-day lag, but that is the caller's call to make.
   */
  readonly minDaysBeforeVerdict: number;
}

export function btrPerformance(input: BtrInput): BtrPerformance {
  const { item, periods, asOf, minDaysBeforeVerdict } = input;
  const daysSinceDispatch = Math.max(0, Math.round((utc(asOf) - utc(item.dispatchDate)) / DAY_MS));

  // A period counts as "after" only when it STARTS on or after the dispatch date.
  // A period straddling the dispatch mixes pre- and post-dispatch sales, and
  // counting it as after would flatter every item.
  const after = periods.filter((p) => p.startDate >= item.dispatchDate);
  const beforeAll = periods
    .filter((p) => p.endDate < item.dispatchDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  // Like for like: the same number of periods, immediately before.
  const before = after.length > 0 ? beforeAll.slice(-after.length) : beforeAll.slice(-1);

  const afterTotals = totalsFor(after);
  const beforeTotals = totalsFor(before);

  let lastSaleDate: string | null = null;
  for (const p of after) {
    if (p.shippedUnits !== null && p.shippedUnits > 0) {
      if (lastSaleDate === null || p.endDate > lastSaleDate) lastSaleDate = p.endDate;
    }
  }

  const unitsPerDay =
    afterTotals.shippedUnits !== null && daysSinceDispatch > 0
      ? Math.round((afterTotals.shippedUnits / daysSinceDispatch) * 1e3) / 1e3
      : null;

  const sellThroughPct =
    afterTotals.shippedUnits !== null && item.dispatchQty > 0
      ? Math.round((afterTotals.shippedUnits / item.dispatchQty) * 1e3) / 10
      : null;

  const base = {
    item,
    daysSinceDispatch,
    after: afterTotals,
    before: beforeTotals,
    unitsPerDay,
    sellThroughPct,
    lastSaleDate,
  };

  if (daysSinceDispatch < minDaysBeforeVerdict) {
    return {
      ...base,
      state: "TOO_EARLY",
      reason:
        `Dispatched ${daysSinceDispatch} day(s) ago. A verdict is offered after ` +
        `${minDaysBeforeVerdict} days, because Amazon publishes Vendor figures in ` +
        `arrears and an unreported period is not a failure to sell.`,
    };
  }

  if (after.length === 0 || afterTotals.shippedUnits === null) {
    return {
      ...base,
      state: "NO_SALES_DATA",
      reason:
        "Amazon has published no Vendor figures covering the period since dispatch, so " +
        "there is no basis for a verdict. This is missing data, not a confirmed zero.",
    };
  }

  if (afterTotals.shippedUnits === 0) {
    return {
      ...base,
      state: "NO_SALES_SINCE_DISPATCH",
      reason:
        `${item.dispatchQty} unit(s) sent ${daysSinceDispatch} days ago and Amazon has ` +
        `reported zero units shipped since.`,
    };
  }

  return {
    ...base,
    state: "SELLING",
    reason:
      `${afterTotals.shippedUnits} unit(s) shipped since dispatch` +
      (sellThroughPct !== null ? `, ${sellThroughPct}% of the ${item.dispatchQty} sent` : "") +
      ".",
  };
}

export interface BtrComparison {
  readonly unitsBefore: number | null;
  readonly unitsAfter: number | null;
  readonly unitsChange: number | null;
  readonly revenueBefore: number | null;
  readonly revenueAfter: number | null;
  /** Percent change in units, or null without a usable baseline. */
  readonly unitsChangePct: number | null;
  /** True when the two sides cover the same number of periods. */
  readonly likeForLike: boolean;
  readonly periodsBefore: number;
  readonly periodsAfter: number;
}

/**
 * Before vs after, with an explicit statement of whether it is like for like.
 *
 * A BTR dispatch is usually recent, so "after" is often one month against a "before"
 * of one month — fine. But an item dispatched last week has one partial period
 * against one whole one, and the comparison is then misleading unless labelled. The
 * flag exists so the UI can say which it is instead of the reader assuming.
 */
export function compareBtr(performance: BtrPerformance, periodsBefore: number, periodsAfter: number): BtrComparison {
  const { before, after } = performance;
  const unitsBefore = before.shippedUnits;
  const unitsAfter = after.shippedUnits;

  return {
    unitsBefore,
    unitsAfter,
    unitsChange: unitsBefore !== null && unitsAfter !== null ? unitsAfter - unitsBefore : null,
    revenueBefore: before.shippedRevenue,
    revenueAfter: after.shippedRevenue,
    unitsChangePct:
      unitsBefore !== null && unitsAfter !== null && unitsBefore > 0
        ? Math.round(((unitsAfter - unitsBefore) / unitsBefore) * 1e3) / 10
        : null,
    likeForLike: periodsBefore === periodsAfter && periodsBefore > 0,
    periodsBefore,
    periodsAfter,
  };
}
