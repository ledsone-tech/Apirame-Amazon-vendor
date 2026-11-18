/**
 * File ingestion — CSV and XLSX, in the browser.
 *
 * Mirrors the original dashboard's `readFile()`, including `raw: false` for XLSX so
 * values arrive as TEXT and are never coerced. That is what preserves PDF S10
 * criterion 1 ("every line exactly as in the file").
 *
 * Also ports `decode()`, the encoding sniffing the Phase 2 extraction left behind:
 * a Vendor Central export saved as Windows-1252 would otherwise mangle non-ASCII
 * characters in titles and fulfilment-centre names, and FC names go straight onto
 * the Packlist address lines.
 */
import Papa from "papaparse";

/** SheetJS is ~430 kB, and only needed when an .xlsx is actually touched. */
async function xlsx() {
  return import("xlsx");
}

/** Rows as a matrix of strings, header first. */
export type RowMatrix = string[][];

/**
 * Decodes bytes to text, choosing an encoding rather than assuming UTF-8.
 *
 * Strategy: honour a BOM if present; otherwise try strict UTF-8 and fall back to
 * windows-1252 when the bytes are not valid UTF-8. `TextDecoder` with
 * `fatal: true` is what makes the test reliable.
 */
export function decodeBytes(buf: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buf);

  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8 (BOM)" };
  }
  // UTF-16 BOMs
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le (BOM)" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be (BOM)" };
  }

  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    // Not valid UTF-8: almost certainly a Windows-1252 export from Excel.
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

export interface IngestResult {
  readonly rows: RowMatrix;
  readonly encoding: string;
  readonly sheetNames?: readonly string[];
  readonly sheetUsed?: string;
  /** Non-fatal warnings worth showing the operator. */
  readonly warnings: readonly string[];
}

export async function ingestFile(file: File): Promise<IngestResult> {
  const warnings: string[] = [];

  if (/\.xlsx?$/i.test(file.name)) {
    const XLSX = await xlsx();
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const names = wb.SheetNames;
    const used = names[0];
    if (!used) throw new Error(`${file.name} contains no sheets.`);
    if (names.length > 1) {
      // The original silently read only the first sheet. Say so instead.
      warnings.push(
        `Workbook has ${names.length} sheets (${names.join(", ")}); read "${used}" only.`
      );
    }
    const sheet = wb.Sheets[used];
    if (!sheet) throw new Error(`Sheet "${used}" could not be read.`);
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      raw: false, // keep values as text
      defval: "",
    });
    return {
      rows: rows.map((r) => (r ?? []).map((c) => String(c ?? ""))),
      encoding: "xlsx",
      sheetNames: names,
      sheetUsed: used,
      warnings,
    };
  }

  const { text, encoding } = decodeBytes(await file.arrayBuffer());
  if (encoding === "windows-1252") {
    warnings.push("File was not valid UTF-8; decoded as windows-1252.");
  }
  const parsed = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: true });
  for (const e of parsed.errors.slice(0, 5)) {
    warnings.push(`CSV ${e.type}/${e.code} at row ${e.row}: ${e.message}`);
  }
  return {
    rows: (parsed.data as string[][]).map((r) => (r ?? []).map((c) => String(c ?? ""))),
    encoding,
    warnings,
  };
}

/** Triggers a browser download. Replaces the claude.ai `window._dls` capability. */
export function download(filename: string, data: BlobPart, mime: string): void {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick so Firefox has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function toCsv(header: readonly string[], rows: readonly (readonly string[])[]): string {
  return Papa.unparse([[...header], ...rows.map((r) => [...r])]);
}

export function downloadCsv(
  filename: string,
  header: readonly string[],
  rows: readonly (readonly string[])[]
): void {
  // Prepend a BOM so Excel opens UTF-8 correctly.
  download(filename, "﻿" + toCsv(header, rows), "text/csv;charset=utf-8");
}

export async function downloadXlsx(
  filename: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
  sheetName = "Sheet1"
): Promise<void> {
  const XLSX = await xlsx();
  const ws = XLSX.utils.aoa_to_sheet([[...header], ...rows.map((r) => [...r])]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  download(filename, out, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

/** `2026-11-04` for filenames (PDF S8). */
export function isoDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

/** `06.11.2026` for barcode label text (PDF S8). */
export function labelDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}
