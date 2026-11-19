/**
 * What each report CONTAINS, on screen, before anyone downloads it.
 *
 * Until now Packlist, Warehouse Transfer, New Format and Barcode could only be
 * checked by downloading a file and opening it elsewhere. An operator approving a
 * shipment had to take the line count on trust, which is the one thing they should
 * not have to do: these files tell a warehouse what to pick.
 *
 * The rows here are built by the SAME builders the downloads use, with the same
 * headers, from the same approved lines — not re-derived. So what is on screen is
 * what lands in the file, and a discrepancy between the two is impossible rather
 * than merely unlikely. Box Summary already had its own on-screen tables and keeps
 * them.
 */
import { useMemo } from "react";
import { DataTable } from "./DataTable.js";
import {
  PACKLIST_HEADER,
  TRANSFER_HEADER,
  NEW_FORMAT_HEADER,
  buildPacklist,
  buildTransfer,
  buildNewFormat,
  buildBarcodeLabels,
  type NewFormatRow,
} from "@domain/reports/builders.js";
import type { MappingIndex } from "@domain/mapping/mapping-index.js";
import type { ResolvedLine } from "@domain/types.js";

export type ReportKind = "packlist" | "transfer" | "barcode" | "newformat";

export interface ReportPreviewProps {
  readonly kind: ReportKind;
  /** The approved lines for the chosen unit, in report order. */
  readonly lines: readonly ResolvedLine[];
  readonly whNumbers: Readonly<Record<string, number>>;
  readonly mapping: MappingIndex;
  readonly labelDate: string;
}

/** Renders a header + string matrix as a sortable table. */
function Matrix({
  header,
  rows,
  caption,
}: {
  header: readonly string[];
  rows: readonly string[][];
  caption: string;
}) {
  interface Row {
    readonly i: number;
    readonly cells: readonly string[];
  }
  const objects = useMemo<Row[]>(
    () => rows.map((r, i) => ({ i, cells: r })),
    [rows]
  );
  return (
    <>
      <p className="count">{caption}</p>
      <DataTable
        rows={objects}
        columns={header.map((h, c) => ({
          key: `c${c}`,
          header: h,
          // Quantity columns read as numbers so a sort is numeric, not lexical.
          numeric: /quantity|qty/i.test(h),
          render: (o: Row) => o.cells[c] ?? "",
          sortValue: (o: Row) =>
            /quantity|qty/i.test(h) ? Number(o.cells[c] ?? 0) : (o.cells[c] ?? ""),
        }))}
        rowKey={(o: Row) => String(o.i)}
        maxHeight={520}
      />
    </>
  );
}

export function ReportPreview({
  kind,
  lines,
  whNumbers,
  mapping,
  labelDate,
}: ReportPreviewProps) {
  const body = useMemo(() => {
    if (kind === "packlist") {
      const rows = buildPacklist(lines);
      return (
        <Matrix
          header={PACKLIST_HEADER}
          rows={rows}
          caption={`${rows.length.toLocaleString()} Packlist line(s) — exactly what the CSV contains.`}
        />
      );
    }

    if (kind === "transfer") {
      const rows = buildTransfer(lines);
      return (
        <>
          <div className="banner banner-info">
            The 6th column is labelled <strong>Quantity Requested</strong> but carries{" "}
            <strong>Send Qty</strong>. That is the original's wording, kept verbatim so the
            file matches what the warehouse already receives — the value is the right one.
          </div>
          <Matrix
            header={TRANSFER_HEADER}
            rows={rows}
            caption={`${rows.length.toLocaleString()} Transfer line(s) — exactly what the CSV contains.`}
          />
        </>
      );
    }

    if (kind === "newformat") {
      const rows: NewFormatRow[] = buildNewFormat(lines, whNumbers, (asin, sku) =>
        mapping.imageCandidates(asin, sku)
      );
      const matrix = rows.map((r) => [
        r.whNo,
        // The printed sheet shows a picture; here the useful fact is whether one
        // was found at all, since a missing image is a picking problem.
        r.imageCandidates.length > 0 ? "yes" : "—",
        r.lineitemSku,
        r.address1,
        r.poId,
        r.barcode,
        String(r.quantity),
        r.boxNo,
      ]);
      const units = rows.reduce((a, r) => a + r.quantity, 0);
      return (
        <Matrix
          header={NEW_FORMAT_HEADER}
          rows={matrix}
          caption={
            `${rows.length.toLocaleString()} New Format row(s), ${units.toLocaleString()} unit(s). ` +
            `The printed sheet shows the product image; this table shows whether one was found.`
          }
        />
      );
    }

    // barcode
    const labels = buildBarcodeLabels(lines, whNumbers, labelDate);
    const matrix = labels.map((l) => [
      l.whLabel,
      l.code,
      l.sku,
      l.po,
      l.pageLabel,
      String(l.positionOnPage),
    ]);
    return (
      <>
        <div className="banner banner-info">
          <strong>One row per unit</strong>, not per line — {labels.length.toLocaleString()} label(s)
          for {lines.reduce((a, l) => a + l.sendQty, 0).toLocaleString()} approved unit(s). A4, 3 × 9
          per page.
        </div>
        <Matrix
          header={["WH / date", "EAN-13", "Correct SKU", "PO", "Page", "Position"]}
          rows={matrix}
          caption={`${labels.length.toLocaleString()} barcode label(s) — one per unit, in Packlist order.`}
        />
      </>
    );
  }, [kind, lines, whNumbers, mapping, labelDate]);

  if (lines.length === 0) {
    return (
      <div className="banner banner-warn">
        No approved lines for this unit, so this report would be empty. Nothing is hidden —
        a line needs a Correct SKU, a warehouse and a Send Qty above zero.
      </div>
    );
  }

  return <section className="repprev">{body}</section>;
}
