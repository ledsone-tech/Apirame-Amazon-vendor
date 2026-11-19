/**
 * Every authoritative WRITE the dashboard can make.
 *
 * WHY WRITES LIVE ON THE SERVER
 * Migration 0002 enables RLS on all 16 tables and gives the browser no write policy
 * at all — verified from outside: every role gets HTTP 4xx trying to write a
 * business table directly. So writes arrive here, where the caller has already been
 * authenticated and their role re-read from `app_user`, and only then run with the
 * service-role key. A leaked anon key cannot change a shipping decision, because the
 * anon key is not what performs the write.
 *
 * ONE ENDPOINT, NOT TWELVE
 * These are dispatched by `api/store.ts` from a single `action` field. Vercel counts
 * functions, and twelve near-identical files would each need their own copy of the
 * authentication and error handling — which is exactly how one of them ends up
 * missing a check.
 *
 * CONCURRENCY
 * `line_decision` and `fc_decision` carry a `version` that a database trigger
 * increments on every update. A caller that read version N sends `expectedVersion:
 * N`; the update is conditional on it, and a mismatch returns 409 with the row as it
 * now stands rather than overwriting. Two operators on one PO therefore cannot
 * silently clobber each other — the second one is told.
 *
 * IDENTITY
 * The UI keys a decision by `batchId#rowOrdinal` (defect D1: never PO+ASIN, which is
 * unique only by accident). The database keys it by `po_line_id`. That translation
 * happens here and nowhere else, so neither side has to know about the other's
 * scheme.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthenticatedUser } from "./auth.js";
// The single definition of how an Amazon export row becomes a PO line, and the one
// the UI uses. Importing it here is what keeps the server and the screen in step.
import { parsePoRows, fcCode } from "../domain/po/parser.js";
import type { ParsedPo } from "../domain/types.js";

export class StoreError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly payload?: Record<string, unknown>
  ) {
    super(message);
    this.name = "StoreError";
  }
}

/** A stale write. The caller is handed the current row so it can re-present it. */
export class ConflictError extends StoreError {
  constructor(message: string, current: unknown) {
    super(409, message, { conflict: true, current });
    this.name = "ConflictError";
  }
}

type Db = SupabaseClient;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function str(v: unknown, field: string, max = 512): string {
  const s = String(v ?? "").trim();
  if (!s) throw new StoreError(400, `${field} is required.`);
  if (s.length > max) throw new StoreError(400, `${field} is longer than ${max}.`);
  return s;
}

function market(v: unknown): "UK" | "DE" {
  const m = String(v ?? "").toUpperCase();
  if (m !== "UK" && m !== "DE") throw new StoreError(400, `market must be UK or DE.`);
  return m;
}

function poType(v: unknown): "Weekly" | "Bulk" {
  const p = String(v ?? "");
  if (p !== "Weekly" && p !== "Bulk") throw new StoreError(400, `poType must be Weekly or Bulk.`);
  return p;
}

/** `batchId#rowOrdinal` -> its two parts. The UI's identity scheme. */
export function splitIdentity(identity: string): { batchId: string; rowOrdinal: number } {
  const m = /^(.+)#(\d+)$/.exec(String(identity ?? ""));
  if (!m) {
    throw new StoreError(
      400,
      `identity must be "<batchId>#<rowOrdinal>", got ${JSON.stringify(identity)}.`
    );
  }
  return { batchId: m[1]!, rowOrdinal: Number(m[2]) };
}

/** Resolves a UI identity to the po_line primary key. */
async function poLineId(db: Db, identity: string): Promise<number> {
  const { batchId, rowOrdinal } = splitIdentity(identity);
  const { data, error } = await db
    .from("po_line")
    .select("id")
    .eq("batch_id", batchId)
    .eq("row_ordinal", rowOrdinal)
    .maybeSingle();
  if (error) throw new StoreError(500, `Could not resolve the PO line: ${error.message}`);
  if (!data) {
    // Not a server fault: the batch was probably replaced under the operator.
    throw new StoreError(
      404,
      `No PO line ${rowOrdinal} in batch ${batchId}. The upload may have been replaced; reload the page.`
    );
  }
  return Number((data as { id: number }).id);
}

/** SHA-256 of the row matrix, so the same file cannot import twice. */
async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// PO batches
// ---------------------------------------------------------------------------

interface StoredBatchIn {
  market: unknown;
  poType: unknown;
  filename: unknown;
  header: unknown;
  rows: unknown;
}

