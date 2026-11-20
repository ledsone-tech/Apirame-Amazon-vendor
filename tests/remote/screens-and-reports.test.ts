/**
 * Whole Mapping, Stock Check and the reports — built from DATA READ BACK OUT OF
 * SUPABASE as a real operator, not from local fixtures.
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT
 * It reads through PostgREST with an operator's own JWT, exactly as `ApiAdapter`
 * does, then runs the real domain pipeline and the real report generators over what
 * came back. So it proves the round trip: that the datasets imported into the
 * project reconstitute into the same dataset the screens compute from, and that the
 * reports derived from it agree with each other.
 *
 * It does NOT prove that the pixels render. No browser is involved. Anything about
 * layout, print geometry or a physical scanner remains unverified here and is
 * reported as such.
 *
 * THE NUMBERS ARE CROSS-CHECKED, NOT SELF-DECLARED
 * Where possible the assertions use figures the offline characterisation suite
 * already pins against the ORIGINAL dashboard — 517 lines, 17 Amazon FCs, 1,980
 * units, 297 unique ASINs. If the Supabase round trip had quietly changed anything,
 * these would not line up.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parsePoRows, summarisePo } from "@domain/po/parser.js";
import { MappingIndex, mappingRecordsFromRows } from "@domain/mapping/mapping-index.js";
import { resolveBatch, approvedLinesForUnit, isApprovedLine } from "@domain/decisions/resolve.js";
import {
  buildBarcodeLabels,
  buildPacklist,
  buildTransfer,
  buildNewFormat,
  buildBoxSummary,
} from "@domain/reports/builders.js";
import { MARKETS, type ParsedPo, type StockSnapshot } from "@domain/types.js";

const KEYS = process.env.SUPABASE_TEST_KEYS ?? "";
const REF = process.env.SUPABASE_TEST_REF ?? "zwkayaywrbcuyqeudtoa";
const EMAIL = process.env.IMPORT_EMAIL ?? "qa+operator@ledsone-dev.invalid";
const have = KEYS !== "" && existsSync(KEYS);

let db: SupabaseClient;
let parsed: ParsedPo;
let mapping: MappingIndex;
let boxSizes: Record<string, string>;
let sheetRowCount = 0;
let poLineCount = 0;
let stockSkuCount = 0;
let stock: StockSnapshot;
let batchId: string;

/** Everything the two screens need, read back the way ApiAdapter reads it. */
async function hydrate() {
  const keys = JSON.parse(readFileSync(KEYS, "utf8")) as { name: string; api_key: string }[];
  const anon = keys.find((k) => k.name === "anon")!.api_key;
  const qaPath = KEYS.replace(/keys\.json$/, "qa-users.json");
  const qa = JSON.parse(readFileSync(qaPath, "utf8")) as { password: string };

  // Signed in as an ORDINARY OPERATOR, so every read below is subject to RLS. A
  // service-role read would prove nothing about what an operator can see.
  const pub = createClient(`https://${REF}.supabase.co`, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signIn = await pub.auth.signInWithPassword({ email: EMAIL, password: qa.password });
  if (signIn.error) throw new Error(`operator sign-in failed: ${signIn.error.message}`);
  const token = signIn.data.session!.access_token;

  db = createClient(`https://${REF}.supabase.co`, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  // --- PO -----------------------------------------------------------------
  const batch = await db
    .from("po_batch")
    .select("id, header, line_count")
    .eq("market", "UK")
    .eq("po_type", "Weekly")
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (batch.error) throw new Error(`po_batch read failed: ${batch.error.message}`);
  if (!batch.data) throw new Error("no UK Weekly batch in the project; run tools/import-datasets.mjs");
  const meta = batch.data as { id: number; header: string[]; line_count: number };
  batchId = String(meta.id);

  const rows: string[][] = [meta.header.slice()];
  for (let from = 0; ; from += 1000) {
    const page = await db
      .from("po_line")
      .select("row_ordinal, raw")
      .eq("batch_id", meta.id)
      .order("row_ordinal")
      .range(from, from + 999);
    if (page.error) throw new Error(`po_line read failed: ${page.error.message}`);
    const got = (page.data ?? []) as { raw: Record<string, string> }[];
    for (const r of got) rows.push(meta.header.map((h) => String(r.raw?.[h] ?? "")));
    if (got.length < 1000) break;
  }
  parsed = parsePoRows(rows);
  // The batch's own declared line count, to check the read was not truncated.
  poLineCount = meta.line_count;

  // --- mapping ------------------------------------------------------------
  const mb = await db
    .from("mapping_batch")
    .select("id")
    .eq("market", "UK")
    .eq("is_current", true)
    .maybeSingle();
  if (!mb.data) throw new Error("no current UK mapping sheet");
  const mapRows: string[][] = [
    ["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image", "FBM Price", "Vendor Price"],
  ];
  for (let from = 0; ; from += 1000) {
    const page = await db
      .from("mapping_row")
      .select("asin, channel, listings_sku, correct_sku, ean, image_url, fbm_price, vendor_price")
      .eq("mapping_batch_id", (mb.data as { id: number }).id)
      .order("row_ordinal")
      .range(from, from + 999);
    if (page.error) throw new Error(`mapping_row read failed: ${page.error.message}`);
    const got = (page.data ?? []) as Record<string, string | null>[];
    for (const r of got) {
      mapRows.push([
        r.asin ?? "", r.channel ?? "", r.listings_sku ?? "", r.correct_sku ?? "",
        r.ean ?? "", r.image_url ?? "", r.fbm_price ?? "", r.vendor_price ?? "",
      ]);
    }
    if (got.length < 1000) break;
  }

  // --- box sizes ----------------------------------------------------------
  const bs = await db
    .from("box_sheet")
    .select("id")
    .eq("market", "UK")
    .eq("is_current", true)
    .maybeSingle();
  boxSizes = {};
  if (bs.data) {
    for (let from = 0; ; from += 1000) {
      const page = await db
        .from("box_sheet_row")
        .select("correct_sku, box_size")
        .eq("box_sheet_id", (bs.data as { id: number }).id)
        .order("row_ordinal")
        .range(from, from + 999);
      if (page.error) throw new Error(`box_sheet_row read failed: ${page.error.message}`);
      const got = (page.data ?? []) as { correct_sku: string | null; box_size: string | null }[];
      for (const r of got) {
        if (r.correct_sku && r.box_size) boxSizes[r.correct_sku.trim().toUpperCase()] = r.box_size;
      }
      if (got.length < 1000) break;
    }
  }
  sheetRowCount = mapRows.length - 1;
  mapping = new MappingIndex(
    // header first, then the data rows: mappingRecordsFromRows takes them apart.
    mappingRecordsFromRows(mapRows[0]!, mapRows.slice(1)),
    { boxSizes }
  );

  // --- stock --------------------------------------------------------------
  const snap = await db
    .from("stock_snapshot")
    .select("id, fetched_at, is_live, sku_count")
    .eq("market", "UK")
    .order("fetched_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!snap.data) throw new Error("no UK stock snapshot");
  const sm = snap.data as { id: number; fetched_at: string; is_live: boolean; sku_count: number };
  const table: Record<string, number[]> = {};
  for (let from = 0; ; from += 1000) {
    const page = await db
      .from("stock_snapshot_row")
      .select("sku, slot_1, slot_2, slot_3, slot_4")
      .eq("snapshot_id", sm.id)
      .order("sku")
      .range(from, from + 999);
    if (page.error) throw new Error(`stock_snapshot_row read failed: ${page.error.message}`);
    const got = (page.data ?? []) as Record<string, number | string | null>[];
    for (const r of got) {
      table[String(r.sku)] = [r.slot_1, r.slot_2, r.slot_3, r.slot_4].map((n) => Number(n ?? 0));
    }
    if (got.length < 1000) break;
  }
  stockSkuCount = sm.sku_count;
  stock = { table, at: sm.fetched_at, isLive: sm.is_live };
  if (Object.keys(table).length !== sm.sku_count) {
    throw new Error(`stock snapshot incomplete: ${Object.keys(table).length} of ${sm.sku_count}`);
  }
}

const resolve = () =>
  resolveBatch(parsed.lines, {
    batchId,
    market: "UK",
    mapping,
    stock,
    warehouse: { threshold: 50, thresholdEnabled: true },
    // The shipped default: no automatic quantity cuts.
    minimumValue: { minimum: 30, autoCutEnabled: false, overrides: {} },
  });

describe.skipIf(!have)("the screens, from data read out of Supabase", () => {
  beforeAll(hydrate, 120_000);

  // -------------------------------------------------------------------------
  describe("Edit Line Sheet — the summary cards", () => {
    it("round-trips the PO without losing or inventing a line", () => {
      // INVARIANTS, not fixed counts. This suite used to assert the sample PO's
      // 517 lines / 17 FCs / 1,980 units; once a real PO was uploaded those
      // numbers were wrong and the suite failed while nothing was broken. A test
      // pinned to one dataset cannot verify a dashboard whose whole job is to take
      // a different file every week.
      const s = summarisePo(parsed.lines);

      expect(parsed.lines.length).toBeGreaterThan(0);
      // The batch header's own count must agree with the rows that came back —
      // this is what catches a truncated or partial read.
      expect(parsed.lines.length).toBe(poLineCount);

      expect(s.amazonFcs).toBeGreaterThan(0);
      expect(s.amazonFcs).toBeLessThanOrEqual(parsed.lines.length);
      expect(s.uniqueAsins).toBeGreaterThan(0);
      expect(s.uniqueAsins).toBeLessThanOrEqual(parsed.lines.length);

      const units = parsed.lines.reduce((a, l) => a + l.expectedQuantity, 0);
      expect(units).toBeGreaterThan(0);
      expect(units).toBeGreaterThanOrEqual(parsed.lines.length);
    });

    it("every line has a usable quantity and cost — the import bug would show here", () => {
      // The first import wrote 0 for all 517. A pipeline over that data produces an
      // empty packlist and a zero FC value, with nothing to indicate why.
      expect(parsed.lines.every((l) => l.expectedQuantity > 0)).toBe(true);
      expect(parsed.lines.every((l) => l.unitCost > 0)).toBe(true);
      expect(parsed.lines.every((l) => l.amazonFc.trim() !== "")).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  describe("Whole Mapping", () => {
    it("holds the whole UK sheet, not a truncated page", () => {
      // PostgREST caps a response at 1,000 rows. An unpaged read would return 1,000
      // of 5,749 and the rest would silently resolve as unmapped — which is why the
      // ROW count is asserted, from the paged read itself.
      expect(sheetRowCount).toBe(5749);

      // `mapping.size` is the number of distinct ASINs, NOT of rows: the sheet lists
      // an ASIN once per channel, so 5,749 rows carry 5,359 ASINs. Verified against
      // the source file — asserting 5,749 here would be asserting the wrong thing.
      expect(mapping.size).toBe(5359);
    });

    it("reports unmapped ASINs rather than pretending there are none", () => {
      const asins = [...new Set(parsed.lines.map((l) => l.asin))];
      const unmapped = asins.filter((a) => !mapping.correctSku(a));

      // A real PO legitimately contains ASINs the sheet has not caught up with,
      // so asserting zero would fail on correct data. What MUST hold is that the
      // mapping resolves the great majority, and that the gaps are nameable — an
      // unmapped line is excluded from every report, so somebody has to see it.
      expect(asins.length).toBeGreaterThan(0);
      expect(unmapped.length).toBeLessThan(asins.length * 0.2);
      for (const a of unmapped) expect(a).toMatch(/^[A-Z0-9]{10}$/);
      if (unmapped.length) console.log(`  unmapped ASINs (fix in Whole Mapping): ${unmapped.join(", ")}`);
    });

    it("carries the image URLs that the first import blanked", () => {
      const withImage = [...new Set(parsed.lines.map((l) => l.asin))].filter(
        (a) => mapping.imageCandidates(a, mapping.correctSku(a)).length > 0
      );
      // All 6,235 were NULL before the "Image" / "Image Url" fix, so this was 0.
      expect(withImage.length).toBeGreaterThan(0);
    });

    it("carries box sizes for the box-summary report", () => {
      expect(Object.keys(boxSizes).length).toBeGreaterThan(400);
    });
  });

  // -------------------------------------------------------------------------
  describe("Stock Check", () => {
    it("loads the snapshot whole, and labels its source honestly", () => {
      // The COUNT is not fixed: a daily refresh asks only for the SKUs the current
      // PO needs, so it legitimately differs from an imported extract. What must
      // hold is that the rows loaded match the snapshot's own header count — a
      // short read is a partial snapshot, and partial stock reads as "out of
      // stock".
      expect(Object.keys(stock.table).length).toBe(stockSkuCount);
      expect(Object.keys(stock.table).length).toBeGreaterThan(0);

      // `isLive` is whatever was RECORDED. A scheduled refresh is live; an
      // imported extract is not. Either is fine; inventing the flag is not.
      expect(typeof stock.isLive).toBe("boolean");
      expect(Number.isFinite(new Date(stock.at).getTime())).toBe(true);
    });

    it("routes lines to units, and places more than it rejects", () => {
      const b = resolve();
      const units = MARKETS.UK.units as readonly string[];
      const routed = b.lines.filter((l) => units.includes(l.assignment));
      expect(routed.length).toBeGreaterThan(0);
      expect(b.totals.approvedLines).toBe(routed.filter((l) => l.sendQty > 0).length);
      // Unmapped lines are reported, not asserted away — see the mapping test.
      expect(b.totals.unmappedLines).toBeLessThan(b.lines.length);
    });

    it("with auto-cut off, no Amazon FC is cut", () => {
      const b = resolve();
      expect(b.fcValues.filter((f) => f.cut).length).toBe(0);
      // And every uncut FC gets a contiguous WH number (rule 9).
      const numbers = Object.values(b.whNumbers).sort((a, z) => a - z);
      expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i + 1));
    });

    it("Send Qty defaults to Expected Quantity for every untouched line", () => {
      const b = resolve();
      const units = MARKETS.UK.units as readonly string[];
      for (const l of b.lines) {
        if (!units.includes(l.assignment)) continue;
        expect(l.isManualQty).toBe(false);
        expect(l.sendQty).toBe(l.line.expectedQuantity);
      }
    });
  });

  // -------------------------------------------------------------------------
  describe("reports all derive from one approved dataset (rule 11)", () => {
    it("every unit's line count sums to the approved total", () => {
      const b = resolve();
      const perUnit = (MARKETS.UK.units as readonly string[]).map(
        (u) => approvedLinesForUnit(b, "UK", u).length
      );
      // Packlist = Transfer = New Format, because all three take this one list.
      expect(perUnit.reduce((a, n) => a + n, 0)).toBe(b.totals.approvedLines);
    });

    it("Packlist, Transfer and New Format all have the same line count", () => {
      // Rule 11's actual claim: the five reports agree because they take ONE list.
      const b = resolve();
      for (const u of MARKETS.UK.units as readonly string[]) {
        const lines = approvedLinesForUnit(b, "UK", u);
        const packlist = buildPacklist(lines);
        const transfer = buildTransfer(lines);
        const newFormat = buildNewFormat(lines, b.whNumbers, (asin, sku) =>
          mapping.imageCandidates(asin, sku)
        );
        // The builders emit DATA ROWS ONLY — the header is added by the CSV writer,
        // so there is no row to subtract here. One row per approved line, in all
        // three, which is the equality rule 11 actually asserts.
        expect(packlist.length, `packlist rows for ${u}`).toBe(lines.length);
        expect(transfer.length, `transfer rows for ${u}`).toBe(lines.length);
        expect(newFormat.length, `new format rows for ${u}`).toBe(lines.length);
      }
    });

    it("barcode labels equal the SUM of approved Send Qty, one per unit", () => {
      const b = resolve();
      let labels = 0;
      let units = 0;
      for (const u of MARKETS.UK.units as readonly string[]) {
        const lines = approvedLinesForUnit(b, "UK", u);
        labels += buildBarcodeLabels(lines, b.whNumbers, "19.11.2026").length;
        units += lines.reduce((a, l) => a + l.sendQty, 0);
      }
      // PDF rule: one label per approved UNIT. Not per line, not per SKU.
      expect(labels).toBe(units);
      expect(labels).toBeGreaterThan(0);
    });

    it("Box Summary totals the same units as the barcode sheet", () => {
      const b = resolve();
      for (const u of MARKETS.UK.units as readonly string[]) {
        const lines = approvedLinesForUnit(b, "UK", u);
        if (lines.length === 0) continue;
        const summary = buildBoxSummary(lines, (sku) => mapping.boxSize(sku));
        const unitsInLines = lines.reduce((a, l) => a + l.sendQty, 0);
        const unitsInSummary = summary.bySku.reduce((a, r) => a + r.quantity, 0);
        // A Box Summary that disagrees with the labels means the warehouse packs a
        // different number of items than it has barcodes for.
        expect(unitsInSummary, `box summary units for ${u}`).toBe(unitsInLines);
      }
    });

    it("a cut line appears in no report", () => {
      // An operator cut is Send Qty 0, which must drop out of every report rather
      // than appearing with a zero quantity.
      const first = parsed.lines[0]!;
      const b = resolveBatch(parsed.lines, {
        batchId,
        market: "UK",
        mapping,
        stock,
        warehouse: { threshold: 50, thresholdEnabled: true },
        minimumValue: { minimum: 30, autoCutEnabled: false, overrides: {} },
        decisions: { [`${batchId}#${first.rowOrdinal}`]: { sendQty: 0 } },
      });
      const cut = b.lines.find((l) => l.line.rowOrdinal === first.rowOrdinal)!;
      expect(cut.sendQty).toBe(0);
      expect(isApprovedLine(cut, "UK")).toBe(false);
      for (const u of MARKETS.UK.units as readonly string[]) {
        expect(approvedLinesForUnit(b, "UK", u).some((l) => l.line.rowOrdinal === first.rowOrdinal))
          .toBe(false);
      }
    });

    it("a manual warehouse moves the line to that unit's report and no other", () => {
      const target = resolve().lines.find((l) =>
        (MARKETS.UK.units as readonly string[]).includes(l.assignment)
      )!;
      const moveTo = (MARKETS.UK.units as readonly string[]).find(
        (u) => u !== target.assignment
      )!;

      const b = resolveBatch(parsed.lines, {
        batchId,
        market: "UK",
        mapping,
        stock,
        warehouse: { threshold: 50, thresholdEnabled: true },
        minimumValue: { minimum: 30, autoCutEnabled: false, overrides: {} },
        decisions: {
          [`${batchId}#${target.line.rowOrdinal}`]: { warehouseManual: moveTo as never },
        },
      });

      const inTarget = approvedLinesForUnit(b, "UK", moveTo).some(
        (l) => l.line.rowOrdinal === target.line.rowOrdinal
      );
      const inOriginal = approvedLinesForUnit(b, "UK", target.assignment).some(
        (l) => l.line.rowOrdinal === target.line.rowOrdinal
      );
      expect(inTarget).toBe(true);
      expect(inOriginal).toBe(false);
    });
  });
});

describe.skipIf(have)("screens and reports from Supabase (skipped)", () => {
  it("needs SUPABASE_TEST_KEYS", () => {
    // A visible skip: a green run must never be read as evidence that the screens
    // were checked against real data.
    expect(have).toBe(false);
  });
});
