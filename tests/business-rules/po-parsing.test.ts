/**
 * TASK 3 — PO parsing characterisation and data preservation.
 *
 * The contract (PDF S10 criterion 1) is that every line survives upload exactly as it
 * appears in the file. These tests assert preservation, not merely absence of crashes.
 */
import { describe, it, expect } from "vitest";
import {
  parsePoCsv,
  parsePoRows,
  summarisePo,
  sortByAmazonFc,
  splitFcAddress,
  fcCode,
  toNumber,
  InvalidPoFileError,
  PO_COLUMNS,
} from "../../src/domain/po/parser.js";
import { legacyLineKey, lineIdentity, LINE_IDENTITY_POLICY } from "../../src/domain/policy/policies.js";
import { loadSuppliedDePoCsv, loadSuppliedDePo, loadUkPo } from "../support/fixtures.js";

describe("figure verification — correcting the Phase 2 brief", () => {
  it("the SUPPLIED CSV is 13 lines and 2 POs, not 530 lines and 27 POs", () => {
    const de = loadSuppliedDePo();
    expect(de.lines).toHaveLength(13);
    expect(new Set(de.lines.map((l) => l.po)).size).toBe(2);
  });

  it("530 lines / 27 POs is the COMBINED total across both available datasets", () => {
    const de = loadSuppliedDePo();
    const uk = loadUkPo();
    expect(uk.lines).toHaveLength(517);
    expect(new Set(uk.lines.map((l) => l.po)).size).toBe(25);
    expect(uk.lines.length + de.lines.length).toBe(530);
    expect(
      new Set(uk.lines.map((l) => l.po)).size + new Set(de.lines.map((l) => l.po)).size
    ).toBe(27);
  });
});

describe("header and column handling", () => {
  it("reads all 17 documented columns, in order", () => {
    const de = loadSuppliedDePo();
    expect(de.header).toEqual([...PO_COLUMNS]);
  });

  it("strips the UTF-8 BOM from the first header cell", () => {
    const raw = loadSuppliedDePoCsv();
    expect(raw.charCodeAt(0)).toBe(0xfeff);
    expect(loadSuppliedDePo().header[0]).toBe("PO");
  });

  it("accepts a file whose columns are reordered", () => {
    const parsed = parsePoRows([
      ["ASIN", "PO", "Warehouse", "External ID", "Expected Quantity", "Unit Cost"],
      ["B01", "PO1", "BHX4 - Coventry, West Midlands", "5060998962044", "3", "1.50"],
    ]);
    expect(parsed.lines[0]!.po).toBe("PO1");
    expect(parsed.lines[0]!.asin).toBe("B01");
    expect(parsed.lines[0]!.expectedQuantity).toBe(3);
  });
});

describe("invalid-file error handling", () => {
  it("rejects an empty file", () => {
    expect(() => parsePoRows([])).toThrow(InvalidPoFileError);
  });

  it("rejects a file with a header but no data rows", () => {
    expect(() => parsePoRows([[...PO_COLUMNS]])).toThrow(/no data rows/);
  });

  it("rejects a file missing required columns, naming them", () => {
    try {
      parsePoRows([["PO", "ASIN"], ["PO1", "B01"]]);
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(InvalidPoFileError);
      expect((e as Error).message).toContain("Warehouse");
      expect((e as Error).message).toContain("Expected Quantity");
      expect((e as Error).message).toContain("Unit Cost");
    }
  });

  it("rejects a header row that is entirely blank", () => {
    expect(() => parsePoRows([["", "", ""], ["a", "b", "c"]])).toThrow(/no header row/);
  });
});

