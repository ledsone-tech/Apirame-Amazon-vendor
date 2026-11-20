/**
 * `ApiAdapter` — the same `StorageAdapter` interface, backed by Supabase.
 *
 * This is the seam the whole of Phase 3 was built around: no component changes, and
 * every call site keeps its shape, because every method was already async.
 *
 * READS go straight to PostgREST with the operator's own JWT, so row level security
 * decides what comes back and a bug here cannot widen it.
 * WRITES go to `/api/store`, which authenticates, re-reads the caller's role from
 * `app_user` and then uses the service-role key. The browser has no write policy on
 * any business table, so this is not a convention — it is the only path that works.
 *
 * WHAT THIS CHANGES FOR AN OPERATOR
 * Decisions survive a refresh and a different machine, and two staff members see the
 * same state. The cost is that a save can now fail or conflict, which LocalStorage
 * never did, so `onStatus` reports every transition and the UI must show it. Never
 * claim a decision was saved without the server having said so.
 */
import type { KeepCut, LineDecision, Market, PoType, StockSnapshot, Unit } from "@domain/types.js";
import { supabase, accessToken } from "../supabase.js";
import {
  DEFAULT_SETTINGS,
  type BatchMeta,
  type MappingOverrideRecord,
  type Settings,
  type StorageAdapter,
  type StoredBatch,
  type StoredSheet,
} from "./adapter.js";

export type SaveState = "saving" | "saved" | "failed" | "conflict";

export interface SaveStatus {
  readonly state: SaveState;
  /** What was being saved, e.g. `line:12#3`, so the UI can mark that row. */
  readonly key: string;
  readonly message?: string;
  /** On a conflict, the row as the server now holds it. */
  readonly current?: unknown;
}

export class ApiAdapterError extends Error {
  constructor(message: string, readonly status: number, readonly conflict = false,
              readonly current?: unknown) {
    super(message);
    this.name = "ApiAdapterError";
  }
}

export class ApiAdapter implements StorageAdapter {
  readonly kind = "api" as const;

  /** Last known version per decision, so a conditional write can be sent. */
  private lineVersions = new Map<string, number>();
  private fcVersions = new Map<string, number>();

  constructor(private readonly onStatus: (s: SaveStatus) => void = () => {}) {}

  // --- plumbing -----------------------------------------------------------

