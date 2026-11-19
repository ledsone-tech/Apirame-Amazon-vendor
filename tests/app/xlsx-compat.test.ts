/**
 * SheetJS compatibility — the six calls the dashboard actually makes.
 *
 * WHY THIS FILE EXISTS
 * `xlsx` was upgraded from 0.18.5 to 0.20.3 to clear two advisories (prototype
 * pollution, fixed in 0.19.3; ReDoS, fixed in 0.20.2). That is a two-minor jump
 * across a library whose npm copy is abandoned, and the 394 tests that already
 * passed did not touch XLSX even once — every fixture is JSON. So the suite being
 * green was not evidence that the upgrade was safe, and a Box Summary that silently
 * produced an unreadable workbook would have shipped.
 *
 * It also pins the dependency's shape for a second reason: the package now installs
 * from `https://cdn.sheetjs.com/...`, not the npm registry. If that resolves to
 * something unexpected, these are the assertions that notice.
 *
 * Only the API the app uses is covered, deliberately:
 *   read · utils.sheet_to_json · utils.aoa_to_sheet · utils.book_new ·
 *   utils.book_append_sheet · write
 * with the exact options from app/src/state/ingest.ts.
 */
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

/** The options `downloadXlsx` uses. */
function writeWorkbook(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  sheetName = "Sheet1"
): ArrayBuffer {
  const ws = XLSX.utils.aoa_to_sheet([[...header], ...rows.map((r) => [...r])]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  return XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
}

/** The options `ingestFile` uses. */
function readWorkbook(buf: ArrayBuffer): { rows: string[][]; sheetNames: string[] } {
  const wb = XLSX.read(buf, { type: "array" });
  const used = wb.SheetNames[0]!;
  const sheet = wb.Sheets[used]!;
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
    header: 1,
    raw: false,
    defval: "",
  });
  return {
    rows: rows.map((r) => (r ?? []).map((c) => String(c ?? ""))),
    sheetNames: wb.SheetNames,
  };
}

describe("the installed SheetJS is the patched build", () => {
  it("is 0.20.2 or later, so both advisories are closed", () => {
    // Prototype pollution: fixed 0.19.3. ReDoS: fixed 0.20.2.
    // The npm registry copy is stuck at 0.18.5 and is not updated by SheetJS, so a
    // plain `npm install xlsx` silently reintroduces both.
    const v = XLSX.version.split(".").map(Number) as [number, number, number];
    const atLeast = v[0] > 0 || v[1] > 20 || (v[1] === 20 && v[2] >= 2);
    expect(atLeast, `xlsx ${XLSX.version} is older than 0.20.2`).toBe(true);
  });

  it("exposes every function the dashboard calls", () => {
    expect(typeof XLSX.read).toBe("function");
    expect(typeof XLSX.write).toBe("function");
    expect(typeof XLSX.utils.sheet_to_json).toBe("function");
    expect(typeof XLSX.utils.aoa_to_sheet).toBe("function");
    expect(typeof XLSX.utils.book_new).toBe("function");
    expect(typeof XLSX.utils.book_append_sheet).toBe("function");
  });
});

describe("round trip — what Box Summary writes, the dashboard can read back", () => {
  const header = ["Correct SKU", "Box Size", "Send Qty", "WH No"];
  const rows = [
    ["ABC-123", "Large", "12", "WH 01"],
    ["DEF-456", "Small", "3", "WH 02"],
  ];

  it("preserves the header and every row", () => {
    const { rows: back } = readWorkbook(writeWorkbook(header, rows));
    expect(back[0]).toEqual(header);
    expect(back[1]).toEqual(rows[0]);
    expect(back[2]).toEqual(rows[1]);
    expect(back.length).toBe(3);
  });

  it("keeps quantities as TEXT, because raw:false is what the app asks for", () => {
    // The original dashboard read with raw:false and the ports depend on it: a
    // quantity arriving as the number 12 instead of the string "12" changes every
    // downstream comparison in the parser.
    const { rows: back } = readWorkbook(writeWorkbook(header, rows));
    expect(typeof back[1]![2]).toBe("string");
    expect(back[1]![2]).toBe("12");
  });

  it("round-trips the characters that break naive CSV", () => {
    // Commas, quotes, newlines and non-ASCII all appear in real FC names and
    // product titles, and FC names go onto the Packlist address lines.
    const awkward = [
      ['A,B', 'He said "yes"', "line1\nline2", "Köln — Straße"],
      ["=1+1", "0012345", "-5", "  padded  "],
    ];
    const { rows: back } = readWorkbook(writeWorkbook(header, awkward));
    expect(back[1]).toEqual(awkward[0]);
    // A leading-zero code must not be turned into a number, and a leading `=`
    // must come back as text rather than as a formula.
    expect(back[2]![1]).toBe("0012345");
    expect(back[2]![0]).toBe("=1+1");
  });

  it("fills a short row with empty strings rather than dropping cells", () => {
    // `defval: ""` is what makes a ragged sheet safe to index by column.
    const ragged = [["only-one-cell"]];
    const { rows: back } = readWorkbook(writeWorkbook(header, ragged));
    expect(back[1]!.length).toBe(header.length);
    expect(back[1]).toEqual(["only-one-cell", "", "", ""]);
  });

  it("truncates a long sheet name to 31 characters, as Excel requires", () => {
    const long = "Box Summary For The United Kingdom Weekly";
    const buf = writeWorkbook(header, rows, long);
    const { sheetNames } = readWorkbook(buf);
    expect(sheetNames[0]).toBe(long.slice(0, 31));
    expect(sheetNames[0]!.length).toBeLessThanOrEqual(31);
  });

  it("handles a 500-line sheet, the stated performance target", () => {
    const many = Array.from({ length: 500 }, (_, i) => [
      `SKU-${i}`,
      "Large",
      String(i),
      `WH ${String((i % 17) + 1).padStart(2, "0")}`,
    ]);
    const { rows: back } = readWorkbook(writeWorkbook(header, many));
    expect(back.length).toBe(501);
    expect(back[500]).toEqual(many[499]);
  });
});

describe("reading a multi-sheet workbook", () => {
  it("reports every sheet name, so the UI can warn that it read only the first", () => {
    const ws1 = XLSX.utils.aoa_to_sheet([["A"], ["1"]]);
    const ws2 = XLSX.utils.aoa_to_sheet([["B"], ["2"]]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws1, "First");
    XLSX.utils.book_append_sheet(wb, ws2, "Second");
    const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;

    const read = XLSX.read(buf, { type: "array" });
    expect(read.SheetNames).toEqual(["First", "Second"]);
    // The app reads SheetNames[0] and warns about the rest rather than silently
    // ignoring them, which is what the original did.
    expect(read.SheetNames[0]).toBe("First");
  });
});
