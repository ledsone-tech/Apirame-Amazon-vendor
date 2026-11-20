/**
 * /api/vendor/btr — Module 9, BTR product sales tracking.
 *
 * GET  the registry with each item's performance since dispatch.
 * POST adds a registry entry (operator only).
 *
 * WHY THERE IS A REGISTRY AT ALL
 * A search of every column in every schema for `%btr%` returns ZERO hits. BTR
 * membership cannot be derived, and the brief forbids assuming every transfer to
 * Amazon is a BTR event. So a person records the dispatch; everything after that is
 * genuinely sourced from `amazon_vendor_sales` around the recorded date.
 *
 * WHAT STAYS UNAVAILABLE
 * "Remaining inventory" in the PDF means stock held AT AMAZON. We hold our warehouse
 * stock, not Amazon's, and there is no feed for theirs. This reports what was sent
 * and what has sold since, and does not subtract one from the other — returns,
 * damages and Amazon's own movements all sit in that gap.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  authenticate,
  bearerToken,
  readAuthEnv,
  requireAtLeast,
  statusForError,
} from "../../src/server/auth.js";
import { readVendorPeriods, readVendorFreshness } from "../../src/server/vendor-read.js";
import { btrPerformance, compareBtr, type BtrItem } from "../../src/domain/vendor/btr.js";
import { MARKETS, type Market } from "../../src/domain/types.js";
import type { VendorPeriod } from "../../src/domain/vendor/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

/**
 * Days after dispatch before a verdict is offered.
 *
 * One whole month plus Amazon's ~4-day publishing lag. This is a DATA-FRESHNESS
 * figure, not a business target: it says how long until Amazon has published enough
 * to judge, which is a fact about the feed rather than a view about what good
 * performance looks like.
 */
const MIN_DAYS_BEFORE_VERDICT = 35;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function readRegistry(db: SupabaseClient, market: Market): Promise<BtrItem[]> {
  const res = await db
    .from("btr_item")
    .select("id, asin, sku, market, dispatch_date, dispatch_qty, note")
    .eq("market", market)
    .order("dispatch_date", { ascending: false })
    .limit(2_000);

  if (res.error) throw new Error(`btr_item: ${res.error.message}`);
  return ((res.data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    id: Number(r["id"]),
    asin: String(r["asin"] ?? "").trim().toUpperCase(),
    sku: r["sku"] ? String(r["sku"]) : null,
    market: String(r["market"]),
    dispatchDate: String(r["dispatch_date"]).slice(0, 10),
    dispatchQty: Number(r["dispatch_qty"] ?? 0),
    note: r["note"] ? String(r["note"]) : null,
  }));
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
  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const items = await readRegistry(db, market);

    if (!MARKETS[market].hasVendorSales) {
      return json({
        market,
        available: false,
        items,
        reason:
          "LEDSone does not trade Amazon Vendor (1P) in this market, so there are no " +
          "Vendor sales against which to measure a BTR dispatch. Registry entries can " +
          "still be recorded.",
      });
    }

    if (items.length === 0) {
      return json({
        market,
        available: true,
        items: [],
        performance: [],
        registryEmpty: true,
        reason:
          "No BTR items have been registered. BTR membership cannot be derived from any " +
          "system we can read — a search of every column in every schema for 'btr' " +
          "returns no hits — so dispatches are recorded here by staff.",
        metric: METRIC(market),
      });
    }

    const asOf = new Date().toISOString().slice(0, 10);
    const earliest = items.reduce((min, i) => (i.dispatchDate < min ? i.dispatchDate : min), asOf);
    // Pull a year before the earliest dispatch so "before" has something to compare.
    const from = `${Number(earliest.slice(0, 4)) - 1}${earliest.slice(4)}`;
    const periods = await readVendorPeriods(db, "MONTH", { from, to: asOf });
    const freshness = await readVendorFreshness(db, "MONTH");

    const byAsin = new Map<string, VendorPeriod[]>();
    for (const p of periods) {
      const list = byAsin.get(p.asin);
      if (list) list.push(p);
      else byAsin.set(p.asin, [p]);
    }

    const performance = items.map((item) => {
      const own = byAsin.get(item.asin) ?? [];
      const perf = btrPerformance({
        item,
        periods: own,
        asOf,
        minDaysBeforeVerdict: MIN_DAYS_BEFORE_VERDICT,
      });
      const after = own.filter((p) => p.startDate >= item.dispatchDate).length;
      const before = own.filter((p) => p.endDate < item.dispatchDate).length;
      return {
        ...perf,
        comparison: compareBtr(perf, Math.min(before, after || 1), after),
      };
    });

    const counts = {
      items: items.length,
      selling: performance.filter((p) => p.state === "SELLING").length,
      noSales: performance.filter((p) => p.state === "NO_SALES_SINCE_DISPATCH").length,
      tooEarly: performance.filter((p) => p.state === "TOO_EARLY").length,
      noData: performance.filter((p) => p.state === "NO_SALES_DATA").length,
    };

    return json({
      market,
      available: true,
      asOf,
      items,
      performance,
      counts,
      minDaysBeforeVerdict: MIN_DAYS_BEFORE_VERDICT,
      coverage: {
        newestPeriodEnd: freshness.newestPeriodEnd,
        lastUpdatedDate: freshness.lastUpdatedDate,
      },
      unavailable: [
        {
          field: "Remaining inventory at Amazon",
          reason:
            "We hold our own warehouse stock, not Amazon's, and there is no feed for " +
            "theirs. Units sent and units sold since are both shown; the difference is " +
            "not Amazon's shelf, because returns, damages and Amazon's own movements " +
            "sit in that gap.",
        },
      ],
      metric: METRIC(market),
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "BTR report failed." }, 500);
  }
}