  private async call(key: string, action: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.onStatus({ state: "saving", key });
    const token = await accessToken();
    if (!token) {
      const message = "Your session has expired. Sign in again; this change was not saved.";
      this.onStatus({ state: "failed", key, message });
      throw new ApiAdapterError(message, 401);
    }

    let res: Response;
    try {
      res = await fetch("/api/store", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, ...body }),
      });
    } catch {
      // Offline or a dropped connection. The operator's change is NOT saved, and
      // saying so is the whole point of this branch.
      const message = "No connection to the server. Your change was not saved.";
      this.onStatus({ state: "failed", key, message });
      throw new ApiAdapterError(message, 0);
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      /* a non-JSON body is handled by the status check below */
    }

    if (!res.ok) {
      const message = String(payload.error ?? `The change could not be saved (HTTP ${res.status}).`);
      const conflict = payload.conflict === true || res.status === 409;
      // On a conflict the server sends the row AS IT NOW STANDS. Adopting its
      // version means the operator's next attempt succeeds instead of failing
      // forever against a number this client can never reach on its own.
      if (conflict && payload.current && typeof payload.current === "object") {
        const cur = payload.current as { version?: unknown };
        if (typeof cur.version === "number") {
          if (key.startsWith("line:")) this.lineVersions.set(key.slice(5), cur.version);
          else if (key.startsWith("fc:")) {
            for (const k of this.fcVersions.keys()) {
              if (k.endsWith(`#${key.slice(3)}`)) this.fcVersions.set(k, cur.version);
            }
          }
        }
      }

      this.onStatus({
        state: conflict ? "conflict" : "failed",
        key,
        message,
        current: payload.current,
      });
      throw new ApiAdapterError(message, res.status, conflict, payload.current);
    }

    this.onStatus({ state: "saved", key });
    return payload;
  }

  private db() {
    return supabase();
  }

  // --- PO batches ---------------------------------------------------------

  async getBatch(market: Market, poType: PoType): Promise<StoredBatch | null> {
    const { data, error } = await this.db()
      .from("po_batch")
      .select("id, market, po_type, source_filename, uploaded_at, line_count, header")
      .eq("market", market)
      .eq("po_type", poType)
      .eq("is_archived", false)
      .order("uploaded_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw new ApiAdapterError(`Could not load the PO: ${error.message}`, 500);
    if (!data) return null;

    const meta = data as {
      id: number; market: Market; po_type: PoType; source_filename: string;
      uploaded_at: string; line_count: number; header: string[];
    };

    // Rebuilt from `raw`, which is the verbatim record of what Amazon sent, so the
    // matrix the UI sees is the uploaded file and not a re-derivation of it.
    const lines = await this.db()
      .from("po_line")
      .select("row_ordinal, raw")
      .eq("batch_id", meta.id)
      .order("row_ordinal", { ascending: true });

    if (lines.error) throw new ApiAdapterError(`Could not load PO lines: ${lines.error.message}`, 500);

    const header = meta.header ?? [];
    const rows: string[][] = [header.slice()];
    for (const r of (lines.data ?? []) as { row_ordinal: number; raw: Record<string, string> }[]) {
      rows.push(header.map((h) => String(r.raw?.[h] ?? "")));
    }

    return {
      id: String(meta.id),
      market: meta.market,
      poType: meta.po_type,
      filename: meta.source_filename,
      uploadedAt: meta.uploaded_at,
      lineCount: meta.line_count,
      header,
      rows,
    };
  }

  async putBatch(batch: StoredBatch): Promise<string> {
    const res = await this.call("batch", "putBatch", {
      market: batch.market,
      poType: batch.poType,
      filename: batch.filename,
      header: batch.header,
      rows: batch.rows,
    });
    // THE DATABASE'S id, not the placeholder the UI invented. Every decision made
    // in this session is keyed on it, and po_line.batch_id is a bigint — a local
    // id like "UK-Weekly-mwnhddcp" is rejected outright.
    const id = res.batchId;
    if (typeof id !== "string" || id === "") {
      throw new ApiAdapterError(
        "The PO was stored but the server did not say under which id, so decisions " +
          "could not be attached to it. Reload the page before making changes.",
        500
      );
    }
    return id;
  }

  async clearBatch(market: Market, poType: PoType, exceptId?: string): Promise<void> {
    await this.call("batch", "clearBatch", {
      market,
      poType,
      ...(exceptId ? { exceptId } : {}),
    });
  }

  // --- sheets -------------------------------------------------------------

  private async getSheet(kind: "mapping" | "box", market: Market): Promise<StoredSheet | null> {
    const batchTable = kind === "mapping" ? "mapping_batch" : "box_sheet";
    const rowTable = kind === "mapping" ? "mapping_row" : "box_sheet_row";
    const fk = kind === "mapping" ? "mapping_batch_id" : "box_sheet_id";

    const head = await this.db()
      .from(batchTable)
      .select("id, source_filename, uploaded_at")
      .eq("market", market)
      .eq("is_current", true)
      .maybeSingle();

    if (head.error) throw new ApiAdapterError(`Could not load the ${kind} sheet: ${head.error.message}`, 500);
    if (!head.data) return null;
    const meta = head.data as { id: number; source_filename: string; uploaded_at: string };

    const header =
      kind === "mapping"
        ? ["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image", "FBM Price", "Vendor Price"]
        : ["Correct SKU", "Box Size"];

    // Paged: a mapping sheet is ~5,750 rows and PostgREST caps a response.
    const PAGE = 1000;
    const rows: string[][] = [header.slice()];
    for (let from = 0; ; from += PAGE) {
      const page = await this.db()
        .from(rowTable)
        .select("*")
        .eq(fk, meta.id)
        .order("row_ordinal", { ascending: true })
        .range(from, from + PAGE - 1);
      if (page.error) throw new ApiAdapterError(`Could not load ${kind} rows: ${page.error.message}`, 500);
      const got = (page.data ?? []) as Record<string, unknown>[];
      for (const r of got) {
        rows.push(
          kind === "mapping"
            ? [
                String(r.asin ?? ""), String(r.channel ?? ""), String(r.listings_sku ?? ""),
                String(r.correct_sku ?? ""), String(r.ean ?? ""), String(r.image_url ?? ""),
                String(r.fbm_price ?? ""), String(r.vendor_price ?? ""),
              ]
            : [String(r.correct_sku ?? ""), String(r.box_size ?? "")]
        );
      }
      if (got.length < PAGE) break;
    }

    return { filename: meta.source_filename, uploadedAt: meta.uploaded_at, header, rows };
  }

  getMappingSheet(market: Market) { return this.getSheet("mapping", market); }
  getBoxSheet(market: Market) { return this.getSheet("box", market); }

  async putMappingSheet(market: Market, sheet: StoredSheet): Promise<void> {
    await this.call("mapping-sheet", "putMappingSheet", { market, sheet });
  }
  async putBoxSheet(market: Market, sheet: StoredSheet): Promise<void> {
    await this.call("box-sheet", "putBoxSheet", { market, sheet });
  }

  // --- operator decisions -------------------------------------------------

  async getLineDecisions(batchId: string): Promise<Record<string, LineDecision>> {
    // Embedded select, so the row ordinal that forms the UI's identity comes back
    // with the decision in one request.
    const { data, error } = await this.db()
      .from("line_decision")
      .select("send_qty, warehouse_manual, version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId);

    if (error) throw new ApiAdapterError(`Could not load decisions: ${error.message}`, 500);

    const out: Record<string, LineDecision> = {};
    this.lineVersions.clear();
    for (const row of (data ?? []) as {
      send_qty: number | null; warehouse_manual: string | null; version: number;
      po_line: { row_ordinal: number } | { row_ordinal: number }[];
    }[]) {
      const line = Array.isArray(row.po_line) ? row.po_line[0] : row.po_line;
      if (!line) continue;
      const identity = `${batchId}#${line.row_ordinal}`;
      // `exactOptionalPropertyTypes` is on, so the value must be `Unit | null` and
      // never `undefined`. null is carried through rather than dropped, because for
      // both fields it means something: a null sendQty is "follow rule 1" and a null
      // warehouse is "Auto".
      const warehouseManual = (row.warehouse_manual ?? null) as Unit | null;
      out[identity] = { sendQty: row.send_qty, warehouseManual };
      this.lineVersions.set(identity, row.version);
    }
    return out;
  }

  async setLineDecision(batchId: string, identity: string, decision: LineDecision): Promise<void> {
    const res = await this.call(`line:${identity}`, "setLineDecision", {
      identity,
      decision,
      expectedVersion: this.lineVersions.get(identity) ?? null,
    });
    if (typeof res.version === "number") this.lineVersions.set(identity, res.version);
  }

  async clearLineDecision(_batchId: string, identity: string): Promise<void> {
    await this.call(`line:${identity}`, "clearLineDecision", { identity });
    this.lineVersions.delete(identity);
  }

  async getFcDecisions(batchId: string): Promise<Record<string, KeepCut>> {
    const { data, error } = await this.db()
      .from("fc_decision")
      .select("fc_code, decision, version")
      .eq("batch_id", batchId);
    if (error) throw new ApiAdapterError(`Could not load Keep/Cut: ${error.message}`, 500);

    const out: Record<string, KeepCut> = {};
    this.fcVersions.clear();
    for (const r of (data ?? []) as { fc_code: string; decision: KeepCut; version: number }[]) {
      out[r.fc_code] = r.decision;
      this.fcVersions.set(`${batchId}#${r.fc_code}`, r.version);
    }
    return out;
  }

  async setFcDecision(batchId: string, fcCode: string, keepCut: KeepCut | null): Promise<void> {
    const key = `${batchId}#${fcCode}`;
    const res = await this.call(`fc:${fcCode}`, "setFcDecision", {
      batchId,
      fcCode,
      keepCut,
      expectedVersion: this.fcVersions.get(key) ?? null,
    });
    if (keepCut === null) this.fcVersions.delete(key);
    else if (typeof res.version === "number") this.fcVersions.set(key, res.version);
  }

  // --- sheet corrections --------------------------------------------------

  async getMappingOverrides(market: Market): Promise<Record<string, MappingOverrideRecord>> {
    const { data, error } = await this.db()
      .from("mapping_override")
      .select("asin, correct_sku, ean, image_url, is_added")
      .eq("market", market);
    if (error) throw new ApiAdapterError(`Could not load corrections: ${error.message}`, 500);

    const out: Record<string, MappingOverrideRecord> = {};
    for (const r of (data ?? []) as {
      asin: string; correct_sku: string | null; ean: string | null;
      image_url: string | null; is_added: boolean;
    }[]) {
      // Only non-null fields are set: `exactOptionalPropertyTypes` is on, and an
      // explicit undefined would not be assignable.
      const rec: MappingOverrideRecord = {
        ...(r.correct_sku !== null ? { correctSku: r.correct_sku } : {}),
        ...(r.ean !== null ? { ean: r.ean } : {}),
        ...(r.image_url !== null ? { imageUrl: r.image_url } : {}),
        ...(r.is_added ? { isAdded: true } : {}),
      };
      out[r.asin] = rec;
    }
    return out;
  }

  async setMappingOverride(market: Market, asin: string, o: MappingOverrideRecord | null): Promise<void> {
    await this.call(`mapping:${asin}`, "setMappingOverride", { market, asin, override: o });
  }

  async getBoxOverrides(market: Market): Promise<Record<string, string>> {
    const { data, error } = await this.db()
      .from("box_override")
      .select("correct_sku, box_size")
      .eq("market", market);
    if (error) throw new ApiAdapterError(`Could not load box sizes: ${error.message}`, 500);
    const out: Record<string, string> = {};
    for (const r of (data ?? []) as { correct_sku: string; box_size: string }[]) {
      out[r.correct_sku] = r.box_size;
    }
    return out;
  }

  async setBoxOverride(market: Market, correctSku: string, boxSize: string | null): Promise<void> {
    await this.call(`box:${correctSku}`, "setBoxOverride", { market, correctSku, boxSize });
  }

  // --- stock --------------------------------------------------------------

  /**
   * The most recent snapshot for the market.
   *
   * `fetched_at` and `is_live` come back exactly as stored, so a figure read an hour
   * ago is labelled as an hour old and never redescribed as live. That matters more
   * than it looks: the whole stock-routing rule rests on the operator being able to
   * judge whether the numbers in front of them are current.
   */
  async getStock(market: Market): Promise<StockSnapshot | null> {
    const head = await this.db()
      .from("stock_snapshot")
      .select("id, fetched_at, is_live, sku_count, source_note")
      .eq("market", market)
      .order("fetched_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (head.error) throw new ApiAdapterError(`Could not load stock: ${head.error.message}`, 500);
    if (!head.data) return null;
    const meta = head.data as {
      id: number; fetched_at: string; is_live: boolean; sku_count: number;
    };

    // Paged: a real snapshot is a few thousand SKUs and PostgREST caps a response,
    // so an unpaged read would silently return the first 1,000 and the dashboard
    // would route the rest as "no stock record".
    const PAGE = 1000;
    const table: Record<string, number[]> = {};
    for (let from = 0; ; from += PAGE) {
      const page = await this.db()
        .from("stock_snapshot_row")
        .select("sku, slot_1, slot_2, slot_3, slot_4")
        .eq("snapshot_id", meta.id)
        .order("sku", { ascending: true })
        .range(from, from + PAGE - 1);
      if (page.error) throw new ApiAdapterError(`Could not load stock rows: ${page.error.message}`, 500);
      const got = (page.data ?? []) as {
        sku: string; slot_1: number | null; slot_2: number | null;
        slot_3: number | null; slot_4: number | null;
      }[];
      for (const r of got) {
        table[r.sku] = [r.slot_1 ?? 0, r.slot_2 ?? 0, r.slot_3 ?? 0, r.slot_4 ?? 0];
      }
      if (got.length < PAGE) break;
    }

    // A snapshot whose header says N SKUs but whose rows came back short is a
    // partial read, and partial stock reads as "out of stock". Say so rather than
    // quietly routing on it.
    const loaded = Object.keys(table).length;
    if (loaded !== meta.sku_count) {
      this.onStatus({
        state: "failed",
        key: "stock",
        message:
          `Stock snapshot is incomplete: ${loaded} of ${meta.sku_count} SKUs loaded. ` +
          `Refresh or re-import before approving anything.`,
      });
    }

    return {
      table,
      at: meta.fetched_at,
      // Never upgraded to true on read: the stored value is the claim that was made
      // when it was fetched.
      isLive: meta.is_live === true,
    };
  }

  async putStock(market: Market, snapshot: StockSnapshot, note?: string): Promise<void> {
    await this.call("stock", "putStockSnapshot", {
      market,
      table: snapshot.table,
      at: snapshot.at,
      isLive: snapshot.isLive,
      ...(note === undefined ? {} : { note }),
    });
  }

  // --- settings -----------------------------------------------------------

  async getSettings(): Promise<Settings> {
    const { data, error } = await this.db()
      .from("user_setting")
      .select("stock_limit, stock_limit_on, fc_min, fc_auto_cut, theme")
      .maybeSingle();
    // A missing row is the normal first-login case, not a failure.
    if (error || !data) return DEFAULT_SETTINGS;
    const r = data as {
      stock_limit: number; stock_limit_on: boolean; fc_min: number;
      fc_auto_cut: boolean; theme: string;
    };
    return {
      stockLimit: r.stock_limit,
      stockLimitEnabled: r.stock_limit_on,
      fcMinimum: Number(r.fc_min),
      fcAutoCut: r.fc_auto_cut,
      theme: (["light", "dark", "auto"].includes(r.theme) ? r.theme : "auto") as Settings["theme"],
    };
  }

  async putSettings(s: Settings): Promise<void> {
    await this.call("settings", "putSettings", { settings: s });
  }

  // --- for the UI ---------------------------------------------------------

  /** Batches visible to this user, newest first. */
  async listBatches(): Promise<BatchMeta[]> {
    const { data, error } = await this.db()
      .from("po_batch")
      .select("id, market, po_type, source_filename, uploaded_at, line_count, header")
      .order("uploaded_at", { ascending: false })
      .limit(50);
    if (error) throw new ApiAdapterError(`Could not list uploads: ${error.message}`, 500);
    return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      market: r.market as Market,
      poType: r.po_type as PoType,
      filename: String(r.source_filename),
      uploadedAt: String(r.uploaded_at),
      lineCount: Number(r.line_count),
      header: (r.header ?? []) as string[],
    }));
  }
}
