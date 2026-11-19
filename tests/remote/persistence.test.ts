/**
 * Central persistence, against the REAL linked Supabase project.
 *
 * Excluded from `npm test` (see vitest.config.ts): it needs network, a linked
 * project and live keys. A suite that silently depends on those is a suite that
 * lies when they are absent. Run it with:
 *
 *   npx supabase projects api-keys --project-ref <ref> -o json > "$SCRATCH/keys.json"
 *   SUPABASE_TEST_KEYS="$SCRATCH/keys.json" npm run test:remote
 *
 * It exercises `src/server/store-actions.ts` with the service-role client, which is
 * exactly what `/api/store` does after it has authenticated the caller. The HTTP and
 * authorisation layers are covered separately: `tests/server/auth.test.ts` for the
 * role gate, and `supabase/verify/remote/authz-probe.mjs` for what each role can
 * actually reach over PostgREST.
 *
 * WHAT IT WRITES
 * Rows tagged `REMOTE-TEST-*`, cleaned up at the end. Run it against a development
 * project only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  ConflictError,
  clearBatch,
  putBatch,
  setFcDecision,
  setLineDecision,
  setMappingOverride,
  splitIdentity,
} from "../../src/server/store-actions.js";
import type { AuthenticatedUser } from "../../src/server/auth.js";

const KEYS_PATH = process.env.SUPABASE_TEST_KEYS ?? "";
const PROJECT_REF = process.env.SUPABASE_TEST_REF ?? "zwkayaywrbcuyqeudtoa";

const haveKeys = KEYS_PATH !== "" && existsSync(KEYS_PATH);

let db: SupabaseClient;
let alice: AuthenticatedUser;
let bob: AuthenticatedUser;
let batchId: string;

/** The header the parser expects, and two lines. */
const HEADER = [
  "PO", "ASIN", "Amazon warehouse", "External ID", "Quantity requested",
  "Expected quantity", "Unit cost", "Currency code",
];
const rowsFor = (tag: string) => [
  HEADER,
  [tag, "B0REMOTE01", "BHX4 - Coventry", "5000000000001", "10", "10", "1.50", "GBP"],
  [tag, "B0REMOTE02", "BHX4 - Coventry", "5000000000002", "20", "20", "2.50", "GBP"],
];

