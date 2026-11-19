/**
 * Storage adapter — the seam between the UI and wherever state lives.
 *
 * Today: `LocalStorageAdapter`, so the dashboard works standalone with no server.
 * Phase 3 step 7: `ApiAdapter` hitting Vercel Functions backed by Supabase.
 *
 * The UI only ever talks to this interface, so swapping implementations does not
 * touch a single component. Every method is async even in the local implementation,
 * precisely so the swap cannot change call-site shape.
 *
 * Fixes carried in by design:
 *   D1 — decisions are keyed by `batchId#rowOrdinal`, never `PO|ASIN`.
 *   D7 — Keep/Cut is keyed by `(batchId, fcCode)`, never by the FC alone.
 */
import type { KeepCut, LineDecision, Market, PoType, StockSnapshot } from "@domain/types.js";

export interface BatchMeta {
  readonly id: string;
  readonly market: Market;
  readonly poType: PoType;
  readonly filename: string;
  readonly uploadedAt: string;
  readonly lineCount: number;
  /** Header in the file's own column order. */
  readonly header: readonly string[];
}

export interface StoredBatch extends BatchMeta {
  /** Row matrix exactly as parsed: header row first, then every data row, as text. */
  readonly rows: readonly (readonly string[])[];
}

export interface StoredSheet {
  readonly filename: string;
  readonly uploadedAt: string;
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface MappingOverrideRecord {
  readonly correctSku?: string;
  readonly ean?: string;
  readonly imageUrl?: string;
  readonly isAdded?: boolean;
}

export interface Settings {
  readonly stockLimit: number;
  readonly stockLimitEnabled: boolean;
  readonly fcMinimum: number;
  readonly fcAutoCut: boolean;
  readonly theme: "light" | "dark" | "auto";
}

export const DEFAULT_SETTINGS: Settings = {
  // PDF rule 5 default. This is a WAREHOUSE SELECTION threshold, not a quantity cut:
  // it decides which unit a line is picked from, and never reduces a Send Qty.
  stockLimit: 50,
  stockLimitEnabled: true,
  // PDF rule 8: the GBP 30.00 per-FC minimum. The VALUE IS STILL CALCULATED and a
  // below-minimum FC is still flagged in the Edit Line Sheet — only the automatic
  // cut is off.
  fcMinimum: 30,
  // OFF by default, per the confirmed business rule that operators make the final
  // quantity and warehouse decisions and the system performs no automatic cuts.
  // The original dashboard defaulted this ON, which silently removed every line of a
  // below-minimum Amazon FC from all five reports. An operator can still cut an FC
  // deliberately with the per-FC Keep/Cut control, which is unchanged, and can switch
  // auto-cut back on in Settings.
  fcAutoCut: false,
  theme: "auto",
};

export interface StorageAdapter {
  readonly kind: "local" | "api";

  // --- PO batches -----------------------------------------------------------
  getBatch(market: Market, poType: PoType): Promise<StoredBatch | null>;
  /**
   * Stores an uploaded PO and returns THE ID THE CALLER MUST USE from now on.
   *
   * It used to return void, and that was a real defect. The UI invents a local id
   * (`UK-Weekly-mwnhddcp`) before the upload, while the database assigns a bigint.
   * With the server's id discarded, every decision made in that session was keyed
   * `UK-Weekly-mwnhddcp#1` and the server rejected it with
   * `invalid input syntax for type bigint`. It only worked after a reload, because
   * `getBatch` returns the real id.
   *
   * So the id comes BACK: the local one is a placeholder until the store knows what
   * the batch is actually called.
   */
  putBatch(batch: StoredBatch): Promise<string>;
  /**
   * Removes stored batches for the market and type.
   *
   * `exceptId` keeps one — used to REPLACE a PO safely: store the new one first,
   * then drop what it supersedes, so a failed upload cannot leave the operator
   * with nothing.
   */
  clearBatch(market: Market, poType: PoType, exceptId?: string): Promise<void>;

