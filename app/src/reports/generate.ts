/**
 * Report generation — all six outputs of requirements PDF S8.
 *
 * Every report derives from ONE approved line list (`approvedLinesForUnit`), which is
 * what makes rule 11's count equality hold by construction rather than by coincidence.
 *
 * Geometry, column orders and filenames are the ported, test-pinned values from
 * `@domain/reports/*`. Nothing here invents a layout.
 */
/** jsPDF (~380 kB with html2canvas) and JSZip are loaded only when a report is
 *  actually generated, so they stay out of the initial bundle. */
async function pdfLib() {
  return (await import("jspdf")).default;
}
async function zipLib() {
  return (await import("jszip")).default;
}
import type { Market, PoType, ResolvedLine, Unit } from "@domain/types.js";
import type { ResolvedBatch } from "@domain/decisions/resolve.js";
import { approvedLinesForUnit } from "@domain/decisions/resolve.js";
import {
  buildBarcodeLabels,
  buildBoxSummary,
  buildNewFormat,
  buildPacklist,
  buildTransfer,
  bulkZipFolder,
  newFormatRowHeight,
  newFormatTotals,
  reportFilename,
  boxSummaryDownloadRows,
  NEW_FORMAT_HEADER,
  PACKLIST_HEADER,
  TRANSFER_HEADER,
} from "@domain/reports/builders.js";
import { BARCODE_LAYOUT, barcodePageCount, encodeEan13 } from "@domain/reports/barcode.js";
import { fcCode } from "@domain/po/parser.js";
import type { MappingIndex } from "@domain/mapping/mapping-index.js";
import { download, downloadCsv, isoDate, labelDate, toCsv } from "../state/ingest.js";

export interface ReportContext {
  readonly batch: ResolvedBatch;
  readonly market: Market;
  readonly poType: PoType;
  readonly unit: Unit | string;
  readonly mapping: MappingIndex;
  /** Active filters, so exports match what the screen shows (PDF S6). */
  readonly poFilter?: string;
  readonly fcFilter?: string;
  /** Operator-chosen barcode label date, ISO. */
  readonly barcodeDateIso: string;
  /** New Format header dates, ISO. */
  readonly nfStartIso: string;
  readonly nfEndIso: string;
}

function lines(ctx: ReportContext): ResolvedLine[] {
  return approvedLinesForUnit(ctx.batch, ctx.market, ctx.unit, {
    poFilter: ctx.poFilter ?? "",
    fcFilter: ctx.fcFilter ?? "",
    // PDF rule 10: inside a warehouse, Bulk groups lines by SKU.
    groupBySku: ctx.poType === "Bulk",
  });
}

function name(ctx: ReportContext, report: string, ext: string, fc?: string): string {
  const whNumber = fc ? ctx.batch.whNumbers[fc] : undefined;
  return reportFilename({
    report,
    market: ctx.market,
    poType: ctx.poType,
    unit: ctx.unit,
    ...(whNumber !== undefined && fc ? { whNumber, fcCode: fc } : {}),
    date: isoDate(),
    extension: ext,
  });
}

// --- 1. Packlist CSV --------------------------------------------------------
export function packlistCsv(ctx: ReportContext): { filename: string; csv: string; count: number } {
  const rows = buildPacklist(lines(ctx));
  return {
    filename: name(ctx, "Packlist", "csv", ctx.fcFilter),
    csv: toCsv(PACKLIST_HEADER, rows),
    count: rows.length,
  };
}

// --- 2. Warehouse Transfer CSV ---------------------------------------------
export function transferCsv(ctx: ReportContext): { filename: string; csv: string; count: number } {
  const rows = buildTransfer(lines(ctx));
  return {
    filename: name(ctx, "Warehouse_Transfer", "csv", ctx.fcFilter),
    csv: toCsv(TRANSFER_HEADER, rows),
    count: rows.length,
  };
}

