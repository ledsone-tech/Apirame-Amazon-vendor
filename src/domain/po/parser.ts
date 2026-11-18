/**
 * PO parser — Amazon Vendor Central "Edit Line Items" export.
 *
 * Contract (requirements PDF S10 criterion 1): "Uploading a PO shows every line
 * exactly as in the file (same count, same values)." Therefore:
 *   - every value is kept as TEXT in `raw`, never coerced;
 *   - the typed fields are a derived projection used only for filtering and arithmetic;
 *   - blank rows that are skipped are REPORTED, so a line can never vanish silently;
 *   - no deduplication, no normalisation, no reordering of the source rows.
 *
 * Sort order is applied separately (see `sortByAmazonFc`), because PDF S5 requires the
 * Edit Line Sheet to display lines sorted by Amazon warehouse A-Z while the stored
 * record keeps the file's own order.
 */
import Papa from "papaparse";
import type { ParsedPo, PoLine } from "../types.js";

export const PO_COLUMNS = [
  "PO",
  "Vendor",
  "Warehouse",
  "ASIN",
  "External ID",
  "External Id Type",
  "Model Number",
  "Title",
  "Availability",
  "Window Type",
  "Window start",
  "Window end",
  "Expected date",
  "Quantity Requested",
  "Expected Quantity",
  "Unit Cost",
  "Currency code",
] as const;

/** Columns without which a file is not a vendor PO export. */
const REQUIRED_COLUMNS = [
  "PO",
  "ASIN",
  "Warehouse",
  "External ID",
  "Expected Quantity",
  "Unit Cost",
] as const;

export class InvalidPoFileError extends Error {
  constructor(message: string, readonly detail?: unknown) {
    super(message);
    this.name = "InvalidPoFileError";
  }
}

/**
 * Numeric projection. Mirrors the original dashboard, which uses unary `+` and
 * `parseFloat` on these columns, so "" and junk become 0 rather than throwing —
 * the raw text is still preserved in `raw`.
 */
export function toNumber(value: string): number {
  const t = String(value ?? "").trim();
  if (t === "") return 0;
  // Strip thousands separators and currency symbols but keep sign and decimal point.
  const cleaned = t.replace(/[^0-9.\-]/g, "");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function stripBom(s: string): string {
  return s.replace(/^﻿/, "");
}

/** Parses the CSV/XLSX-derived row matrix into `PoLine`s. */
export function parsePoRows(rows: readonly (readonly unknown[])[]): ParsedPo {
  if (!rows.length) throw new InvalidPoFileError("PO file is empty: no rows at all.");

  const header = (rows[0] ?? []).map((h) => stripBom(String(h ?? "")).trim());
  if (!header.length || header.every((h) => h === "")) {
    throw new InvalidPoFileError("PO file has no header row.");
  }

  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) {
    throw new InvalidPoFileError(
      `PO file is missing required column(s): ${missing.join(", ")}. ` +
        `Found: ${header.join(", ")}`,
      { missing, header }
    );
  }

  const idx = (name: string) => header.indexOf(name);
  const cell = (r: readonly unknown[], name: string): string => {
    const i = idx(name);
    if (i < 0) return "";
    const v = r[i];
    return v === undefined || v === null ? "" : String(v);
  };

  const lines: PoLine[] = [];
  const droppedBlankRows: number[] = [];
  const parseErrors: string[] = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    // Same blank-row test the original dashboard applies: `r.length>1 || r[0]`.
    const isBlank = !(r.length > 1 || (r[0] !== undefined && String(r[0]) !== ""));
    if (isBlank) {
      droppedBlankRows.push(i);
      continue;
    }
    // A row that is present but entirely empty is also dropped, and reported.
    if (r.every((v) => v === undefined || v === null || String(v).trim() === "")) {
      droppedBlankRows.push(i);
      continue;
    }

    const raw: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      const key = header[c] ?? `column_${c}`;
      const v = r[c];
      raw[key] = v === undefined || v === null ? "" : String(v);
    }
    // Columns beyond the header are preserved rather than discarded.
    if (r.length > header.length) {
      for (let c = header.length; c < r.length; c++) {
        raw[`__extra_${c}`] = String(r[c] ?? "");
        parseErrors.push(`row ${i}: ${r.length} values for ${header.length} columns`);
      }
    }

    lines.push({
      rowOrdinal: lines.length + 1,
      raw: Object.freeze(raw),
      po: cell(r, "PO").trim(),
      vendor: cell(r, "Vendor"),
      amazonFc: cell(r, "Warehouse").trim(),
      asin: cell(r, "ASIN").trim(),
      externalId: cell(r, "External ID").trim(),
      externalIdType: cell(r, "External Id Type").trim(),
      modelNumber: cell(r, "Model Number"),
      title: cell(r, "Title"),
      windowStart: cell(r, "Window start"),
      windowEnd: cell(r, "Window end"),
      quantityRequested: toNumber(cell(r, "Quantity Requested")),
      expectedQuantity: toNumber(cell(r, "Expected Quantity")),
      unitCost: toNumber(cell(r, "Unit Cost")),
      currencyCode: cell(r, "Currency code").trim(),
    });
  }

  if (!lines.length) throw new InvalidPoFileError("PO file has a header but no data rows.");

  return { header, lines, droppedBlankRows, parseErrors };
}