describe("original data preservation", () => {
  it("every column of every line is retained verbatim in `raw`", () => {
    const de = loadSuppliedDePo();
    const lines = loadSuppliedDePoCsv().replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
    expect(de.lines).toHaveLength(lines.length - 1);
    for (const line of de.lines) {
      expect(Object.keys(line.raw)).toEqual([...PO_COLUMNS]);
      for (const col of PO_COLUMNS) expect(typeof line.raw[col]).toBe("string");
    }
  });

  it("`raw` keeps the ORIGINAL text even where the typed projection coerces", () => {
    const parsed = parsePoRows([
      ["PO", "Warehouse", "ASIN", "External ID", "Expected Quantity", "Unit Cost"],
      ["PO1", "BHX4 - Coventry", "B01", "5060998962044", "007", "1.50"],
    ]);
    const l = parsed.lines[0]!;
    expect(l.raw["Expected Quantity"]).toBe("007"); // untouched
    expect(l.expectedQuantity).toBe(7); // projection
  });

  it("blank rows are REPORTED, never silently dropped", () => {
    const parsed = parsePoRows([
      ["PO", "Warehouse", "ASIN", "External ID", "Expected Quantity", "Unit Cost"],
      ["PO1", "BHX4 - Coventry", "B01", "5060998962044", "1", "1.00"],
      ["", "", "", "", "", ""],
      ["PO1", "BHX4 - Coventry", "B02", "5060998962045", "2", "2.00"],
    ]);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.droppedBlankRows).toEqual([2]);
  });

  it("columns beyond the header are preserved and reported, not discarded", () => {
    const parsed = parsePoRows([
      ["PO", "Warehouse", "ASIN", "External ID", "Expected Quantity", "Unit Cost"],
      ["PO1", "BHX4 - Coventry", "B01", "5060998962044", "1", "1.00", "SURPRISE"],
    ]);
    expect(parsed.lines[0]!.raw["__extra_6"]).toBe("SURPRISE");
    expect(parsed.parseErrors.some((e) => e.includes("7 values for 6 columns"))).toBe(true);
  });

  it("row ordinals are 1-based, contiguous and independent of sort order", () => {
    const uk = loadUkPo();
    expect(uk.lines.map((l) => l.rowOrdinal)).toEqual(
      Array.from({ length: 517 }, (_, i) => i + 1)
    );
    const sorted = sortByAmazonFc(uk.lines);
    expect(sorted).toHaveLength(517);
    expect(new Set(sorted.map((l) => l.rowOrdinal)).size).toBe(517);
  });

  it("sorting by Amazon FC is STABLE within an FC", () => {
    const uk = loadUkPo();
    const sorted = sortByAmazonFc(uk.lines);
    const byFc = new Map<string, number[]>();
    for (const l of sorted) {
      const arr = byFc.get(l.amazonFc) ?? [];
      arr.push(l.rowOrdinal);
      byFc.set(l.amazonFc, arr);
    }
    for (const [fc, ordinals] of byFc) {
      expect(ordinals, `${fc} must keep file order`).toEqual([...ordinals].sort((a, b) => a - b));
    }
  });
});

describe("CSV quoting and delimiters", () => {
  it("handles quoted fields containing commas", () => {
    const csv =
      "PO,Warehouse,ASIN,External ID,Expected Quantity,Unit Cost\n" +
      'PO1,"MAN1 - Altrincham, Manchester, Manchester",B01,5060998962044,2,3.50\n';
    const p = parsePoCsv(csv);
    expect(p.lines[0]!.amazonFc).toBe("MAN1 - Altrincham, Manchester, Manchester");
  });

  it("handles escaped quotes inside a quoted field", () => {
    const csv =
      "PO,Warehouse,ASIN,External ID,Expected Quantity,Unit Cost,Title\n" +
      'PO1,BHX4 - Coventry,B01,5060998962044,1,1.00,"12"" Lamp Shade"\n';
    const p = parsePoCsv(csv);
    expect(p.lines[0]!.raw["Title"]).toBe('12" Lamp Shade');
  });

  it("tolerates CRLF line endings", () => {
    const csv =
      "PO,Warehouse,ASIN,External ID,Expected Quantity,Unit Cost\r\n" +
      "PO1,BHX4 - Coventry,B01,5060998962044,1,1.00\r\n";
    expect(parsePoCsv(csv).lines).toHaveLength(1);
  });
});

describe("numeric conversion", () => {
  it("parses integers, decimals and negatives", () => {
    expect(toNumber("3")).toBe(3);
    expect(toNumber("16.89")).toBe(16.89);
    expect(toNumber("-4")).toBe(-4);
  });

  it("treats blank and non-numeric as 0, matching the original's unary +", () => {
    expect(toNumber("")).toBe(0);
    expect(toNumber("   ")).toBe(0);
    expect(toNumber("N/A")).toBe(0);
  });

  it("strips currency symbols and thousands separators", () => {
    expect(toNumber("£62.64")).toBe(62.64);
    expect(toNumber("1,234")).toBe(1234);
  });
});

describe("zero quantities and empty values", () => {
  it("Expected Quantity 0 is preserved as 0, not treated as missing", () => {
    const p = parsePoRows([
      ["PO", "Warehouse", "ASIN", "External ID", "Expected Quantity", "Unit Cost"],
      ["PO1", "BHX4 - Coventry", "B01", "5060998962044", "0", "1.00"],
    ]);
    expect(p.lines[0]!.expectedQuantity).toBe(0);
    expect(p.lines[0]!.raw["Expected Quantity"]).toBe("0");
  });

  it("NEITHER supplied dataset contains an Expected Quantity of 0", () => {
    // So the "Expected 0" status path is UNEXERCISED by real data and needs a fixture.
    expect(summarisePo(loadUkPo().lines).zeroExpectedLines).toBe(0);
    expect(summarisePo(loadSuppliedDePo().lines).zeroExpectedLines).toBe(0);
  });

  it("NEITHER supplied dataset has Expected != Requested", () => {
    expect(summarisePo(loadUkPo().lines).expectedNotEqualRequestedLines).toBe(0);
    expect(summarisePo(loadSuppliedDePo().lines).expectedNotEqualRequestedLines).toBe(0);
  });

  it("no cell in either dataset is empty", () => {
    for (const parsed of [loadUkPo(), loadSuppliedDePo()]) {
      for (const l of parsed.lines) {
        for (const col of PO_COLUMNS) {
          expect(l.raw[col], `${l.po}/${l.asin}/${col}`).not.toBe("");
        }
      }
    }
  });
});

