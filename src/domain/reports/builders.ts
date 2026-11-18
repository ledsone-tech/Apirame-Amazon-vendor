/**
 * Report builders — requirements PDF S8.
 *
 * All five reports take the SAME approved line list, so the count equality of rule 11
 * holds by construction:
 *   unit lines == Packlist == Transfer == New Format,  Barcode labels == SUM(Send Qty).
 *
 * Column orders and header strings are ported verbatim from the original dashboard,
 * because warehouse staff and downstream tooling depend on them.
 */
import type { ResolvedLine, Unit } from "../types.js";
import { fcCode, splitFcAddress } from "../po/parser.js";
import { formatWhNumber } from "../decisions/minimum-value.js";
import { barcodePageLabel } from "./barcode.js";

export const PACKLIST_HEADER = [
  "Order ID",
  "Lineitem name",
  "Lineitem SKU",
  "Lineitem quantity",
  "Shipping address line1",
  "Shipping address line2",
] as const;

/**
 * NOTE on the Transfer header: the original's 6th column is labelled
 * "Quantity Requested" but carries Send Qty. PDF S8's preamble says "All reports use
 * Send Qty", so the VALUE is right and the LABEL is misleading. Preserved verbatim
 * and flagged for business confirmation rather than silently renamed.
 */
export const TRANSFER_HEADER = [
  "PO",
  "Vendor",
  "Warehouse",
  "External ID",
  "Model Number",
  "Quantity Requested",
  "Correct",
] as const;

export const NEW_FORMAT_HEADER = [
  "WH No",
  "Image",
  "Lineitem SKU",
  "Address 1",
  "PO ID",
  "Barcode",
  "Quantity",
  "Box No",
] as const;

export function buildPacklist(lines: readonly ResolvedLine[]): string[][] {
  return lines.map((r) => {
    const { line1, line2 } = splitFcAddress(r.line.amazonFc);
    return [r.line.po, r.line.externalId, r.correctSku, String(r.sendQty), line1, line2];
  });
}

export function buildTransfer(lines: readonly ResolvedLine[]): string[][] {
  return lines.map((r) => [
    r.line.po,
    r.line.vendor,
    r.line.amazonFc,
    r.line.externalId,
    r.line.modelNumber,
    String(r.sendQty),
    r.correctSku,
  ]);
}

export interface NewFormatRow {
  readonly whNo: string;
  readonly imageCandidates: readonly string[];
  readonly lineitemSku: string;
  readonly address1: string;
  readonly poId: string;
  readonly barcode: string;
  readonly quantity: number;
  readonly boxNo: "";
  /** True on the first row of each new Amazon FC block (the red separator). */
  readonly isWarehouseStart: boolean;
  readonly fcCode: string;
  readonly windowStart: string;
  readonly windowEnd: string;
}

/**
 * New Format rows. "WH No only on a warehouse's first row" (PDF S8), and a red
 * separator between warehouses.
 */
export function buildNewFormat(
  lines: readonly ResolvedLine[],
  whNumbers: Readonly<Record<string, number>>,
  imageLookup: (asin: string, correctSku: string) => readonly string[]
): NewFormatRow[] {
  const seen = new Set<string>();
  let previous: string | null = null;
  return lines.map((r) => {
    const code = fcCode(r.line.amazonFc);
    const isNew = !seen.has(code);
    if (isNew) seen.add(code);
    const { line1 } = splitFcAddress(r.line.amazonFc);
    const row: NewFormatRow = {
      whNo: isNew ? String(whNumbers[code] ?? seen.size) : "",
      imageCandidates: imageLookup(r.line.asin, r.correctSku),
      lineitemSku: r.correctSku,
      address1: line1,
      poId: r.line.po,
      barcode: r.line.externalId,
      quantity: r.sendQty,
      boxNo: "",
      isWarehouseStart: previous !== null && previous !== code,
      fcCode: code,
      windowStart: r.line.windowStart,
      windowEnd: r.line.windowEnd,
    };
    previous = code;
    return row;
  });
}

/**
 * Row height in pixels by quantity (PDF S8):
 * "1-7 normal, 8-12 four lines, 13-30 six, 31+ eight".
 * The original encodes this as 50 / 4x22 / 6x22 / 8x22.
 */
export function newFormatRowHeight(quantity: number): number {
  const q = Number(quantity) || 0;
  if (q > 30) return 8 * 22;
  if (q > 12) return 6 * 22;
  if (q > 7) return 4 * 22;
  return 50;
}

/** Band name, for readable assertions. */
export function newFormatRowBand(quantity: number): "normal" | "four" | "six" | "eight" {
  const q = Number(quantity) || 0;
  if (q > 30) return "eight";
  if (q > 12) return "six";
  if (q > 7) return "four";
  return "normal";
}

export interface NewFormatTotals {
  readonly lines: number;
  readonly units: number;
  readonly warehouses: number;
  readonly skus: number;
}