/** Parses raw CSV text. Papa is configured exactly as the dashboard configures it. */
export function parsePoCsv(text: string): ParsedPo {
  const result = Papa.parse<string[]>(stripBom(text), { skipEmptyLines: true });
  const errs = (result.errors ?? []).map((e) => `${e.type}/${e.code} row ${e.row}: ${e.message}`);
  const parsed = parsePoRows(result.data as unknown[][]);
  return { ...parsed, parseErrors: [...parsed.parseErrors, ...errs] };
}

/**
 * PDF S5: the Edit Line Sheet shows lines "sorted by Amazon warehouse A-Z".
 * The sort must be STABLE so that lines within one FC keep their file order — the
 * original dashboard achieves this by pairing each row with its index before sorting.
 */
export function sortByAmazonFc(lines: readonly PoLine[]): PoLine[] {
  return [...lines]
    .map((l, i) => [l, i] as const)
    .sort(
      (a, b) =>
        a[0].amazonFc.localeCompare(b[0].amazonFc) || a[1] - b[1]
    )
    .map(([l]) => l);
}

export interface PoSummary {
  readonly lines: number;
  readonly pos: number;
  readonly amazonFcs: number;
  readonly uniqueAsins: number;
  readonly comboLines: number;
  readonly totalExpectedQuantity: number;
  readonly totalQuantityRequested: number;
  readonly poValue: number;
  readonly currencies: readonly string[];
  readonly zeroExpectedLines: number;
  readonly expectedNotEqualRequestedLines: number;
}

/** The summary cards on the Edit Line Sheet (PDF S5). */
export function summarisePo(lines: readonly PoLine[]): PoSummary {
  const currencies = [...new Set(lines.map((l) => l.currencyCode).filter(Boolean))].sort();
  return {
    lines: lines.length,
    pos: new Set(lines.map((l) => l.po)).size,
    amazonFcs: new Set(lines.map((l) => l.amazonFc)).size,
    uniqueAsins: new Set(lines.map((l) => l.asin)).size,
    // The dashboard tests Model Number for "+", not the mapped Correct SKU.
    comboLines: lines.filter((l) => l.modelNumber.includes("+")).length,
    totalExpectedQuantity: lines.reduce((a, l) => a + l.expectedQuantity, 0),
    totalQuantityRequested: lines.reduce((a, l) => a + l.quantityRequested, 0),
    poValue: Math.round(lines.reduce((a, l) => a + l.expectedQuantity * l.unitCost, 0) * 100) / 100,
    currencies,
    zeroExpectedLines: lines.filter((l) => l.expectedQuantity === 0).length,
    expectedNotEqualRequestedLines: lines.filter(
      (l) => l.expectedQuantity !== l.quantityRequested
    ).length,
  };
}

/** Amazon FC code, e.g. "BHX4" from "BHX4 - Coventry, West Midlands". */
export function fcCode(amazonFc: string): string {
  return String(amazonFc ?? "").split(" - ")[0]!.trim().toUpperCase();
}

/**
 * Packlist address split (PDF S8). The original splits at the FIRST comma, so
 * "MAN1 - Altrincham, Manchester, Manchester" yields line2 "Manchester, Manchester".
 * Preserved deliberately; flagged for confirmation.
 */
export function splitFcAddress(amazonFc: string): { line1: string; line2: string } {
  const s = String(amazonFc ?? "");
  const i = s.indexOf(",");
  return i < 0
    ? { line1: s, line2: "" }
    : { line1: s.slice(0, i).trim(), line2: s.slice(i + 1).trim() };
}
