/**
 * Stock loading.
 *
 * The requirements PDF (S4.2, S9) says stock comes from the Ledsone database, READ
 * ONLY, with the stock date shown on screen. Phase 2 established that the existing
 * MCP route is not reachable from a hosted app, so the live path is a server-side
 * function (Phase 3 step 8) that is BLOCKED on infrastructure item I3.
 *
 * Until then this component offers two working routes that need no backend:
 *   - "Refresh from server" — calls /api/stock/refresh if it exists, so the moment
 *     the function is deployed this UI needs no change;
 *   - a file/paste import of a stock extract, so operators are not blocked meanwhile.
 *
 * A cached figure is NEVER presented as live: `isLive` and the as-at label are
 * carried through and displayed.
 */
import { useState } from "react";
import { useStore } from "../state/store.js";
import { ingestFile } from "../state/ingest.js";
import { MARKETS, type StockTable } from "@domain/types.js";
import { stockQuerySkus, rejectedStockQuerySkus } from "@domain/inventory/stock.js";

export function StockLoader() {
  const store = useStore();
  const { state, mapping, displayLines } = store;
  const [open, setOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);

  const neededSkus = (() => {
    const correct = displayLines.map((l) => mapping.correctSku(l.asin)).filter(Boolean);
    return {
      ok: stockQuerySkus(correct),
      rejected: rejectedStockQuerySkus(correct),
    };
  })();

  const slots = MARKETS[state.market].warehouseIds;
  const labels = MARKETS[state.market].columns;

  /** Tries the server function. Absent in local-only mode, which is not an error. */
  const refreshFromServer = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/stock/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ market: state.market, skus: neededSkus.ok }),
      });
      if (!res.ok) {
        throw new Error(
          res.status === 404
            ? "Live stock is not available yet: the server function is not deployed (see docs/mcp-integration-plan.md, item I3)."
            : `Stock refresh failed (HTTP ${res.status}).`
        );
      }
      const body = (await res.json()) as {
        table: StockTable;
        at?: string;
        unmatched?: string[];
      };
      store.setStock(
        {
          table: body.table,
          at: body.at ?? new Date().toISOString(),
          isLive: true,
        },
        "live refresh from the inventory replica"
      );
      store.notify(
        `Live stock loaded for ${Object.keys(body.table).length} SKUs` +
          (body.unmatched?.length ? ` · ${body.unmatched.length} SKU(s) not found in inventory` : "")
      );
    } catch (err) {
      store.fail(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Imports a stock extract. Accepts either
   *   SKU,F2&F3,Unit 3,Unit 4,Unit 18       (CSV / XLSX, header optional)
   * or the compact form the existing dashboard's query returns:
   *   SKU:u5:u3:u4:u18,SKU:...
   */
  const importRows = (rows: readonly (readonly string[])[], source: string) => {
    const table: Record<string, number[]> = {};
    let skipped = 0;
    for (const r of rows) {
      const sku = String(r[0] ?? "").trim().toUpperCase();
      if (!sku || sku === "SKU") continue;
      const nums = [1, 2, 3, 4].map((i) => {
        const v = Number(String(r[i] ?? "").replace(/[^0-9.\-]/g, ""));
        return Number.isFinite(v) ? v : 0;
      });
      if (nums.every((n) => n === 0) && r.length < 2) {
        skipped++;
        continue;
      }
      table[sku] = nums;
    }
    if (!Object.keys(table).length) {
      store.fail(`No stock rows recognised in ${source}. Expected: SKU, ${labels.join(", ")}, Unit 18.`);
      return;
    }
    store.setStock(
      {
        table,
        // An ISO timestamp, because `at` is now stored in stock_snapshot.fetched_at
        // and read back for the age display. The file name moves to the note, where
        // it belongs: it says WHERE the figures came from, not WHEN.
        at: new Date().toISOString(),
        isLive: false,
      },
      `imported from ${source}`
    );
    store.notify(
      `Imported stock for ${Object.keys(table).length} SKUs from ${source}` +
        (skipped ? ` (${skipped} row(s) skipped)` : "")
    );
  };

  const importPasted = () => {
    const text = pasted.trim();
    if (!text) return;
    // compact "SKU:a:b:c:d,SKU:..." form
    if (/^[A-Z0-9_\-]+:\-?\d+(:\-?\d+)*(,|$)/i.test(text)) {
      const rows = text
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => item.split(":"));
      importRows(rows, "pasted stock string");
      setPasted("");
      return;
    }
    // otherwise treat as delimited text
    const rows = text
      .split(/\r?\n/)
      .map((l) => l.split(/[\t,;]/).map((c) => c.trim()))
      .filter((r) => r.length && r[0]);
    importRows(rows, "pasted stock table");
    setPasted("");
  };

  return (
    <details className="fcbox" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Stock{" "}
        {state.stock ? (
          <span className={state.stock.isLive ? "wh wh-f2f3" : "wh wh-unit4"}>
            {state.stock.isLive ? "live" : "snapshot"} — {state.stock.at} ·{" "}
            {Object.keys(state.stock.table).length} SKUs
          </span>
        ) : (
          <span className="wh wh-out">not loaded — every line will read “Stock not loaded”</span>
        )}
      </summary>

      <div style={{ paddingTop: 10, display: "grid", gap: 10 }}>
        <p className="count" style={{ margin: 0 }}>
          This PO needs stock for <strong>{neededSkus.ok.length}</strong> component SKUs
          (warehouse ids {slots.filter((n) => n > 0).join(", ")} for {state.market}).
          {neededSkus.rejected.length > 0 && (
            <>
              {" "}
              <span className="miss">
                {neededSkus.rejected.length} SKU(s) contain characters that cannot be queried safely
                and are excluded: {neededSkus.rejected.slice(0, 5).join(", ")}
              </span>
            </>
          )}
        </p>

        <div className="fcctl">
          <button className="dlb" disabled={busy} onClick={() => void refreshFromServer()}>
            {busy ? "Refreshing…" : "Refresh from server (live)"}
          </button>
          <label className="drop">
            Import stock file
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const r = await ingestFile(f);
                  importRows(r.rows, f.name);
                } catch (err) {
                  store.fail(err instanceof Error ? err.message : String(err));
                }
              }}
            />
          </label>
          {state.stock && (
            <button className="btn-clear" onClick={() => store.setStock(null)}>
              Clear stock
            </button>
          )}
        </div>

        <div style={{ display: "grid", gap: 6 }}>
          <label className="muted" htmlFor="stockPaste" style={{ fontSize: 12.5 }}>
            …or paste a stock extract — <code>SKU, {labels.join(", ")}, Unit 18</code> per line, or the
            compact <code>SKU:u5:u3:u4:u18,…</code> form.
          </label>
          <textarea
            id="stockPaste"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            rows={4}
            spellCheck={false}
            style={{
              width: "100%",
              fontFamily: "ui-monospace, Consolas, monospace",
              fontSize: 12.5,
              padding: 8,
              border: "1px solid var(--border)",
              borderRadius: 8,
              background: "var(--surface)",
              color: "var(--text)",
            }}
            placeholder={`LSMS320GY, 1681, 4957, 0, 0`}
          />
          <div>
            <button className="dlb" data-f="csv" disabled={!pasted.trim()} onClick={importPasted}>
              Import pasted stock
            </button>
          </div>
        </div>

        <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
          Inventory access is strictly read-only. The dashboard never writes stock.
        </p>
      </div>
    </details>
  );
}