  // --- sheets ---------------------------------------------------------------
  getMappingSheet(market: Market): Promise<StoredSheet | null>;
  putMappingSheet(market: Market, sheet: StoredSheet): Promise<void>;
  getBoxSheet(market: Market): Promise<StoredSheet | null>;
  putBoxSheet(market: Market, sheet: StoredSheet): Promise<void>;

  // --- operator decisions ---------------------------------------------------
  /** Keyed by line identity (`batchId#rowOrdinal`). */
  getLineDecisions(batchId: string): Promise<Record<string, LineDecision>>;
  setLineDecision(batchId: string, identity: string, decision: LineDecision): Promise<void>;
  clearLineDecision(batchId: string, identity: string): Promise<void>;

  /** Keyed by Amazon FC code, scoped to the batch. */
  getFcDecisions(batchId: string): Promise<Record<string, KeepCut>>;
  setFcDecision(batchId: string, fcCode: string, keepCut: KeepCut | null): Promise<void>;

  // --- sheet corrections ----------------------------------------------------
  getMappingOverrides(market: Market): Promise<Record<string, MappingOverrideRecord>>;
  setMappingOverride(market: Market, asin: string, o: MappingOverrideRecord | null): Promise<void>;
  getBoxOverrides(market: Market): Promise<Record<string, string>>;
  setBoxOverride(market: Market, correctSku: string, boxSize: string | null): Promise<void>;

  // --- stock ----------------------------------------------------------------
  /**
   * The most recent stock snapshot for the market, or null.
   *
   * Stock used to live only in React state, so Stock Check emptied itself on every
   * page refresh and an operator had to re-import before they could do anything.
   * There was a `stock_snapshot` table in the schema the whole time, unused.
   *
   * A snapshot carries its own `at` and `isLive`, and both are stored, because a
   * figure read from the database an hour ago must never be presented as live.
   */
  getStock(market: Market): Promise<StockSnapshot | null>;
  putStock(market: Market, snapshot: StockSnapshot, note?: string): Promise<void>;