// --- 3. Barcode labels PDF -------------------------------------------------
/**
 * A4, 3 x 9 labels of 60.5 x 27.1 mm with dashed cut lines. Each label carries
 * "WH 01 - 06.11.2026", an EAN-13 barcode of the External ID, and the number
 * beneath it. One label per unit shipped, in Packlist order. Page number bottom right.
 */
export async function barcodePdf(
  ctx: ReportContext
): Promise<{ filename: string; blob: Blob; count: number }> {
  const labels = buildBarcodeLabels(lines(ctx), ctx.batch.whNumbers, labelDate(ctx.barcodeDateIso));
  const L = BARCODE_LAYOUT;
  const JsPDF = await pdfLib();
  const doc = new JsPDF({ unit: "pt", format: "a4", compress: true });
  const pages = barcodePageCount(labels.length);

  labels.forEach((label, i) => {
    const onPage = i % L.perPage;
    if (onPage === 0 && i > 0) doc.addPage();
    const col = onPage % L.cols;
    const row = Math.floor(onPage / L.cols);
    const x = L.x0 + col * L.px;
    const y = L.y0 + row * L.py;

    // dashed cut outline
    doc.setLineDashPattern([2, 2], 0);
    doc.setDrawColor(170, 170, 170);
    doc.setLineWidth(0.5);
    doc.rect(x, y, L.w, L.h);
    doc.setLineDashPattern([], 0);

    // header: "WH 01 - 06.11.2026"
    doc.setFont("helvetica", "bold");
    doc.setFontSize(L.fsHead);
    doc.setTextColor(0, 0, 0);
    doc.text(label.whLabel, x + L.w / 2, y + L.head, { align: "center" });

    // EAN-13 bars
    const enc = encodeEan13(label.code);
    if (enc.bits) {
      const bw = L.barW / enc.bits.length;
      const bx = x + (L.w - L.barW) / 2;
      doc.setFillColor(0, 0, 0);
      for (let b = 0; b < enc.bits.length; b++) {
        if (enc.bits[b] === "1") doc.rect(bx + b * bw, y + L.barTop, bw, L.barH, "F");
      }
    } else {
      doc.setFontSize(6);
      doc.text("(no barcode)", x + L.w / 2, y + L.barTop + L.barH / 2, { align: "center" });
    }

    // the number under the bars
    doc.setFont("helvetica", "normal");
    doc.setFontSize(L.fsNum);
    doc.text(enc.gtin13 ?? label.code, x + L.w / 2, y + L.num, { align: "center" });

    // page footer, bottom right
    if (onPage === 0 || i === labels.length - 1) {
      const pageNo = Math.floor(i / L.perPage) + 1;
      doc.setFontSize(7);
      doc.setTextColor(120, 120, 120);
      doc.text(`${pageNo} / ${pages}`, 595.28 - 28.8, 841.89 - 18, { align: "right" });
      doc.setTextColor(0, 0, 0);
    }
  });

  if (labels.length === 0) {
    doc.setFontSize(12);
    doc.text("No approved lines for this unit.", 40, 60);
  }

  return {
    filename: name(ctx, "Barcode", "pdf", ctx.fcFilter).replace(
      isoDate(),
      labelDate(ctx.barcodeDateIso).replace(/\./g, "-")
    ),
    blob: doc.output("blob"),
    count: labels.length,
  };
}

// --- 4. New Format A4 (HTML to print / save as PDF) -----------------------
const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!
  );

/** ISO -> MM/DD/YYYY, as PDF S8 specifies for the New Format header. */
function mdy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

