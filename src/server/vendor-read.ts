/**
 * Reads cached vendor periods back out of Supabase.
 *
 * Extracted so the Sales Analytics and Returns endpoints share ONE implementation.
 * The part worth not duplicating is small and easy to get wrong: a `?? 0` anywhere
 * on this path turns "Amazon reported nothing" into "it sold nothing", and a second
 * copy is a second chance to introduce one.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { VendorPeriod, VendorPeriodType } from "../domain/vendor/types.js";
import type { DateWindow } from "../domain/vendor/analytics.js";

const PAGE = 1_000;
/** Rows one request may read. The MONTH table is ~19k in total. */
export const MAX_ROWS = 60_000;

const COLUMNS =
  "asin, period_type, start_date, end_date, marketplace_id, currency_code, " +
  "ordered_units, ordered_revenue, shipped_units, shipped_cogs, shipped_revenue, " +
  "customer_returns, last_updated_date";

/** null stays null, all the way from the column to the screen. */
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function readVendorPeriods(
  db: SupabaseClient,
  periodType: VendorPeriodType,
  window: DateWindow
): Promise<VendorPeriod[]> {
  const out: VendorPeriod[] = [];

  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const page = await db
      .from("vendor_sales_period")
      .select(COLUMNS)
      .eq("period_type", periodType)
      .gte("start_date", window.from)
      .lte("start_date", window.to)
      .order("start_date", { ascending: true })
      .order("asin", { ascending: true })
      .range(from, from + PAGE - 1);

    if (page.error) throw new Error(`vendor_sales_period: ${page.error.message}`);
    const rows = (page.data ?? []) as unknown as Record<string, unknown>[];

    for (const r of rows) {
      out.push({
        asin: String(r["asin"]),
        periodType: String(r["period_type"]) as VendorPeriodType,
        startDate: String(r["start_date"]).slice(0, 10),
        endDate: String(r["end_date"]).slice(0, 10),
        marketplaceId: String(r["marketplace_id"]),
        currencyCode: String(r["currency_code"]),
        orderedUnits: num(r["ordered_units"]),
        orderedRevenue: num(r["ordered_revenue"]),
        shippedUnits: num(r["shipped_units"]),
        shippedCogs: num(r["shipped_cogs"]),
        shippedRevenue: num(r["shipped_revenue"]),
        customerReturns: num(r["customer_returns"]),
        lastUpdatedDate: r["last_updated_date"] ? String(r["last_updated_date"]).slice(0, 10) : null,
      });
    }

    if (rows.length < PAGE) break;
  }

  return out;
}

export interface VendorFreshness {
  readonly lastRun: Record<string, unknown> | null;
  readonly newestPeriodEnd: string | null;
  readonly lastUpdatedDate: string | null;
  readonly syncedAt: string | null;
  readonly earliestPeriodStart: string | null;
}

/**
 * Coverage and sync state.
 *
 * Reported alongside every figure because "no sales" and "no data yet" look
 * identical on a chart, and only this tells them apart.
 */
export async function readVendorFreshness(
  db: SupabaseClient,
  periodType: VendorPeriodType
): Promise<VendorFreshness> {
  const [run, newest, first] = await Promise.all([
    db
      .from("sync_run")
      .select("status, started_at, finished_at, rows_read, rows_written, error")
      .eq("job", `sync-vendor-sales:${periodType}`)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from("vendor_sales_period")
      .select("end_date, last_updated_date, synced_at")
      .eq("period_type", periodType)
      .order("start_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from("vendor_sales_period")
      .select("start_date")
      .eq("period_type", periodType)
      .order("start_date", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);

  const newestRow = newest.data as
    | { end_date?: string; last_updated_date?: string; synced_at?: string }
    | null;

  return {
    lastRun: (run.data as Record<string, unknown> | null) ?? null,
    newestPeriodEnd: newestRow?.end_date ?? null,
    lastUpdatedDate: newestRow?.last_updated_date ?? null,
    syncedAt: newestRow?.synced_at ?? null,
    earliestPeriodStart: (first.data as { start_date?: string } | null)?.start_date ?? null,
  };
}

/**
 * Whether the window runs past what Amazon has actually published.
 *
 * Vendor data lags about four days and the current month is always filling, so an
 * uncaptioned newest period invites a false "sales have collapsed" reading.
 */
export function isPartialCurrentPeriod(freshness: VendorFreshness, to: string): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (freshness.newestPeriodEnd !== null && to >= freshness.newestPeriodEnd && today <= to) return true;
  return freshness.lastUpdatedDate !== null && to > freshness.lastUpdatedDate;
}