/**
 * Imports an uploaded PO.
 *
 * The original row matrix is written verbatim into `po_line.raw`, and `po_line` is
 * immutable at the database level, so what Amazon sent can never be edited
 * afterwards. The typed columns beside it are a projection used only for filtering
 * and arithmetic.
 *
 * Re-uploading the same file is NOT an error and NOT a duplicate: the unique
 * constraint on (market, po_type, source_sha256) is detected and the existing batch
 * is returned, so a retry after a dropped connection cannot orphan a day of operator
 * decisions.
 */
export async function putBatch(db: Db, user: AuthenticatedUser, body: StoredBatchIn) {
  const m = market(body.market);
  const p = poType(body.poType);
  const filename = str(body.filename, "filename");

  if (!Array.isArray(body.rows) || body.rows.length < 2) {
    throw new StoreError(400, "rows must be the header row followed by at least one data row.");
  }
  const rows = (body.rows as unknown[][]).map((r) => (r ?? []).map((c) => String(c ?? "")));
  const header = Array.isArray(body.header)
    ? (body.header as unknown[]).map((h) => String(h ?? ""))
    : rows[0]!;

  const hash = await sha256(JSON.stringify(rows));
  const dataRows = rows.slice(1);

  // Idempotency first: ask before inserting, so the common retry costs one read.
  const existing = await db
    .from("po_batch")
    .select("id, line_count, uploaded_at")
    .eq("market", m)
    .eq("po_type", p)
    .eq("source_sha256", hash)
    .maybeSingle();

  if (existing.data) {
    const row = existing.data as { id: number; line_count: number };
    return {
      batchId: String(row.id),
      lineCount: row.line_count,
      reused: true,
      note: "This exact file is already imported. Existing decisions are untouched.",
    };
  }

  const ins = await db
    .from("po_batch")
    .insert({
      market: m,
      po_type: p,
      source_filename: filename,
      source_sha256: hash,
      header,
      line_count: dataRows.length,
      uploaded_by: user.id,
    })
    .select("id")
    .single();

  if (ins.error || !ins.data) {
    throw new StoreError(500, `Could not create the batch: ${ins.error?.message ?? "no row"}`);
  }
  const batchId = Number((ins.data as { id: number }).id);

  // THE COLUMN NAMES COME FROM THE DOMAIN PARSER, NOT FROM HERE.
  //
  // This block used to name the columns itself — "Amazon warehouse", "Unit cost",
  // "Expected quantity" — and every one of them was wrong. The real Amazon export
  // uses "Warehouse", "Unit Cost", "Expected Quantity". `header.indexOf` returned
  // -1 for each, the cell helper turned -1 into "", and the numeric helper turned ""
  // into 0. So a 517-line PO imported "successfully" with expected_qty 0, unit_cost
  // 0 and a blank fc_code on every single line: the right number of rows, none of
  // the data, and not one error.
  //
  // `parsePoRows` is the one definition of how an Amazon row maps to fields, it
  // VALIDATES the required columns instead of silently defaulting them, and it is
  // held to the original dashboard's behaviour by the characterisation suite. Using
  // it here means the server and the UI cannot disagree about what a PO line is.
  let parsed: ParsedPo;
  try {
    parsed = parsePoRows(rows);
  } catch (err) {
    await db.from("po_batch").delete().eq("id", batchId);
    throw new StoreError(
      400,
      err instanceof Error
        ? err.message
        : "The PO file could not be parsed; nothing was imported."
    );
  }

  const date = (v: string) => {
    // Amazon writes dd/mm/yyyy. `new Date` reads that as mm/dd/yyyy where it can,
    // which silently moves a delivery window, so the parts are taken explicitly.
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v).trim());
    if (m) {
      const [, d, mo, y] = m;
      const iso = `${y}-${mo!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
      return Number.isFinite(new Date(iso).getTime()) ? iso : null;
    }
    const dt = new Date(v);
    return Number.isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : null;
  };

  const payload = parsed.lines.map((l) => ({
    batch_id: batchId,
    row_ordinal: l.rowOrdinal,
    // The row verbatim, every column, exactly as uploaded. po_line is immutable at
    // the database level, so this stays the authoritative record of what Amazon sent.
    raw: l.raw,
    po: l.po,
    asin: l.asin,
    amazon_fc: l.amazonFc,
    fc_code: fcCode(l.amazonFc),
    external_id: l.externalId,
    external_id_type: l.externalIdType || null,
    model_number: l.modelNumber || null,
    window_start: date(l.windowStart),
    window_end: date(l.windowEnd),
    qty_requested: Number.isFinite(l.quantityRequested) ? l.quantityRequested : null,
    expected_qty: Math.max(0, Math.trunc(l.expectedQuantity)),
    unit_cost: Math.max(0, l.unitCost),
    currency_code: l.currencyCode || "GBP",
  }));

  // Chunked: a 500-line PO is one request, but the limit is the payload size rather
  // than the line count, and a partial insert would leave a batch that lies about
  // its own line_count.
  const CHUNK = 500;
  for (let i = 0; i < payload.length; i += CHUNK) {
    const slice = payload.slice(i, i + CHUNK);
    const { error } = await db.from("po_line").insert(slice);
    if (error) {
      // Roll the whole import back by removing the batch: po_line cascades, and
      // migration 0003 made that cascade possible again.
      await db.from("po_batch").delete().eq("id", batchId);
      throw new StoreError(
        500,
        `Import failed at row ${i + 1} and was rolled back entirely: ${error.message}`
      );
    }
  }

  return { batchId: String(batchId), lineCount: payload.length, reused: false };
}

/**
 * Withdraws an upload. po_line cascades; the audit row survives.
 *
 * `exceptId` is how a REPLACE is done safely. A new upload supersedes the previous
 * PO for that market and type, but deleting first and inserting after would lose
 * the old one if the insert then failed. So the caller stores the new batch, gets
 * its id, and asks for everything else to go — nothing is removed until the
 * replacement is safely in.
 */
export async function clearBatch(
  db: Db,
  _user: AuthenticatedUser,
  body: { market: unknown; poType: unknown; exceptId?: unknown }
) {
  const m = market(body.market);
  const p = poType(body.poType);

  let q = db.from("po_batch").delete().eq("market", m).eq("po_type", p);
  if (body.exceptId !== undefined && body.exceptId !== null && String(body.exceptId) !== "") {
    const keep = String(body.exceptId);
    if (!/^[0-9]+$/.test(keep)) throw new StoreError(400, "exceptId must be a batch id.");
    q = q.neq("id", keep);
  }

  const { data, error } = await q.select("id");
  if (error) throw new StoreError(500, `Could not withdraw the upload: ${error.message}`);
  return { cleared: true, removed: (data ?? []).length };
}

// ---------------------------------------------------------------------------
// mapping and box sheets
// ---------------------------------------------------------------------------

/**
 * Resolves a column by any of several spellings, case- and spacing-insensitively.
 *
 * Exact string matching on a header is how the PO import silently wrote 517 lines
 * of zeroes: the code looked for "Unit cost" and the file said "Unit Cost". The
 * mapping sheet did the same with "Image" against "Image Url", blanking 6,235 image
 * URLs with no error anywhere.
 *
 * So: normalise, accept aliases, and — the part that actually prevents a repeat —
 * report what was NOT found, so the caller can refuse rather than default.
 */
export function columnResolver(header: readonly string[]) {
  const norm = (s: string) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const byNorm = new Map<string, number>();
  header.forEach((h, i) => {
    const k = norm(h);
    if (k && !byNorm.has(k)) byNorm.set(k, i);
  });

  const missing: string[] = [];
  const find = (...names: string[]): number => {
    for (const n of names) {
      const i = byNorm.get(norm(n));
      if (i !== undefined) return i;
    }
    missing.push(names[0]!);
    return -1;
  };
  return { find, missing };
}

async function putSheet(
  db: Db,
  user: AuthenticatedUser,
  kind: "mapping" | "box",
  body: { market: unknown; sheet: unknown }
) {
  const m = market(body.market);
  const sheet = body.sheet as { filename?: unknown; header?: unknown; rows?: unknown };
  if (!Array.isArray(sheet?.rows)) throw new StoreError(400, "sheet.rows must be an array.");

  const rows = (sheet.rows as unknown[][]).map((r) => (r ?? []).map((c) => String(c ?? "")));
  const header = Array.isArray(sheet.header)
    ? (sheet.header as unknown[]).map((h) => String(h ?? ""))
    : rows[0]!;
  const filename = str(sheet.filename ?? `${kind}.csv`, "sheet.filename");
  const hash = await sha256(JSON.stringify(rows));

  const batchTable = kind === "mapping" ? "mapping_batch" : "box_sheet";
  const rowTable = kind === "mapping" ? "mapping_row" : "box_sheet_row";
  const fk = kind === "mapping" ? "mapping_batch_id" : "box_sheet_id";

  const existing = await db
    .from(batchTable)
    .select("id")
    .eq("market", m)
    .eq("source_sha256", hash)
    .maybeSingle();

  if (existing.data) {
    const id = Number((existing.data as { id: number }).id);
    // Make it the current one again without re-importing a single row.
    await db.from(batchTable).update({ is_current: false }).eq("market", m).neq("id", id);
    await db.from(batchTable).update({ is_current: true }).eq("id", id);
    return { sheetId: String(id), rowCount: rows.length - 1, reused: true };
  }

  // Exactly one current sheet per market is a partial unique index, so the old one
  // must stop being current BEFORE the new one claims it.
  await db.from(batchTable).update({ is_current: false }).eq("market", m);

  // `box_sheet` has no row_count column while `mapping_batch` does, so the two
  // shapes differ. Typed as a loose record because the table name is dynamic and
  // the generated row types cannot be narrowed from a runtime string.
  const base: Record<string, unknown> = {
    market: m,
    source_filename: filename,
    source_sha256: hash,
    uploaded_by: user.id,
  };
  if (kind === "mapping") base.row_count = rows.length - 1;

  const ins = await db.from(batchTable).insert(base).select("id").single();
  if (ins.error || !ins.data) {
    throw new StoreError(500, `Could not create the ${kind} sheet: ${ins.error?.message}`);
  }
  const id = Number((ins.data as { id: number }).id);

  const { find, missing } = columnResolver(header);
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const data = rows.slice(1);

  // Aliases are the spellings actually seen in the exports. The FIRST name in each
  // call is the canonical one and is what a missing-column report names.
  const cols =
    kind === "mapping"
      ? {
          asin: find("ASIN"),
          channel: find("Channel"),
          listingsSku: find("Listings SKU", "Listing SKU"),
          correctSku: find("Correct SKU", "CorrectSKU"),
          ean: find("EAN", "Barcode"),
          imageUrl: find("Image Url", "Image URL", "Image"),
          fbmPrice: find("FBM Price"),
          vendorPrice: find("Vendor Price", "VEN Price"),
        }
      : {
          correctSku: find("Correct SKU", "CorrectSKU"),
          boxSize: find("Box Size", "BoxSize"),
        };

  // Without this the sheet imports with the right number of rows and the wrong
  // contents, which is worse than failing: an unmapped ASIN silently excludes its
  // line from every report.
  const required = kind === "mapping" ? ["ASIN", "Correct SKU"] : ["Correct SKU", "Box Size"];
  const missingRequired = required.filter((r) => missing.includes(r));
  if (missingRequired.length) {
    await db.from(batchTable).delete().eq("id", id);
    throw new StoreError(
      400,
      `The ${kind} sheet is missing required column(s): ${missingRequired.join(", ")}. ` +
        `Found: ${header.join(", ")}. Nothing was imported.`
    );
  }

  const payload: Record<string, unknown>[] =
    kind === "mapping"
      ? data.map((r, i) => ({
          [fk]: id,
          row_ordinal: i + 1,
          asin: cell(r, cols.asin!),
          channel: cell(r, cols.channel!) || null,
          listings_sku: cell(r, cols.listingsSku!) || null,
          correct_sku: cell(r, cols.correctSku!) || null,
          ean: cell(r, cols.ean!) || null,
          image_url: cell(r, cols.imageUrl!) || null,
          fbm_price: cell(r, cols.fbmPrice!) || null,
          vendor_price: cell(r, cols.vendorPrice!) || null,
        }))
      : data.map((r, i) => ({
          [fk]: id,
          row_ordinal: i + 1,
          correct_sku: cell(r, cols.correctSku!) || null,
          box_size: cell(r, cols.boxSize!) || null,
        }));

  const CHUNK = 1000;
  for (let i = 0; i < payload.length; i += CHUNK) {
    const { error } = await db.from(rowTable).insert(payload.slice(i, i + CHUNK));
    if (error) {
      await db.from(batchTable).delete().eq("id", id);
      throw new StoreError(500, `${kind} import failed at row ${i + 1} and was rolled back: ${error.message}`);
    }
  }
  return {
    sheetId: String(id),
    rowCount: payload.length,
    reused: false,
    // Optional columns that were absent. Surfaced rather than swallowed: a blank
    // column is a legitimate outcome, a MISSPELLED one is a defect, and only the
    // caller can tell them apart.
    ...(missing.length ? { missingColumns: missing } : {}),
  };
}

export const putMappingSheet = (db: Db, u: AuthenticatedUser, b: { market: unknown; sheet: unknown }) =>
  putSheet(db, u, "mapping", b);
export const putBoxSheet = (db: Db, u: AuthenticatedUser, b: { market: unknown; sheet: unknown }) =>
  putSheet(db, u, "box", b);

// ---------------------------------------------------------------------------
// operator decisions
// ---------------------------------------------------------------------------

/**
 * Send Qty and / or manual warehouse for one line.
 *
 * `sendQty: null` means "follow rule 1" (Send Qty = Expected Quantity) and is NOT
 * the same as 0, which is an operator's deliberate cut. `warehouseManual: null`
 * means "Auto", which is how an operator hands a line back to rules 5 and 6.
 */
export async function setLineDecision(
  db: Db,
  user: AuthenticatedUser,
  body: { identity: unknown; decision: unknown; expectedVersion?: unknown }
) {
  const id = await poLineId(db, String(body.identity));
  const d = (body.decision ?? {}) as { sendQty?: unknown; warehouseManual?: unknown; note?: unknown };

  // ABSENT IS NOT "CLEAR THIS". A field the caller did not mention keeps whatever
  // is already stored; only an explicit null clears it.
  //
  // This cost an operator their work. Editing a Send Qty sent only `sendQty`, the
  // omitted `warehouseManual` was written as NULL, and the warehouse override they
  // had set a minute earlier was silently erased — while the screen, holding its
  // own copy, went on showing "Unit 3 (manual)". The row was then on version 3 with
  // warehouse_manual null, and the next edit failed as a phantom conflict:
  // "changed by someone else (you had version 1, it is now 2)". Nobody else was
  // there; the extra versions were this bug overwriting the row.
  const hasSendQty = Object.prototype.hasOwnProperty.call(d, "sendQty");
  const hasWarehouse = Object.prototype.hasOwnProperty.call(d, "warehouseManual");

  let sendQty: number | null = null;
  if (hasSendQty && d.sendQty !== undefined && d.sendQty !== null) {
    const n = Math.trunc(Number(d.sendQty));
    if (!Number.isFinite(n) || n < 0) throw new StoreError(400, "sendQty must be 0 or more.");
    sendQty = n;
  }

  const warehouseManual =
    !hasWarehouse || d.warehouseManual === undefined || d.warehouseManual === null
      ? null
      : str(d.warehouseManual, "warehouseManual", 64);

  const current = await db
    .from("line_decision")
    .select("po_line_id, send_qty, warehouse_manual, version, updated_by, updated_at")
    .eq("po_line_id", id)
    .maybeSingle();

  const existing = current.data as
    | { send_qty: number | null; warehouse_manual: string | null; version: number }
    | null;

  const row = {
    po_line_id: id,
    // Merge: an omitted field keeps the stored value rather than nulling it.
    send_qty: hasSendQty ? sendQty : (existing?.send_qty ?? null),
    warehouse_manual: hasWarehouse ? warehouseManual : (existing?.warehouse_manual ?? null),
    note: d.note === undefined || d.note === null ? null : String(d.note).slice(0, 2000),
    updated_by: user.id,
  };

  if (!current.data) {
    const { error } = await db.from("line_decision").insert(row);
    if (error) {
      // A racing insert from another operator: fall through to the update path
      // rather than failing, but only after re-reading what they wrote.
      const again = await db
        .from("line_decision")
        .select("version")
        .eq("po_line_id", id)
        .maybeSingle();
      if (again.data) {
        throw new ConflictError(
          "Another user saved this line a moment before you. Your change was not applied.",
          again.data
        );
      }
      throw new StoreError(500, `Could not save the decision: ${error.message}`);
    }
    return { saved: true, version: 1 };
  }

  const existingVersion = (current.data as { version: number }).version;
  const expected =
    body.expectedVersion === undefined || body.expectedVersion === null
      ? null
      : Number(body.expectedVersion);

  if (expected !== null && expected !== existingVersion) {
    throw new ConflictError(
      `This line was changed by someone else (you had version ${expected}, it is now ` +
        `${existingVersion}). Your change was not applied.`,
      current.data
    );
  }

  // Conditional on the version, so a race between the read above and this write is
  // still caught rather than merely narrowed.
  const upd = await db
    .from("line_decision")
    .update(row)
    .eq("po_line_id", id)
    .eq("version", existingVersion)
    .select("version")
    .maybeSingle();

  if (upd.error) throw new StoreError(500, `Could not save the decision: ${upd.error.message}`);
  if (!upd.data) {
    const now = await db
      .from("line_decision")
      .select("po_line_id, send_qty, warehouse_manual, version")
      .eq("po_line_id", id)
      .maybeSingle();
    throw new ConflictError(
      "Another user saved this line while yours was in flight. Your change was not applied.",
      now.data
    );
  }
  return { saved: true, version: Number((upd.data as { version: number }).version) };
}

export async function clearLineDecision(
  db: Db,
  _user: AuthenticatedUser,
  body: { identity: unknown }
) {
  const id = await poLineId(db, String(body.identity));
  const { error } = await db.from("line_decision").delete().eq("po_line_id", id);
  if (error) throw new StoreError(500, `Could not clear the decision: ${error.message}`);
  return { cleared: true };
}

/** Keep/Cut for one Amazon FC, scoped to the batch (defect D7). */
export async function setFcDecision(
  db: Db,
  user: AuthenticatedUser,
  body: { batchId: unknown; fcCode: unknown; keepCut: unknown; expectedVersion?: unknown }
) {
  const batchId = str(body.batchId, "batchId", 64);
  const fcCode = str(body.fcCode, "fcCode", 64).toUpperCase();

  if (body.keepCut === null || body.keepCut === undefined) {
    const { error } = await db
      .from("fc_decision")
      .delete()
      .eq("batch_id", batchId)
      .eq("fc_code", fcCode);
    if (error) throw new StoreError(500, `Could not reset the FC decision: ${error.message}`);
    return { cleared: true };
  }

  const keepCut = String(body.keepCut);
  if (keepCut !== "keep" && keepCut !== "cut") {
    throw new StoreError(400, `keepCut must be "keep", "cut" or null.`);
  }

  const current = await db
    .from("fc_decision")
    .select("batch_id, fc_code, decision, version")
    .eq("batch_id", batchId)
    .eq("fc_code", fcCode)
    .maybeSingle();

  if (!current.data) {
    const { error } = await db
      .from("fc_decision")
      .insert({ batch_id: batchId, fc_code: fcCode, decision: keepCut, updated_by: user.id });
    if (error) throw new StoreError(500, `Could not save the FC decision: ${error.message}`);
    return { saved: true, version: 1 };
  }

  const existing = current.data as { version: number };
  const expected =
    body.expectedVersion === undefined || body.expectedVersion === null
      ? null
      : Number(body.expectedVersion);
  if (expected !== null && expected !== existing.version) {
    throw new ConflictError(
      `This Amazon FC was changed by someone else (you had version ${expected}, it is ` +
        `now ${existing.version}). Your change was not applied.`,
      current.data
    );
  }

  const upd = await db
    .from("fc_decision")
    .update({ decision: keepCut, updated_by: user.id })
    .eq("batch_id", batchId)
    .eq("fc_code", fcCode)
    .eq("version", existing.version)
    .select("version")
    .maybeSingle();

  if (upd.error) throw new StoreError(500, `Could not save the FC decision: ${upd.error.message}`);
  if (!upd.data) {
    throw new ConflictError(
      "Another user changed this Amazon FC while yours was in flight.",
      current.data
    );
  }
  return { saved: true, version: Number((upd.data as { version: number }).version) };
}

// ---------------------------------------------------------------------------
// sheet corrections
// ---------------------------------------------------------------------------

/**
 * An operator's correction, layered OVER the sheet rather than edited into it, so
 * re-uploading the sheet cannot discard their work. `is_added` marks an ASIN the
 * sheet does not contain at all — which migration 0003 made visible again.
 */
export async function setMappingOverride(
  db: Db,
  user: AuthenticatedUser,
  body: { market: unknown; asin: unknown; override: unknown }
) {
  const m = market(body.market);
  const asin = str(body.asin, "asin", 32).toUpperCase();

  if (body.override === null || body.override === undefined) {
    const { error } = await db.from("mapping_override").delete().eq("market", m).eq("asin", asin);
    if (error) throw new StoreError(500, `Could not clear the correction: ${error.message}`);
    return { cleared: true };
  }

  const o = body.override as Record<string, unknown>;
  const { error } = await db.from("mapping_override").upsert(
    {
      market: m,
      asin,
      correct_sku: o.correctSku === undefined || o.correctSku === null ? null : String(o.correctSku).slice(0, 128),
      ean: o.ean === undefined || o.ean === null ? null : String(o.ean).slice(0, 64),
      image_url: o.imageUrl === undefined || o.imageUrl === null ? null : String(o.imageUrl).slice(0, 1024),
      is_added: o.isAdded === true,
      updated_by: user.id,
    },
    { onConflict: "market,asin" }
  );
  if (error) throw new StoreError(500, `Could not save the correction: ${error.message}`);
  return { saved: true };
}

export async function setBoxOverride(
  db: Db,
  user: AuthenticatedUser,
  body: { market: unknown; correctSku: unknown; boxSize: unknown }
) {
  const m = market(body.market);
  const sku = str(body.correctSku, "correctSku", 128).toUpperCase();

  if (body.boxSize === null || body.boxSize === undefined || String(body.boxSize).trim() === "") {
    const { error } = await db
      .from("box_override")
      .delete()
      .eq("market", m)
      .eq("correct_sku", sku);
    if (error) throw new StoreError(500, `Could not clear the box size: ${error.message}`);
    return { cleared: true };
  }

  const { error } = await db.from("box_override").upsert(
    { market: m, correct_sku: sku, box_size: String(body.boxSize).slice(0, 64), updated_by: user.id },
    { onConflict: "market,correct_sku" }
  );
  if (error) throw new StoreError(500, `Could not save the box size: ${error.message}`);
  return { saved: true };
}

// ---------------------------------------------------------------------------
// stock snapshots
// ---------------------------------------------------------------------------

/**
 * Stores a stock snapshot for one market.
 *
 * A snapshot is a CACHE of the read-only inventory query, never a source of truth,
 * and `is_live` plus `fetched_at` are stored exactly as given so a figure read an
 * hour ago cannot later be presented as live.
 *
 * Append-only by design: each refresh inserts a new snapshot rather than replacing
 * the last one, so "what did stock say when we approved Tuesday's packlist?" stays
 * answerable. Reads take the most recent. `pruneStockSnapshots` keeps that from
 * growing without limit.
 */
export async function putStockSnapshot(
  db: Db,
  user: AuthenticatedUser,
  body: {
    market: unknown;
    table: unknown;
    at?: unknown;
    isLive?: unknown;
    note?: unknown;
    unmatchedCount?: unknown;
  }
) {
  const m = market(body.market);
  const table = (body.table ?? {}) as Record<string, unknown>;
  const skus = Object.keys(table);
  if (skus.length === 0) throw new StoreError(400, "table must contain at least one SKU.");
  if (skus.length > 100_000) throw new StoreError(413, `Too many SKUs: ${skus.length}.`);

  // `at` is the RETRIEVAL time, which may be well before now for an imported
  // extract. An unparseable value falls back to now rather than being invented as
  // something more flattering.
  const at = (() => {
    const d = new Date(String(body.at ?? ""));
    return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
  })();

  const ins = await db
    .from("stock_snapshot")
    .insert({
      market: m,
      fetched_at: at,
      is_live: body.isLive === true,
      sku_count: skus.length,
      unmatched_sku_count: Math.max(0, Math.trunc(Number(body.unmatchedCount ?? 0)) || 0),
      source_note: body.note === undefined || body.note === null ? null : String(body.note).slice(0, 500),
      requested_by: user.id,
    })
    .select("id")
    .single();

  if (ins.error || !ins.data) {
    throw new StoreError(500, `Could not store the snapshot: ${ins.error?.message ?? "no row"}`);
  }
  const snapshotId = Number((ins.data as { id: number }).id);

  const rows = skus.map((sku) => {
    const v = table[sku];
    const slots = Array.isArray(v) ? v : [];
    const n = (i: number) => {
      const x = Math.trunc(Number(slots[i]));
      return Number.isFinite(x) ? x : null;
    };
    return {
      snapshot_id: snapshotId,
      sku: sku.trim().toUpperCase(),
      slot_1: n(0),
      slot_2: n(1),
      slot_3: n(2),
      slot_4: n(3),
    };
  });

  const CHUNK = 1000;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await db.from("stock_snapshot_row").insert(rows.slice(i, i + CHUNK));
    if (error) {
      // A half-written snapshot would read as "these SKUs are out of stock", which
      // is the worst possible way to fail. Remove it entirely; rows cascade.
      await db.from("stock_snapshot").delete().eq("id", snapshotId);
      throw new StoreError(
        500,
        `Snapshot failed at SKU ${i + 1} and was discarded entirely: ${error.message}`
      );
    }
  }

  await pruneStockSnapshots(db, m);
  return { snapshotId: String(snapshotId), skuCount: rows.length, at, isLive: body.isLive === true };
}

/** How many snapshots per market to keep. Enough to answer "what did it say then?". */
export const SNAPSHOT_RETENTION = 20;

/**
 * Drops the oldest snapshots beyond the retention limit.
 *
 * A stock snapshot is thousands of rows and every refresh adds one, so without this
 * the table grows for as long as the dashboard is used. Deleting the snapshot
 * cascades to its rows.
 */
export async function pruneStockSnapshots(db: Db, m: "UK" | "DE"): Promise<number> {
  const keep = await db
    .from("stock_snapshot")
    .select("id")
    .eq("market", m)
    .order("fetched_at", { ascending: false })
    .limit(SNAPSHOT_RETENTION);
  if (keep.error || !keep.data) return 0;

  const keepIds = (keep.data as { id: number }[]).map((r) => Number(r.id));
  if (keepIds.length < SNAPSHOT_RETENTION) return 0;

  const del = await db
    .from("stock_snapshot")
    .delete()
    .eq("market", m)
    .not("id", "in", `(${keepIds.join(",")})`)
    .select("id");
  return del.data ? (del.data as unknown[]).length : 0;
}

// ---------------------------------------------------------------------------
// settings — the one genuinely per-user record
// ---------------------------------------------------------------------------

export async function putSettings(db: Db, user: AuthenticatedUser, body: { settings: unknown }) {
  const s = (body.settings ?? {}) as Record<string, unknown>;
  const int = (v: unknown, dflt: number, min: number) => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) && n >= min ? n : dflt;
  };
  const { error } = await db.from("user_setting").upsert(
    {
      user_id: user.id,
      stock_limit: int(s.stockLimit, 50, 1),
      stock_limit_on: s.stockLimitEnabled !== false,
      fc_min: Number.isFinite(Number(s.fcMinimum)) ? Number(s.fcMinimum) : 30,
      // Defaults to FALSE, matching the confirmed operator-control rule: the system
      // performs no automatic quantity cuts unless somebody turns it on.
      fc_auto_cut: s.fcAutoCut === true,
      theme: ["light", "dark", "auto"].includes(String(s.theme)) ? String(s.theme) : "auto",
    },
    { onConflict: "user_id" }
  );
  if (error) throw new StoreError(500, `Could not save settings: ${error.message}`);
  return { saved: true };
}

// ---------------------------------------------------------------------------
// dispatch
// ---------------------------------------------------------------------------

/**
 * Which role each action needs.
 *
 * A viewer may change no operational data — every PO, sheet, decision and
 * correction needs `operator` or better. The one exception is `putSettings`, which
 * writes the caller's OWN preferences row: a theme or a threshold on their own
 * screen is not an operational decision, and a viewer who cannot set one would be
 * unable to use the dashboard they are allowed to read.
 */
export const ACTION_ROLE: Record<string, "viewer" | "operator" | "admin"> = {
  putBatch: "operator",
  clearBatch: "operator",
  putMappingSheet: "operator",
  putBoxSheet: "operator",
  setLineDecision: "operator",
  clearLineDecision: "operator",
  setFcDecision: "operator",
  setMappingOverride: "operator",
  setBoxOverride: "operator",
  // A stock snapshot is reference data, not an operational decision, and refreshing
  // it changes no quantity. An operator refreshes; a viewer may too.
  putStockSnapshot: "viewer",
  putSettings: "viewer",
};

type Handler = (db: Db, user: AuthenticatedUser, body: never) => Promise<unknown>;

export const ACTIONS: Record<string, Handler> = {
  putBatch: putBatch as Handler,
  clearBatch: clearBatch as Handler,
  putMappingSheet: putMappingSheet as Handler,
  putBoxSheet: putBoxSheet as Handler,
  setLineDecision: setLineDecision as Handler,
  clearLineDecision: clearLineDecision as Handler,
  setFcDecision: setFcDecision as Handler,
  setMappingOverride: setMappingOverride as Handler,
  setBoxOverride: setBoxOverride as Handler,
  putStockSnapshot: putStockSnapshot as Handler,
  putSettings: putSettings as Handler,
};