describe.skipIf(!haveKeys)("central persistence against the live project", () => {
  beforeAll(async () => {
    const keys = JSON.parse(readFileSync(KEYS_PATH, "utf8")) as { name: string; api_key: string }[];
    const service = keys.find((k) => k.name === "service_role")!.api_key;
    db = createClient(`https://${PROJECT_REF}.supabase.co`, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Two DIFFERENT staff, because the point is what happens when both edit one PO.
    const staff = await db
      .from("app_user")
      .select("id, email, role")
      .in("role", ["admin", "operator"])
      .limit(2);
    // Surface the error rather than letting an empty `data` masquerade as "no staff
    // exist". The first version of this hook swallowed it and reported a missing
    // seed while the rows were in fact present — the same mistake as reading a
    // failed query as an empty result.
    if (staff.error) {
      throw new Error(
        `Could not read app_user: ${staff.error.message} ` +
          `(code ${staff.error.code ?? "?"}, hint ${staff.error.hint ?? "none"})`
      );
    }
    const rows = (staff.data ?? []) as { id: string; email: string; role: string }[];
    if (rows.length < 2) {
      throw new Error(
        `This suite needs two staff rows with role admin/operator; found ${rows.length}. ` +
          `Run supabase/verify/remote/seed-test-users.mjs first.`
      );
    }
    alice = { id: rows[0]!.id, email: rows[0]!.email, role: rows[0]!.role as "operator" };
    bob = { id: rows[1]!.id, email: rows[1]!.email, role: rows[1]!.role as "operator" };

    // A clean slate for this run.
    await db.from("po_batch").delete().like("source_filename", "REMOTE-TEST-%");
  });

  afterAll(async () => {
    if (!db) return;
    await db.from("po_batch").delete().like("source_filename", "REMOTE-TEST-%");
    await db.from("mapping_override").delete().eq("asin", "B0REMOTEOVR");
  });

  // -------------------------------------------------------------------------
  it("stores an uploaded PO and keeps the original rows verbatim", async () => {
    const res = (await putBatch(db, alice, {
      market: "UK",
      poType: "Weekly",
      filename: "REMOTE-TEST-po.csv",
      header: HEADER,
      rows: rowsFor("REMOTE-TEST-PO1"),
    })) as { batchId: string; lineCount: number; reused: boolean };

    expect(res.reused).toBe(false);
    expect(res.lineCount).toBe(2);
    batchId = res.batchId;

    const lines = await db
      .from("po_line")
      .select("row_ordinal, raw, expected_qty, unit_cost, fc_code")
      .eq("batch_id", batchId)
      .order("row_ordinal");
    const got = (lines.data ?? []) as {
      row_ordinal: number; raw: Record<string, string>;
      expected_qty: number; unit_cost: string; fc_code: string;
    }[];

    expect(got.length).toBe(2);
    // `raw` is the authoritative record of what Amazon sent.
    expect(got[0]!.raw.PO).toBe("REMOTE-TEST-PO1");
    expect(got[0]!.raw.ASIN).toBe("B0REMOTE01");
    expect(got[0]!.expected_qty).toBe(10);
    expect(Number(got[1]!.unit_cost)).toBe(2.5);
    // The FC code is what every grouping and filename uses.
    expect(got[0]!.fc_code).toBe("BHX4");
  });

  it("re-uploading the identical file does not duplicate it or lose decisions", async () => {
    // First, a decision to protect.
    await setLineDecision(db, alice, {
      identity: `${batchId}#1`,
      decision: { sendQty: 4 },
    });

    const again = (await putBatch(db, alice, {
      market: "UK",
      poType: "Weekly",
      filename: "REMOTE-TEST-po.csv",
      header: HEADER,
      rows: rowsFor("REMOTE-TEST-PO1"),
    })) as { batchId: string; reused: boolean };

    // Same batch, not a second one: the retry after a dropped connection must not
    // orphan a day of operator decisions.
    expect(again.reused).toBe(true);
    expect(again.batchId).toBe(batchId);

    const count = await db.from("po_batch").select("id").like("source_filename", "REMOTE-TEST-%");
    expect((count.data ?? []).length).toBe(1);

    const dec = await db
      .from("line_decision")
      .select("send_qty, po_line!inner(batch_id, row_ordinal)")
      .eq("po_line.batch_id", batchId);
    expect((dec.data ?? []).length).toBe(1);
    expect((dec.data as { send_qty: number }[])[0]!.send_qty).toBe(4);
  });

  it("persists a manual Send Qty, a warehouse override and an operator cut", async () => {
    await setLineDecision(db, alice, {
      identity: `${batchId}#2`,
      decision: { sendQty: 7, warehouseManual: "Unit 3" },
    });

    const { rowOrdinal } = splitIdentity(`${batchId}#2`);
    expect(rowOrdinal).toBe(2);

    const read = await db
      .from("line_decision")
      .select("send_qty, warehouse_manual, updated_by, version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();
    const row = read.data as {
      send_qty: number; warehouse_manual: string; updated_by: string; version: number;
    };
    expect(row.send_qty).toBe(7);
    expect(row.warehouse_manual).toBe("Unit 3");
    // Attribution: every operational decision is auditable to a person.
    expect(row.updated_by).toBe(alice.id);

    // Send Qty 0 is an operator-controlled CUT, and must store as 0 - not as null,
    // which would mean "follow rule 1" and send the full Expected Quantity.
    await setLineDecision(db, alice, {
      identity: `${batchId}#2`,
      decision: { sendQty: 0 },
      expectedVersion: row.version,
    });
    const cut = await db
      .from("line_decision")
      .select("send_qty, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();
    expect((cut.data as { send_qty: number }).send_qty).toBe(0);
  });

  it("a partial edit MERGES — changing one field must not erase the other", async () => {
    // THE BUG THIS PINS. Editing a Send Qty sent only `sendQty`; the omitted
    // `warehouseManual` was written as NULL, erasing a warehouse override the
    // operator had set minutes earlier. The screen kept showing "Unit 3 (manual)"
    // from its own copy, so the loss was invisible — and the extra write pushed
    // the row's version up, which then surfaced as a phantom
    // "changed by someone else" conflict with nobody else present.
    await setLineDecision(db, alice, {
      identity: `${batchId}#2`,
      decision: { sendQty: null, warehouseManual: "Unit 3" },
    });

    let read = await db
      .from("line_decision")
      .select("send_qty, warehouse_manual, version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();
    expect((read.data as { warehouse_manual: string }).warehouse_manual).toBe("Unit 3");

    // Now change ONLY the quantity, exactly as the Send Qty editor does.
    await setLineDecision(db, alice, {
      identity: `${batchId}#2`,
      decision: { sendQty: 9 },
      expectedVersion: (read.data as { version: number }).version,
    });

    read = await db
      .from("line_decision")
      .select("send_qty, warehouse_manual, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();
    const row = read.data as { send_qty: number; warehouse_manual: string | null };

    expect(row.send_qty).toBe(9);
    // The whole point: the warehouse survives a quantity edit.
    expect(row.warehouse_manual, "a quantity edit must not erase the warehouse").toBe("Unit 3");
  });

  it("an EXPLICIT null still clears a field", async () => {
    // Merging must not make a field unclearable: "return this line to Auto" is a
    // real operator action and is sent as an explicit null.
    const before = await db
      .from("line_decision")
      .select("version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();

    await setLineDecision(db, alice, {
      identity: `${batchId}#2`,
      decision: { warehouseManual: null },
      expectedVersion: (before.data as { version: number }).version,
    });

    const read = await db
      .from("line_decision")
      .select("warehouse_manual, send_qty, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 2)
      .single();
    const row = read.data as { warehouse_manual: string | null; send_qty: number | null };
    expect(row.warehouse_manual).toBeNull();
    // ...and clearing one field leaves the other alone.
    expect(row.send_qty).toBe(9);
  });

  it("returns a line to Auto by storing null, which is not the same as 0", async () => {
    const before = await db
      .from("line_decision")
      .select("version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 1)
      .single();

    await setLineDecision(db, alice, {
      identity: `${batchId}#1`,
      decision: { sendQty: null, warehouseManual: null },
      expectedVersion: (before.data as { version: number }).version,
    });

    const after = await db
      .from("line_decision")
      .select("send_qty, warehouse_manual, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 1)
      .single();
    const row = after.data as { send_qty: number | null; warehouse_manual: string | null };
    expect(row.send_qty).toBeNull();
    expect(row.warehouse_manual).toBeNull();
  });

  // -------------------------------------------------------------------------
  it("detects a concurrent edit instead of letting one operator overwrite the other", async () => {
    // Alice and Bob both read version N.
    const start = await db
      .from("line_decision")
      .select("version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 1)
      .single();
    const shared = (start.data as { version: number }).version;

    // Alice saves first and wins.
    await setLineDecision(db, alice, {
      identity: `${batchId}#1`,
      decision: { sendQty: 3 },
      expectedVersion: shared,
    });

    // Bob saves against the version he read, which is now stale. He must be TOLD,
    // not silently overwrite Alice: that is the difference between last-write-wins
    // by accident and by decision.
    await expect(
      setLineDecision(db, bob, {
        identity: `${batchId}#1`,
        decision: { sendQty: 99 },
        expectedVersion: shared,
      })
    ).rejects.toThrow(ConflictError);

    // Alice's value stands, and Bob's 99 never landed.
    const after = await db
      .from("line_decision")
      .select("send_qty, updated_by, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 1)
      .single();
    const row = after.data as { send_qty: number; updated_by: string };
    expect(row.send_qty).toBe(3);
    expect(row.updated_by).toBe(alice.id);
  });

  it("the conflict carries the current row, so the UI can show what it lost to", async () => {
    const start = await db
      .from("line_decision")
      .select("version, po_line!inner(row_ordinal, batch_id)")
      .eq("po_line.batch_id", batchId)
      .eq("po_line.row_ordinal", 1)
      .single();
    const stale = (start.data as { version: number }).version - 1;

    try {
      await setLineDecision(db, bob, {
        identity: `${batchId}#1`,
        decision: { sendQty: 1 },
        expectedVersion: stale,
      });
      expect.unreachable("should have conflicted");
    } catch (err) {
      expect(err).toBeInstanceOf(ConflictError);
      const payload = (err as ConflictError).payload as { conflict: boolean; current: unknown };
      expect(payload.conflict).toBe(true);
      expect(payload.current).toBeTruthy();
      // The message has to be usable by a person, not just a status code.
      expect((err as Error).message).toMatch(/changed by someone else|in flight/i);
    }
  });

  it("a write with no expected version still succeeds, for a first-time decision", async () => {
    // The UI sends null when it has never read a version for that line.
    const res = (await setLineDecision(db, bob, {
      identity: `${batchId}#2`,
      decision: { sendQty: 5 },
      expectedVersion: null,
    })) as { saved: boolean };
    expect(res.saved).toBe(true);
  });

  // -------------------------------------------------------------------------
  it("persists Keep/Cut scoped to the batch, and resets it", async () => {
    await setFcDecision(db, alice, { batchId, fcCode: "BHX4", keepCut: "cut" });
    let read = await db
      .from("fc_decision")
      .select("decision, version")
      .eq("batch_id", batchId)
      .eq("fc_code", "BHX4")
      .single();
    expect((read.data as { decision: string }).decision).toBe("cut");

    const v = (read.data as { version: number }).version;
    await setFcDecision(db, alice, { batchId, fcCode: "BHX4", keepCut: "keep", expectedVersion: v });
    read = await db
      .from("fc_decision")
      .select("decision")
      .eq("batch_id", batchId)
      .eq("fc_code", "BHX4")
      .single();
    expect((read.data as { decision: string }).decision).toBe("keep");

    // null returns the FC to Auto.
    await setFcDecision(db, alice, { batchId, fcCode: "BHX4", keepCut: null });
    const gone = await db
      .from("fc_decision")
      .select("decision")
      .eq("batch_id", batchId)
      .eq("fc_code", "BHX4")
      .maybeSingle();
    expect(gone.data).toBeNull();
  });

  it("stores a mapping correction as an override, never as a sheet edit", async () => {
    await setMappingOverride(db, alice, {
      market: "UK",
      asin: "B0REMOTEOVR",
      override: { correctSku: "REMOTE-SKU-1", ean: "5000000009999", isAdded: true },
    });
    const read = await db
      .from("mapping_override")
      .select("correct_sku, ean, is_added, updated_by")
      .eq("market", "UK")
      .eq("asin", "B0REMOTEOVR")
      .single();
    const row = read.data as {
      correct_sku: string; ean: string; is_added: boolean; updated_by: string;
    };
    expect(row.correct_sku).toBe("REMOTE-SKU-1");
    expect(row.is_added).toBe(true);
    expect(row.updated_by).toBe(alice.id);
  });

  // -------------------------------------------------------------------------
  it("writes an audit row for every decision, by trigger rather than by trust", async () => {
    const audit = await db
      .from("audit_event")
      .select("entity, action, actor_id")
      .in("entity", ["line_decision", "fc_decision", "mapping_override", "po_batch"])
      .order("at", { ascending: false })
      .limit(50);
    const rows = (audit.data ?? []) as { entity: string; action: string; actor_id: string }[];

    // The client never writes audit_event; the database does, so a client that
    // forgets cannot skip one.
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.entity === "line_decision")).toBe(true);
    expect(rows.every((r) => !!r.actor_id)).toBe(true);
  });

  it("withdrawing the upload removes its lines and decisions together", async () => {
    await clearBatch(db, alice, { market: "UK", poType: "Weekly" });

    const batch = await db.from("po_batch").select("id").eq("id", batchId).maybeSingle();
    expect(batch.data).toBeNull();

    // po_line cascades - which migration 0003 made possible again, and which PROBE A
    // proved was impossible before it.
    const lines = await db.from("po_line").select("id").eq("batch_id", batchId);
    expect((lines.data ?? []).length).toBe(0);
  });
});

describe.skipIf(haveKeys)("central persistence (skipped)", () => {
  it("needs SUPABASE_TEST_KEYS to point at a keys file", () => {
    // Visible as a skip rather than a silent pass, so nobody reads a green run as
    // evidence that central persistence works.
    expect(haveKeys).toBe(false);
  });
});
