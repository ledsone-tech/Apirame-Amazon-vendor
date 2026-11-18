/**
 * First-run seed data.
 *
 * The original dashboard shipped with real data embedded, so it opened with 517 PO
 * lines already on screen. This loads the same datasets from /seed/*.json on first
 * run, so the app is immediately usable instead of showing an empty state.
 *
 * - Fetched LAZILY, so the ~1.3 MB stays out of the JS bundle.
 * - Seeded ONCE per market/PO-type: an operator's own upload replaces it and is
 *   never overwritten by the seed again.
 * - Stock is seeded as a SNAPSHOT (`isLive: false`) carrying its original as-at
 *   date, so a stale figure is never shown as live.
 */
import type { Market, PoType, StockSnapshot } from "@domain/types.js";
import type { StoredBatch, StoredSheet } from "../storage/adapter.js";

/** Marks a market/PO-type as seeded so we never fight an operator's own upload. */
const seededKey = (market: Market, poType: PoType) => `v2.seeded.${market}.${poType}`;

export function wasSeeded(market: Market, poType: PoType): boolean {
  try {
    return localStorage.getItem(seededKey(market, poType)) === "1";
  } catch {
    return false;
  }
}

function markSeeded(market: Market, poType: PoType): void {
  try {
    localStorage.setItem(seededKey(market, poType), "1");
  } catch {
    /* private mode: seeding simply repeats next load, which is harmless */
  }
}

async function fetchJson<T>(name: string): Promise<T | null> {
  try {
    // Read Vite's BASE_URL defensively: this module is also typechecked by the
    // root tsconfig, which does not pull in vite/client types.
    const base =
      (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
    const res = await fetch(`${base}seed/${name}.json`, { cache: "force-cache" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    // Seed files are optional. Without them the app simply starts empty.
    return null;
  }
}

interface SeedSheet {
  filename: string;
  header: string[];
  rows: string[][];
}
interface SeedPo extends SeedSheet {
  lineCount: number;
}
interface SeedStock {
  at: string;
  table: Record<string, number[]>;
}

export interface SeedResult {
  readonly batch: StoredBatch | null;
  readonly mapping: StoredSheet | null;
  readonly box: StoredSheet | null;
  readonly stock: StockSnapshot | null;
  readonly notes: readonly string[];
}

const EMPTY: SeedResult = { batch: null, mapping: null, box: null, stock: null, notes: [] };

/**
 * Loads whatever seed exists for this market + PO type.
 * Only the UK Weekly PO is seeded, because that is the only real PO the original
 * dashboard embedded; the mapping, box and stock sheets are seeded for both markets.
 */
export async function loadSeed(market: Market, poType: PoType): Promise<SeedResult> {
  if (wasSeeded(market, poType)) return EMPTY;

  const notes: string[] = [];
  const marketTag = market.toLowerCase();

  const [po, mappingSheet, boxSheet, stock] = await Promise.all([
    market === "UK" && poType === "Weekly" ? fetchJson<SeedPo>("po-uk-weekly") : Promise.resolve(null),
    fetchJson<SeedSheet>(`mapping-${marketTag}`),
    market === "UK" ? fetchJson<SeedSheet>("box-uk") : Promise.resolve(null),
    fetchJson<SeedStock>(`stock-${marketTag}`),
  ]);

  const now = new Date().toISOString();

  const batch: StoredBatch | null = po
    ? {
        id: `seed-${market}-${poType}`,
        market,
        poType,
        filename: `${po.filename} (sample data)`,
        uploadedAt: now,
        lineCount: po.lineCount,
        header: po.header,
        rows: po.rows,
      }
    : null;

  if (batch) notes.push(`${batch.lineCount} sample PO lines`);
  if (mappingSheet) notes.push(`${mappingSheet.rows.length} mapping rows`);
  if (boxSheet) notes.push(`${boxSheet.rows.length} box details`);
  if (stock) notes.push(`stock for ${Object.keys(stock.table).length} SKUs`);

  markSeeded(market, poType);

  return {
    batch,
    mapping: mappingSheet
      ? { filename: mappingSheet.filename, uploadedAt: now, header: mappingSheet.header, rows: mappingSheet.rows }
      : null,
    box: boxSheet
      ? { filename: boxSheet.filename, uploadedAt: now, header: boxSheet.header, rows: boxSheet.rows }
      : null,
    stock: stock ? { table: stock.table, at: stock.at, isLive: false } : null,
    notes,
  };
}