export function newFormatHtml(ctx: ReportContext): {
  filename: string;
  html: string;
  count: number;
} {
  const approved = lines(ctx);
  const rows = buildNewFormat(approved, ctx.batch.whNumbers, (asin, sku) =>
    ctx.mapping.imageCandidates(asin, sku)
  );
  const totals = newFormatTotals(rows);

  const body = rows
    .map((r) => {
      const cands = r.imageCandidates;
      const img = cands.length
        ? `<img src="${esc(cands[0])}" data-alt="${esc(cands.slice(1).join("|"))}" alt="" ` +
          `onerror="var a=(this.dataset.alt||'').split('|').filter(Boolean);` +
          `if(a.length){this.dataset.alt=a.slice(1).join('|');this.src=a[0];}else{this.remove();}">`
        : "";
      return (
        `<tr${r.isWarehouseStart ? ' class="whstart"' : ""}>` +
        `<td class="wh">${esc(r.whNo)}</td>` +
        `<td class="im">${img}</td>` +
        `<td class="sku">${esc(r.lineitemSku)}</td>` +
        `<td>${esc(r.address1)}</td>` +
        `<td>${esc(r.poId)}</td>` +
        `<td>${esc(r.barcode)}</td>` +
        `<td class="q">${esc(r.quantity)}</td>` +
        `<td class="box" style="height:${newFormatRowHeight(r.quantity)}px"></td>` +
        `</tr>`
      );
    })
    .join("");

  const html = `<!doctype html><html><head><meta charset="utf-8">
<title>New Format - ${esc(ctx.unit)}</title>
<style>
@page{size:A4;margin:14mm 10mm 14mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font:9pt "Segoe UI",Arial,Helvetica,sans-serif;color:#1f2430;margin:0 auto;max-width:760px;padding:0 8px}
@media print{body{max-width:none;padding:0}}
.top{display:flex;justify-content:space-between;align-items:flex-start;margin:0 0 22px}
.stats{display:flex;gap:40px;align-items:flex-end}
.stats b{display:block;font:900 19.5pt "Segoe UI Black","Segoe UI",Arial,sans-serif;line-height:1.1}
.stats span{font:700 8.2pt "Segoe UI",Arial,sans-serif;letter-spacing:.06em}
.unitbox{border:2px solid #1f2430;border-radius:8px;padding:6px 14px}
.dates{display:flex;gap:22px}
.dates div{font:700 7.9pt "Segoe UI",Arial,sans-serif;letter-spacing:.06em}
.dates span{display:block;border:1px solid #1f2430;border-radius:7px;padding:7px 14px;
  font:400 9.7pt "Segoe UI",Arial,sans-serif;margin-top:6px;width:186px}
table{width:100%;border-collapse:collapse}
th,td{border:1px solid #9aa0ad;padding:3px 5px;vertical-align:middle;font-size:8.6pt}
th{background:#eef0f4;font-weight:700;text-align:left}
td.wh{text-align:center;font-weight:700;width:34px}
td.im{width:52px;text-align:center}td.im img{max-width:46px;max-height:46px;object-fit:contain}
td.sku{font-weight:600}
td.q{text-align:center;font-weight:700;width:46px}
td.box{width:120px}
tr.whstart td{border-top:2.5px solid #d22}
</style></head><body>
<div class="top">
  <div class="stats">
    <div><b>${totals.lines}</b><span>LINE ITEMS</span></div>
    <div><b>${totals.units}</b><span>TOTAL UNITS</span></div>
    <div><b>${totals.warehouses}</b><span>WH NO'S</span></div>
    <div class="unitbox"><b>${esc(ctx.unit)}</b><span>WAREHOUSE</span></div>
  </div>
  <div class="dates">
    <div>START DATE<span>${esc(mdy(ctx.nfStartIso))}</span></div>
    <div>END DATE<span>${esc(mdy(ctx.nfEndIso))}</span></div>
  </div>
</div>
<table><thead><tr>${NEW_FORMAT_HEADER.map(
    (h) => `<th>${esc(h)}</th>`
  ).join("")}</tr></thead><tbody>${body}</tbody></table>
</body></html>`;

  return { filename: name(ctx, "New_Format", "html", ctx.fcFilter), html, count: rows.length };
}

