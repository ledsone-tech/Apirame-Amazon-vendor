/**
 * Vendor returns — Modules 3 (tracking and early alerts) and 5 (monthly report).
 *
 * WHY THIS METRIC IS THE SAFEST IN THE PROJECT
 * `customer_returns` and `shippedUnits` sit on the SAME ROW of the same table, so
 * the numerator and denominator always describe the same ASIN, the same period and
 * the same channel. No join is involved, so no many-to-many inflation is possible —
 * unlike almost every other rate this estate could compute.
 *
 * WHAT IS NOT HERE, AND WILL NOT BE
 *   - Return REASONS. Vendor returns carry a count and nothing else. The rich reason
 *     data in `customer_service.amazon_returns` is fbm/fba — SELLER returns — and
 *     presenting it under a Vendor heading would look entirely correct and be wrong.
 *   - Return VALUE. There is no per-return monetary field on the Vendor side, and no
 *     product cost exists to derive one. A figure here would be invented.
 *   - A default "rising returns" threshold. The brief forbids inventing business
 *     targets and none has been supplied (P5-Q5), so detection returns nothing at
 *     all until somebody configures one. An alert system that ships with made-up
 *     numbers teaches people to ignore it.
 */
import type { VendorPeriod } from "./types.js";
import { totalsFor, type VendorTotals } from "./analytics.js";

export interface ReturnPeriodRow {
  readonly startDate: string;
  readonly endDate: string;
  readonly shippedUnits: number | null;
  readonly returnedUnits: number | null;
  readonly returnRatePct: number | null;
  /** Change in percentage POINTS against the preceding period, not a percent change. */
  readonly ratePointChange: number | null;
  readonly asins: number;
}

export interface ReturnAsinRow {
  readonly asin: string;
  readonly shippedUnits: number | null;
  readonly returnedUnits: number | null;
  readonly returnRatePct: number | null;
  /** Periods in the window where this ASIN had any returns. */
  readonly periodsWithReturns: number;
  readonly firstPeriod: string;
  readonly lastPeriod: string;
}

function rate(returned: number | null, shipped: number | null): number | null {
  if (returned === null || shipped === null || shipped <= 0) return null;
  return Math.round((returned / shipped) * 1e5) / 1e3;
}

/**
 * The monthly return report — Module 5.
 *
 * One row per period, ascending, each carrying its own rate and the movement in
 * percentage POINTS against the period before it. Points rather than percent change
 * on purpose: 2% to 4% is "up 2 points", and calling it "up 100%" is technically
 * true and reliably misread.
 */
export function returnsByPeriod(periods: readonly VendorPeriod[]): ReturnPeriodRow[] {
  const groups = new Map<string, VendorPeriod[]>();
  for (const p of periods) {
    const list = groups.get(p.startDate);
    if (list) list.push(p);
    else groups.set(p.startDate, [p]);
  }

  const ordered = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  const out: ReturnPeriodRow[] = [];
  let previousRate: number | null = null;

  for (const [startDate, rows] of ordered) {
    const totals: VendorTotals = totalsFor(rows);
    const thisRate = totals.returnRatePct;

    out.push({
      startDate,
      endDate: rows.reduce((max, r) => (r.endDate > max ? r.endDate : max), rows[0]!.endDate),
      shippedUnits: totals.shippedUnits,
      returnedUnits: totals.customerReturns,
      returnRatePct: thisRate,
      ratePointChange:
        thisRate !== null && previousRate !== null
          ? Math.round((thisRate - previousRate) * 1e3) / 1e3
          : null,
      asins: totals.asins,
    });
    previousRate = thisRate;
  }

  return out;
}

/** Per-ASIN return performance, worst rate first among those with a rate. */
export function returnsByAsin(periods: readonly VendorPeriod[]): ReturnAsinRow[] {
  const groups = new Map<string, VendorPeriod[]>();
  for (const p of periods) {
    const list = groups.get(p.asin);
    if (list) list.push(p);
    else groups.set(p.asin, [p]);
  }

  const out: ReturnAsinRow[] = [];
  for (const [asin, rows] of groups) {
    const totals = totalsFor(rows);
    const sorted = [...rows].sort((a, b) => a.startDate.localeCompare(b.startDate));
    out.push({
      asin,
      shippedUnits: totals.shippedUnits,
      returnedUnits: totals.customerReturns,
      returnRatePct: totals.returnRatePct,
      periodsWithReturns: rows.filter((r) => (r.customerReturns ?? 0) > 0).length,
      firstPeriod: sorted[0]!.startDate,
      lastPeriod: sorted[sorted.length - 1]!.endDate,
    });
  }

  out.sort((a, b) => {
    // A rate computed over 2 units is noise, so volume breaks ties and nulls sink.
    if (a.returnRatePct === null && b.returnRatePct === null) return a.asin.localeCompare(b.asin);
    if (a.returnRatePct === null) return 1;
    if (b.returnRatePct === null) return -1;
    if (b.returnRatePct !== a.returnRatePct) return b.returnRatePct - a.returnRatePct;
    return (b.returnedUnits ?? 0) - (a.returnedUnits ?? 0);
  });
  return out;
}

