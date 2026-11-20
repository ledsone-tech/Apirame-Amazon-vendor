/**
 * Module 2 — Vendor stock with no sales for three months.
 *
 * The screen leads with the four states rather than a single list, because the whole
 * value of the module is in the distinction. A row is only an ALERT when the state is
 * a confirmed zero AND we are holding stock; everything else is shown so a reader can
 * see why a product is not on the list.
 *
 * "Suggest actions such as price adjustments, PPC campaigns and listing optimisation"
 * is rendered as a fixed checklist, not as a per-product recommendation. We have no
 * signal that would make "try PPC on this one" better advice than "try PPC" — and a
 * generated suggestion with nothing behind it reads as analysis.
 */
import { useEffect, useMemo, useState } from "react";
import { accessToken } from "../supabase.js";
import { useStore } from "../state/store.js";
import {
  ChannelBadge,
  MetricHeader,
  Value,
  formatInt,
  formatMoney,
  type MetricSource,
} from "./bi/Provenance.js";

type State = "SOLD" | "CONFIRMED_ZERO" | "NO_SALES_DATA" | "INSUFFICIENT_HISTORY";

interface Row {
  asin: string;
  state: State;
  unitsInWindow: number | null;
  lastSaleDate: string | null;
  daysWithoutSales: number | null;
  firstPeriodStart: string | null;
  reason: string;
  correctSku: string | null;
  stockQty: number | null;
  stockValue: number | null;
  stockValueBasis: "MEASURED" | "MODELLED_RATE" | "NONE";
}

interface Payload {
  market: string;
  available: boolean;
  reason?: string;
  asOf?: string;
  months?: number;
  window?: { from: string; to: string };
  counts?: {
    universe: number;
    sold: number;
    confirmedZero: number;
    noSalesData: number;
    insufficientHistory: number;
    confirmedZeroWithStock: number;
    unmappedAsins: number;
    withoutStockRecord: number;
    withoutPrice: number;
    partialStockSkus: number;
  };
  rows?: Row[];
  truncated?: boolean;
  stockAsAt?: string | null;
  stockIsLive?: boolean | null;
  costRate?: { pctOfSellingPrice: number; sourceKey: string; scope: string } | null;
  unavailable?: { field: string; reason: string }[];
  metric?: MetricSource;
}

const STATE_LABEL: Record<State, string> = {
  SOLD: "Sold",
  CONFIRMED_ZERO: "No sales (confirmed)",
  NO_SALES_DATA: "No sales data",
  INSUFFICIENT_HISTORY: "Too new to judge",
};

const STATE_CLASS: Record<State, string> = {
  SOLD: "bi-band-steady",
  CONFIRMED_ZERO: "bi-band-none",
  NO_SALES_DATA: "bi-band-unknown",
  INSUFFICIENT_HISTORY: "bi-band-slow",
};

