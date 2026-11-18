/**
 * @vitest-environment jsdom
 */
/**
 * REPORT ARTEFACTS — generates the real six outputs and inspects their contents.
 *
 * The app tests prove the counts on screen; this proves the files themselves. Row
 * data is checked against the Phase 2 golden baseline recorded from the ORIGINAL
 * dashboard, so a regression in the generated artefact fails here.
 */
import { describe, it, expect, beforeAll } from "vitest";
import Papa from "papaparse";
import JSZip from "jszip";
import { sortByAmazonFc } from "@domain/po/parser.js";
import { resolveBatch, approvedLinesForUnit, type ResolvedBatch } from "@domain/decisions/resolve.js";
import {
  buildBarcodeLabels,
  PACKLIST_HEADER,
  TRANSFER_HEADER,
} from "@domain/reports/builders.js";
import { loadBaseline, loadMappingIndex, loadStock, loadUkPo } from "../support/fixtures.js";
import {
  allFilesZip,
  barcodePdf,
  boxSummaryCsv,
  newFormatHtml,
  packlistCsv,
  transferCsv,
  type ReportContext,
} from "../../app/src/reports/generate.js";
import type { MappingIndex } from "@domain/mapping/mapping-index.js";

/**
 * jsdom's Blob implementation does not expose arrayBuffer() here, so bytes are read
 * through FileReader, which it does support. Keeps the assertions on real PDF bytes
 * rather than trusting the generator.
 */
function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(new Uint8Array(fr.result as ArrayBuffer));
    fr.onerror = () => reject(fr.error ?? new Error("FileReader failed"));
    fr.readAsArrayBuffer(blob);
  });
}

const baseline = loadBaseline();
let batch: ResolvedBatch;
let mapping: MappingIndex;

function ctx(unit: string, over: Partial<ReportContext> = {}): ReportContext {
  return {
    batch,
    market: "UK",
    poType: "Weekly",
    unit,
    mapping,
    poFilter: "",
    fcFilter: "",
    barcodeDateIso: "2026-11-06",
    nfStartIso: "2026-09-14",
    nfEndIso: "2026-09-14",
    ...over,
  };
}

beforeAll(() => {
  mapping = loadMappingIndex("uk");
  batch = resolveBatch(sortByAmazonFc(loadUkPo().lines), {
    batchId: "rep",
    market: "UK",
    mapping,
    stock: loadStock("uk"),
    warehouse: { threshold: 50, thresholdEnabled: true },
    minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
  });
});

const UNITS = ["F2&F3", "Unit 3", "Unit 4"] as const;

