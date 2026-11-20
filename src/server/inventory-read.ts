/**
 * Reads mapping, stock, thresholds and the cost rate out of Supabase.
 *
 * Shared by the No Sales and Stock Availability endpoints so the awkward parts are
 * written once: an absent stock row is "unknown" rather than 0, a snapshot's four
 * positional slots are summed in one place, and the mapping is the RESOLVED view so
 * an operator's correction from this morning is already in it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market } from "../domain/types.js";
import { parseSheetPrice, type CostRate } from "../domain/inventory/cost.js";

const PAGE = 1_000;
const MAX_ROWS = 50_000;

export interface MappingEntry {
  readonly correctSku: string | null;
  /** Parsed from the sheet's text column; null when absent or unparseable. */
  readonly fbmPrice: number | null;
  /** Raw sheet value, kept so a parse failure can be reported rather than guessed at. */
  readonly fbmPriceRaw: string | null;
}

/** ASIN -> mapping, from `mapping_resolved` (sheet + operator corrections). */
export async function readResolvedMapping(
  db: SupabaseClient,
  market: Market
): Promise<Map<string, MappingEntry>> {
  const out = new Map<string, MappingEntry>();

  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const page = await db
      .from("mapping_resolved")
      .select("asin, correct_sku, fbm_price")
      .eq("market", market)
      .range(from, from + PAGE - 1);

    if (page.error) throw new Error(`mapping_resolved: ${page.error.message}`);
    const rows = (page.data ?? []) as unknown as Record<string, unknown>[];

    for (const r of rows) {
      const asin = String(r["asin"] ?? "").trim().toUpperCase();
      if (!asin) continue;
      const correct = String(r["correct_sku"] ?? "").trim();
      const raw = r["fbm_price"] === null || r["fbm_price"] === undefined ? null : String(r["fbm_price"]);
      out.set(asin, {
        correctSku: correct || null,
        fbmPrice: parseSheetPrice(raw),
        fbmPriceRaw: raw,
      });
    }

    if (rows.length < PAGE) break;
  }

  return out;
}

export interface StockSnapshotRead {
  readonly snapshotId: number;
  readonly fetchedAt: string;
  readonly isLive: boolean;
  readonly unmatchedSkuCount: number;
  /** SKU -> units on hand. A SKU ABSENT from this map has no stock record. */
  readonly bySku: Map<string, number>;
}

/**
 * The most recent snapshots for a market, newest first.
 *
 * Two are usually wanted, not one: back-in-stock is a transition, and without the
 * previous figure the first run would report every healthy SKU as newly recovered.
 */
export async function readStockSnapshots(
  db: SupabaseClient,
  market: Market,
  howMany = 2
): Promise<StockSnapshotRead[]> {
  const heads = await db
    .from("stock_snapshot")
    .select("id, fetched_at, is_live, unmatched_sku_count")
    .eq("market", market)
    .order("fetched_at", { ascending: false })
    .limit(howMany);

  if (heads.error) throw new Error(`stock_snapshot: ${heads.error.message}`);
  const rows = (heads.data ?? []) as unknown as Record<string, unknown>[];

  const out: StockSnapshotRead[] = [];
  for (const h of rows) {
    const snapshotId = Number(h["id"]);
    const bySku = new Map<string, number>();

    for (let from = 0; from < MAX_ROWS; from += PAGE) {
      const page = await db
        .from("stock_snapshot_row")
        .select("sku, slot_1, slot_2, slot_3, slot_4")
        .eq("snapshot_id", snapshotId)
        .range(from, from + PAGE - 1);

      if (page.error) throw new Error(`stock_snapshot_row: ${page.error.message}`);
      const srows = (page.data ?? []) as unknown as Record<string, unknown>[];

      for (const r of srows) {
        const sku = String(r["sku"] ?? "").trim().toUpperCase();
        if (!sku) continue;

        // Sum the four positional warehouse slots. All-null means the row exists but
        // reports nothing, which stays absent from the map rather than becoming 0.
        let total: number | null = null;
        for (const key of ["slot_1", "slot_2", "slot_3", "slot_4"]) {
          const v = r[key];
          if (v === null || v === undefined) continue;
          const n = Number(v);
          if (!Number.isFinite(n)) continue;
          total = (total ?? 0) + n;
        }
        if (total !== null) bySku.set(sku, total);
      }

      if (srows.length < PAGE) break;
    }

    out.push({
      snapshotId,
      fetchedAt: String(h["fetched_at"]),
      isLive: h["is_live"] === true,
      unmatchedSkuCount: Number(h["unmatched_sku_count"] ?? 0),
      bySku,
    });
  }

  return out;
}

/** The live modelled-cost rate for a market, or null when none is configured. */
export async function readCostRate(db: SupabaseClient, market: Market): Promise<CostRate | null> {
  const res = await db
    .from("cost_rate")
    .select("scope, pct_of_selling_price, source_key")
    .eq("market", market)
    .is("effective_to", null)
    .maybeSingle();

  if (res.error || !res.data) return null;
  const row = res.data as { scope: string; pct_of_selling_price: number | string; source_key: string };
  const pct = Number(row.pct_of_selling_price);
  if (!Number.isFinite(pct) || pct <= 0) return null;

  return { pctOfSellingPrice: pct, sourceKey: row.source_key, scope: row.scope };
}

/** Per-SKU stock minimums. Absence means "use the global default". */
export async function readStockThresholds(
  db: SupabaseClient,
  market: Market
): Promise<Map<string, { minQty: number; isActive: boolean }>> {
  const out = new Map<string, { minQty: number; isActive: boolean }>();

  const res = await db
    .from("sku_stock_threshold")
    .select("sku, min_qty, is_active")
    .eq("market", market);

  if (res.error) throw new Error(`sku_stock_threshold: ${res.error.message}`);
  for (const r of (res.data ?? []) as unknown as Record<string, unknown>[]) {
    const sku = String(r["sku"] ?? "").trim().toUpperCase();
    if (!sku) continue;
    out.set(sku, { minQty: Number(r["min_qty"] ?? 0), isActive: r["is_active"] === true });
  }

  return out;
}

/**
 * The global default minimum, from any admin's settings.
 *
 * `user_setting.stock_limit` already exists and defaults to 50. Read from an admin
 * rather than the caller, so two operators with different personal settings do not
 * see different alerts for the same warehouse.
 */
export async function readGlobalStockLimit(db: SupabaseClient, fallback = 50): Promise<number> {
  const res = await db
    .from("app_user")
    .select("id, user_setting(stock_limit, stock_limit_on)")
    .eq("role", "admin")
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  if (res.error || !res.data) return fallback;
  const setting = (res.data as { user_setting?: { stock_limit?: number } | { stock_limit?: number }[] })
    .user_setting;
  const row = Array.isArray(setting) ? setting[0] : setting;
  const n = Number(row?.stock_limit);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
