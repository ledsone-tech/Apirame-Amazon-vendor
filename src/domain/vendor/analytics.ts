/**
 * Vendor sales analytics — Module 8.
 *
 * Pure functions over normalised `VendorPeriod`s. No I/O, no clock: a window is
 * always passed in, so a report produced today and the same report produced in a
 * test are computed by identical code.
 *
 * TWO RULES RUN THROUGH EVERYTHING HERE
 *
 * 1. DAY and MONTH are never mixed. They overlap in the source, so adding them
 *    double-counts. Every entry point takes a single `periodType` and filters to it;
 *    `assertSingleGrain` makes a violation throw rather than quietly inflate.
 *
 * 2. null is not zero. Summing a set of metrics where Amazon reported nothing yields
 *    null, not 0 — so a screen can say "not reported" instead of claiming no sales.
 *    Only a genuine reported 0 reads as zero.
 */
import type { VendorPeriod, VendorPeriodType } from "./types.js";

/** An inclusive date window, ISO `YYYY-MM-DD`. */
export interface DateWindow {
  readonly from: string;
  readonly to: string;
}

export interface VendorTotals {
  readonly orderedUnits: number | null;
  readonly orderedRevenue: number | null;
  readonly shippedUnits: number | null;
  readonly shippedRevenue: number | null;
  /** What Amazon paid us. NOT our product cost — see VendorPeriod.shippedCogs. */
  readonly vendorReceipts: number | null;
  readonly customerReturns: number | null;
  /**
   * Returned units as a percentage of shipped units, or null when either side is
   * unreported. Both sides come from the same rows of the same table, so this
   * cannot be inflated by a join.
   */
  readonly returnRatePct: number | null;
  readonly currency: string | null;
  /** Distinct ASINs contributing to these totals. */
  readonly asins: number;
  /** Distinct periods contributing, so a partial window is visible as a count. */
  readonly periods: number;
}

export interface AsinPerformance {
  readonly asin: string;
  readonly totals: VendorTotals;
  /** Latest period END date in which shippedUnits > 0, else null. */
  readonly lastSaleDate: string | null;
  /** Periods in the window where this ASIN had any shipped units. */
  readonly periodsWithSales: number;
}

export interface PeriodPoint {
  readonly startDate: string;
  readonly endDate: string;
  readonly totals: VendorTotals;
}

/** A metric compared against the preceding window of equal length. */
export interface Delta {
  readonly current: number | null;
  readonly previous: number | null;
  readonly absolute: number | null;
  /** Percent change, or null when the baseline is absent or zero. */
  readonly percent: number | null;
}

export class MixedGrainError extends Error {
  constructor(found: readonly string[]) {
    super(
      `Vendor periods mix reporting grains (${found.join(", ")}). DAY and MONTH overlap in ` +
        `the source, so combining them double-counts. Filter to one grain first.`
    );
    this.name = "MixedGrainError";
  }
}

/** Throws if more than one grain is present. Cheap, and catches the worst bug early. */
export function assertSingleGrain(periods: readonly VendorPeriod[]): void {
  const kinds = new Set(periods.map((p) => p.periodType));
  if (kinds.size > 1) throw new MixedGrainError([...kinds].sort());
}

/**
 * Sums metrics, preserving "not reported".
 *
 * Returns null only when EVERY value is null. One reported figure among nulls gives
 * a real sum — treating the unknown ones as 0 would understate, but refusing to
 * total at all would hide a figure we genuinely have.
 */
function sumMetric(values: readonly (number | null)[]): number | null {
  let total = 0;
  let any = false;
  for (const v of values) {
    if (v === null) continue;
    total += v;
    any = true;
  }
  return any ? total : null;
}

/** Rounds money to 2dp, leaving null alone. Avoids 0.1+0.2 artefacts in totals. */
function money(value: number | null): number | null {
  return value === null ? null : Math.round(value * 1e2) / 1e2;
}

export function inWindow(period: VendorPeriod, window: DateWindow): boolean {
  // A period belongs to the window when it STARTS inside it. Amazon's months are
  // whole calendar months, so testing the start keeps a month in exactly one bucket
  // rather than splitting it across two.
  return period.startDate >= window.from && period.startDate <= window.to;
}

