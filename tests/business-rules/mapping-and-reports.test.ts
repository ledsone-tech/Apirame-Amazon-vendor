/**
 * TASK 4  — SKU mapping, manual corrections, EAN / image / box-size selection
 * TASK 10 — report column contracts, filenames, barcode geometry, row-height bands
 */
import { describe, it, expect } from "vitest";
import { MappingIndex, normaliseImageUrl, mappingRecordsFromRows } from "../../src/domain/mapping/mapping-index.js";
import { splitCombo, mainComponent } from "../../src/domain/mapping/sku.js";
import { stockQuerySkus, rejectedStockQuerySkus, resolveStock, totalPieces } from "../../src/domain/inventory/stock.js";
import {
  encodeEan13,
  ean13CheckDigit,
  labelSizeMm,
  BARCODE_LAYOUT,
  barcodePageCount,
  barcodePageLabel,
} from "../../src/domain/reports/barcode.js";
import {
  newFormatRowHeight,
  newFormatRowBand,
  reportFilename,
  bulkZipFolder,
  boxSummaryDownloadRows,
  buildBoxSummary,
  buildNewFormat,
  PACKLIST_HEADER,
  TRANSFER_HEADER,
  NEW_FORMAT_HEADER,
} from "../../src/domain/reports/builders.js";
import { loadMappingIndex, loadMappingSheet, loadBoxSizes, loadUkPo } from "../support/fixtures.js";
import type { MappingRecord, ResolvedLine, PoLine } from "../../src/domain/types.js";

const rec = (o: Partial<MappingRecord> & { asin: string }): MappingRecord => ({
  channel: "LEDSone",
  listingsSku: "",
  correctSku: "",
  ean: "",
  imageUrl: "",
  fbmPrice: "",
  vendorPrice: "",
  ...o,
});

describe("TASK 4 — ASIN to Correct SKU", () => {
  it("maps a single SKU", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "ENC2971" })]);
    expect(m.correctSku("B01")).toBe("ENC2971");
    expect(m.isMapped("B01")).toBe(true);
  });

  it("returns '' and isMapped false for a missing mapping", () => {
    const m = new MappingIndex([]);
    expect(m.correctSku("B99")).toBe("");
    expect(m.isMapped("B99")).toBe(false);
  });

  it("lists PO ASINs that are absent from the mapping", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "A" })]);
    expect(m.missingAsins(["B01", "B02", "B03", "B02"])).toEqual(["B02", "B03"]);
  });

  it("FIRST non-empty Correct SKU wins (load-order dependent, as ported)", () => {
    const m = new MappingIndex([
      rec({ asin: "B01", correctSku: "" }),
      rec({ asin: "B01", correctSku: "FIRST" }),
      rec({ asin: "B01", correctSku: "SECOND" }),
    ]);
    expect(m.correctSku("B01")).toBe("FIRST");
  });

  it("trims surrounding whitespace on the ASIN key", () => {
    const m = new MappingIndex([rec({ asin: "  B01  ", correctSku: "A" })]);
    expect(m.correctSku("B01")).toBe("A");
    expect(m.correctSku(" B01 ")).toBe("A");
  });

  it("selects the EAN per ASIN", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "A", ean: "5060998962044" })]);
    expect(m.ean("B01")).toBe("5060998962044");
  });

  it("every one of the real PO's 297 ASINs resolves", () => {
    const m = loadMappingIndex("uk");
    const po = loadUkPo();
    expect(m.missingAsins(po.lines.map((l) => l.asin))).toEqual([]);
    expect(m.size).toBe(5360);
  });
});