/** Opens the New Format in a print window (PDF S9: print on A4 from Chrome). */
export function printNewFormat(ctx: ReportContext): boolean {
  const { html } = newFormatHtml(ctx);
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.addEventListener("load", () => setTimeout(() => w.print(), 300));
  return true;
}

// --- 5. Box Summary --------------------------------------------------------
export function boxSummary(ctx: ReportContext) {
  return buildBoxSummary(lines(ctx), (sku) => ctx.mapping.boxSize(sku));
}

export function boxSummaryCsv(ctx: ReportContext): { filename: string; csv: string; count: number } {
  const { byBox } = boxSummary(ctx);
  const rows = boxSummaryDownloadRows(byBox);
  return {
    filename: name(ctx, "Box_Summary", "csv", ctx.fcFilter),
    // PDF S8: the download is "Box size, Units only".
    csv: toCsv(["Box size", "Units"], rows),
    count: rows.length,
  };
}

// --- 6. ZIP of all four unit files ----------------------------------------
/**
 * PDF S8: "Packlist, Transfer, Barcode, New Format for the unit; Bulk: one folder per
 * warehouse (WH01_BHX4)."
 */
export async function allFilesZip(
  ctx: ReportContext,
  options: { readonly splitByFc: boolean }
): Promise<{ filename: string; blob: Blob; folders: number }> {
  const JsZip = await zipLib();
  const zip = new JsZip();
  const fcs = options.splitByFc
    ? [
        ...new Set(
          lines({ ...ctx, fcFilter: "" }).map((l) => fcCode(l.line.amazonFc))
        ),
      ]
        .filter(Boolean)
        .sort()
    : [];

  const addFour = async (target: InstanceType<typeof JsZip>, c: ReportContext) => {
    const pl = packlistCsv(c);
    const tr = transferCsv(c);
    const bc = await barcodePdf(c);
    const nf = newFormatHtml(c);
    target.file(pl.filename, "﻿" + pl.csv);
    target.file(tr.filename, "﻿" + tr.csv);
    target.file(bc.filename, bc.blob);
    target.file(nf.filename, nf.html);
  };

  let folders = 0;
  if (fcs.length) {
    for (const fc of fcs) {
      const n = ctx.batch.whNumbers[fc];
      if (n === undefined) continue; // a cut FC has no WH number and ships nothing
      const dir = zip.folder(bulkZipFolder(n, fc));
      if (!dir) continue;
      await addFour(dir, { ...ctx, fcFilter: fc });
      folders++;
    }
  } else {
    await addFour(zip, ctx);
  }

  const unitTag = String(ctx.unit).replace(/\s+/g, "");
  const filename =
    `All_Files_${ctx.market}_${ctx.poType}_${unitTag}` +
    (ctx.fcFilter ? `_${ctx.fcFilter}` : "") +
    `_${isoDate()}.zip`;
  return { filename, blob: await zip.generateAsync({ type: "blob" }), folders };
}

// --- download helpers ------------------------------------------------------
export function downloadPacklist(ctx: ReportContext): number {
  const r = packlistCsv(ctx);
  download(r.filename, "﻿" + r.csv, "text/csv;charset=utf-8");
  return r.count;
}
export function downloadTransfer(ctx: ReportContext): number {
  const r = transferCsv(ctx);
  download(r.filename, "﻿" + r.csv, "text/csv;charset=utf-8");
  return r.count;
}
export async function downloadBarcode(ctx: ReportContext): Promise<number> {
  const r = await barcodePdf(ctx);
  download(r.filename, r.blob, "application/pdf");
  return r.count;
}
export function downloadNewFormat(ctx: ReportContext): number {
  const r = newFormatHtml(ctx);
  download(r.filename, r.html, "text/html;charset=utf-8");
  return r.count;
}
export function downloadBoxSummary(ctx: ReportContext): number {
  const r = boxSummaryCsv(ctx);
  download(r.filename, "﻿" + r.csv, "text/csv;charset=utf-8");
  return r.count;
}
export { downloadCsv };
