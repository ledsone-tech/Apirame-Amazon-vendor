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
import {
  readVendorPeriods,
  readVendorFreshness,
  isPartialCurrentPeriod,
} from "../../src/server/vendor-read.js";
import type { VendorPeriodType } from "../../src/domain/vendor/types.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

/** ASINs returned. Beyond this a table is not readable anyway, and the UI paginates. */
const MAX_ASINS = 2_000;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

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
      readVendorPeriods(db, periodType, window),
      readVendorPeriods(db, periodType, prev),
      readVendorFreshness(db, periodType),
    ]);

    const totals = totalsFor(current);
    const previousTotals = totalsFor(previous);
    const ranked = byAsin(current);
    const banded = bandAsins(ranked).slice(0, MAX_ASINS);

    // Stated as a flag so the UI never has to infer it from dates.
    const partialCurrentPeriod = isPartialCurrentPeriod(freshness, to);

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
