/**
 * Module 6 — Stock availability: low stock, back in stock, and recommendations.
 *
 * The notice at the top of this screen is not decoration. Requirement 3.6 asks for
 * products to be set Temporarily Unavailable automatically; we hold no authorised
 * Amazon write access and the brief forbids it, so everything here is advice an
 * operator acts on. A screen that showed "Unavailable" without saying who did it
 * would be read as a job already done.
 */
import { useEffect, useMemo, useState } from "react";
import { accessToken } from "../supabase.js";
import { useStore } from "../state/store.js";
import {
  MetricHeader,
  RecommendationNotice,
  Value,
  formatInt,
  type MetricSource,
} from "./bi/Provenance.js";

type AvailState = "AVAILABLE" | "RECOMMEND_UNAVAILABLE" | "RECOMMEND_REACTIVATE" | null;

interface Row {
  sku: string;
  state: AvailState;
  quantity: number | null;
  previousQuantity: number | null;
  minQty: number;
  isOverride: boolean;
  changed: boolean;
  reason: string;
  asins: string[];
}

interface Trend {
  sku: string;
  points: { at: string; quantity: number | null }[];
  change: number | null;
  daysOfCover: number | null;
}

interface Payload {
  market: string;
  hasSnapshot: boolean;
  assessments?: Row[];
  truncated?: boolean;
  counts?: {
    skus: number;
    belowMinimum: number;
    newlyBelow: number;
    backInStock: number;
    available: number;
    unknown: number;
    overrides: number;
    unmatchedThresholds: number;
  } | null;
  globalLimit?: number;
  stockAsAt?: string | null;
  stockIsLive?: boolean | null;
  previousAsAt?: string | null;
  unmatchedSkuCount?: number;
  unmatchedThresholds?: string[];
  history?: Trend[];
  snapshotsHeld?: number;
  advisory?: { isAdvisory: boolean; statement: string };
  metric?: MetricSource;
}

const LABEL: Record<string, string> = {
  RECOMMEND_UNAVAILABLE: "Recommend unavailable",
  RECOMMEND_REACTIVATE: "Recommend reactivate",
  AVAILABLE: "Available",
  unknown: "Stock unknown",
};

const CLASS: Record<string, string> = {
  RECOMMEND_UNAVAILABLE: "bi-band-none",
  RECOMMEND_REACTIVATE: "bi-band-best",
  AVAILABLE: "bi-band-steady",
  unknown: "bi-band-unknown",
};