describe("TASK 4 — manual mapping corrections", () => {
  const base = [rec({ asin: "B01", correctSku: "OLD", ean: "1", imageUrl: "https://a/old.jpg" })];

  it("an override replaces the Correct SKU without mutating the sheet", () => {
    const m = new MappingIndex(base, { overrides: { B01: { correctSku: "NEW" } } });
    expect(m.correctSku("B01")).toBe("NEW");
    // The uploaded record is untouched, so re-uploading the sheet is non-destructive.
    expect(base[0]!.correctSku).toBe("OLD");
  });

  it("an override can replace the EAN and the image independently", () => {
    const m = new MappingIndex(base, {
      overrides: { B01: { ean: "5060998963201", imageUrl: "https://b/new.jpg" } },
    });
    expect(m.correctSku("B01")).toBe("OLD"); // untouched
    expect(m.ean("B01")).toBe("5060998963201");
    expect(m.imageCandidates("B01", "OLD")[0]).toBe("https://b/new.jpg");
  });

  it("an override image takes PRECEDENCE over the sheet image", () => {
    const m = new MappingIndex(base, { overrides: { B01: { imageUrl: "https://b/new.jpg" } } });
    const cands = m.imageCandidates("B01", "OLD");
    expect(cands[0]).toBe("https://b/new.jpg");
    expect(cands).toContain("https://a/old.jpg"); // the old one remains as a fallback
  });

  it("an added mapping covers an ASIN absent from the sheet entirely", () => {
    const m = new MappingIndex(base, {
      overrides: { B99: { correctSku: "ADDED", isAdded: true } as never },
    });
    expect(m.correctSku("B99")).toBe("ADDED");
    expect(m.overriddenAsins.has("B99")).toBe(true);
  });

  it("an empty override string does NOT blank an existing value", () => {
    const m = new MappingIndex(base, { overrides: { B01: { correctSku: "   " } } });
    expect(m.correctSku("B01")).toBe("OLD");
  });
});

describe("TASK 4 — image selection (PDF S8 precedence)", () => {
  it("prefers the mapping image, then the Correct SKU's image, then the DB image", () => {
    const m = new MappingIndex(
      [
        rec({ asin: "B01", correctSku: "SKU1", imageUrl: "https://map/asin.jpg" }),
        rec({ asin: "B02", correctSku: "SKU1", imageUrl: "https://map/sku.jpg" }),
      ],
      { dbImages: { SKU1: "https://db/sku1.jpg" } }
    );
    expect(m.imageCandidates("B01", "SKU1")).toEqual([
      "https://map/asin.jpg",
      "https://map/sku.jpg",
      "https://db/sku1.jpg",
    ]);
  });

  it("falls back to the DB image when the mapping has none", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "SKU1" })], {
      dbImages: { SKU1: "https://db/sku1.jpg" },
    });
    expect(m.imageCandidates("B01", "SKU1")).toEqual(["https://db/sku1.jpg"]);
  });

  it("returns an empty list when no image exists anywhere", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "SKU1" })]);
    expect(m.imageCandidates("B01", "SKU1")).toEqual([]);
  });

  it("de-duplicates candidates", () => {
    const m = new MappingIndex([rec({ asin: "B01", correctSku: "SKU1", imageUrl: "https://x/a.jpg" })], {
      dbImages: { SKU1: "https://x/a.jpg" },
    });
    expect(m.imageCandidates("B01", "SKU1")).toEqual(["https://x/a.jpg"]);
  });

  it("normalises URLs exactly as the original does", () => {
    expect(normaliseImageUrl("http://a/b.jpg")).toBe("https://a/b.jpg");
    expect(normaliseImageUrl("https://m.media-amazon.com/images/I/41x._SS60_.jpg")).toBe(
      "https://m.media-amazon.com/images/I/41x._SL200_.jpg"
    );
    expect(normaliseImageUrl("not-a-url")).toBeNull();
    expect(normaliseImageUrl("")).toBeNull();
    expect(normaliseImageUrl(undefined)).toBeNull();
  });
});