/**
 * Thresholds for the rising-returns alert.
 *
 * Every field is REQUIRED. There is deliberately no default object exported from
 * this module: a caller must supply figures that came from a person, which is what
 * makes the resulting alert meaningful.
 */
export interface ReturnAlertThreshold {
  /** Minimum units shipped in the recent window before a rate is trustworthy. */
  readonly minShippedUnits: number;
  /** Rise in percentage POINTS, recent window vs the baseline before it. */
  readonly risePointsThreshold: number;
  /** Periods at the end of the window treated as "recent". */
  readonly recentPeriods: number;
}

export interface RisingReturn {
  readonly asin: string;
  readonly recentRatePct: number;
  readonly baselineRatePct: number;
  readonly risePoints: number;
  readonly recentShippedUnits: number;
  readonly recentReturnedUnits: number;
}

export interface RisingReturnsResult {
  readonly configured: boolean;
  readonly rising: readonly RisingReturn[];
  /** Why the result is what it is — shown on screen instead of an empty table. */
  readonly note: string;
}

/**
 * ASINs whose return rate has risen against their own earlier baseline.
 *
 * Each ASIN is compared with ITSELF, not with a catalogue average: a lampshade that
 * always returns at 8% is not a new problem, while one that moved from 1% to 4% is.
 *
 * Returns `configured: false` and an empty list when no threshold is supplied. That
 * is the honest answer, and it is the default state until P5-Q5 is answered.
 */
export function risingReturns(
  periods: readonly VendorPeriod[],
  threshold: ReturnAlertThreshold | null
): RisingReturnsResult {
  if (!threshold) {
    return {
      configured: false,
      rising: [],
      note:
        "No rising-returns threshold has been configured, so no alerts are raised. " +
        "An administrator sets the minimum volume and the rise in percentage points; " +
        "this dashboard does not invent a business target.",
    };
  }

  const byAsinMap = new Map<string, VendorPeriod[]>();
  for (const p of periods) {
    const list = byAsinMap.get(p.asin);
    if (list) list.push(p);
    else byAsinMap.set(p.asin, [p]);
  }

  const rising: RisingReturn[] = [];

  for (const [asin, rows] of byAsinMap) {
    const sorted = [...rows].sort((a, b) => a.startDate.localeCompare(b.startDate));
    if (sorted.length <= threshold.recentPeriods) continue; // no baseline to compare against

    const recent = sorted.slice(-threshold.recentPeriods);
    const baseline = sorted.slice(0, -threshold.recentPeriods);

    const recentShipped = recent.reduce((s, r) => s + (r.shippedUnits ?? 0), 0);
    const recentReturned = recent.reduce((s, r) => s + (r.customerReturns ?? 0), 0);
    const baseShipped = baseline.reduce((s, r) => s + (r.shippedUnits ?? 0), 0);
    const baseReturned = baseline.reduce((s, r) => s + (r.customerReturns ?? 0), 0);

    // Volume gate first: a 100% rate over 1 unit is not a quality signal.
    if (recentShipped < threshold.minShippedUnits) continue;
    if (baseShipped <= 0) continue;

    const recentRate = rate(recentReturned, recentShipped);
    const baselineRate = rate(baseReturned, baseShipped);
    if (recentRate === null || baselineRate === null) continue;

    const risePoints = Math.round((recentRate - baselineRate) * 1e3) / 1e3;
    if (risePoints < threshold.risePointsThreshold) continue;

    rising.push({
      asin,
      recentRatePct: recentRate,
      baselineRatePct: baselineRate,
      risePoints,
      recentShippedUnits: recentShipped,
      recentReturnedUnits: recentReturned,
    });
  }

  rising.sort((a, b) => b.risePoints - a.risePoints);

  return {
    configured: true,
    rising,
    note:
      `Comparing the last ${threshold.recentPeriods} period(s) with everything before them, ` +
      `for ASINs with at least ${threshold.minShippedUnits} units shipped recently, ` +
      `flagging a rise of ${threshold.risePointsThreshold} percentage points or more.`,
  };
}