describe("Packlist CSV", () => {
  it("has the PDF S8 header and the baseline's exact rows, for every unit", () => {
    for (const unit of UNITS) {
      const r = packlistCsv(ctx(unit));
      const parsed = Papa.parse<string[]>(r.csv.trim(), { skipEmptyLines: true });
      const [header, ...rows] = parsed.data;
      expect(header, unit).toEqual([...PACKLIST_HEADER]);
      expect(rows.length, unit).toBe(baseline.units[unit]!.packlist.count);
      // Byte-for-byte against what the ORIGINAL dashboard produced.
      expect(rows, unit).toEqual(baseline.units[unit]!.packlist.rows.map((x) => x.map(String)));
    }
  });

  it("is named exactly as PDF S8 specifies", () => {
    const r = packlistCsv(ctx("Unit 3"));
    expect(r.filename).toMatch(/^Packlist_UK_Weekly_Unit3_\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it("splits the FC into two address lines", () => {
    const r = packlistCsv(ctx("Unit 3"));
    const rows = Papa.parse<string[]>(r.csv.trim(), { skipEmptyLines: true }).data.slice(1);
    const withComma = rows.find((x) => (x[4] ?? "").includes(" - "));
    expect(withComma).toBeTruthy();
    // line1 keeps "CODE - Town"; line2 holds the remainder.
    expect(withComma![4]).toMatch(/^[A-Z0-9]+ - /);
    expect(withComma![4]).not.toContain(",");
  });

  it("respects the Amazon-FC filter (PDF S6: exports follow the filters)", () => {
    const all = packlistCsv(ctx("Unit 3")).count;
    const one = packlistCsv(ctx("Unit 3", { fcFilter: "EMA1" })).count;
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThan(all);
  });
});

describe("Warehouse Transfer CSV", () => {
  it("has the PDF S8 header and the baseline's exact rows", () => {
    for (const unit of UNITS) {
      const r = transferCsv(ctx(unit));
      const parsed = Papa.parse<string[]>(r.csv.trim(), { skipEmptyLines: true });
      const [header, ...rows] = parsed.data;
      expect(header, unit).toEqual([...TRANSFER_HEADER]);
      expect(rows, unit).toEqual(baseline.units[unit]!.transfer.rows.map((x) => x.map(String)));
    }
  });

  it("column 6 is labelled 'Quantity Requested' but carries Send Qty", () => {
    const r = transferCsv(ctx("Unit 3"));
    const rows = Papa.parse<string[]>(r.csv.trim(), { skipEmptyLines: true }).data;
    expect(rows[0]![5]).toBe("Quantity Requested");
    const lines = approvedLinesForUnit(batch, "UK", "Unit 3");
    expect(rows[1]![5]).toBe(String(lines[0]!.sendQty));
  });
});

describe("Barcode PDF", () => {
  it("produces a real PDF, one label per unit shipped", async () => {
    const r = await barcodePdf(ctx("Unit 4"));
    expect(r.count).toBe(baseline.units["Unit 4"]!.barcode.count);
    expect(r.blob.type).toBe("application/pdf");
    const bytes = await blobBytes(r.blob);
    // PDF magic number.
    expect(String.fromCharCode(...bytes.subarray(0, 5))).toBe("%PDF-");
    expect(bytes.byteLength).toBeGreaterThan(1000);
  });

  it("paginates at 27 labels per page", async () => {
    const r = await barcodePdf(ctx("Unit 4"));
    const text = new TextDecoder("latin1").decode(await blobBytes(r.blob));
    const pageCount = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pageCount).toBe(Math.ceil(r.count / 27));
    // 113 labels for Unit 4 -> 5 pages.
    expect(r.count).toBe(113);
    expect(pageCount).toBe(5);
  });

  it("carries the operator's label date and WH number on every label", () => {
    // The PDF stream is compressed, so its text is not greppable. The date reaches the
    // page through buildBarcodeLabels, so that is what is asserted -- rather than
    // pretending to read compressed bytes.
    const labels = buildBarcodeLabels(
      approvedLinesForUnit(batch, "UK", "Unit 4"),
      batch.whNumbers,
      "06.11.2026"
    );
    expect(labels.length).toBe(113);
    for (const l of labels) {
      expect(l.whLabel).toMatch(/^WH \d{2} - 06\.11\.2026$/);
    }
    // And the first page label is "1 / 5" for 113 labels at 27 per page.
    expect(labels[0]!.pageLabel).toBe("1 / 5");
    expect(labels[labels.length - 1]!.pageLabel).toBe("5 / 5");
  });

  it("names the file with the label date, not today's date", async () => {
    const r = await barcodePdf(ctx("Unit 4", { barcodeDateIso: "2026-11-06" }));
    expect(r.filename).toContain("06-11-2026");
  });

  it("still produces a valid PDF when a unit has no approved lines", async () => {
    const r = await barcodePdf(ctx("Unit 4", { fcFilter: "NOSUCHFC" }));
    expect(r.count).toBe(0);
    const bytes = await blobBytes(r.blob);
    expect(String.fromCharCode(...bytes.subarray(0, 5))).toBe("%PDF-");
  });
});

describe("New Format HTML", () => {
  it("renders one row per approved line with the PDF's header totals", () => {
    for (const unit of UNITS) {
      const r = newFormatHtml(ctx(unit));
      const b = baseline.units[unit]!;
      expect(r.count, unit).toBe(b.newFormat.count);
      const rowCount = (r.html.match(/<tr(?: class="whstart")?><td class="wh">/g) ?? []).length;
      expect(rowCount, unit).toBe(b.newFormat.count);
      expect(r.html).toContain(`<b>${b.newFormat.totals.lines}</b><span>LINE ITEMS</span>`);
      expect(r.html).toContain(`<b>${b.newFormat.totals.units}</b><span>TOTAL UNITS</span>`);
      expect(r.html).toContain(`<b>${b.newFormat.totals.wh}</b><span>WH NO'S</span>`);
    }
  });

  it("shows dates as MM/DD/YYYY (PDF S8)", () => {
    const r = newFormatHtml(ctx("Unit 3", { nfStartIso: "2026-09-14", nfEndIso: "2026-09-20" }));
    expect(r.html).toContain("<span>09/14/2026</span>");
    expect(r.html).toContain("<span>09/20/2026</span>");
  });

  it("applies the four row-height bands", () => {
    const r = newFormatHtml(ctx("Unit 3"));
    // Every row height must be one of the four documented values.
    const heights = [...r.html.matchAll(/class="box" style="height:(\d+)px"/g)].map((m) =>
      Number(m[1])
    );
    expect(heights.length).toBeGreaterThan(0);
    for (const h of heights) expect([50, 88, 132, 176]).toContain(h);
  });

  it("puts the WH number only on a warehouse's first row, and a separator between", () => {
    const r = newFormatHtml(ctx("Unit 3"));
    const whCells = [...r.html.matchAll(/<td class="wh">([^<]*)<\/td>/g)].map((m) => m[1] ?? "");
    const numbered = whCells.filter((v) => v !== "");
    // One numbered row per distinct Amazon FC in the unit.
    const fcs = new Set(
      approvedLinesForUnit(batch, "UK", "Unit 3").map((l) =>
        l.line.amazonFc.split(" - ")[0]!.trim().toUpperCase()
      )
    );
    expect(numbered.length).toBe(fcs.size);
    // Separators appear between warehouses, so one fewer than the warehouse count.
    const separators = (r.html.match(/<tr class="whstart">/g) ?? []).length;
    expect(separators).toBe(fcs.size - 1);
  });

  it("escapes HTML in operator-visible values", () => {
    const r = newFormatHtml(ctx("Unit 3"));
    expect(r.html).not.toMatch(/<td class="sku">[^<]*<script/i);
  });
});

describe("Box Summary CSV", () => {
  it("downloads Box size and Units only (PDF S8)", () => {
    const r = boxSummaryCsv(ctx("F2&F3"));
    const rows = Papa.parse<string[]>(r.csv.trim(), { skipEmptyLines: true }).data;
    expect(rows[0]).toEqual(["Box size", "Units"]);
    for (const row of rows.slice(1)) expect(row).toHaveLength(2);
  });

  it("its unit total reconciles with the Packlist's Send Qty total", () => {
    const pl = packlistCsv(ctx("F2&F3"));
    const plRows = Papa.parse<string[]>(pl.csv.trim(), { skipEmptyLines: true }).data.slice(1);
    const plUnits = plRows.reduce((a, r) => a + Number(r[3] ?? 0), 0);

    const bs = boxSummaryCsv(ctx("F2&F3"));
    const bsRows = Papa.parse<string[]>(bs.csv.trim(), { skipEmptyLines: true }).data.slice(1);
    const bsUnits = bsRows.reduce((a, r) => a + Number(r[1] ?? 0), 0);

    expect(bsUnits).toBe(plUnits);
    expect(plUnits).toBe(baseline.units["F2&F3"]!.barcode.count);
  });
});

describe("ZIP of all four files", () => {
  it("contains exactly the four unit files", async () => {
    const z = await allFilesZip(ctx("Unit 3"), { splitByFc: false });
    expect(z.folders).toBe(0);
    const zip = await JSZip.loadAsync(z.blob);
    const names = Object.keys(zip.files).sort();
    expect(names).toHaveLength(4);
    expect(names.filter((n) => n.startsWith("Packlist_"))).toHaveLength(1);
    expect(names.filter((n) => n.startsWith("Warehouse_Transfer_"))).toHaveLength(1);
    expect(names.filter((n) => n.startsWith("Barcode_"))).toHaveLength(1);
    expect(names.filter((n) => n.startsWith("New_Format_"))).toHaveLength(1);
    expect(z.filename).toMatch(/^All_Files_UK_Weekly_Unit3_\d{4}-\d{2}-\d{2}\.zip$/);
  });

  it("the zipped Packlist matches the standalone one", async () => {
    const z = await allFilesZip(ctx("Unit 3"), { splitByFc: false });
    const zip = await JSZip.loadAsync(z.blob);
    const entry = Object.keys(zip.files).find((n) => n.startsWith("Packlist_"))!;
    const text = (await zip.files[entry]!.async("string")).replace(/^﻿/, "");
    expect(text.trim()).toBe(packlistCsv(ctx("Unit 3")).csv.trim());
  });

  it("splits into one folder per Amazon warehouse, named WH01_CODE (PDF S8)", async () => {
    const z = await allFilesZip(ctx("Unit 3"), { splitByFc: true });
    expect(z.folders).toBeGreaterThan(1);
    const zip = await JSZip.loadAsync(z.blob);
    const folders = [...new Set(Object.keys(zip.files).map((n) => n.split("/")[0]))].filter(
      (n) => n && !n.includes(".")
    );
    expect(folders.length).toBe(z.folders);
    for (const f of folders) expect(f).toMatch(/^WH\d{2}_[A-Z0-9]+$/);
    // Four files inside each folder.
    for (const f of folders) {
      const inside = Object.keys(zip.files).filter((n) => n.startsWith(`${f}/`) && !n.endsWith("/"));
      expect(inside, f).toHaveLength(4);
    }
  });

  it("the per-warehouse Packlist line counts sum to the unit's total", async () => {
    const z = await allFilesZip(ctx("Unit 3"), { splitByFc: true });
    const zip = await JSZip.loadAsync(z.blob);
    let total = 0;
    for (const [n, file] of Object.entries(zip.files)) {
      if (!n.includes("/Packlist_")) continue;
      const text = (await file.async("string")).replace(/^﻿/, "").trim();
      total += Papa.parse<string[]>(text, { skipEmptyLines: true }).data.length - 1;
    }
    expect(total).toBe(baseline.units["Unit 3"]!.packlist.count);
  });
});

describe("rule 11 across the generated artefacts", () => {
  it("Packlist = Transfer = New Format lines, and labels = SUM(Send Qty)", async () => {
    for (const unit of UNITS) {
      const c = ctx(unit);
      const pl = packlistCsv(c).count;
      const tr = transferCsv(c).count;
      const nf = newFormatHtml(c).count;
      const bc = await barcodePdf(c);
      const sendSum = approvedLinesForUnit(batch, "UK", unit).reduce((a, r) => a + r.sendQty, 0);

      expect(pl, unit).toBe(tr);
      expect(tr, unit).toBe(nf);
      expect(bc.count, unit).toBe(sendSum);
      expect(pl, unit).toBe(baseline.units[unit]!.unitLines);
    }
  });

  it("a cut Amazon FC is excluded from every artefact", async () => {
    // Cut EMA1 by hand; it is the largest FC in this PO (136 lines).
    const cut = resolveBatch(sortByAmazonFc(loadUkPo().lines), {
      batchId: "rep",
      market: "UK",
      mapping,
      stock: loadStock("uk"),
      warehouse: { threshold: 50, thresholdEnabled: true },
      minimumValue: { minimum: 30, autoCutEnabled: true, overrides: { EMA1: "cut" } },
    });
    expect(cut.cutFcCodes.has("EMA1")).toBe(true);
    // A cut FC gets no WH number, and the rest stay contiguous.
    expect(cut.whNumbers["EMA1"]).toBeUndefined();
    expect(Object.values(cut.whNumbers).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 16 }, (_, i) => i + 1)
    );

    const c: ReportContext = { ...ctx("Unit 3"), batch: cut };
    expect(packlistCsv(c).csv).not.toContain("EMA1");
    expect(transferCsv(c).csv).not.toContain("EMA1");
    expect(newFormatHtml(c).html).not.toContain("EMA1");
    // And fewer lines than before the cut.
    expect(packlistCsv(c).count).toBeLessThan(baseline.units["Unit 3"]!.packlist.count);
  });
});
