/**
 * Tab 1 — Edit Line Sheet (requirements PDF S5).
 *
 * Shows summary cards, the PO lines EXACTLY as uploaded (sorted by Amazon FC A-Z),
 * and the warehouse value-check table with Keep/Cut. Contains no business logic:
 * every figure comes from the proven domain rules via the store.
 */
import { useMemo, useState } from "react";
import { useStore } from "../state/store.js";
import { ColumnPicker, DataTable, type Column } from "./DataTable.js";
import { downloadCsv, downloadXlsx, isoDate } from "../state/ingest.js";
import { formatWhNumber } from "@domain/decisions/minimum-value.js";
import type { PoLine } from "@domain/types.js";

type LineType = "" | "combo" | "single";

export function EditLineSheet() {
  const store = useStore();
  const { state, displayLines, summary, batch } = store;

  const [q, setQ] = useState("");
  const [poFilter, setPoFilter] = useState("");
  const [fcFilter, setFcFilter] = useState("");
  const [lineType, setLineType] = useState<LineType>("");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const header = state.batchMeta?.header ?? [];

  const columns = useMemo<Column<PoLine>[]>(
    () =>
      header.map((h) => ({
        key: h,
        header: h,
        render: (l) => l.raw[h] ?? "",
        sortValue: (l) => {
          const v = l.raw[h] ?? "";
          const n = Number(v);
          return v !== "" && Number.isFinite(n) ? n : v;
        },
        numeric: ["Quantity Requested", "Expected Quantity", "Unit Cost"].includes(h),
      })),
    [header]
  );

  const pos = useMemo(
    () => [...new Set(displayLines.map((l) => l.po))].sort(),
    [displayLines]
  );
  const fcs = useMemo(
    () => [...new Set(displayLines.map((l) => l.amazonFc))].sort(),
    [displayLines]
  );

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return displayLines.filter((l) => {
      if (poFilter && l.po !== poFilter) return false;
      if (fcFilter && l.amazonFc !== fcFilter) return false;
      if (lineType) {
        const isCombo = l.modelNumber.includes("+");
        if ((lineType === "combo") !== isCombo) return false;
      }
      if (needle) {
        // Search across every original value, as the dashboard does.
        return Object.values(l.raw).join(" ").toLowerCase().includes(needle);
      }
      return true;
    });
  }, [displayLines, q, poFilter, fcFilter, lineType]);

  const exportRows = useMemo(
    () =>
      filtered.map((l) =>
        header.filter((h) => !hidden.has(h)).map((h) => l.raw[h] ?? "")
      ),
    [filtered, header, hidden]
  );
  const exportHeader = useMemo(() => header.filter((h) => !hidden.has(h)), [header, hidden]);

  if (!state.batchMeta) {
    return (
      <div className="empty">
        <p style={{ fontSize: 15, fontWeight: 600 }}>No PO loaded for {state.market} {state.poType}.</p>
        <p>Use <strong>Upload PO file</strong> in the header to load an Amazon Vendor Central
        “Edit Line Items” export (CSV or XLSX).</p>
      </div>
    );
  }

  const whNumbers = batch?.whNumbers ?? {};

  return (
    <>
      {summary && (
        <section className="stats">
          <div className="stat"><b>{summary.lines.toLocaleString()}</b><span>PO LINES</span></div>
          <div className="stat"><b>{summary.pos}</b><span>POs</span></div>
          <div className="stat"><b>{summary.amazonFcs}</b><span>AMAZON FCs</span></div>
          <div className="stat"><b>{summary.uniqueAsins}</b><span>UNIQUE ASINs</span></div>
          <div className="stat"><b>{summary.comboLines}</b><span>COMBO LINES</span></div>
          <div className="stat"><b>{summary.totalExpectedQuantity.toLocaleString()}</b><span>UNITS</span></div>
          <div className="stat">
            <b>{summary.poValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}</b>
            <span>PO VALUE ({summary.currencies.join("/") || "—"})</span>
          </div>
        </section>
      )}

      {/* Warehouse value check — PDF rule 8 */}
      <details className="fcbox" open>
        <summary>
          Warehouse value check{" "}
          <span className="muted">
            — minimum {state.settings.fcMinimum} per Amazon FC
            {batch ? ` · ${batch.fcValues.filter((f) => f.cut).length} cut of ${batch.fcValues.length}` : ""}
          </span>
        </summary>

        {!state.stock && batch && (
          <div className="banner banner-warn" style={{ marginTop: 10 }}>
            <strong>No stock is loaded</strong>, so no line has been assigned to a shipping
            unit and every Amazon FC shows a send value of 0.{" "}
            {/* The wording has to track `fcAutoCut`. It used to state flatly that the
                cuts below came from the missing stock; with auto-cut off by default
                there are no cuts to explain, and claiming otherwise would have the UI
                describing something the operator cannot see. */}
            {batch.fcValues.some((f) => f.cut) ? (
              <>
                The cuts below are a consequence of that, <em>not</em> of the £
                {state.settings.fcMinimum} minimum.
              </>
            ) : (
              <>
                That is why every FC is flagged below the £{state.settings.fcMinimum}{" "}
                minimum. Nothing has been cut.
              </>
            )}{" "}
            Load stock on the Stock Check tab first.
          </div>
        )}

        <div className="fcctl">
          <label className="mosc">
            Minimum
            <input
              type="number"
              min={0}
              step="0.01"
              value={state.settings.fcMinimum}
              onChange={(e) =>
                store.setSettings({
                  ...state.settings,
                  fcMinimum: Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </label>
          <label className="mosc">
            <input
              type="checkbox"
              checked={state.settings.fcAutoCut}
              onChange={(e) => store.setSettings({ ...state.settings, fcAutoCut: e.target.checked })}
            />
            Auto-cut below the minimum
          </label>
          {Object.keys(state.fcDecisions).length > 0 && (
            <button
              className="btn-clear"
              onClick={() => {
                for (const fc of Object.keys(state.fcDecisions)) void store.setFcDecision(fc, null).catch(() => {
                    /* the store reverts the control and shows the reason */
                  });
              }}
            >
              Reset {Object.keys(state.fcDecisions).length} override(s)
            </button>
          )}
        </div>

        {batch ? (
          <div className="tbl-wrap" style={{ maxHeight: 360 }}>
            <table className="dt">
              <thead>
                <tr>
                  <th className="whn">WH No</th>
                  <th>Amazon warehouse</th>
                  <th>Lines</th>
                  <th>Send / Expected units</th>
                  <th>Send value</th>
                  <th>Keep / Cut</th>
                </tr>
              </thead>
              <tbody>
                {batch.fcValues.map((f) => {
                  const code = f.fc.split(" - ")[0]!.trim().toUpperCase();
                  const n = whNumbers[code];
                  const override = state.fcDecisions[code];
                  return (
                    <tr key={f.fc} className={f.cut ? "fccut" : undefined}>
                      <td className="whn">{n !== undefined ? `WH ${formatWhNumber(n)}` : "—"}</td>
                      <td>{f.fc}</td>
                      <td className="num">{f.lines}</td>
                      <td className="num">
                        {f.sendUnits.toLocaleString()} / {f.expectedUnits.toLocaleString()}
                      </td>
                      <td className={f.belowMinimum ? "num lowv" : "num"}>
                        {f.value.toLocaleString(undefined, { minimumFractionDigits: 2 })} {f.currency}
                        {/* Rule 8 still CALCULATES the shortfall with auto-cut off, so the
                            warning has to be explicit. Without this the operator's only
                            cue was a colour change on the number, which is not enough to
                            act on when nothing is cut automatically any more. */}
                        {f.belowMinimum && !f.cut && (
                          <span
                            className="wh-out"
                            style={{ marginLeft: 8 }}
                            title={
                              `Below the ${f.currency} ${state.settings.fcMinimum.toFixed(2)} ` +
                              `per-FC minimum (rule 8). Nothing has been cut — set Keep/Cut ` +
                              `yourself if this FC should not ship.`
                            }
                          >
                            BELOW MIN
                          </span>
                        )}
                      </td>
                      <td>
                        <select
                          value={override ?? "auto"}
                          onChange={(e) => {
                            const v = e.target.value;
                            void store.setFcDecision(code, v === "auto" ? null : (v as "keep" | "cut")).catch(() => {
                    /* the store reverts the control and shows the reason */
                  });
                          }}
                        >
                          <option value="auto">
                            Auto ({f.belowMinimum && state.settings.fcAutoCut ? "cut" : "keep"})
                          </option>
                          <option value="keep">Keep</option>
                          <option value="cut">Cut</option>
                        </select>
                        {f.cut && <span className="wh-out" style={{ marginLeft: 8 }}>CUT</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Load a mapping sheet to compute per-FC values.</p>
        )}
      </details>

      <section className="filters">
        <input
          type="search"
          placeholder="Search SKU, ASIN, EAN or title"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 260 }}
        />
        <select value={poFilter} onChange={(e) => setPoFilter(e.target.value)}>
          <option value="">All POs ({pos.length})</option>
          {pos.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <select value={fcFilter} onChange={(e) => setFcFilter(e.target.value)}>
          <option value="">All Amazon FCs ({fcs.length})</option>
          {fcs.map((f) => {
            const code = f.split(" - ")[0]!.trim().toUpperCase();
            const n = whNumbers[code];
            return (
              <option key={f} value={f}>
                {n !== undefined ? `WH ${formatWhNumber(n)} — ` : ""}{f}
              </option>
            );
          })}
        </select>
        <div className="seg" aria-label="Line type">
          {([["", "All"], ["combo", "Combo"], ["single", "Single"]] as const).map(([v, label]) => (
            <button key={v} aria-pressed={lineType === v} onClick={() => setLineType(v)}>
              {label}
            </button>
          ))}
        </div>
        <ColumnPicker
          columns={columns}
          hidden={hidden}
          onToggle={(k) =>
            setHidden((h) => {
              const n = new Set(h);
              if (n.has(k)) n.delete(k);
              else n.add(k);
              return n;
            })
          }
        />
        <button
          className="btn-clear"
          onClick={() => {
            setQ("");
            setPoFilter("");
            setFcFilter("");
            setLineType("");
          }}
        >
          Clear filters
        </button>
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 8 }}>
          <button
            className="dlb"
            onClick={() => {
              void downloadXlsx(
                `Edit_Line_Sheet_${state.market}_${state.poType}_${isoDate()}.xlsx`,
                exportHeader,
                exportRows,
                "Edit Line Sheet"
              ).catch((e) => store.fail(e instanceof Error ? e.message : String(e)));
            }}
          >
            Download Excel
          </button>
          <button
            className="dlb"
            data-f="csv"
            onClick={() =>
              downloadCsv(
                `Edit_Line_Sheet_${state.market}_${state.poType}_${isoDate()}.csv`,
                exportHeader,
                exportRows
              )
            }
          >
            Download CSV
          </button>
        </span>
      </section>

      <p className="count">
        Showing <strong>{filtered.length.toLocaleString()}</strong> of{" "}
        {displayLines.length.toLocaleString()} lines — exactly as uploaded, sorted by Amazon
        warehouse A–Z. Exports download what the filters show.
      </p>

      <DataTable
        rows={filtered}
        columns={columns}
        hiddenColumns={hidden}
        rowKey={(l) => String(l.rowOrdinal)}
        maxHeight={640}
        emptyMessage="No lines match the current filters."
      />
    </>
  );
}