describe("TASK 4 — box size lookup", () => {
  it("reads the box size for a Correct SKU, case-insensitively", () => {
    const m = new MappingIndex([], { boxSizes: { SKU1: "c8box (12*12*6 in)" } });
    expect(m.boxSize("SKU1")).toBe("c8box (12*12*6 in)");
    expect(m.boxSize("sku1")).toBe("c8box (12*12*6 in)");
    expect(m.boxSize(" SKU1 ")).toBe("c8box (12*12*6 in)");
  });

  it("an operator box override wins over the sheet", () => {
    const m = new MappingIndex([], {
      boxSizes: { SKU1: "Cray bag" },
      boxOverrides: { SKU1: "c8box (12*12*6 in)" },
    });
    expect(m.boxSize("SKU1")).toBe("c8box (12*12*6 in)");
  });

  it("returns '' for an unknown SKU", () => {
    expect(new MappingIndex([]).boxSize("NOPE")).toBe("");
  });

  it("the real Box Details sheet yields box sizes for real SKUs", () => {
    const sizes = loadBoxSizes();
    // 1,401 Box Details rows yield 427 distinct Correct SKUs that actually carry a
    // box size; the rest are blank. Pinned so a shrinking sheet is noticed.
    expect(Object.keys(sizes).length).toBe(427);
    const m = loadMappingIndex("uk");
    const withBox = loadUkPo()
      .lines.map((l) => m.boxSize(m.correctSku(l.asin)))
      .filter(Boolean);
    expect(withBox.length).toBeGreaterThan(0);
  });
});

describe("TASK 4 — combo and whitespace edge cases", () => {
  it("splits on '+' and trims each component", () => {
    expect(splitCombo(" A + B ")).toEqual(["A", "B"]);
    expect(splitCombo("A+B+C")).toEqual(["A", "B", "C"]);
  });

  it("drops empty segments from malformed input", () => {
    expect(splitCombo("A++B")).toEqual(["A", "B"]);
    expect(splitCombo("+A+")).toEqual(["A"]);
  });

  it("an empty SKU yields no components and no main", () => {
    expect(splitCombo("")).toEqual([]);
    expect(splitCombo("   ")).toEqual([]);
    expect(mainComponent([])).toBeUndefined();
  });

  it("repeated components are preserved (not de-duplicated)", () => {
    expect(splitCombo("A+A")).toEqual(["A", "A"]);
  });

  it("main-component matching is case-insensitive", () => {
    expect(mainComponent(["rpr", "lsa"])).toBe("lsa");
    expect(mainComponent(["rpr", "wca"])).toBe("wca");
  });

  it("stockQuerySkus de-duplicates and upper-cases; rejects nothing in real data", () => {
    expect(stockQuerySkus(["a+b", "A+B"]).sort()).toEqual(["A", "B"]);
    const m = loadMappingIndex("uk");
    const skus = loadUkPo().lines.map((l) => m.correctSku(l.asin));
    expect(rejectedStockQuerySkus(skus)).toEqual([]);
    expect(stockQuerySkus(skus).length).toBe(328);
  });

  it("stockQuerySkus REJECTS values with characters the SQL guard disallows", () => {
    // Note "A+VALID" is a combo, so it contributes the two legitimate components
    // "A" and "VALID"; only the quote/space/semicolon values are rejected.
    const input = ["A B", "A'B", "A;B", "A+VALID"];
    expect(rejectedStockQuerySkus(input).sort()).toEqual(["A B", "A'B", "A;B"]);
    expect(stockQuerySkus(input).sort()).toEqual(["A", "VALID"]);
    // The guard is what keeps a quote out of the generated SQL string.
    expect(stockQuerySkus(input).every((s) => /^[A-Z0-9_\-]+$/.test(s))).toBe(true);
  });

  it("resolveStock handles empty and unknown SKUs", () => {
    expect(resolveStock("", {})).toBeNull();
    expect(resolveStock("   ", {})).toBeNull();
    expect(resolveStock("NOPE", { OTHER: [1, 1, 1, 1] })).toBeNull();
  });

  it("totalPieces floors negatives and ignores non-numeric slots", () => {
    expect(totalPieces({ sku: "X", packSize: 1, pieces: [-5, 10, 0, 3], isSpecialCode: false })).toBe(13);
  });
});

