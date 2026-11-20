/**
 * GET /api/vendor/returns — Modules 3 and 5, Vendor return tracking and the monthly
 * return report.
 *
 * Reads the same cached table as the analytics endpoint and runs the shared domain
 * functions over it.
 *
 * THE THRESHOLD COMES FROM THE DATABASE, NOT FROM THIS FILE
 * Rising-returns detection needs a minimum volume and a rise in percentage points.
 * Both are read from `alert_rule`, which ships DISABLED with an empty threshold, so
 * until an administrator configures one this endpoint reports `configured: false`
 * and raises nothing. That is the brief's rule — configurable thresholds, no
 * invented business targets — enforced by having no default to fall back on.
 *
 * WHAT THIS ENDPOINT WILL NEVER RETURN
 * Return REASONS and return VALUE. Vendor returns are a bare count; the reason data
 * in `customer_service.amazon_returns` is fbm/fba (Seller), and there is no product
 * cost to value a return with. Both gaps are reported explicitly so the screen can
 * say why a column is absent rather than leaving a blank.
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
  readVendorPeriods,
  readVendorFreshness,
  isPartialCurrentPeriod,
} from "../../src/server/vendor-read.js";
import { totalsFor, previousWindow, type DateWindow } from "../../src/domain/vendor/analytics.js";
import {
  returnsByAsin,
  returnsByPeriod,
  risingReturns,
  type ReturnAlertThreshold,
} from "../../src/domain/vendor/returns.js";
import type { VendorPeriodType } from "../../src/domain/vendor/types.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ASINS = 2_000;

/** The alert rule Module 3 reads. Absent or disabled means "raise nothing". */
export const RISING_RETURNS_RULE = "VENDOR_RETURN_RATE_RISING";

/**
 * Reads the configured threshold, or null.
 *
 * Returns null on ANY doubt — rule missing, disabled, or a threshold whose numbers
 * are not usable. Falling back to a plausible-looking default here would be exactly
 * the invented business target the brief rules out.
 */
async function readThreshold(db: SupabaseClient): Promise<ReturnAlertThreshold | null> {
  const res = await db
    .from("alert_rule")
    .select("is_enabled, threshold")
    .eq("code", RISING_RETURNS_RULE)
    .maybeSingle();

  if (res.error || !res.data) return null;
  const row = res.data as { is_enabled: boolean; threshold: Record<string, unknown> | null };
  if (!row.is_enabled) return null;

  const t = row.threshold ?? {};
  const n = (v: unknown) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : null;
  };
  const minShippedUnits = n(t["minShippedUnits"]);
  const risePointsThreshold = n(t["risePointsThreshold"]);
  const recentPeriods = n(t["recentPeriods"]);

  if (minShippedUnits === null || risePointsThreshold === null || recentPeriods === null) return null;
  if (minShippedUnits < 0 || recentPeriods < 1) return null;

  return { minShippedUnits, risePointsThreshold, recentPeriods: Math.trunc(recentPeriods) };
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
  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);

  if (!MARKETS[market].hasVendorSales) {
    return json({
      market,
      periodType,
      available: false,
      reason:
        "LEDSone does not trade Amazon Vendor (1P) in this market, so there are no " +
        "Vendor returns to report. This is a fact about the business, not a missing feed.",
    });
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const window: DateWindow = { from, to };
    const prev = previousWindow(window, periodType);

    const [current, previous, freshness, threshold] = await Promise.all([
      readVendorPeriods(db, periodType, window),
      readVendorPeriods(db, periodType, prev),
      readVendorFreshness(db, periodType),
      readThreshold(db),
    ]);

    const totals = totalsFor(current);
    const previousTotals = totalsFor(previous);
    const alerts = risingReturns(current, threshold);

    return json({
      market,
      periodType,
      available: true,
      window,
      previousWindow: prev,
      summary: {
        shippedUnits: totals.shippedUnits,
        returnedUnits: totals.customerReturns,
        returnRatePct: totals.returnRatePct,
        currency: totals.currency,
        asins: totals.asins,
        previousReturnRatePct: previousTotals.returnRatePct,
        ratePointChange:
          totals.returnRatePct !== null && previousTotals.returnRatePct !== null
            ? Math.round((totals.returnRatePct - previousTotals.returnRatePct) * 1e3) / 1e3
            : null,
      },
      periods: returnsByPeriod(current),
      asins: returnsByAsin(current).slice(0, MAX_ASINS),
      alerts,
      coverage: {
        earliestPeriodStart: freshness.earliestPeriodStart,
        newestPeriodEnd: freshness.newestPeriodEnd,
        lastUpdatedDate: freshness.lastUpdatedDate,
        syncedAt: freshness.syncedAt,
        partialCurrentPeriod: isPartialCurrentPeriod(freshness, to),
      },
      lastRun: freshness.lastRun,
      // Stated, not implied. A missing column with no explanation reads as an
      // oversight; a missing column with a reason is a known limitation.
      unavailable: [
        {
          field: "Return reasons",
          reason:
            "Amazon publishes Vendor returns as a count only. The reason and disposition " +
            "data held in customer_service.amazon_returns is Seller (FBM/FBA) data and " +
            "must not be shown as Vendor returns.",
        },
        {
          field: "Return value",
          reason:
            "There is no per-return monetary field on the Vendor side, and no per-SKU " +
            "product cost exists to derive one.",
        },
      ],
      metric: {
        source: "order_management.amazon_vendor_sales (ledsone)",
        grain: periodType === "MONTH" ? "ASIN x calendar month" : "ASIN x day",
        channel: "Vendor 1P",
        marketplace: MARKETS[market].amazonMarketplaceId,
        currency: MARKETS[market].vendorCurrency,
        caveat:
          "Returned units and shipped units come from the same row of the same table, " +
          "so the rate cannot be inflated by a join. A return may be recorded in a " +
          "later period than the sale it relates to.",
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Returns report failed." }, 500);
  }
}