export function StockAvailability() {
  const { state: appState } = useStore();
  const market = appState.market;

  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"attention" | "all" | "RECOMMEND_UNAVAILABLE" | "RECOMMEND_REACTIVATE" | "unknown">("attention");
  const [search, setSearch] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see stock availability.");
        const res = await fetch(`/api/stock/availability?market=${market}`, {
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
  }, [market]);

  const trendBySku = useMemo(() => {
    const m = new Map<string, Trend>();
    for (const t of data?.history ?? []) m.set(t.sku, t);
    return m;
  }, [data]);

  const rows = useMemo(() => {
    const all = data?.assessments ?? [];
    const q = search.trim().toUpperCase();
    return all.filter((r) => {
      if (q && !r.sku.includes(q) && !r.asins.some((a) => a.includes(q))) return false;
      if (filter === "all") return true;
      if (filter === "attention") return r.state === "RECOMMEND_UNAVAILABLE" || r.state === "RECOMMEND_REACTIVATE";
      if (filter === "unknown") return r.state === null;
      return r.state === filter;
    });
  }, [data, filter, search]);

  const exportCsv = () => {
    if (!rows.length) return;
    const lines = ["SKU,ASINs,Recommendation,Quantity,Previous,Minimum,Minimum source,Newly changed,Days of cover,Reason"];
    for (const r of rows) {
      const t = trendBySku.get(r.sku);
      lines.push([
        r.sku,
        `"${r.asins.join(" ")}"`,
        r.state === null ? "none (stock unknown)" : LABEL[r.state],
        r.quantity === null ? "unknown" : String(r.quantity),
        r.previousQuantity === null ? "unknown" : String(r.previousQuantity),
        String(r.minQty),
        r.isOverride ? "per-SKU override" : "global default",
        r.changed ? "yes" : "no",
        t?.daysOfCover === null || t?.daysOfCover === undefined ? "n/a" : String(t.daysOfCover),
        `"${r.reason.replace(/"/g, "'")}"`,
      ].join(","));
    }
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `stock-availability-${market}-${(data?.stockAsAt ?? "").slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  const metric: MetricSource = data?.metric ?? {
    source: "inventory.physical_product_stock via stock_snapshot",
    grain: "Correct SKU x snapshot",
    channel: "LEDSone warehouse",
  };

  if (data && !data.hasSnapshot) {
    return (
      <div className="bi">
        <MetricHeader title={`Stock Availability — ${market}`} source={metric} />
        <div className="empty bi-unavailable">
          <strong>No stock snapshot has been taken for {market} yet.</strong>
          <p>
            Availability is assessed from the daily stock refresh. Once it has run at least once
            there will be figures here; back-in-stock needs two runs, because it is a transition.
          </p>
        </div>
      </div>
    );
  }

  const c = data?.counts;
  const STOCK_UNKNOWN = "No stock record for this SKU. Unknown is not the same as none on hand, and it never triggers a recommendation.";

  return (
    <div className="bi">
      <MetricHeader title={`Stock Availability — ${market}`} source={metric} />

      <RecommendationNotice />

      <div className="filters bi-controls">
        <input
          type="text"
          className="edin"
          placeholder="Search SKU or ASIN"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
      </div>

      <p className="muted bi-note">
        {data?.stockAsAt ? (
          <>
            Stock as at {data.stockAsAt.slice(0, 16).replace("T", " ")}
            {data.stockIsLive === false ? " (imported snapshot, not live)" : ""}.
          </>
        ) : null}
        {data?.previousAsAt ? (
          <> Compared with {data.previousAsAt.slice(0, 16).replace("T", " ")}.</>
        ) : (
          <> No earlier snapshot yet, so back-in-stock cannot be detected — it is a transition.</>
        )}
        {data?.globalLimit !== undefined ? ` Default minimum ${data.globalLimit} units.` : ""}
      </p>

      {loading && !data ? (
        <div className="empty">Loading stock…</div>
      ) : (
        <>
          <div className="stats bi-stats">
            <Tile label="Below minimum" value={formatInt(c?.belowMinimum ?? null)} tone="bad" />
            <Tile label="Newly below" hint="Crossed the line since the previous snapshot." value={formatInt(c?.newlyBelow ?? null)} />
            <Tile label="Back in stock" value={formatInt(c?.backInStock ?? null)} />
            <Tile label="Available" value={formatInt(c?.available ?? null)} />
            <Tile
              label="Stock unknown"
              hint="No stock record. Never triggers a recommendation."
              value={formatInt(c?.unknown ?? null)}
            />
            <Tile label="Per-SKU minimums set" value={formatInt(c?.overrides ?? null)} />
          </div>

          {c && c.unmatchedThresholds > 0 && (
            <div className="banner banner-warn">
              <strong>{c.unmatchedThresholds} per-SKU minimum(s) refer to a SKU not in the snapshot.</strong>{" "}
              Usually a typo or a discontinued line. They are listed in the export rather than
              silently ignored{data?.unmatchedThresholds?.length ? `: ${data.unmatchedThresholds.slice(0, 8).join(", ")}` : ""}.
            </div>
          )}
          {data?.unmatchedSkuCount ? (
            <div className="banner banner-info">
              {data.unmatchedSkuCount} requested SKU(s) had no product row in the last refresh, so
              they are absent here rather than shown as zero.
            </div>
          ) : null}

          <div className="filters">
            <div className="seg" aria-label="Filter">
              {(["attention", "RECOMMEND_UNAVAILABLE", "RECOMMEND_REACTIVATE", "unknown", "all"] as const).map((f) => (
                <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {f === "attention" ? "Needs attention" : f === "all" ? "All" : LABEL[f]}
                </button>
              ))}
            </div>
            <span className="count">{rows.length.toLocaleString("en-GB")} shown</span>
          </div>

          {rows.length === 0 ? (
            <div className="empty">
              {filter === "attention" ? "No SKU is below its minimum or newly back in stock." : "No SKUs match this filter."}
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="bi-table">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>ASIN(s)</th>
                    <th>Recommendation</th>
                    <th className="num">On hand</th>
                    <th className="num">Previous</th>
                    <th className="num">Minimum</th>
                    <th className="num">Days of cover</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => {
                    const key = r.state ?? "unknown";
                    const t = trendBySku.get(r.sku);
                    return (
                      <tr key={r.sku} title={r.reason}>
                        <td className="mono">{r.sku}</td>
                        <td className="mono">
                          {r.asins.length === 0 ? <span className="muted">—</span> : r.asins.slice(0, 2).join(", ")}
                          {r.asins.length > 2 ? ` +${r.asins.length - 2}` : ""}
                        </td>
                        <td>
                          <span className={`bi-band ${CLASS[key]}`}>{LABEL[key]}</span>
                          {r.changed ? <span className="bi-delta bi-delta-bad"> new</span> : null}
                        </td>
                        <td className="num">
                          <Value text={formatInt(r.quantity)} reason={STOCK_UNKNOWN} short="unknown" />
                        </td>
                        <td className="num">
                          <Value
                            text={formatInt(r.previousQuantity)}
                            reason="No earlier snapshot holds this SKU."
                            short="—"
                          />
                        </td>
                        <td className="num">
                          {r.minQty}
                          {r.isOverride ? (
                            <abbr title="Set for this SKU, not the global default."> *</abbr>
                          ) : null}
                        </td>
                        <td className="num">
                          {t?.daysOfCover === null || t?.daysOfCover === undefined ? (
                            <span className="muted">—</span>
                          ) : (
                            t.daysOfCover
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <h3 className="bi-sub">About these figures</h3>
          <ul className="bi-gaps">
            <li>
              <strong>Days of cover is an indicator, not a forecast.</strong> It is derived from the
              observed fall in warehouse stock, which serves every channel — not from Vendor sales,
              which would understate consumption badly.
            </li>
            <li>
              <strong>Unknown is not zero.</strong> A SKU with no stock record is shown as unknown
              and never produces a recommendation; advising a delisting because a join missed would
              be worse than staying quiet.
            </li>
            <li>
              <strong>Send Qty is untouched.</strong> Nothing on this screen changes an operator's
              quantities, and nothing here writes to the LEDSone database.
            </li>
          </ul>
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
      <strong className={`bi-stat-value${tone === "bad" ? " bi-stat-bad" : ""}`}>{value ?? "—"}</strong>
    </div>
  );
}
