/**
 * Tab 3 — Stock Check (requirements PDF S5, S6, S8).
 *
 * The operator's working screen: per-line stock, warehouse override, Send Qty, and
 * the two button rows — units (plus Box Summary and Out of stock) and, once a unit is
 * chosen, the four reports for it.
 *
 * Every count shown on a unit button is the SAME approved-line list the reports use,
 * so "a unit's count must equal its Packlist count" (PDF S5) holds by construction.
 */
import { useMemo, useState } from "react";
import { useStore } from "../state/store.js";
import { DataTable, type Column } from "./DataTable.js";
import { StockLoader } from "./StockLoader.js";
import { downloadCsv, downloadXlsx, isoDate, labelDate } from "../state/ingest.js";
import { ReportPreview } from "./ReportPreview.js";
import { approvedLinesForUnit, isApprovedLine, MERGED_UNITS } from "@domain/decisions/resolve.js";
import { isOutStatus } from "@domain/warehouse/select.js";
import { formatWhNumber } from "@domain/decisions/minimum-value.js";
import { fcCode } from "@domain/po/parser.js";
import { MARKETS, type ResolvedLine, type Unit } from "@domain/types.js";
import {
  allFilesZip,
  boxSummary,
  downloadBarcode,
  downloadBoxSummary,
  downloadNewFormat,
  downloadPacklist,
  downloadTransfer,
  printNewFormat,
  type ReportContext,
} from "../reports/generate.js";
import { download } from "../state/ingest.js";

type View = "lines" | "box" | "out";
type Report = "packlist" | "transfer" | "barcode" | "newformat" | null;

