/**
 * /api/po/alerts — Module 1, PO alerts and lifecycle tracking.
 *
 * GET  lists imported PO batches with their summary and lifecycle state.
 * POST records a lifecycle step for one PO line (operator only).
 *
 * WHAT IT DETECTS
 * An operator importing a PO file — nothing more. There is no PO table anywhere in
 * the LEDSone estate and no authorised Vendor Central API, so the system cannot know
 * when Amazon issues a PO. Every alert therefore says "New imported PO".
 *
 * WHY THE LIFECYCLE IS WRITABLE HERE
 * Acceptance, dispatch, delivery and receiving exist in no source we hold. Recording
 * them by hand is the only way to track them at all, and the `source` column carries
 * `'manual'` so a future authorised API can overwrite a value without the UI ever
 * mistaking a person's entry for Amazon's.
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
  buildPoAlert,
  furthestStep,
  lifecycleView,
  LifecycleOrderError,
  summarisePoBatch,
  validateLifecycle,
  LIFECYCLE_STEPS,
  type LifecycleStep,
  type PoLineLike,
} from "../../src/domain/po/alerts.js";
import type { Market } from "../../src/domain/types.js";

export const config = { runtime: "nodejs", maxDuration: 60 };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const PAGE = 1_000;
const MAX_BATCHES = 50;

async function readBatchLines(db: SupabaseClient, batchId: number): Promise<PoLineLike[]> {
  const out: PoLineLike[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = await db
      .from("po_line")
      .select("po, asin, amazon_fc, expected_qty, unit_cost, currency_code, window_start, window_end")
      .eq("batch_id", batchId)
      .range(from, from + PAGE - 1);

    if (page.error) throw new Error(`po_line: ${page.error.message}`);
    const rows = (page.data ?? []) as unknown as Record<string, unknown>[];
    for (const r of rows) {
      out.push({
        po: String(r["po"] ?? ""),
        asin: String(r["asin"] ?? ""),
        amazonFc: String(r["amazon_fc"] ?? ""),
        expectedQty: Number(r["expected_qty"] ?? 0),
        unitCost: Number(r["unit_cost"] ?? 0),
        currencyCode: String(r["currency_code"] ?? ""),
        windowStart: r["window_start"] ? String(r["window_start"]).slice(0, 10) : null,
        windowEnd: r["window_end"] ? String(r["window_end"]).slice(0, 10) : null,
      });
    }
    if (rows.length < PAGE) break;
  }
  return out;
}

export async function GET(req: Request): Promise<Response> {
  let env;
  try {
    env = readAuthEnv();
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Not configured." }, 503);
  }

  let userId = "";
  try {
    const user = await authenticate(bearerToken(req.headers), env);
    requireAtLeast(user, "viewer");
    userId = user.id;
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
    const batches = await db
      .from("po_batch")
      .select("id, market, po_type, source_filename, line_count, uploaded_at, is_archived")
      .eq("market", market)
      .eq("is_archived", false)
      .order("uploaded_at", { ascending: false })
      .limit(MAX_BATCHES);

    if (batches.error) throw new Error(`po_batch: ${batches.error.message}`);
    const batchRows = (batches.data ?? []) as unknown as Record<string, unknown>[];

    // Which alerts has THIS user read? Read state is per person, so one operator
    // clearing a notification does not clear it for the team.
    const readRes = await db.from("notification_read").select("alert_event_id").eq("user_id", userId);
    const readIds = new Set(
      ((readRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) =>
        Number(r["alert_event_id"])
      )
    );

    const events = await db
      .from("alert_event")
      .select("id, dedupe_key, title, severity, first_seen_at, last_seen_at, resolved_at, detail")
      .like("dedupe_key", `PO_IMPORTED:${market}:%`)
      .order("first_seen_at", { ascending: false })
      .limit(MAX_BATCHES);

    const eventByKey = new Map<string, Record<string, unknown>>();
    for (const e of ((events.data ?? []) as unknown as Record<string, unknown>[])) {
      eventByKey.set(String(e["dedupe_key"]), e);
    }

    const out = [];
    for (const b of batchRows) {
      const batchId = Number(b["id"]);
      const lines = await readBatchLines(db, batchId);
      const summary = summarisePoBatch(lines);
      const alert = buildPoAlert({
        batchId,
        market,
        poType: String(b["po_type"] ?? ""),
        filename: String(b["source_filename"] ?? ""),
        uploadedAt: String(b["uploaded_at"] ?? ""),
        summary,
      });

      const event = eventByKey.get(alert.dedupeKey);
      out.push({
        batchId,
        poType: b["po_type"],
        filename: b["source_filename"],
        uploadedAt: b["uploaded_at"],
        summary,
        alert: {
          title: alert.title,
          severity: alert.severity,
          dedupeKey: alert.dedupeKey,
          eventId: event ? Number(event["id"]) : null,
          firstSeenAt: event?.["first_seen_at"] ?? null,
          // Absence of a read row means unread, so a brand-new alert is unread
          // without anything having to write a row for every user.
          isRead: event ? readIds.has(Number(event["id"])) : false,
        },
      });
    }

    return json({
      market,
      batches: out,
      labelling: {
        statement:
          "These alerts are raised when an operator imports a PO file. This system has " +
          "no connection to Amazon Vendor Central and cannot detect when Amazon issues " +
          "a PO, so nothing here is described as received from Amazon.",
      },
      lifecycle: {
        steps: LIFECYCLE_STEPS,
        statement:
          "Acceptance, dispatch, delivery and receiving are Amazon-side states that " +
          "appear in no source we hold. They are recorded by people and stamped as " +
          "manual; an authorised API could later supply them instead.",
      },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "PO alerts failed." }, 500);
  }
}

/** Records a lifecycle step. Operator or above — this is a business write. */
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

  const poLineId = Number(body["poLineId"]);
  const step = String(body["step"] ?? "") as LifecycleStep;
  const atRaw = body["at"];

  if (!Number.isFinite(poLineId)) return json({ error: "poLineId must be a number." }, 400);
  if (!LIFECYCLE_STEPS.includes(step)) {
    return json({ error: `step must be one of ${LIFECYCLE_STEPS.join(", ")}.` }, 400);
  }

  // null clears a step, which an operator needs when they stamp the wrong one.
  let at: string | null = null;
  if (atRaw !== null && atRaw !== undefined && String(atRaw) !== "") {
    const d = new Date(String(atRaw));
    if (!Number.isFinite(d.getTime())) return json({ error: "at must be a date." }, 400);
    at = d.toISOString();
  }

  const db = createClient(env.url, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const existing = await db
      .from("po_lifecycle")
      .select("accepted_at, dispatched_at, delivered_at, received_at, source")
      .eq("po_line_id", poLineId)
      .maybeSingle();

    const column = `${step === "accepted" ? "accepted" : step}_at`;
    const merged = {
      ...((existing.data as Record<string, unknown> | null) ?? {}),
      [column]: at,
    };

    // Refuses rather than reorders: a date out of order is far more often a typo
    // than a real event, and sorting it quietly would hide the mistake.
    validateLifecycle(merged as never);

    const upsert = await db
      .from("po_lifecycle")
      .upsert(
        {
          po_line_id: poLineId,
          [column]: at,
          source: "manual",
          updated_by: userId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "po_line_id" }
      )
      .select("accepted_at, dispatched_at, delivered_at, received_at, source")
      .single();

    if (upsert.error) throw new Error(upsert.error.message);

    const record = upsert.data as Record<string, unknown>;
    return json({
      ok: true,
      poLineId,
      lifecycle: lifecycleView(record as never),
      furthestStep: furthestStep(record as never),
      source: "manual",
      note: "Recorded by a person. Amazon has not been contacted and has not confirmed this.",
    });
  } catch (err) {
    if (err instanceof LifecycleOrderError) return json({ error: err.message }, 400);
    return json({ error: err instanceof Error ? err.message : "Could not record the step." }, 500);
  }
}