describe("TASK 4 — mapping sheet parsing", () => {
  it("reads the DE mapping sheet", () => {
    const de = loadMappingSheet("de");
    expect(de.header).toEqual([
      "ASIN",
      "Channel",
      "Listings SKU",
      "Correct SKU",
      "EAN",
      "Image Url",
      "FBM Price",
      "Vendor Price",
    ]);
    expect(de.rows.length).toBe(487);
    const recs = mappingRecordsFromRows(de.header, de.rows);
    expect(recs[0]!.channel).toBe("Amazon DE");
  });

  it("tolerates a header with irregular whitespace", () => {
    const recs = mappingRecordsFromRows(
      ["ASIN", "  Correct   SKU ", "EAN"],
      [["B01", "SKU1", "5060998962044"]]
    );
    // "  Correct   SKU " collapses to "Correct SKU" and is matched.
    expect(recs[0]!.correctSku).toBe("SKU1");
  });

  it("real Listings SKU values carry trailing letter suffixes that Correct SKU does not", () => {
    // e.g. "PLADRR+WCVCRR3PK O" vs "PLADRR+WCVCRR3PK". The Correct SKU is authoritative.
    const uk = loadMappingSheet("uk");
    const recs = mappingRecordsFromRows(uk.header, uk.rows);
    const mismatched = recs.filter(
      (r) => r.listingsSku && r.correctSku && r.listingsSku !== r.correctSku
    );
    expect(mismatched.length).toBeGreaterThan(0);
    const suffixed = mismatched.filter((r) => /\s[A-Z]$/.test(r.listingsSku));
    expect(suffixed.length).toBeGreaterThan(0);
    // The component split must never pick up the suffix, because it uses Correct SKU.
    for (const r of suffixed.slice(0, 20)) {
      for (const c of splitCombo(r.correctSku)) expect(c).not.toMatch(/\s/);
    }
  });
});

describe("TASK 10 — report column contracts (PDF S8)", () => {
  it("Packlist columns are exactly as documented", () => {
    expect(PACKLIST_HEADER).toEqual([
      "Order ID",
      "Lineitem name",
      "Lineitem SKU",
      "Lineitem quantity",
      "Shipping address line1",
      "Shipping address line2",
    ]);
  });

  it("Transfer columns are exactly as documented, including the misleading 6th label", () => {
    expect(TRANSFER_HEADER).toEqual([
      "PO",
      "Vendor",
      "Warehouse",
      "External ID",
      "Model Number",
      "Quantity Requested",
      "Correct",
    ]);
  });

  it("New Format columns are exactly as documented", () => {
    expect(NEW_FORMAT_HEADER).toEqual([
      "WH No",
      "Image",
      "Lineitem SKU",
      "Address 1",
      "PO ID",
      "Barcode",
      "Quantity",
      "Box No",
    ]);
  });
});

describe("TASK 10 — New Format row-height bands (PDF S8)", () => {
  it("1-7 normal, 8-12 four lines, 13-30 six, 31+ eight", () => {
    for (const q of [0, 1, 7]) expect(newFormatRowBand(q), `q=${q}`).toBe("normal");
    for (const q of [8, 10, 12]) expect(newFormatRowBand(q), `q=${q}`).toBe("four");
    for (const q of [13, 20, 30]) expect(newFormatRowBand(q), `q=${q}`).toBe("six");
    for (const q of [31, 100]) expect(newFormatRowBand(q), `q=${q}`).toBe("eight");
  });

  it("heights match the original's pixel values", () => {
    expect(newFormatRowHeight(1)).toBe(50);
    expect(newFormatRowHeight(8)).toBe(88);
    expect(newFormatRowHeight(13)).toBe(132);
    expect(newFormatRowHeight(31)).toBe(176);
  });

  it("band boundaries are exact, not off by one", () => {
    expect(newFormatRowBand(7)).toBe("normal");
    expect(newFormatRowBand(8)).toBe("four");
    expect(newFormatRowBand(12)).toBe("four");
    expect(newFormatRowBand(13)).toBe("six");
    expect(newFormatRowBand(30)).toBe("six");
    expect(newFormatRowBand(31)).toBe("eight");
  });
});