export function selectPeriods(
  periods: readonly VendorPeriod[],
  periodType: VendorPeriodType,
  window: DateWindow
): VendorPeriod[] {
  return periods.filter((p) => p.periodType === periodType && inWindow(p, window));
}

/**
 * The equal-length window immediately before this one, for "vs previous period".
 *
 * MONTH is shifted by whole MONTHS, not by a day count. Shifting "1 Sep - 30 Nov"
 * back by its 91 days lands on 2 June, which would compare three months against a
 * window that clips June and includes part of September — and the mismatch would
 * show up as a plausible-looking trend rather than as an error.
 */
export function previousWindow(window: DateWindow, periodType: VendorPeriodType): DateWindow {
  if (periodType === "MONTH") {
    const months = monthIndex(window.to) - monthIndex(window.from) + 1;
    return {
      from: shiftMonths(window.from, -months),
      to: lastDayOfMonth(shiftMonths(startOfMonthIso(window.to), -months)),
    };
  }
  const days = Math.round((utc(window.to) - utc(window.from)) / 86_400_000) + 1;
  return { from: shiftDays(window.from, -days), to: shiftDays(window.to, -days) };
}

function utc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}
function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
function shiftDays(value: string, days: number): string {
  return iso(utc(value) + days * 86_400_000);
}
function monthIndex(value: string): number {
  const [y, m] = value.split("-").map(Number);
  return (y ?? 0) * 12 + ((m ?? 1) - 1);
}
function startOfMonthIso(value: string): string {
  return `${value.slice(0, 7)}-01`;
}
function shiftMonths(value: string, months: number): string {
  const idx = monthIndex(value) + months;
  const y = Math.floor(idx / 12);
  const m = idx % 12;
  const day = Number(value.slice(8, 10)) || 1;
  // Clamp to the target month's length, so 31 Jan - 1 month is 28/29 Feb and not
  // a rolled-over 2 or 3 March.
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m, Math.min(day, lastDay)));
}
function lastDayOfMonth(value: string): string {
  const [y, m] = value.split("-").map(Number);
  return iso(Date.UTC(y ?? 1970, m ?? 1, 0));
}

export function totalsFor(periods: readonly VendorPeriod[]): VendorTotals {
  assertSingleGrain(periods);

  const shippedUnits = sumMetric(periods.map((p) => p.shippedUnits));
  const customerReturns = sumMetric(periods.map((p) => p.customerReturns));

  const currencies = new Set(periods.map((p) => p.currencyCode).filter(Boolean));
  // More than one currency cannot be totalled without a stated rate, and this code
  // has none. Reporting the currency as null makes the UI show the figure as
  // uncurrencied rather than labelling a mixed sum as GBP.
  const currency = currencies.size === 1 ? ([...currencies][0] as string) : null;

  return {
    orderedUnits: sumMetric(periods.map((p) => p.orderedUnits)),
    orderedRevenue: money(sumMetric(periods.map((p) => p.orderedRevenue))),
    shippedUnits,
    shippedRevenue: money(sumMetric(periods.map((p) => p.shippedRevenue))),
    vendorReceipts: money(sumMetric(periods.map((p) => p.shippedCogs))),
    customerReturns,
    returnRatePct:
      shippedUnits !== null && customerReturns !== null && shippedUnits > 0
        ? Math.round((customerReturns / shippedUnits) * 1e5) / 1e3
        : null,
    currency,
    asins: new Set(periods.map((p) => p.asin)).size,
    periods: new Set(periods.map((p) => p.startDate)).size,
  };
}

/** Per-ASIN performance, sorted by shipped units descending (nulls last). */
export function byAsin(periods: readonly VendorPeriod[]): AsinPerformance[] {
  assertSingleGrain(periods);

  const groups = new Map<string, VendorPeriod[]>();
  for (const p of periods) {
    const list = groups.get(p.asin);
    if (list) list.push(p);
    else groups.set(p.asin, [p]);
  }

  const out: AsinPerformance[] = [];
  for (const [asin, rows] of groups) {
    let lastSaleDate: string | null = null;
    let periodsWithSales = 0;
    for (const r of rows) {
      if (r.shippedUnits !== null && r.shippedUnits > 0) {
        periodsWithSales++;
        if (lastSaleDate === null || r.endDate > lastSaleDate) lastSaleDate = r.endDate;
      }
    }
    out.push({ asin, totals: totalsFor(rows), lastSaleDate, periodsWithSales });
  }

  out.sort((a, b) => {
    const au = a.totals.shippedUnits;
    const bu = b.totals.shippedUnits;
    if (au === null && bu === null) return a.asin.localeCompare(b.asin);
    if (au === null) return 1;
    if (bu === null) return -1;
    if (bu !== au) return bu - au;
    return a.asin.localeCompare(b.asin);
  });
  return out;
}

