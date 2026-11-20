/**
 * Decides which window a vendor sync should read.
 *
 * Pure, and separate from the endpoint, because this is the part most likely to be
 * subtly wrong: an off-by-one here does not crash, it silently stops refreshing the
 * most recent period and the dashboard quietly goes stale.
 *
 * WHY A WATERMARK ALONE IS NOT ENOUGH
 * Amazon RESTATES recent periods — a figure for last week can change days later, and
 * `last_updated_date` moves without `start_date` moving. Reading strictly "after the
 * watermark" would therefore never pick up a correction to a row already stored. So
 * every incremental run deliberately RE-READS a window behind the watermark and
 * upserts over it. Re-reading is free (the key is the source's unique grain, so a
 * re-read overwrites); missing a restatement is not.
 */
import type { VendorPeriodType } from "./types.js";

export interface SyncWindow {
  readonly from: string;
  readonly to: string;
  /** `backfill` on a first run, `incremental` once a watermark exists. */
  readonly mode: "backfill" | "incremental";
  /** Why these dates, for the sync log and the Sync Health screen. */
  readonly reason: string;
}

export interface PlanInput {
  readonly periodType: VendorPeriodType;
  /** Newest `start_date` already stored, or null on a first run. */
  readonly watermark: string | null;
  /** Earliest `start_date` the SOURCE holds for this grain. */
  readonly coverageFirst: string | null;
  /** Today, ISO. Passed in rather than read, so the plan is testable. */
  readonly today: string;
  /** Days to re-read behind the watermark. Defaults below. */
  readonly rescanDays?: number;
}

/**
 * How far back each grain re-reads.
 *
 * DAY: 7 days. Vendor data runs about 4 days behind, so a week comfortably covers
 * the lag plus a restatement.
 *
 * MONTH: 95 days. A month row is rewritten throughout its own month and settles only
 * after it closes, so re-reading roughly three months keeps the current month and the
 * two behind it honest. At ~1,100 ASINs per month that is a few thousand rows — far
 * cheaper than a figure that stays wrong.
 */
export const DEFAULT_RESCAN_DAYS: Record<VendorPeriodType, number> = {
  DAY: 7,
  MONTH: 95,
};

const DAY_MS = 86_400_000;

function toUtc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return fromUtc(toUtc(iso) + days * DAY_MS);
}

/** First day of the month an ISO date falls in. */
export function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

export class SyncWindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncWindowError";
  }
}

export function planSyncWindow(input: PlanInput): SyncWindow {
  const { periodType, watermark, coverageFirst, today } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new SyncWindowError(`today must be an ISO date, got ${JSON.stringify(today)}.`);
  }

  const rescan = input.rescanDays ?? DEFAULT_RESCAN_DAYS[periodType];

  // A first run takes everything the source has. There is no safe shortcut: without
  // the full history, "no sales in three months" cannot be told apart from "we only
  // started collecting last week".
  if (!watermark) {
    if (!coverageFirst) {
      throw new SyncWindowError(
        `Cannot plan a ${periodType} backfill: the source reports no coverage at all. ` +
          `Nothing is synced rather than guessing a start date.`
      );
    }
    return {
      from: coverageFirst,
      to: today,
      mode: "backfill",
      reason: `first run: full ${periodType} history from the source's earliest period`,
    };
  }

  let from = addDays(watermark, -rescan);
  // Amazon's MONTH rows always start on the 1st, so a mid-month `from` would exclude
  // the month it lands in -- the filter is on start_date. Rounding down keeps that
  // month in the window.
  if (periodType === "MONTH") from = startOfMonth(from);

  // Never ask for periods earlier than the source holds: it would read nothing and
  // make the window look larger than the data behind it.
  if (coverageFirst && from < coverageFirst) from = coverageFirst;

  // A watermark ahead of today (clock skew, or a period dated into the future)
  // must not produce an inverted window.
  const to = today >= from ? today : from;

  return {
    from,
    to,
    mode: "incremental",
    reason:
      `re-reading ${rescan} days behind the watermark (${watermark}) so Amazon's ` +
      `restatements of already-stored periods are picked up`,
  };
}