describe("TASK 10 — barcode geometry and encoding", () => {
  it("is 3 columns x 9 rows = 27 labels per page", () => {
    expect(BARCODE_LAYOUT.cols).toBe(3);
    expect(BARCODE_LAYOUT.rows).toBe(9);
    expect(BARCODE_LAYOUT.perPage).toBe(27);
    expect(BARCODE_LAYOUT.cols * BARCODE_LAYOUT.rows).toBe(BARCODE_LAYOUT.perPage);
  });

  it("each label is 60.5 x 27.1 mm as the PDF specifies", () => {
    const { width, height } = labelSizeMm();
    expect(width).toBeCloseTo(60.5, 1);
    expect(height).toBeCloseTo(27.1, 1);
  });

  it("page counts and '1 / N' labels are correct", () => {
    expect(barcodePageCount(0)).toBe(1);
    expect(barcodePageCount(27)).toBe(1);
    expect(barcodePageCount(28)).toBe(2);
    expect(barcodePageCount(675)).toBe(25);
    expect(barcodePageLabel(0, 675)).toBe("1 / 25");
    expect(barcodePageLabel(27, 675)).toBe("2 / 25");
    expect(barcodePageLabel(674, 675)).toBe("25 / 25");
  });

  it("encodes a known EAN-13 to 95 bits with correct guard patterns", () => {
    const e = encodeEan13("5060998962044");
    expect(e.format).toBe("EAN-13");
    expect(e.bits).toHaveLength(95);
    expect(e.bits.startsWith("101")).toBe(true);
    expect(e.bits.endsWith("101")).toBe(true);
    expect(e.bits.slice(45, 50)).toBe("01010"); // centre guard
    expect(e.promotedFromUpc12).toBe(false);
  });

  it("promotes a 12-digit UPC-A to GTIN-13 by prefixing 0", () => {
    const e = encodeEan13("827158672428");
    expect(e.promotedFromUpc12).toBe(true);
    expect(e.gtin13).toBe("0827158672428");
    expect(e.bits).toHaveLength(95);
  });

  it("computes the GTIN-13 check digit, and reports an invalid one without changing the bits", () => {
    expect(ean13CheckDigit("506099896204")).toBe(4);
    expect(encodeEan13("5060998962044").checkDigitValid).toBe(true);
    const bad = encodeEan13("5060998962045");
    expect(bad.checkDigitValid).toBe(false);
    expect(bad.bits).toHaveLength(95); // still encoded, as the original does
  });

  it("rejects unsupported input instead of producing a wrong barcode", () => {
    for (const v of ["", "abc", "123", "12345678901234"]) {
      const e = encodeEan13(v);
      expect(e.format, v).toBe("UNSUPPORTED");
      expect(e.bits, v).toBe("");
      expect(e.gtin13, v).toBeNull();
    }
  });

  it("strips whitespace before encoding", () => {
    expect(encodeEan13(" 5060998962044 ").bits).toBe(encodeEan13("5060998962044").bits);
  });

  it("ean13CheckDigit rejects wrong-length input", () => {
    expect(() => ean13CheckDigit("123")).toThrow(/exactly 12 digits/);
  });
});