const METRIC = (market: Market) => ({
  source: "btr_item (staff registry) + order_management.amazon_vendor_sales",
  grain: "ASIN x calendar month, around a recorded dispatch date",
  channel: "Vendor 1P",
  marketplace: MARKETS[market].amazonMarketplaceId,
  currency: MARKETS[market].vendorCurrency,
  caveat:
    "A period that straddles the dispatch date is excluded from 'after', because it " +
    "mixes pre- and post-dispatch sales and would flatter every item.",
});

/** Adds a registry entry. Operator or above. */
export async function POST(req: Request): Promise<Response> {
  let env;
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  let userId = "";
  try {
    const user = await authenticate(bearerToken(req.headers), env);
    requireAtLeast(user, "operator");
    userId = user.id;
  } catch (err) {
    const status = statusForError(err);
    return json({ error: err instanceof Error ? err.message : "Not authorised." }, status === 500 ? 401 : status);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const asin = String(body["asin"] ?? "").trim().toUpperCase();
  const market = String(body["market"] ?? "UK").toUpperCase() as Market;
  const dispatchDate = String(body["dispatchDate"] ?? "").slice(0, 10);
  const dispatchQty = Number(body["dispatchQty"]);
  const sku = body["sku"] ? String(body["sku"]).trim() : null;
  const note = body["note"] ? String(body["note"]).slice(0, 500) : null;

  // ASINs are 10 characters; anything else is a paste error, and a typo here would
  // silently track a product that does not exist.
  if (!/^[A-Z0-9]{10}$/.test(asin)) return json({ error: "asin must be a 10-character ASIN." }, 400);
  if (market !== "UK" && market !== "DE") return json({ error: "market must be UK or DE." }, 400);
  if (!ISO.test(dispatchDate)) return json({ error: "dispatchDate must be an ISO date." }, 400);
  if (!Number.isFinite(dispatchQty) || dispatchQty <= 0) {
    return json({ error: "dispatchQty must be a positive number." }, 400);
  }
  if (dispatchDate > new Date().toISOString().slice(0, 10)) {
    return json({ error: "dispatchDate cannot be in the future." }, 400);
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const ins = await db
      .from("btr_item")
      .insert({
        asin,
        sku,
        market,
        dispatch_date: dispatchDate,
        dispatch_qty: Math.trunc(dispatchQty),
        note,
        registered_by: userId,
      })
      .select("id")
      .single();

    if (ins.error) {
      // The unique key is (asin, market, dispatch_date): the same ASIN CAN be sent
      // more than once, but not twice on the same day, which is a double entry.
      if (/duplicate key/i.test(ins.error.message)) {
        return json(
          { error: `${asin} is already registered as dispatched on ${dispatchDate} for ${market}.` },
          409
        );
      }
      throw new Error(ins.error.message);
    }

    return json({ ok: true, id: Number((ins.data as { id: number }).id) }, 201);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Could not register the item." }, 500);
  }
}