export function newFormatTotals(rows: readonly NewFormatRow[]): NewFormatTotals {
  return {
    lines: rows.length,
    units: rows.reduce((a, r) => a + (Number(r.quantity) || 0), 0),
    warehouses: new Set(rows.map((r) => r.fcCode)).size,
    skus: new Set(rows.map((r) => r.lineitemSku)).size,
  };
}

export interface BarcodeLabel {
  readonly po: string;
  readonly code: string;
  readonly sku: string;
  readonly whLabel: string;
  readonly pageLabel: string;
  readonly positionOnPage: number;
}

/**
 * One label per unit shipped, in Packlist order (PDF S8).
 * `labelDate` is operator-chosen; the label text is "WH 01 - 06.11.2026".
 */
export function buildBarcodeLabels(
  lines: readonly ResolvedLine[],
  whNumbers: Readonly<Record<string, number>>,
  labelDate: string
): BarcodeLabel[] {
  const flat: Omit<BarcodeLabel, "pageLabel" | "positionOnPage">[] = [];
  const seen = new Set<string>();
  for (const r of lines) {
    const code = fcCode(r.line.amazonFc);
    if (!seen.has(code)) seen.add(code);
    const n = whNumbers[code] ?? seen.size;
    const qty = Math.max(0, Number(r.sendQty) || 0);
    for (let k = 0; k < qty; k++) {
      flat.push({
        po: r.line.po,
        code: r.line.externalId.trim(),
        sku: r.correctSku,
        whLabel: `WH ${formatWhNumber(n)}`,
      });
    }
  }
  return flat.map((l, i) => ({
    ...l,
    pageLabel: barcodePageLabel(i, flat.length),
    positionOnPage: (i % 27) + 1,
    whLabel: `${l.whLabel} - ${labelDate}`,
  }));
}

export interface BoxSummarySkuRow {
  readonly sku: string;
  readonly quantity: number;
  readonly boxSize: string;
}

export interface BoxSummaryBoxRow {
  readonly boxSize: string;
  readonly units: number;
  readonly skus: number;
}

/**
 * Box Summary (PDF S8).
 *
 * IMPORTANT, and deliberate: this report is grouped by Correct SKU, so its row count
 * differs from the Packlist's by design. PDF rule 11's equality chain covers Packlist,
 * Transfer and New Format only. Phase 1 recommended surfacing this in the UI so it is
 * never mistaken for an inconsistency.
 */
export function buildBoxSummary(
  lines: readonly ResolvedLine[],
  boxSizeOf: (correctSku: string) => string
): { bySku: BoxSummarySkuRow[]; byBox: BoxSummaryBoxRow[] } {
  const bySkuMap = new Map<string, BoxSummarySkuRow>();
  for (const r of lines) {
    const k = r.correctSku.trim();
    const existing = bySkuMap.get(k);
    if (existing) {
      bySkuMap.set(k, { ...existing, quantity: existing.quantity + r.sendQty });
    } else {
      bySkuMap.set(k, { sku: k, quantity: r.sendQty, boxSize: boxSizeOf(k) });
    }
  }
  const bySku = [...bySkuMap.values()];

  const byBoxMap = new Map<string, BoxSummaryBoxRow>();
  for (const s of bySku) {
    const k = s.boxSize || "(no box size)";
    const existing = byBoxMap.get(k);
    if (existing) {
      byBoxMap.set(k, { boxSize: k, units: existing.units + s.quantity, skus: existing.skus + 1 });
    } else {
      byBoxMap.set(k, { boxSize: k, units: s.quantity, skus: 1 });
    }
  }
  return { bySku, byBox: [...byBoxMap.values()] };
}

/** Download shape: "Box size, Units only" (PDF S8). */
export function boxSummaryDownloadRows(byBox: readonly BoxSummaryBoxRow[]): string[][] {
  return byBox.map((b) => [b.boxSize === "(no box size)" ? "" : b.boxSize, String(b.units)]);
}

/**
 * Report filenames (PDF S8), e.g.
 *   Packlist_UK_Bulk_Unit3_WH01_BHX4_2026-11-04.csv
 */
export function reportFilename(opts: {
  readonly report: string;
  readonly market: string;
  readonly poType: string;
  readonly unit: Unit | string;
  readonly whNumber?: number;
  readonly fcCode?: string;
  readonly date: string;
  readonly extension: string;
}): string {
  const unitTag = String(opts.unit).replace(/\s+/g, "");
  const wh =
    opts.whNumber !== undefined && opts.fcCode
      ? `_WH${formatWhNumber(opts.whNumber)}_${opts.fcCode}`
      : "";
  return `${opts.report}_${opts.market}_${opts.poType}_${unitTag}${wh}_${opts.date}.${opts.extension}`;
}

/** Bulk ZIP folder name, e.g. "WH01_BHX4". */
export function bulkZipFolder(whNumber: number, fc: string): string {
  return `WH${formatWhNumber(whNumber)}_${fcCode(fc)}`;
}