describe("TASK 10 — filenames (PDF S8)", () => {
  it("reproduces the PDF's worked example exactly", () => {
    expect(
      reportFilename({
        report: "Packlist",
        market: "UK",
        poType: "Bulk",
        unit: "Unit 3",
        whNumber: 1,
        fcCode: "BHX4",
        date: "2026-11-04",
        extension: "csv",
      })
    ).toBe("Packlist_UK_Bulk_Unit3_WH01_BHX4_2026-11-04.csv");
  });

  it("omits the WH segment for a Weekly, non-split report", () => {
    expect(
      reportFilename({
        report: "Packlist",
        market: "DE",
        poType: "Weekly",
        unit: "Germany",
        date: "2026-11-04",
        extension: "csv",
      })
    ).toBe("Packlist_DE_Weekly_Germany_2026-11-04.csv");
  });

  it("strips spaces from merged unit names", () => {
    expect(
      reportFilename({
        report: "New_Format",
        market: "UK",
        poType: "Bulk",
        unit: "F2&F3 + Unit 3",
        date: "2026-11-04",
        extension: "html",
      })
    ).toBe("New_Format_UK_Bulk_F2&F3+Unit3_2026-11-04.html");
  });

  it("names Bulk ZIP folders WH01_BHX4", () => {
    expect(bulkZipFolder(1, "BHX4 - Coventry, West Midlands")).toBe("WH01_BHX4");
    expect(bulkZipFolder(17, "XSE6 - Sittingbourne")).toBe("WH17_XSE6");
  });
});

describe("TASK 10 — Box Summary download shape", () => {
  const line = (sku: string, qty: number): ResolvedLine =>
    ({
      line: { po: "P", asin: "A", amazonFc: "F - x", externalId: "1", sendQty: qty } as unknown as PoLine,
      identity: sku + qty,
      correctSku: sku,
      isMapped: true,
      stockSkuLabel: sku,
      stockBySlot: [],
      assignment: "F2&F3",
      autoAssignment: "F2&F3",
      isManualWarehouse: false,
      sendQty: qty,
      isManualQty: false,
      isFcCut: false,
      tooltip: "",
    }) as ResolvedLine;

  it("aggregates per SKU, then per box size", () => {
    const { bySku, byBox } = buildBoxSummary(
      [line("A", 3), line("B", 2), line("A", 4)],
      (sku) => (sku === "A" ? "c8box" : "Cray bag")
    );
    expect(bySku).toEqual([
      { sku: "A", quantity: 7, boxSize: "c8box" },
      { sku: "B", quantity: 2, boxSize: "Cray bag" },
    ]);
    expect(byBox).toEqual([
      { boxSize: "c8box", units: 7, skus: 1 },
      { boxSize: "Cray bag", units: 2, skus: 1 },
    ]);
  });

  it("groups SKUs with no box size under '(no box size)' and blanks it on download", () => {
    const { byBox } = buildBoxSummary([line("A", 3)], () => "");
    expect(byBox).toEqual([{ boxSize: "(no box size)", units: 3, skus: 1 }]);
    expect(boxSummaryDownloadRows(byBox)).toEqual([["", "3"]]);
  });

  it("the download is Box size and Units ONLY", () => {
    const { byBox } = buildBoxSummary([line("A", 3)], () => "c8box");
    const rows = boxSummaryDownloadRows(byBox);
    expect(rows).toEqual([["c8box", "3"]]);
    expect(rows[0]).toHaveLength(2);
  });

  it("New Format marks the first row of each warehouse and inserts separators", () => {
    const mk = (fc: string, sku: string): ResolvedLine =>
      ({ ...line(sku, 1), line: { ...line(sku, 1).line, amazonFc: fc } } as ResolvedLine);
    const rows = buildNewFormat(
      [mk("AAA1 - a", "S1"), mk("AAA1 - a", "S2"), mk("BBB2 - b", "S3")],
      { AAA1: 1, BBB2: 2 },
      () => []
    );
    expect(rows.map((r) => r.whNo)).toEqual(["1", "", "2"]);
    expect(rows.map((r) => r.isWarehouseStart)).toEqual([false, false, true]);
  });
});