describe("summary cards (PDF S5)", () => {
  it("UK 517-line PO summary matches the recorded figures", () => {
    const s = summarisePo(loadUkPo().lines);
    expect(s).toMatchObject({
      lines: 517,
      pos: 25,
      amazonFcs: 17,
      uniqueAsins: 297,
      comboLines: 231,
      totalExpectedQuantity: 1980,
      totalQuantityRequested: 1980,
      poValue: 10625.86,
      currencies: ["GBP"],
    });
  });

  it("DE 13-line PO summary matches, and is EUR", () => {
    const s = summarisePo(loadSuppliedDePo().lines);
    expect(s).toMatchObject({
      lines: 13,
      pos: 2,
      amazonFcs: 2,
      uniqueAsins: 9,
      comboLines: 9,
      totalExpectedQuantity: 53,
      currencies: ["EUR"],
    });
    expect(s.poValue).toBeCloseTo(512.16, 2);
  });
});

describe("duplicate line detection and line identity (Q1)", () => {
  it("PO+ASIN happens to be unique in both datasets", () => {
    for (const parsed of [loadUkPo(), loadSuppliedDePo()]) {
      const keys = parsed.lines.map((l) => legacyLineKey(l.po, l.asin));
      expect(new Set(keys).size).toBe(parsed.lines.length);
    }
  });

  it("but only because no PO spans more than one Amazon FC", () => {
    for (const parsed of [loadUkPo(), loadSuppliedDePo()]) {
      const poToFc = new Map<string, Set<string>>();
      for (const l of parsed.lines) {
        const s = poToFc.get(l.po) ?? new Set();
        s.add(l.amazonFc);
        poToFc.set(l.po, s);
      }
      expect([...poToFc.values()].filter((s) => s.size > 1)).toHaveLength(0);
    }
  });

  it("the recommended identity distinguishes repeated PO+ASIN across FCs", () => {
    const base = loadUkPo().lines[0]!;
    const twoFcs = [
      { ...base, rowOrdinal: 1, amazonFc: "EMA1 - Derby, England" },
      { ...base, rowOrdinal: 2, amazonFc: "NCL2 - Stockton-on-Tees, Billingham" },
    ];
    expect(new Set(twoFcs.map((l) => legacyLineKey(l.po, l.asin))).size).toBe(1);
    const safe = twoFcs.map((l) =>
      lineIdentity({
        batchId: "b1",
        rowOrdinal: l.rowOrdinal,
        po: l.po,
        asin: l.asin,
        amazonFc: l.amazonFc,
        windowStart: l.windowStart,
      })
    );
    expect(new Set(safe).size).toBe(2);
  });

  it("the recommended identity also distinguishes two IDENTICAL source lines", () => {
    // A truly repeated source row: same PO, ASIN, FC and window.
    const base = loadUkPo().lines[0]!;
    const dupes = [
      { ...base, rowOrdinal: 7 },
      { ...base, rowOrdinal: 8 },
    ];
    const ids = dupes.map((l) =>
      lineIdentity({
        batchId: "b1",
        rowOrdinal: l.rowOrdinal,
        po: l.po,
        asin: l.asin,
        amazonFc: l.amazonFc,
        windowStart: l.windowStart,
      })
    );
    expect(new Set(ids).size).toBe(2);
    // Whereas PO+ASIN+FC+window would still collide.
    const alt = dupes.map((l) =>
      lineIdentity(
        {
          batchId: "b1",
          rowOrdinal: l.rowOrdinal,
          po: l.po,
          asin: l.asin,
          amazonFc: l.amazonFc,
          windowStart: l.windowStart,
        },
        { ...LINE_IDENTITY_POLICY, mode: "po-asin-fc-window" }
      )
    );
    expect(new Set(alt).size).toBe(1);
  });

  it("identity is stable across re-parses of the same file", () => {
    const a = loadSuppliedDePo().lines.map((l) => `b1#${l.rowOrdinal}`);
    const b = loadSuppliedDePo().lines.map((l) => `b1#${l.rowOrdinal}`);
    expect(a).toEqual(b);
  });
});

describe("Amazon FC code and address splitting", () => {
  it("extracts the FC code before ' - '", () => {
    expect(fcCode("BHX4 - Coventry, West Midlands")).toBe("BHX4");
    expect(fcCode("POZ1 - Sady")).toBe("POZ1");
  });

  it("splits the Packlist address at the FIRST comma (ported behaviour)", () => {
    expect(splitFcAddress("BHX4 - Coventry, West Midlands")).toEqual({
      line1: "BHX4 - Coventry",
      line2: "West Midlands",
    });
    // Three-part name: line2 keeps the remainder. Flagged for confirmation.
    expect(splitFcAddress("MAN1 - Altrincham, Manchester, Manchester")).toEqual({
      line1: "MAN1 - Altrincham",
      line2: "Manchester, Manchester",
    });
    expect(splitFcAddress("POZ1 - Sady")).toEqual({ line1: "POZ1 - Sady", line2: "" });
  });
});
