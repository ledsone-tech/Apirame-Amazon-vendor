/**
 * GET /api/vendor/analytics — Module 8, Weekly & Monthly Sales Analytics.
 *
 * Reads the cached `vendor_sales_period` table, runs the SHARED domain functions
 * over it, and returns a compact payload. The browser never aggregates 19,125 rows
 * and never reaches the LEDSone replica.
 *
 * WHY THE SERVER AGGREGATES AND THE BROWSER DOES NOT
 * The rules (grain separation, null-is-not-zero, return rate) live in
 * `src/domain/vendor/analytics.ts` and are imported HERE, so there is exactly one
 * implementation. Sending the raw rows instead would mean either shipping a few MB
 * per page view or writing a second, drifting copy of the arithmetic in the UI.
 *
 * EVERY FIGURE ARRIVES WITH ITS PROVENANCE
 * The response carries coverage, freshness and an explicit `partialCurrentPeriod`
 * flag. Vendor data runs about four days behind and the current month is always
 * incomplete, so a screen that showed the number without that context would invite
 * a false "sales have collapsed" reading every month.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import {
  bandAsins,
  byAsin,
  compareTotals,
  previousWindow,
  seriesByPeriod,
  totalsFor,
  type DateWindow,
} from "../../src/domain/vendor/analytics.js";
import type { VendorPeriod, VendorPeriodType } from "../../src/domain/vendor/types.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const PAGE = 1_000;
/** Rows one request may read. The MONTH table is ~19k in total. */
const MAX_ROWS = 60_000;
/** ASINs returned. Beyond this a table is not readable anyway, and the UI paginates. */
const MAX_ASINS = 2_000;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Reads every stored period in the window, paging. */
async function readPeriods(
  db: SupabaseClient,
  periodType: VendorPeriodType,
  window: DateWindow
): Promise<VendorPeriod[]> {
  const out: VendorPeriod[] = [];

  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const page = await db
      .from("vendor_sales_period")
      .select(
        "asin, period_type, start_date, end_date, marketplace_id, currency_code, " +
          "ordered_units, ordered_revenue, shipped_units, shipped_cogs, shipped_revenue, " +
          "customer_returns, last_updated_date"
      )
      .eq("period_type", periodType)
      .gte("start_date", window.from)
      .lte("start_date", window.to)
      .order("start_date", { ascending: true })
      .order("asin", { ascending: true })
      .range(from, from + PAGE - 1);

    if (page.error) throw new Error(`vendor_sales_period: ${page.error.message}`);
    const rows = (page.data ?? []) as unknown as Record<string, unknown>[];

    for (const r of rows) {
      // A stored null stays null all the way to the screen. `?? 0` anywhere on this
      // path would turn "Amazon reported nothing" into "it sold nothing".
      const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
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

async function readFreshness(db: SupabaseClient, periodType: VendorPeriodType) {
  const run = await db
    .from("sync_run")
    .select("status, started_at, finished_at, rows_read, rows_written, error")
    .eq("job", `sync-vendor-sales:${periodType}`)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const cover = await db
    .from("vendor_sales_period")
    .select("start_date, end_date, last_updated_date, synced_at")
    .eq("period_type", periodType)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  const first = await db
    .from("vendor_sales_period")
    .select("start_date")
    .eq("period_type", periodType)
    .order("start_date", { ascending: true })
    .limit(1)
    .maybeSingle();

  return {
    lastRun: run.data ?? null,
    newestPeriodStart: (cover.data as { start_date?: string } | null)?.start_date ?? null,
    newestPeriodEnd: (cover.data as { end_date?: string } | null)?.end_date ?? null,
    lastUpdatedDate: (cover.data as { last_updated_date?: string } | null)?.last_updated_date ?? null,
    syncedAt: (cover.data as { synced_at?: string } | null)?.synced_at ?? null,
    earliestPeriodStart: (first.data as { start_date?: string } | null)?.start_date ?? null,
  };
}

export async function GET(req: Request): Promise<Response> {
  let env;
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  try {
    const user = await authenticate(bearerToken(req.headers), env);
    // Analytics is read-only, so the lowest role may see it.
    requireAtLeast(user, "viewer");
  } catch (err) {
    const status = statusForError(err);
    return json({ error: err instanceof Error ? err.message : "Not authorised." }, status === 500 ? 401 : status);
  }

  const url = new URL(req.url);
  const market = (url.searchParams.get("market") ?? "UK").toUpperCase() as Market;
  const periodType = (url.searchParams.get("periodType") ?? "MONTH").toUpperCase() as VendorPeriodType;
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";

  if (periodType !== "DAY" && periodType !== "MONTH") {
    return json({ error: "periodType must be DAY or MONTH." }, 400);
  }
  if (!ISO.test(from) || !ISO.test(to) || to < from) {
    return json({ error: "from and to must be ISO dates, with to on or after from." }, 400);
  }
  if (market !== "UK" && market !== "DE") {
    return json({ error: "market must be UK or DE." }, 400);
  }

  // DE is answered, not errored. "We do not trade 1P here" is a real answer and the
  // screen should say exactly that rather than showing an empty grid that implies
  // data is on its way.
  if (!MARKETS[market].hasVendorSales) {
    return json({
      market,
      periodType,
      available: false,
      reason:
        "LEDSone does not trade Amazon Vendor (1P) in this market, so there is no " +
        "Vendor sales data to report. This is a fact about the business, not a missing feed.",
    });
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const window: DateWindow = { from, to };
    const prev = previousWindow(window, periodType);

    const [current, previous, freshness] = await Promise.all([
      readPeriods(db, periodType, window),
      readPeriods(db, periodType, prev),
      readFreshness(db, periodType),
    ]);

    const totals = totalsFor(current);
    const previousTotals = totalsFor(previous);
    const ranked = byAsin(current);
    const banded = bandAsins(ranked).slice(0, MAX_ASINS);

    // The current period is partial whenever the window runs to or past the end of
    // what Amazon has published. Stated as a flag so the UI never has to infer it.
    const today = new Date().toISOString().slice(0, 10);
    const partialCurrentPeriod =
      freshness.newestPeriodEnd !== null && to >= freshness.newestPeriodEnd && today <= to
        ? true
        : freshness.lastUpdatedDate !== null && to > freshness.lastUpdatedDate;

    return json({
      market,
      periodType,
      available: true,
      window,
      previousWindow: prev,
      totals,
      previousTotals,
      comparison: compareTotals(totals, previousTotals),
      series: seriesByPeriod(current),
      asins: banded,
      asinsTruncated: ranked.length > MAX_ASINS,
      coverage: {
        earliestPeriodStart: freshness.earliestPeriodStart,
        newestPeriodEnd: freshness.newestPeriodEnd,
        lastUpdatedDate: freshness.lastUpdatedDate,
        syncedAt: freshness.syncedAt,
        partialCurrentPeriod,
      },
      lastRun: freshness.lastRun,
      metric: {
        source: "order_management.amazon_vendor_sales (ledsone)",
        grain: periodType === "MONTH" ? "ASIN x calendar month" : "ASIN x day",
        channel: "Vendor 1P",
        marketplace: MARKETS[market].amazonMarketplaceId,
        currency: MARKETS[market].vendorCurrency,
        caveat:
          periodType === "DAY"
            ? "Daily history begins 2026-08-16; earlier periods exist only at month grain."
            : "Monthly history begins 2023-09-01. The current month is always partial.",
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Analytics failed." }, 500);
  }
}