  // --- settings -------------------------------------------------------------
  getSettings(): Promise<Settings>;
  putSettings(s: Settings): Promise<void>;
}

// ---------------------------------------------------------------------------
// localStorage implementation
// ---------------------------------------------------------------------------

/**
 * Keys are versioned with a `v2.` prefix so they cannot collide with the original
 * dashboard's `vd-*` keys. The old keys are left untouched, which is what makes the
 * Phase 3 step 7 importer possible.
 */
const K = {
  batch: (m: Market, p: PoType) => `v2.batch.${m}.${p}`,
  mapping: (m: Market) => `v2.mapping.${m}`,
  box: (m: Market) => `v2.box.${m}`,
  lineDecisions: (b: string) => `v2.decisions.line.${b}`,
  fcDecisions: (b: string) => `v2.decisions.fc.${b}`,
  mappingOverrides: (m: Market) => `v2.override.mapping.${m}`,
  boxOverrides: (m: Market) => `v2.override.box.${m}`,
  stock: (m: Market) => `v2.stock.${m}`,
  settings: "v2.settings",
} as const;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    // Private mode, blocked storage, or corrupt JSON: behave as if empty rather
    // than breaking the page.
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // A quota failure must be visible: silently losing an operator's decision is
    // the worst possible outcome.
    console.error(`storage: failed to persist ${key}`, err);
    throw new Error(
      "Could not save to browser storage (it may be full or blocked). Your last change was not saved."
    );
  }
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly kind = "local" as const;

  async getBatch(market: Market, poType: PoType): Promise<StoredBatch | null> {
    return read<StoredBatch | null>(K.batch(market, poType), null);
  }
  async putBatch(batch: StoredBatch): Promise<string> {
    write(K.batch(batch.market, batch.poType), batch);
    // Local storage has no id of its own, so the caller's stands.
    return batch.id;
  }
  async clearBatch(market: Market, poType: PoType, exceptId?: string): Promise<void> {
    try {
      // Local storage holds exactly one batch per slot, so "keep this one" means
      // there is nothing to remove.
      const current = read<StoredBatch | null>(K.batch(market, poType), null);
      if (exceptId && current?.id === exceptId) return;
      localStorage.removeItem(K.batch(market, poType));
    } catch {
      /* ignore */
    }
  }

  async getMappingSheet(market: Market): Promise<StoredSheet | null> {
    return read<StoredSheet | null>(K.mapping(market), null);
  }
  async putMappingSheet(market: Market, sheet: StoredSheet): Promise<void> {
    write(K.mapping(market), sheet);
  }
  async getBoxSheet(market: Market): Promise<StoredSheet | null> {
    return read<StoredSheet | null>(K.box(market), null);
  }
  async putBoxSheet(market: Market, sheet: StoredSheet): Promise<void> {
    write(K.box(market), sheet);
  }

  async getLineDecisions(batchId: string): Promise<Record<string, LineDecision>> {
    return read<Record<string, LineDecision>>(K.lineDecisions(batchId), {});
  }
  async setLineDecision(batchId: string, identity: string, decision: LineDecision): Promise<void> {
    const all = await this.getLineDecisions(batchId);
    all[identity] = decision;
    write(K.lineDecisions(batchId), all);
  }
  async clearLineDecision(batchId: string, identity: string): Promise<void> {
    const all = await this.getLineDecisions(batchId);
    delete all[identity];
    write(K.lineDecisions(batchId), all);
  }

  async getFcDecisions(batchId: string): Promise<Record<string, KeepCut>> {
    return read<Record<string, KeepCut>>(K.fcDecisions(batchId), {});
  }
  async setFcDecision(batchId: string, fcCode: string, keepCut: KeepCut | null): Promise<void> {
    const all = await this.getFcDecisions(batchId);
    if (keepCut === null) delete all[fcCode];
    else all[fcCode] = keepCut;
    write(K.fcDecisions(batchId), all);
  }

  async getMappingOverrides(market: Market): Promise<Record<string, MappingOverrideRecord>> {
    return read<Record<string, MappingOverrideRecord>>(K.mappingOverrides(market), {});
  }
  async setMappingOverride(
    market: Market,
    asin: string,
    o: MappingOverrideRecord | null
  ): Promise<void> {
    const all = await this.getMappingOverrides(market);
    if (o === null) delete all[asin];
    else all[asin] = o;
    write(K.mappingOverrides(market), all);
  }

  async getBoxOverrides(market: Market): Promise<Record<string, string>> {
    return read<Record<string, string>>(K.boxOverrides(market), {});
  }
  async setBoxOverride(market: Market, correctSku: string, boxSize: string | null): Promise<void> {
    const all = await this.getBoxOverrides(market);
    const key = correctSku.trim().toUpperCase();
    if (boxSize === null) delete all[key];
    else all[key] = boxSize;
    write(K.boxOverrides(market), all);
  }

  async getStock(market: Market): Promise<StockSnapshot | null> {
    return read<StockSnapshot | null>(K.stock(market), null);
  }
  async putStock(market: Market, snapshot: StockSnapshot): Promise<void> {
    // `isLive` is stored as given and NOT forced to false here. The snapshot was
    // live when it was fetched; whether it is still fresh is the `at` label's job,
    // and rewriting the flag on save would lose the distinction between a figure
    // that came from the database and one typed in from a spreadsheet.
    write(K.stock(market), snapshot);
  }

  async getSettings(): Promise<Settings> {
    return { ...DEFAULT_SETTINGS, ...read<Partial<Settings>>(K.settings, {}) };
  }
  async putSettings(s: Settings): Promise<void> {
    write(K.settings, s);
  }
}
