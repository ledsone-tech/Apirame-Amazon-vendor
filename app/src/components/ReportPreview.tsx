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
  buildPacklist,
  buildTransfer,
  buildNewFormat,
  buildBarcodeLabels,
  newFormatTotals,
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

/**
 * The product picture, with the same fallback chain the printed sheet uses:
 * mapping image -> box-sheet image -> inventory image. A broken URL steps to the
 * next candidate rather than leaving a broken-image icon on a picking sheet.
 */
function NfImage({ candidates }: { candidates: readonly string[] }) {
  const first = candidates[0];
  if (!first) return <span className="noimg">—</span>;
  return (
    <img
      className="nfimg"
      src={first}
      alt=""
      loading="lazy"
      data-alt={candidates.slice(1).join("|")}
      onError={(e) => {
        const img = e.currentTarget;
        const rest = (img.dataset["alt"] ?? "").split("|").filter(Boolean);
        if (rest.length) {
          img.dataset["alt"] = rest.slice(1).join("|");
          img.src = rest[0]!;
        } else {
          img.style.visibility = "hidden";
        }
      }}
    />
  );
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
      const totals = newFormatTotals(rows);

      // Rendered as a real table rather than through <Matrix>, because this sheet
      // is not a grid of strings: it carries the product PICTURE, the WH No appears
      // only on the first row of each Amazon warehouse, and a red rule separates
      // one warehouse from the next. That is what the picker reads.
      return (
        <>
          <p className="count">
            New Format: <strong>{totals.lines.toLocaleString()}</strong> line items —{" "}
            <strong>{totals.units.toLocaleString()}</strong> units —{" "}
            <strong>{totals.warehouses}</strong> WH nos — <strong>{totals.skus}</strong> SKUs
          </p>
          <div className="tbl-wrap nfprev" style={{ maxHeight: 620 }}>
            <table className="dt nf">
              <thead>
                <tr>
                  <th style={{ width: 70 }}>WH No</th>
                  <th style={{ width: 86 }}>Image</th>
                  <th>Lineitem SKU</th>
                  <th style={{ width: 190 }}>Address 1</th>
                  <th style={{ width: 110 }}>PO ID</th>
                  <th style={{ width: 140 }}>Barcode</th>
                  <th className="num" style={{ width: 80 }}>Quantity</th>
                  <th style={{ width: 70 }}>Box No</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={r.isWarehouseStart ? "nf-whstart" : undefined}>
                    {/* Blank except on the first row of each warehouse — the
                        builder already decides this, so the screen and the
                        printed sheet cannot disagree. */}
                    <td className="whn">{r.whNo}</td>
                    <td>
                      <NfImage candidates={r.imageCandidates} />
                    </td>
                    <td><strong>{r.lineitemSku}</strong></td>
                    <td>{r.address1}</td>
                    <td>{r.poId}</td>
                    <td>{r.barcode}</td>
                    <td className="num">{r.quantity}</td>
                    <td>{r.boxNo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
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
