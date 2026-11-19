/**
 * First-run sample data.
 *
 * The original dashboard shipped with real data embedded, so it opened with 517 PO
 * lines already on screen. This loads the same datasets from /seed/*.json so the app
 * is immediately usable instead of showing an empty state.
 *
 * Gating is PER DATASET: each sheet is seeded only when that sheet is absent from
 * storage. An operator's own upload is written to storage, so it is never replaced.
 *
 * Two earlier bugs this design removes:
 *   - a single "seed everything or nothing" gate meant that if a PO already existed
 *     (e.g. the operator had uploaded one), the MAPPING was never seeded and the
 *     Whole Mapping tab stayed empty permanently;
 *   - a "seeded" marker written even when every fetch failed meant one bad load
 *     (seed files missing, dev server restarting) suppressed seeding for good.
 *
 * Fetches are lazy, so the ~1.3 MB stays out of the JS bundle, and best-effort, so a
 * slow or missing /seed/ never blocks the dashboard.
 */
import type { Market, PoType, StockSnapshot } from "@domain/types.js";
import type { StoredBatch, StoredSheet } from "../storage/adapter.js";

/** Seeding is optional; never let it hold anything up for longer than this. */
const SEED_TIMEOUT_MS = 5000;

/**
 * Sample seeding is a LOCAL DEVELOPMENT convenience and is off in a production
 * build unless someone opts in explicitly.
 *
 * The files under `app/public/seed/` hold real company data — vendor pricing, PO
 * volumes and warehouse stock levels. Anything in `public/` is copied verbatim into
 * `app/dist/` and served to anyone who knows the URL, with no authentication. Two
 * other layers already stop those files reaching a deployment (`.gitignore` keeps
 * them out of the repo, `.vercelignore` keeps them out of a CLI upload); this is the
 * third, and the only one that still holds if the first two are bypassed.
 *
 * `VITE_ENABLE_SAMPLE_SEED=true` re-enables it for a demonstration build, which must
 * be pointed at synthetic data. Deliberately a build-time constant, not a runtime
 * setting: it is then statically false in production and the fetch cannot be
 * triggered from the browser at all.
 */
export function sampleSeedEnabled(): boolean {
  const env = (import.meta as { env?: { DEV?: boolean; VITE_ENABLE_SAMPLE_SEED?: string } }).env;
  if (env?.VITE_ENABLE_SAMPLE_SEED === "true") return true;
  return env?.DEV === true;
}

async function fetchJson<T>(name: string): Promise<T | null> {
  try {
    // Read Vite's BASE_URL defensively: this module is also typechecked by the
    // root tsconfig, which does not pull in vite/client types.
    const base =
      (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
    // "no-cache" still uses the HTTP cache but REVALIDATES with the server, so a
    // refreshed stock extract is picked up. "force-cache" meant a browser that had
    // once loaded these files would keep serving the old copy indefinitely —
    // operators saw month-old stock figures with no way to clear them.
    const res = await fetch(`${base}seed/${name}.json`, {
      cache: "no-cache",
      signal: AbortSignal.timeout(SEED_TIMEOUT_MS),
    });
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

/** What is already present, so only the gaps are fetched. */
export interface SeedRequest {
  readonly market: Market;
  readonly poType: PoType;
  readonly hasBatch: boolean;
  readonly hasMapping: boolean;
  readonly hasBox: boolean;
  readonly hasStock: boolean;
}

export interface SeedResult {
  readonly batch: StoredBatch | null;
  readonly mapping: StoredSheet | null;
  readonly box: StoredSheet | null;
  readonly stock: StockSnapshot | null;
  /** Human-readable summary of what was loaded; empty means nothing was. */
  readonly notes: readonly string[];
}

const EMPTY: SeedResult = { batch: null, mapping: null, box: null, stock: null, notes: [] };

/** Loads only the datasets this market / PO type is missing. */
export async function loadSeed(req: SeedRequest): Promise<SeedResult> {
  const { market, poType, hasBatch, hasMapping, hasBox, hasStock } = req;
  // Off in production: real sample data must never be fetched from a public URL.
  if (!sampleSeedEnabled()) return EMPTY;
  if (hasBatch && hasMapping && hasBox && hasStock) return EMPTY;

  const marketTag = market.toLowerCase();

  // Only the UK Weekly PO is seeded: it is the one real PO the original dashboard
  // embedded. Mapping, box details and stock are seeded for whichever market applies.
  const wantPo = !hasBatch && market === "UK" && poType === "Weekly";
  const wantBox = !hasBox && market === "UK";

  const [po, mappingSheet, boxSheet, stock] = await Promise.all([
    wantPo ? fetchJson<SeedPo>("po-uk-weekly") : Promise.resolve(null),
    hasMapping ? Promise.resolve(null) : fetchJson<SeedSheet>(`mapping-${marketTag}`),
    wantBox ? fetchJson<SeedSheet>("box-uk") : Promise.resolve(null),
    hasStock ? Promise.resolve(null) : fetchJson<SeedStock>(`stock-${marketTag}`),
  ]);

  const now = new Date().toISOString();
  const notes: string[] = [];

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

  return {
    batch,
    mapping: mappingSheet
      ? {
          filename: mappingSheet.filename,
          uploadedAt: now,
          header: mappingSheet.header,
          rows: mappingSheet.rows,
        }
      : null,
    box: boxSheet
      ? { filename: boxSheet.filename, uploadedAt: now, header: boxSheet.header, rows: boxSheet.rows }
      : null,
    // Seeded stock is a SNAPSHOT and is labelled as one, so a month-old figure is
    // never presented as live.
    stock: stock ? { table: stock.table, at: stock.at, isLive: false } : null,
    notes,
  };
}
