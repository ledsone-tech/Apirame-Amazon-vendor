/**
 * Writes normalised vendor sales into Supabase, and records what each run did.
 *
 * IDEMPOTENCY IS STRUCTURAL, NOT CAREFUL
 * `vendor_sales_period`'s primary key is `(asin, period_type, start_date)` — the
 * grain measured unique in the source. Every write is an upsert on that key, so
 * re-running a window overwrites rather than appends. The brief's "scheduled job
 * idempotency" requirement is therefore a property of the schema; no caller has to
 * remember to clear a window first, and a retry after a timeout is always safe.
 *
 * WHY THE RUN IS LOGGED EVEN WHEN IT FAILS
 * `sync_run` is opened before any source read and closed in a finally, so a run that
 * dies mid-way leaves a `failed` row rather than no row. Silence is the one outcome
 * a monitor cannot distinguish from "not scheduled yet".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { VendorDataIssue, VendorPeriod } from "../domain/vendor/types.js";

type Db = SupabaseClient;

/** Rows per upsert. Keeps a request body well inside PostgREST's limits. */
export const UPSERT_CHUNK = 1_000;
/** Issues are diagnostics; past this many the pattern is clear and the rest is noise. */
export const MAX_ISSUES_STORED = 500;

export class VendorStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VendorStoreError";
  }
}

export interface SyncRunHandle {
  readonly id: number;
}

export async function startSyncRun(
  db: Db,
  input: { source: string; job: string; windowStart?: string; windowEnd?: string }
): Promise<SyncRunHandle> {
  const ins = await db
    .from("sync_run")
    .insert({
      source: input.source,
      job: input.job,
      status: "running",
      window_start: input.windowStart ?? null,
      window_end: input.windowEnd ?? null,
    })
    .select("id")
    .single();

  if (ins.error || !ins.data) {
    throw new VendorStoreError(`Could not open a sync run: ${ins.error?.message ?? "no row"}`);
  }
  return { id: Number((ins.data as { id: number }).id) };
}

export async function finishSyncRun(
  db: Db,
  run: SyncRunHandle,
  input: {
    status: "succeeded" | "failed" | "partial";
    rowsRead: number;
    rowsWritten: number;
    error?: string | null;
    detail?: Record<string, unknown>;
  }
): Promise<void> {
  const upd = await db
    .from("sync_run")
    .update({
      status: input.status,
      finished_at: new Date().toISOString(),
      rows_read: Math.max(0, Math.trunc(input.rowsRead) || 0),
      rows_written: Math.max(0, Math.trunc(input.rowsWritten) || 0),
      // Truncated: an error message is a diagnostic, not a payload, and a driver
      // can produce a very long one.
      error: input.error ? String(input.error).slice(0, 2_000) : null,
      detail: input.detail ?? {},
    })
    .eq("id", run.id);

  if (upd.error) {
    // Deliberately not thrown: the work itself may have succeeded, and failing the
    // whole run because the bookkeeping row could not be closed would be worse.
    console.warn(`[vendor-sync] could not close sync_run ${run.id}: ${upd.error.message}`);
  }
}

export async function recordIssues(
  db: Db,
  run: SyncRunHandle,
  issues: readonly VendorDataIssue[]
): Promise<number> {
  if (issues.length === 0) return 0;

  const rows = issues.slice(0, MAX_ISSUES_STORED).map((i) => ({
    sync_run_id: run.id,
    severity: i.severity,
    code: i.code,
    entity: i.entity,
    entity_key: i.entityKey.slice(0, 200),
    detail: { message: i.detail },
  }));

  const ins = await db.from("data_quality_issue").insert(rows);
  if (ins.error) {
    console.warn(`[vendor-sync] could not record issues: ${ins.error.message}`);
    return 0;
  }
  return rows.length;
}

/**
 * Upserts periods on the natural key.
 *
 * Note what is NOT here: no delete-then-insert. Clearing a window first would make
 * the table briefly empty for that range, and a dashboard read landing in that
 * instant would show a real zero rather than a stale figure — the one failure mode
 * worse than being a few minutes out of date.
 */
export async function upsertVendorPeriods(
  db: Db,
  periods: readonly VendorPeriod[]
): Promise<number> {
  if (periods.length === 0) return 0;

  const now = new Date().toISOString();
  let written = 0;

  for (let i = 0; i < periods.length; i += UPSERT_CHUNK) {
    const chunk = periods.slice(i, i + UPSERT_CHUNK).map((p) => ({
      asin: p.asin,
      period_type: p.periodType,
      start_date: p.startDate,
      end_date: p.endDate,
      marketplace_id: p.marketplaceId,
      currency_code: p.currencyCode,
      ordered_units: p.orderedUnits,
      ordered_revenue: p.orderedRevenue,
      shipped_units: p.shippedUnits,
      shipped_cogs: p.shippedCogs,
      shipped_revenue: p.shippedRevenue,
      customer_returns: p.customerReturns,
      last_updated_date: p.lastUpdatedDate,
      synced_at: now,
    }));

    const res = await db
      .from("vendor_sales_period")
      .upsert(chunk, { onConflict: "asin,period_type,start_date" });

    if (res.error) {
      throw new VendorStoreError(
        `Upsert failed at row ${i} of ${periods.length}: ${res.error.message}`
      );
    }
    written += chunk.length;
  }

  return written;
}

/**
 * The newest `last_updated_date` already stored for a grain — the sync watermark.
 *
 * Amazon RESTATES recent periods, so a watermark alone would miss corrections to
 * rows already held. The caller re-reads a fixed number of days behind this value;
 * the watermark decides where to start, not what to trust.
 */
export async function vendorWatermark(
  db: Db,
  periodType: "DAY" | "MONTH"
): Promise<string | null> {
  const res = await db
    .from("vendor_sales_period")
    .select("start_date")
    .eq("period_type", periodType)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (res.error) throw new VendorStoreError(`Could not read the watermark: ${res.error.message}`);
  const row = res.data as { start_date: string } | null;
  return row?.start_date ?? null;
}
