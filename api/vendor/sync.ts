/**
 * GET /api/vendor/sync — the scheduled Amazon Vendor (1P) sales sync.
 *
 * Reads `order_management.amazon_vendor_sales` from the LEDSone replica, normalises
 * it, and upserts it into `vendor_sales_period` so every Business Intelligence
 * screen reads one cached table instead of re-scanning 80k source rows per viewer.
 *
 * WHO MAY CALL IT
 * Vercel Cron with `CRON_SECRET`, or a signed-in operator for a manual run. There is
 * no unauthenticated path: this opens a connection to the production replica.
 *
 * WHAT IT WILL NOT DO
 * Nothing here writes to LEDSone. The role is SELECT-only by GRANT and the
 * transaction is opened READ ONLY, so a write fails at the server even if one were
 * ever sent. It also never touches operator decisions, PO batches or stock.
 *
 * UK ONLY, AND THAT IS NOT A BUG
 * Vendor sales exist for the UK alone — confirmed 2026-11-20 that LEDSone does not
 * trade 1P in Germany. DE is skipped with a reason rather than attempted and failed,
 * so the Sync Health screen can say "no Vendor business in this market" instead of
 * showing a permanently red job.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import { withInventoryQuery } from "../../src/server/db.js";
import { fetchVendorSales, fetchCoverage } from "../../src/server/vendor-sales-source.js";
import {
  finishSyncRun,
  recordIssues,
  startSyncRun,
  upsertVendorPeriods,
  vendorWatermark,
} from "../../src/server/vendor-store.js";
import { normaliseVendorRows } from "../../src/domain/vendor/normalise.js";
import { planSyncWindow } from "../../src/domain/vendor/sync-window.js";
import type { VendorPeriodType } from "../../src/domain/vendor/types.js";
import { MARKETS, type Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 300 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: JSON_HEADERS });

/** Constant-time-ish comparison, so a wrong secret leaks no length information. */
function secretMatches(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

const GRAINS: readonly VendorPeriodType[] = ["MONTH", "DAY"];

async function syncGrain(
  db: SupabaseClient,
  market: Market,
  periodType: VendorPeriodType,
  today: string
) {
  const config = MARKETS[market];
  const run = await startSyncRun(db, { source: "ledsone", job: `sync-vendor-sales:${periodType}` });

  let rowsRead = 0;
  let rowsWritten = 0;

  try {
    // Coverage first: the source decides where history begins, and a first run must
    // not guess a start date.
    const { coverage, fetched, window } = await withInventoryQuery(async (q) => {
      const coverage = await fetchCoverage(periodType, config.amazonMarketplaceId, q);
      const watermark = await vendorWatermark(db, periodType);
      const window = planSyncWindow({
        periodType,
        watermark,
        coverageFirst: coverage.first,
        today,
      });
      const fetched = await fetchVendorSales(
        {
          periodType,
          marketplaceId: config.amazonMarketplaceId,
          from: window.from,
          to: window.to,
        },
        q
      );
      return { coverage, fetched, window };
    });

    rowsRead = fetched.rows.length;

    const normalised = normaliseVendorRows(fetched.rows, {
      expectMarketplaceId: config.amazonMarketplaceId,
      expectCurrency: config.vendorCurrency,
    });

    rowsWritten = await upsertVendorPeriods(db, normalised.periods);
    const issuesStored = await recordIssues(db, run, normalised.issues);

    // `partial` is a real outcome, not a failure: the run worked but the caller
    // should know the window was capped or rows were rejected.
    const status = fetched.truncated || normalised.counts.rejected > 0 ? "partial" : "succeeded";

    await finishSyncRun(db, run, {
      status,
      rowsRead,
      rowsWritten,
      detail: {
        window,
        coverage,
        pages: fetched.pages,
        truncated: fetched.truncated,
        counts: normalised.counts,
        issuesStored,
      },
    });

    return {
      market,
      periodType,
      status,
      window,
      coverage,
      read: rowsRead,
      written: rowsWritten,
      excludedPeriodTotals: normalised.counts.periodTotalsExcluded,
      rejected: normalised.counts.rejected,
      issues: normalised.issues.length,
    };
  } catch (err) {
    await finishSyncRun(db, run, {
      status: "failed",
      rowsRead,
      rowsWritten,
      error: err instanceof Error ? err.message : "unknown error",
    });
    throw err;
  }
}

export async function GET(req: Request): Promise<Response> {
  const started = Date.now();

  let env;
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  const cronSecret = (process.env.CRON_SECRET ?? "").trim();
  const header = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim() ?? "";
  const isCron = cronSecret !== "" && bearer !== "" && secretMatches(bearer, cronSecret);

  if (!isCron) {
    try {
      const user = await authenticate(bearerToken(req.headers), env);
      requireAtLeast(user, "operator");
    } catch (err) {
      const status = statusForError(err);
      return json(
        { error: err instanceof Error ? err.message : "Not authorised." },
        status === 500 ? 401 : status
      );
    }
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const today = new Date().toISOString().slice(0, 10);
  const results: unknown[] = [];
  const skipped: unknown[] = [];
  const failures: { grain: string; error: string }[] = [];

  for (const market of ["UK", "DE"] as Market[]) {
    if (!MARKETS[market].hasVendorSales) {
      skipped.push({
        market,
        reason:
          "no Amazon Vendor (1P) business in this market — this is a fact about the " +
          "business, not a missing feed",
      });
      continue;
    }

    for (const periodType of GRAINS) {
      try {
        results.push(await syncGrain(db, market, periodType, today));
      } catch (err) {
        // One grain failing must not stop the other: losing DAY should not also
        // leave the 38-month MONTH history unrefreshed.
        failures.push({
          grain: `${market}:${periodType}`,
          error: err instanceof Error ? err.message : "unknown error",
        });
      }
    }
  }

  const body = {
    ok: failures.length === 0,
    trigger: isCron ? "cron" : "manual",
    ms: Date.now() - started,
    results,
    skipped,
    ...(failures.length ? { failures } : {}),
  };
  return json(body, failures.length === 0 ? 200 : results.length ? 207 : 503);
}