export function StockCheck() {
  const store = useStore();
  const { state, batch, mapping } = store;

  const units = MARKETS[state.market].units;
  const columnLabels = MARKETS[state.market].columns;

  const [unit, setUnit] = useState<string>(units[0] ?? "");
  const [view, setView] = useState<View>("lines");
  const [report, setReport] = useState<Report>(null);
  const [q, setQ] = useState("");
  const [poFilter, setPoFilter] = useState("");
  const [fcFilter, setFcFilter] = useState("");
  const [mappingFilter, setMappingFilter] = useState<"" | "found" | "missing">("");
  const [bcDate, setBcDate] = useState(isoDate());
  const [splitByFc, setSplitByFc] = useState(false);
  const [boxAllUnits, setBoxAllUnits] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  // Bulk UK adds the merged units (PDF rule 10).
  const mergedUnits = useMemo(
    () =>
      state.poType === "Bulk" && state.market === "UK"
        ? (Object.keys(MERGED_UNITS) as (keyof typeof MERGED_UNITS)[])
        : [],
    [state.poType, state.market]
  );

  // New Format dates: Weekly = PO window, Bulk = current month (PDF S8).
  const nfDates = useMemo(() => {
    if (state.poType === "Bulk") {
      const d = new Date();
      const first = new Date(d.getFullYear(), d.getMonth(), 1);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return { start: isoDate(first), end: isoDate(last) };
    }
    const toIso = (dmy: string) => {
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dmy.trim());
      return m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : "";
    };
    const starts = store.displayLines.map((l) => toIso(l.windowStart)).filter(Boolean).sort();
    const ends = store.displayLines.map((l) => toIso(l.windowEnd)).filter(Boolean).sort();
    return { start: starts[0] ?? "", end: ends[ends.length - 1] ?? "" };
  }, [state.poType, store.displayLines]);

  const [nfStart, setNfStart] = useState("");
  const [nfEnd, setNfEnd] = useState("");
  const effStart = nfStart || nfDates.start;
  const effEnd = nfEnd || nfDates.end;

  const ctx = useMemo<ReportContext | null>(
    () =>
      batch
        ? {
            batch,
            market: state.market,
            poType: state.poType,
            unit,
            mapping,
            poFilter,
            fcFilter,
            barcodeDateIso: bcDate,
            nfStartIso: effStart,
            nfEndIso: effEnd,
          }
        : null,
    [batch, state.market, state.poType, unit, mapping, poFilter, fcFilter, bcDate, effStart, effEnd]
  );

  /** Approved line counts per unit — the figures on the unit buttons. */
  const unitCounts = useMemo(() => {
    if (!batch) return {} as Record<string, { lines: number; units: number }>;
    const out: Record<string, { lines: number; units: number }> = {};
    for (const u of [...units, ...mergedUnits]) {
      const ls = approvedLinesForUnit(batch, state.market, u, { poFilter, fcFilter });
      out[u] = { lines: ls.length, units: ls.reduce((a, r) => a + r.sendQty, 0) };
    }
    return out;
  }, [batch, units, mergedUnits, state.market, poFilter, fcFilter]);

  const outOfStockLines = useMemo(
    () =>
      batch
        ? batch.lines.filter((r) => !r.isMapped || isOutStatus(r.assignment) || r.sendQty === 0)
        : [],
    [batch]
  );

  /** The table's rows for the current view. */
  const tableRows = useMemo(() => {
    if (!batch) return [];
    const needle = q.trim().toLowerCase();
    const base =
      view === "out"
        ? outOfStockLines
        : batch.lines.filter((r) => {
            const u = String(r.assignment);
            const merged = MERGED_UNITS[unit as keyof typeof MERGED_UNITS];
            const here = merged ? (merged as readonly string[]).includes(u) : u === unit;
            if (here) return true;

            // ALSO keep a line the rules would have placed here but an operator
            // moved elsewhere. Without this the row simply vanished the moment it
            // was moved, which read as "the dropdown does not work" — the change
            // had in fact saved, there was just nowhere left to see it.
            //
            // It is shown as MOVED AWAY, not as part of this unit's picking list:
            // reports and the tab counts use `assignment` and are unaffected, so
            // this row is not picked from here.
            const cameFromHere = merged
              ? (merged as readonly string[]).includes(String(r.autoAssignment))
              : String(r.autoAssignment) === unit;
            return r.isManualWarehouse && cameFromHere;
          });

    return base.filter((r) => {
      if (poFilter && r.line.po !== poFilter) return false;
      if (fcFilter && fcCode(r.line.amazonFc) !== fcFilter) return false;
      if (mappingFilter === "found" && !r.isMapped) return false;
      if (mappingFilter === "missing" && r.isMapped) return false;
      if (needle) {
        const hay = `${r.line.po} ${r.line.asin} ${r.line.externalId} ${r.line.modelNumber} ${r.correctSku}`;
        return hay.toLowerCase().includes(needle);
      }
      return true;
    });
  }, [batch, view, unit, outOfStockLines, q, poFilter, fcFilter, mappingFilter]);

  const pos = useMemo(
    () => (batch ? [...new Set(batch.lines.map((r) => r.line.po))].sort() : []),
    [batch]
  );
  const fcList = useMemo(() => {
    if (!batch) return [] as { code: string; label: string; n: number | undefined }[];
    const m = new Map<string, string>();
    for (const r of batch.lines) m.set(fcCode(r.line.amazonFc), r.line.amazonFc);
    return [...m.entries()]
      .map(([code, label]) => ({ code, label, n: batch.whNumbers[code] }))
      .sort((a, b) => (a.n ?? 999) - (b.n ?? 999));
  }, [batch]);

  const columns = useMemo<Column<ResolvedLine>[]>(
    () => [
      { key: "po", header: "PO", render: (r) => r.line.po, sortValue: (r) => r.line.po, className: "mono" },
      {
        key: "wh",
        header: "WH",
        render: (r) => {
          const n = batch?.whNumbers[fcCode(r.line.amazonFc)];
          return n !== undefined ? formatWhNumber(n) : "—";
        },
        sortValue: (r) => batch?.whNumbers[fcCode(r.line.amazonFc)] ?? 999,
      },
      { key: "asin", header: "ASIN", render: (r) => r.line.asin, sortValue: (r) => r.line.asin, className: "mono" },
      {
        key: "ext",
        header: "External ID",
        render: (r) => r.line.externalId,
        sortValue: (r) => r.line.externalId,
        className: "mono",
      },
      {
        key: "model",
        header: "Model Number",
        render: (r) => r.line.modelNumber,
        sortValue: (r) => r.line.modelNumber,
      },
      {
        key: "csku",
        header: "Correct SKU",
        render: (r) =>
          r.correctSku ? (
            <strong>{r.correctSku}</strong>
          ) : (
            <em className="miss">Not in mapping</em>
          ),
        sortValue: (r) => r.correctSku,
      },
      {
        key: "stockSku",
        header: "Stock SKU",
        render: (r) => <span title={r.tooltip}>{r.stockSkuLabel}</span>,
        sortValue: (r) => r.stockSkuLabel,
      },
      ...columnLabels.map((label, i) => ({
        key: `slot${i}`,
        header: label,
        numeric: true,
        render: (r: ResolvedLine) => {
          const v = r.stockBySlot[i];
          return (
            <span className={typeof v === "number" && v <= 0 ? "zero" : undefined}>
              {v === "" || v === undefined ? "" : Number(v).toLocaleString()}
            </span>
          );
        },
        sortValue: (r: ResolvedLine) => {
          const v = r.stockBySlot[i];
          return typeof v === "number" ? v : -1;
        },
      })),
      {
        key: "expected",
        header: "Expected",
        numeric: true,
        render: (r) => r.line.expectedQuantity,
        sortValue: (r) => r.line.expectedQuantity,
      },
      {
        key: "warehouse",
        header: "Warehouse",
        render: (r) => {
          const manual = state.lineDecisions[r.identity]?.warehouseManual ?? null;
          return (
            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              <select
                className={manual ? "whsel manual" : "whsel"}
                value={manual ?? "auto"}
                disabled={!r.isMapped}
                onChange={(e) => {
                  const v = e.target.value;
                  const target = v === "auto" ? null : (v as Unit);
                  void store
                    .setLineDecision(r.identity, {
                      ...state.lineDecisions[r.identity],
                      warehouseManual: target,
                    })
                    .then(() => {
                      // A line sent to ANOTHER unit leaves this tab's list the
                      // instant it is saved, because the table shows one unit at a
                      // time. With no word said, that reads as "the change did not
                      // work" — which is exactly how it was reported. Moving it to
                      // the unit you are already on keeps it on screen, so only
                      // that case ever looked successful.
                      if (target && target !== unit) {
                        store.notify(
                          `${r.correctSku || r.line.asin} moved to ${target}. ` +
                            `It has left the ${unit} list — open the ${target} tab to see it.`
                        );
                      } else if (target === null) {
                        store.notify(
                          `${r.correctSku || r.line.asin} returned to Auto. ` +
                            `Rules 5 and 6 decide where it is picked from now.`
                        );
                      }
                    })
                    .catch(() => {
                      /* the store reverts the control and shows the reason */
                    });
                }}
              >
                <option value="auto">Auto</option>
                {units.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
              <StatusLabel line={r} />
            </span>
          );
        },
        sortValue: (r) => String(r.assignment),
      },
      {
        key: "send",
        header: "Send Qty",
        numeric: true,
        render: (r) => {
          const manual = state.lineDecisions[r.identity]?.sendQty;
          return (
            <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
              <input
                className={r.isManualQty ? "sqin man" : "sqin"}
                type="number"
                min={0}
                value={manual ?? r.sendQty}
                disabled={!r.isMapped}
                onChange={(e) => {
                  const raw = e.target.value;
                  const n = raw === "" ? null : Math.max(0, Math.floor(Number(raw)));
                  void store.setLineDecision(r.identity, {
                    ...state.lineDecisions[r.identity],
                    sendQty: n === null || !Number.isFinite(n) ? null : n,
                  }).catch(() => {
                    /* the store reverts the control and shows the reason */
                  });
                }}
              />
              {r.isManualQty && (
                <button
                  className="edu"
                  title="Reset to Expected Quantity"
                  onClick={() =>
                    void store.setLineDecision(r.identity, {
                      ...state.lineDecisions[r.identity],
                      sendQty: null,
                    })
                  }
                >
                  ↺
                </button>
              )}
            </span>
          );
        },
        sortValue: (r) => r.sendQty,
      },
    ],
    [batch, columnLabels, state.lineDecisions, store, units]
  );

  if (!batch) {
    return (
      <div className="empty">
        <p style={{ fontSize: 15, fontWeight: 600 }}>Stock Check needs a PO and a mapping sheet.</p>
        <p>
          {!state.batchMeta ? "Upload a PO file. " : ""}
          {!state.mappingSheet ? "Upload a mapping sheet on the Whole Mapping tab." : ""}
        </p>
      </div>
    );
  }

  // Counted from the lines ACTUALLY assigned to this unit, not from everything the
  // table is showing. The table now also displays lines an operator moved AWAY from
  // here, and counting those would inflate this unit's approved total and its units
  // to send — a number a picker acts on. Reports use `approvedLinesForUnit`, which
  // filters the same way, so the figure on screen and the figure in the file agree.
  const movedAwayCount = tableRows.filter(
    (r) => view !== "out" && r.isManualWarehouse && String(r.assignment) !== unit
  ).length;

  const approvedHere = tableRows.filter(
    (r) =>
      isApprovedLine(r, state.market) &&
      (view === "out" || !(r.isManualWarehouse && String(r.assignment) !== unit))
  );
  const box = ctx ? boxSummary({ ...ctx, unit: boxAllUnits ? units[0]! : unit }) : null;

  return (
    <>
      <StockLoader />

      {/* Row 1 — units, Box Summary, Out of stock */}
      <nav className="subnav units" role="tablist" aria-label="Unit">
        {[...units, ...mergedUnits].map((u) => (
          <button
            key={u}
            role="tab"
            aria-selected={view === "lines" && unit === u}
            onClick={() => {
              setUnit(u);
              setView("lines");
              setReport(null);
            }}
          >
            {u} <b>{unitCounts[u]?.lines ?? 0}</b>
          </button>
        ))}
        <span className="navsep" aria-hidden="true" />
        <button className="st-pl" role="tab" aria-selected={view === "box"} onClick={() => setView("box")}>
          Box Summary
        </button>
        <button className="st-no" role="tab" aria-selected={view === "out"} onClick={() => setView("out")}>
          Out of stock <b>{outOfStockLines.length}</b>
        </button>
      </nav>

      {/* Row 2 — the four reports for the chosen unit */}
      {view === "lines" && (
        <nav className="subnav views" role="tablist" aria-label="Report">
          {(
            [
              ["packlist", "Packlist"],
              ["transfer", "Warehouse Transfer"],
              ["barcode", "Barcode"],
              ["newformat", "New Format"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              role="tab"
              aria-selected={report === v}
              onClick={() => setReport(report === v ? null : v)}
            >
              {label}{" "}
              <b>
                {v === "barcode" ? (unitCounts[unit]?.units ?? 0) : (unitCounts[unit]?.lines ?? 0)}
              </b>
            </button>
          ))}
        </nav>
      )}

      {/* filters */}
      <section className="filters">
        <input
          type="search"
          placeholder="PO, ASIN, EAN, Model Number, Correct SKU"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 280 }}
        />
        <select value={poFilter} onChange={(e) => setPoFilter(e.target.value)}>
          <option value="">All POs ({pos.length})</option>
          {pos.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <select value={fcFilter} onChange={(e) => setFcFilter(e.target.value)}>
          <option value="">All Amazon warehouses ({fcList.length})</option>
          {fcList.map((f) => (
            <option key={f.code} value={f.code}>
              {f.n !== undefined ? `WH ${formatWhNumber(f.n)} — ` : "(cut) "}
              {f.label}
            </option>
          ))}
        </select>
        <div className="seg" aria-label="Mapping">
          {(
            [
              ["", "All"],
              ["found", "Found"],
              ["missing", "Not in mapping"],
            ] as const
          ).map(([v, label]) => (
            <button key={v} aria-pressed={mappingFilter === v} onClick={() => setMappingFilter(v)}>
              {label}
            </button>
          ))}
        </div>
        <label className="mosc">
          <input
            type="checkbox"
            checked={state.settings.stockLimitEnabled}
            onChange={(e) =>
              store.setSettings({ ...state.settings, stockLimitEnabled: e.target.checked })
            }
          />
          Stock limit
          <input
            type="number"
            min={1}
            value={state.settings.stockLimit}
            disabled={!state.settings.stockLimitEnabled}
            onChange={(e) =>
              store.setSettings({
                ...state.settings,
                stockLimit: Math.max(1, Number(e.target.value) || 1),
              })
            }
          />
        </label>
      </section>

      {/* report action bar */}
      {view === "lines" && ctx && (
        <section className="filters">
          <button className="dlb" onClick={() => store.notify(`Packlist: ${downloadPacklist(ctx)} lines`)}>
            Packlist CSV
          </button>
          <button className="dlb" data-f="csv" onClick={() => store.notify(`Transfer: ${downloadTransfer(ctx)} lines`)}>
            Transfer CSV
          </button>
          <button
            className="dlb"
            disabled={pdfBusy}
            onClick={async () => {
              setPdfBusy(true);
              try {
                const n = await downloadBarcode(ctx);
                store.notify(`Barcode: ${n} labels`);
              } catch (err) {
                store.fail(err instanceof Error ? err.message : String(err));
              } finally {
                setPdfBusy(false);
              }
            }}
          >
            {pdfBusy ? "Building PDF…" : "Barcode PDF"}
          </button>
          <button className="dlb" data-f="csv" onClick={() => store.notify(`New Format: ${downloadNewFormat(ctx)} lines`)}>
            New Format HTML
          </button>
          <button
            className="dlb"
            data-f="csv"
            onClick={() => {
              if (!printNewFormat(ctx)) store.fail("The print window was blocked by the browser.");
            }}
          >
            Print New Format
          </button>
          <button
            className="dlb"
            disabled={zipBusy}
            onClick={async () => {
              setZipBusy(true);
              try {
                const z = await allFilesZip(ctx, { splitByFc });
                download(z.filename, z.blob, "application/zip");
                store.notify(
                  `${z.filename} — ${z.folders ? `${z.folders} warehouse folders x 4 files` : "4 files"}`
                );
              } catch (err) {
                store.fail(err instanceof Error ? err.message : String(err));
              } finally {
                setZipBusy(false);
              }
            }}
          >
            {zipBusy ? "Building ZIP…" : "All 4 files (ZIP)"}
          </button>
          <label className="mosc">
            Label date
            <input type="date" value={bcDate} onChange={(e) => setBcDate(e.target.value)} />
          </label>
          <label className="mosc">
            NF dates
            <input type="date" value={effStart} onChange={(e) => setNfStart(e.target.value)} />
            <input type="date" value={effEnd} onChange={(e) => setNfEnd(e.target.value)} />
          </label>
          {state.poType === "Bulk" && (
            <label className="mosc">
              <input
                type="checkbox"
                checked={splitByFc}
                onChange={(e) => setSplitByFc(e.target.checked)}
              />
              ZIP: one folder per Amazon warehouse
            </label>
          )}
        </section>
      )}

      {/* body */}
      {view === "box" && box ? (
        <>
          <section className="filters">
            <label className="mosc">
              <input
                type="checkbox"
                checked={boxAllUnits}
                onChange={(e) => setBoxAllUnits(e.target.checked)}
              />
              All units
            </label>
            <span className="muted">
              {box.bySku.length} SKUs · {box.bySku.reduce((a, o) => a + o.quantity, 0).toLocaleString()} units ·{" "}
              {box.byBox.length} box sizes ·{" "}
              {box.bySku.filter((o) => !o.boxSize).length} without a box size
            </span>
            <button
              className="dlb"
              data-f="csv"
              style={{ marginLeft: "auto" }}
              onClick={() => ctx && store.notify(`Box Summary: ${downloadBoxSummary(ctx)} box sizes`)}
            >
              Download CSV (Box size, Units)
            </button>
            <button
              className="dlb"
              onClick={() => {
                void downloadXlsx(
                  `Box_Summary_${state.market}_${state.poType}_${isoDate()}.xlsx`,
                  ["Box size", "Units"],
                  box.byBox.map((b) => [b.boxSize === "(no box size)" ? "" : b.boxSize, String(b.units)]),
                  "Box Summary"
                ).catch((e) => store.fail(e instanceof Error ? e.message : String(e)));
              }}
            >
              Download Excel
            </button>
          </section>
          <div className="banner banner-info">
            Box Summary is grouped by <strong>Correct SKU</strong>, so its row count is expected to
            differ from the Packlist's line count. The unit totals still reconcile.
          </div>
          <div className="bsgrid">
            <div>
              <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Per SKU</h3>
              <DataTable
                rows={box.bySku}
                columns={[
                  { key: "sku", header: "Lineitem SKU", render: (o) => o.sku, sortValue: (o) => o.sku },
                  { key: "q", header: "Quantity", numeric: true, render: (o) => o.quantity, sortValue: (o) => o.quantity },
                  {
                    key: "box",
                    header: "Box size",
                    render: (o) => (o.boxSize ? <span className="boxtag">{o.boxSize}</span> : <em className="miss">Missing</em>),
                    sortValue: (o) => o.boxSize,
                  },
                ]}
                rowKey={(o) => o.sku}
                maxHeight={520}
              />
            </div>
            <div>
              <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Per box size</h3>
              <DataTable
                rows={box.byBox}
                columns={[
                  { key: "box", header: "Box size", render: (o) => o.boxSize, sortValue: (o) => o.boxSize },
                  { key: "u", header: "Units", numeric: true, render: (o) => o.units, sortValue: (o) => o.units },
                  { key: "s", header: "SKUs", numeric: true, render: (o) => o.skus, sortValue: (o) => o.skus },
                ]}
                rowKey={(o) => o.boxSize}
                maxHeight={520}
              />
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="count">
            {view === "out" ? (
              <>
                <strong>{tableRows.length.toLocaleString()}</strong> line(s) not currently shipping.
                Set a warehouse to place one — the quantity is never reduced automatically.
              </>
            ) : (
              <>
                <strong>{unit}</strong>: showing {tableRows.length.toLocaleString()} line(s),{" "}
                {approvedHere.length.toLocaleString()} approved ·{" "}
                {approvedHere.reduce((a, r) => a + r.sendQty, 0).toLocaleString()} units to send
                {movedAwayCount > 0 && (
                  <>
                    {" · "}
                    <span className="muted">
                      {movedAwayCount} moved to another unit (shown dimmed, not counted here)
                    </span>
                  </>
                )}
              </>
            )}
          </p>
          {/* Selecting a report shows WHAT IT CONTAINS, from the same builders the
              downloads use. An operator approving a shipment should not have to
              download a file and open it elsewhere to see what the warehouse will
              be told to pick. */}
          {report && view === "lines" ? (
            <ReportPreview
              kind={report}
              lines={approvedHere}
              whNumbers={batch.whNumbers}
              mapping={mapping}
              labelDate={labelDate(bcDate)}
            />
          ) : (
            <DataTable
              rows={tableRows}
              columns={columns}
              rowKey={(r) => r.identity}
              estimateRowHeight={36}
              maxHeight={620}
              rowClassName={(r) => {
              const movedAway = r.isManualWarehouse && String(r.assignment) !== unit;
              if (movedAway) return "st-manual st-movedaway";
              return r.isManualWarehouse || r.isManualQty ? "st-manual" : undefined;
            }}
              emptyMessage={
                view === "out" ? "Nothing is out of stock." : `No lines assigned to ${unit}.`
              }
            />
          )}
          <section className="filters" style={{ marginTop: 10 }}>
            <button
              className="dlb"
              data-f="csv"
              onClick={() =>
                downloadCsv(
                  `Stock_Check_${state.market}_${state.poType}_${isoDate()}.csv`,
                  [
                    "PO", "WH No", "ASIN", "External ID", "Model Number", "Correct SKU", "Stock SKU",
                    ...columnLabels, "Expected", "Warehouse", "Send Qty",
                  ],
                  tableRows.map((r) => [
                    r.line.po,
                    (() => {
                      const n = batch.whNumbers[fcCode(r.line.amazonFc)];
                      return n !== undefined ? formatWhNumber(n) : "";
                    })(),
                    r.line.asin,
                    r.line.externalId,
                    r.line.modelNumber,
                    r.correctSku,
                    r.stockSkuLabel,
                    ...columnLabels.map((_, i) => String(r.stockBySlot[i] ?? "")),
                    String(r.line.expectedQuantity),
                    String(r.assignment),
                    String(r.sendQty),
                  ])
                )
              }
            >
              Download Stock Check CSV
            </button>
          </section>
        </>
      )}
    </>
  );
}

function StatusLabel({ line }: { readonly line: ResolvedLine }) {
  const s = String(line.assignment);
  if (!line.isMapped) return <span className="miss">no SKU</span>;
  // Mirrors the original's colour scheme: F2&F3 teal, Unit 3 blue, Unit 4 amber,
  // and every out-of-stock / cut status red.
  const cls =
    s === "F2&F3" || s === "Germany"
      ? "wh wh-f2f3"
      : s === "Unit 3"
        ? "wh wh-unit3"
        : s === "Unit 4"
          ? "wh wh-unit4"
          : "wh wh-out";
  return (
    <span className={cls} title={line.isManualWarehouse ? "Manual choice" : "Rule-based"}>
      {s}
      {line.isManualWarehouse ? " (manual)" : ""}
    </span>
  );
}