export function NoSales() {
  const { state: appState } = useStore();
  const market = appState.market;

  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"alerts" | "all" | State>("alerts");
  const [search, setSearch] = useState("");
  const [months, setMonths] = useState(3);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see the No Sales report.");
        const qs = new URLSearchParams({ market, months: String(months) });
        const res = await fetch(`/api/vendor/no-sales?${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = (await res.json()) as Payload & { error?: string };
        if (cancelled) return;
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
        setData(body);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [market, months]);

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const q = search.trim().toUpperCase();
    return all.filter((r) => {
      if (q && !r.asin.includes(q) && !(r.correctSku ?? "").toUpperCase().includes(q)) return false;
      if (filter === "all") return true;
      if (filter === "alerts") return r.state === "CONFIRMED_ZERO" && (r.stockQty ?? 0) > 0;
      return r.state === filter;
    });
  }, [data, filter, search]);

  const exportCsv = () => {
    if (!rows.length) return;
    const head = [
      "ASIN", "Correct SKU", "State", "Units in window", "Stock qty",
      "Stock value", "Stock value basis", "Last sale", "Days without sales", "Reason",
    ];
    const cell = (v: number | null) => (v === null ? "not reported" : String(v));
    const lines = [head.join(",")];
    for (const r of rows) {
      lines.push([
        r.asin,
        r.correctSku ?? "unmapped",
        STATE_LABEL[r.state],
        cell(r.unitsInWindow),
        r.stockQty === null ? "unknown" : String(r.stockQty),
        r.stockValue === null ? "unavailable" : String(r.stockValue),
        r.stockValueBasis,
        r.lastSaleDate ?? "never",
        r.daysWithoutSales === null ? "n/a" : String(r.daysWithoutSales),
        `"${r.reason.replace(/"/g, "'")}"`,
      ].join(","));
    }
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `vendor-no-sales-${market}-${data?.asOf ?? "today"}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  if (data && !data.available) {
    return (
      <div className="empty bi-unavailable">
        <strong>No Amazon Vendor (1P) sales for {data.market}.</strong>
        <p>{data.reason}</p>
      </div>
    );
  }

  const c = data?.counts;
  const metric: MetricSource = data?.metric ?? {
    source: "amazon_vendor_sales + mapping_resolved + stock_snapshot",
    grain: "ASIN x calendar month",
    channel: "Vendor 1P",
  };
  const NOT_REPORTED = "Amazon did not report this figure for the window. This is not zero.";
  const STOCK_UNKNOWN = "No stock record for this SKU. Unknown is not the same as none on hand.";

  return (
    <div className="bi">
      <MetricHeader title={`No Sales — ${market}`} source={metric}>
        <ChannelBadge channel="Vendor 1P" />
      </MetricHeader>

      <div className="filters bi-controls">
        <label className="bi-date">
          Window (months)
          <input
            type="number"
            min={1}
            max={24}
            value={months}
            onChange={(e) => setMonths(Math.min(24, Math.max(1, Number(e.target.value) || 3)))}
          />
        </label>
        <input
          type="text"
          className="edin"
          placeholder="Search ASIN or SKU"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
      </div>

      {data?.window && (
        <p className="muted bi-note">
          Judging {data.window.from} to {data.window.to}. The window ends at the close of last
          month — the current month is always partial, and counting it would let a half-finished
          month look like a dead one.
          {data.stockAsAt ? ` Stock as at ${data.stockAsAt.slice(0, 16).replace("T", " ")}.` : ""}
        </p>
      )}

      {loading && !data ? (
        <div className="empty">Loading…</div>
      ) : (
        <>
          <div className="stats bi-stats">
            <Tile
              label="Alerts"
              hint="Confirmed zero sales AND stock on hand."
              value={formatInt(c?.confirmedZeroWithStock ?? null)}
              tone="bad"
            />
            <Tile label="Confirmed zero" value={formatInt(c?.confirmedZero ?? null)} />
            <Tile
              label="Too new to judge"
              hint="History begins after the window opens, so there has not been a full window in which to sell."
              value={formatInt(c?.insufficientHistory ?? null)}
            />
            <Tile
              label="No sales data"
              hint="Absent from the Vendor feed, or no units figure reported. Not a confirmed non-seller."
              value={formatInt(c?.noSalesData ?? null)}
            />
            <Tile label="Sold" value={formatInt(c?.sold ?? null)} />
          </div>

          {/* Data-quality line: how much of the answer rests on gaps. */}
          {c && (
            <p className="muted bi-note">
              {formatInt(c.withoutStockRecord)} of {formatInt(c.universe)} ASINs have no stock
              record (shown as unknown, never as zero)
              {c.unmappedAsins > 0 ? `; ${formatInt(c.unmappedAsins)} are not in the mapping sheet` : ""}
              {c.partialStockSkus > 0
                ? `; ${formatInt(c.partialStockSkus)} combo/pack SKUs matched only some of their components`
                : ""}
              {c.withoutPrice > 0 ? `; ${formatInt(c.withoutPrice)} have no price, so no value` : ""}.
            </p>
          )}

          <div className="filters">
            <div className="seg" aria-label="State">
              {(["alerts", "all", "CONFIRMED_ZERO", "INSUFFICIENT_HISTORY", "NO_SALES_DATA", "SOLD"] as const).map(
                (f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f === "alerts" ? "Alerts" : f === "all" ? "All" : STATE_LABEL[f]}
                  </button>
                )
              )}
            </div>
            <span className="count">{rows.length.toLocaleString("en-GB")} shown</span>
          </div>

          {rows.length === 0 ? (
            <div className="empty">
              {filter === "alerts"
                ? "No ASIN has both a confirmed three-month zero and stock on hand."
                : "No ASINs match this filter."}
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="bi-table">
                <thead>
                  <tr>
                    <th>ASIN</th>
                    <th>Correct SKU</th>
                    <th>State</th>
                    <th className="num">Units in window</th>
                    <th className="num">Stock</th>
                    <th className="num">Stock value</th>
                    <th>Last sale</th>
                    <th className="num">Days without sales</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => (
                    <tr key={r.asin} title={r.reason}>
                      <td className="mono">{r.asin}</td>
                      <td className="mono">
                        {r.correctSku ?? <span className="bi-gap">unmapped</span>}
                      </td>
                      <td>
                        <span className={`bi-band ${STATE_CLASS[r.state]}`}>{STATE_LABEL[r.state]}</span>
                      </td>
                      <td className="num">
                        <Value text={formatInt(r.unitsInWindow)} reason={NOT_REPORTED} />
                      </td>
                      <td className="num">
                        <Value text={formatInt(r.stockQty)} reason={STOCK_UNKNOWN} short="unknown" />
                      </td>
                      <td className="num">
                        <Value
                          text={formatMoney(r.stockValue, "GBP")}
                          reason={
                            r.stockQty === null
                              ? STOCK_UNKNOWN
                              : "No cost is known for this SKU, so its stock cannot be valued."
                          }
                          short="unavailable"
                        />
                        {r.stockValueBasis === "MODELLED_RATE" && r.stockValue !== null ? (
                          <span className="bi-modelled" title="Modelled from a portfolio rate, not a measured cost.">
                            {" "}modelled
                          </span>
                        ) : null}
                      </td>
                      <td>{r.lastSaleDate ?? <span className="muted">never</span>}</td>
                      <td className="num">
                        {r.daysWithoutSales === null ? <span className="muted">—</span> : formatInt(r.daysWithoutSales)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3 className="bi-sub">Suggested actions</h3>
          <p className="muted bi-note">
            The requirements ask this screen to suggest actions. These are the standard levers,
            listed as a checklist rather than as per-product advice: nothing in the available data
            would make a recommendation for one ASIN better founded than for another, and a
            generated suggestion with nothing behind it reads as analysis.
          </p>
          <ul className="bi-gaps">
            <li><strong>Price.</strong> Review the Vendor PO price and the retail price against the stock held.</li>
            <li><strong>PPC.</strong> Check whether the ASIN has any advertising at all before concluding it cannot sell.</li>
            <li><strong>Listing.</strong> Check images, title, A+ content and whether the listing is still buyable.</li>
            <li><strong>Stock.</strong> Consider whether the holding should be moved to another channel rather than discounted.</li>
          </ul>

          {data?.unavailable?.length ? (
            <>
              <h3 className="bi-sub">About the figures</h3>
              <ul className="bi-gaps">
                {data.unavailable.map((u) => (
                  <li key={u.field}>
                    <strong>{u.field}.</strong> {u.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function Tile({
  label,
  hint,
  value,
  tone,
}: {
  label: string;
  hint?: string | undefined;
  value: string | null;
  tone?: "bad" | undefined;
}) {
  return (
    <div className="stat bi-stat">
      <span className="bi-stat-label" title={hint}>
        {label}
        {hint ? <abbr title={hint}> ⓘ</abbr> : null}
      </span>
      <strong className={`bi-stat-value${tone === "bad" ? " bi-stat-bad" : ""}`}>
        {value ?? "—"}
      </strong>
    </div>
  );
}