/** One point per period start, ascending — the weekly or monthly trend line. */
export function seriesByPeriod(periods: readonly VendorPeriod[]): PeriodPoint[] {
  assertSingleGrain(periods);

  const groups = new Map<string, VendorPeriod[]>();
  for (const p of periods) {
    const list = groups.get(p.startDate);
    if (list) list.push(p);
    else groups.set(p.startDate, [p]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([startDate, rows]) => ({
      startDate,
      endDate: rows.reduce((max, r) => (r.endDate > max ? r.endDate : max), rows[0]!.endDate),
      totals: totalsFor(rows),
    }));
}

export function delta(current: number | null, previous: number | null): Delta {
  const absolute = current !== null && previous !== null ? current - previous : null;
  const percent =
    current !== null && previous !== null && previous !== 0
      ? Math.round(((current - previous) / Math.abs(previous)) * 1e3) / 10
      : null;
  return { current, previous, absolute, percent };
}

export interface Comparison {
  readonly shippedUnits: Delta;
  readonly shippedRevenue: Delta;
  readonly vendorReceipts: Delta;
  readonly customerReturns: Delta;
  readonly returnRatePct: Delta;
}

export function compareTotals(current: VendorTotals, previous: VendorTotals): Comparison {
  return {
    shippedUnits: delta(current.shippedUnits, previous.shippedUnits),
    shippedRevenue: delta(current.shippedRevenue, previous.shippedRevenue),
    vendorReceipts: delta(current.vendorReceipts, previous.vendorReceipts),
    customerReturns: delta(current.customerReturns, previous.customerReturns),
    returnRatePct: delta(current.returnRatePct, previous.returnRatePct),
  };
}

export type SellerBand = "best" | "steady" | "slow" | "none";

export interface BandOptions {
  /**
   * Share of SELLING ASINs treated as best sellers, and as slow movers, by rank.
   *
   * These are PRESENTATION defaults, not business targets: they say "show me the top
   * and bottom fifth of what sold", which is true whatever the business decides a
   * good product is. The brief forbids inventing business thresholds, so nothing
   * here encodes one — an operator-configured absolute threshold would belong in
   * `alert_rule`, not in this function's defaults.
   */
  readonly bestFraction?: number;
  readonly slowFraction?: number;
}

export interface BandedAsin extends AsinPerformance {
  readonly band: SellerBand;
}

/**
 * Splits ASINs into best / steady / slow / none.
 *
 * `none` means shippedUnits is a REPORTED zero. An ASIN whose units are null is not
 * a non-seller — it is unreported — and is left out of the banding entirely rather
 * than being called a failure. Module 2 draws the fuller distinction between
 * "confirmed zero", "no data" and "insufficient history".
 */
export function bandAsins(
  rows: readonly AsinPerformance[],
  options: BandOptions = {}
): BandedAsin[] {
  const bestFraction = options.bestFraction ?? 0.2;
  const slowFraction = options.slowFraction ?? 0.2;

  const selling = rows.filter((r) => (r.totals.shippedUnits ?? 0) > 0);
  const bestCount = Math.max(1, Math.floor(selling.length * bestFraction));
  const slowCount = Math.max(1, Math.floor(selling.length * slowFraction));

  const bestCut = new Set(selling.slice(0, bestCount).map((r) => r.asin));
  const slowCut = new Set(selling.slice(Math.max(bestCount, selling.length - slowCount)).map((r) => r.asin));

  return rows.map((r) => {
    const units = r.totals.shippedUnits;
    let band: SellerBand;
    if (units === 0) band = "none";
    else if (units === null) band = "steady";
    else if (bestCut.has(r.asin)) band = "best";
    else if (slowCut.has(r.asin)) band = "slow";
    else band = "steady";
    return { ...r, band };
  });
}
