/**
 * Modules 3 and 5 — Vendor return tracking, early alerts, and the monthly report.
 *
 * Two things this screen does that the requirements PDF does not anticipate, both
 * forced by what the data actually contains:
 *
 *   - It says out loud that return REASONS and return VALUE are unavailable, and
 *     why. The PDF asks for both. The reason data that exists belongs to Seller
 *     (FBM/FBA) returns, and showing it here would look completely correct and be
 *     wrong; there is no Vendor cost to value a return with.
 *   - It raises no alerts until a threshold is configured. "Generate early alerts
 *     when return rates increase" needs a definition of "increase", nobody has
 *     supplied one, and inventing a number would train people to ignore the alerts.
 */
import { useEffect, useMemo, useState } from "react";
import { accessToken } from "../supabase.js";
import { useStore } from "../state/store.js";
import {
  ChannelBadge,
  MetricHeader,
  Value,
  formatInt,
  formatPct,
  type MetricSource,
} from "./bi/Provenance.js";

type Grain = "MONTH" | "DAY";

interface PeriodRow {
  startDate: string;
  endDate: string;
  shippedUnits: number | null;
  returnedUnits: number | null;
  returnRatePct: number | null;
  ratePointChange: number | null;
  asins: number;
}

interface AsinRow {
  asin: string;
  shippedUnits: number | null;
  returnedUnits: number | null;
  returnRatePct: number | null;
  periodsWithReturns: number;
  firstPeriod: string;
  lastPeriod: string;
}

interface Rising {
  asin: string;
  recentRatePct: number;
  baselineRatePct: number;
  risePoints: number;
  recentShippedUnits: number;
  recentReturnedUnits: number;
}

interface Payload {
  market: string;
  available: boolean;
  reason?: string;
  window?: { from: string; to: string };
  previousWindow?: { from: string; to: string };
  summary?: {
    shippedUnits: number | null;
    returnedUnits: number | null;
    returnRatePct: number | null;
    asins: number;
    previousReturnRatePct: number | null;
    ratePointChange: number | null;
  };
  periods?: PeriodRow[];
  asins?: AsinRow[];
  alerts?: { configured: boolean; rising: Rising[]; note: string };
  coverage?: { partialCurrentPeriod: boolean; lastUpdatedDate: string | null; newestPeriodEnd: string | null };
  unavailable?: { field: string; reason: string }[];
  metric?: MetricSource;
}

function defaultWindow(grain: Grain) {
  const today = new Date();
  const to = today.toISOString().slice(0, 10);
  const back = new Date(today);
  if (grain === "MONTH") back.setUTCMonth(back.getUTCMonth() - 11);
  else back.setUTCDate(back.getUTCDate() - 55);
  const from = grain === "MONTH" ? `${back.toISOString().slice(0, 7)}-01` : back.toISOString().slice(0, 10);
  return { from, to };
}

export function ReturnTracking() {
  const { state } = useStore();
  const market = state.market;

  const [grain, setGrain] = useState<Grain>("MONTH");
  const [window, setWindow] = useState(() => defaultWindow("MONTH"));
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [minUnits, setMinUnits] = useState(0);

  const chooseGrain = (g: Grain) => {
    setGrain(g);
    setWindow(defaultWindow(g));
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see Vendor returns.");
        const qs = new URLSearchParams({ market, periodType: grain, from: window.from, to: window.to });
        const res = await fetch(`/api/vendor/returns?${qs}`, {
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
  }, [market, grain, window.from, window.to]);

  const rows = useMemo(() => {
    const all = data?.asins ?? [];
    const q = search.trim().toUpperCase();
    // A rate over a handful of units is noise. The filter is the reader's, not a
    // business rule, so it starts at 0 and is theirs to raise.
    return all.filter((r) => (!q || r.asin.includes(q)) && (r.shippedUnits ?? 0) >= minUnits);
  }, [data, search, minUnits]);

  const exportCsv = () => {
    if (!data?.periods) return;
    const lines = ["Period start,Period end,Shipped units,Returned units,Return rate %,Change (points),ASINs"];
    const cell = (v: number | null) => (v === null ? "not reported" : String(v));
    for (const p of data.periods) {
      lines.push(
        [p.startDate, p.endDate, cell(p.shippedUnits), cell(p.returnedUnits), cell(p.returnRatePct), cell(p.ratePointChange), String(p.asins)].join(",")
      );
    }
    lines.push("");
    lines.push("ASIN,Shipped units,Returned units,Return rate %,Periods with returns");
    for (const r of rows) {
      lines.push([r.asin, cell(r.shippedUnits), cell(r.returnedUnits), cell(r.returnRatePct), String(r.periodsWithReturns)].join(","));
    }
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `vendor-returns-${market}-${window.from}-to-${window.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  if (data && !data.available) {
    return (
      <div className="empty bi-unavailable">
        <strong>No Amazon Vendor (1P) returns for {data.market}.</strong>
        <p>{data.reason}</p>
      </div>
    );
  }

  const s = data?.summary;
  const metric: MetricSource = data?.metric ?? {
    source: "order_management.amazon_vendor_sales (ledsone)",
    grain: "ASIN x calendar month",
    channel: "Vendor 1P",
  };
  const NOT_REPORTED = "Amazon did not report this figure for the selected window. This is not zero.";

  return (
    <div className="bi">
      <MetricHeader title={`Vendor Returns — ${market}`} source={metric}>
        <ChannelBadge channel="Vendor 1P" />
      </MetricHeader>

      <div className="filters bi-controls">
        <div className="seg" aria-label="Reporting grain">
          {(["MONTH", "DAY"] as Grain[]).map((g) => (
            <button key={g} aria-pressed={grain === g} onClick={() => chooseGrain(g)}>
              {g === "MONTH" ? "Monthly" : "Daily"}
            </button>
          ))}
        </div>
        <label className="bi-date">
          From
          <input type="date" value={window.from} max={window.to} onChange={(e) => setWindow((w) => ({ ...w, from: e.target.value }))} />
        </label>
        <label className="bi-date">
          To
          <input type="date" value={window.to} min={window.from} onChange={(e) => setWindow((w) => ({ ...w, to: e.target.value }))} />
        </label>
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!data?.periods?.length}>
          Export CSV
        </button>
      </div>

      {data?.coverage?.partialCurrentPeriod && (
        <div className="banner banner-warn">
          <strong>The newest period is incomplete.</strong> Amazon has published Vendor figures up to{" "}
          {data.coverage.lastUpdatedDate ?? data.coverage.newestPeriodEnd ?? "an earlier date"}. A return is
          often recorded later than the sale it relates to, so the most recent period's rate typically rises
          as it settles — treat a low final bar with caution.
        </div>
      )}

      {loading && !data ? (
        <div className="empty">Loading Vendor returns…</div>
      ) : (
        <>
          <div className="stats bi-stats">
            <div className="stat bi-stat">
              <span className="bi-stat-label">Units shipped</span>
              <strong className="bi-stat-value"><Value text={formatInt(s?.shippedUnits ?? null)} reason={NOT_REPORTED} /></strong>
            </div>
            <div className="stat bi-stat">
              <span className="bi-stat-label">Units returned</span>
              <strong className="bi-stat-value"><Value text={formatInt(s?.returnedUnits ?? null)} reason={NOT_REPORTED} /></strong>
            </div>
            <div className="stat bi-stat">
              <span className="bi-stat-label" title="Returned units over units shipped, both from the same rows.">
                Return rate<abbr title="Numerator and denominator come from the same row of the same table, so this cannot be inflated by a join."> ⓘ</abbr>
              </span>
              <strong className="bi-stat-value"><Value text={formatPct(s?.returnRatePct ?? null)} reason="Needs both returned and shipped units." /></strong>
              {s?.ratePointChange !== null && s?.ratePointChange !== undefined ? (
                <span className={`bi-delta ${s.ratePointChange > 0 ? "bi-delta-bad" : s.ratePointChange < 0 ? "bi-delta-good" : "bi-delta-flat"}`}>
                  {s.ratePointChange > 0 ? "▲" : s.ratePointChange < 0 ? "▼" : "="}{" "}
                  {Math.abs(s.ratePointChange)} pts vs previous
                </span>
              ) : (
                <span className="bi-delta bi-delta-flat">no baseline</span>
              )}
            </div>
            <div className="stat bi-stat">
              <span className="bi-stat-label">ASINs with activity</span>
              <strong className="bi-stat-value">{formatInt(s?.asins ?? null) ?? "—"}</strong>
            </div>
          </div>

          {/* --- early alerts --- */}
          <h3 className="bi-sub">Early alerts — rising return rates</h3>
          {!data?.alerts?.configured ? (
            <div className="banner banner-info">
              <strong>No alerts are being raised.</strong> {data?.alerts?.note}
            </div>
          ) : data.alerts.rising.length === 0 ? (
            <div className="empty">No ASIN meets the configured rise. {data.alerts.note}</div>
          ) : (
            <>
              <p className="muted bi-note">{data.alerts.note}</p>
              <div className="tbl-wrap">
                <table className="bi-table">
                  <thead>
                    <tr>
                      <th>ASIN</th>
                      <th className="num">Baseline rate</th>
                      <th className="num">Recent rate</th>
                      <th className="num">Rise (points)</th>
                      <th className="num">Recent shipped</th>
                      <th className="num">Recent returned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.alerts.rising.map((r) => (
                      <tr key={r.asin}>
                        <td className="mono">{r.asin}</td>
                        <td className="num">{formatPct(r.baselineRatePct)}</td>
                        <td className="num">{formatPct(r.recentRatePct)}</td>
                        <td className="num"><span className="bi-delta bi-delta-bad">▲ {r.risePoints}</span></td>
                        <td className="num">{formatInt(r.recentShippedUnits)}</td>
                        <td className="num">{formatInt(r.recentReturnedUnits)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* --- monthly report --- */}
          <h3 className="bi-sub">Return report by period</h3>
          <div className="tbl-wrap">
            <table className="bi-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th className="num">Shipped</th>
                  <th className="num">Returned</th>
                  <th className="num">Return rate</th>
                  <th className="num">Change</th>
                  <th className="num">ASINs</th>
                </tr>
              </thead>
              <tbody>
                {(data?.periods ?? []).map((p) => (
                  <tr key={p.startDate}>
                    <td className="mono">{p.startDate}</td>
                    <td className="num"><Value text={formatInt(p.shippedUnits)} reason={NOT_REPORTED} /></td>
                    <td className="num"><Value text={formatInt(p.returnedUnits)} reason={NOT_REPORTED} /></td>
                    <td className="num"><Value text={formatPct(p.returnRatePct)} reason="Needs both returned and shipped units." short="—" /></td>
                    <td className="num">
                      {p.ratePointChange === null ? (
                        <span className="muted">—</span>
                      ) : (
                        // Points, not percent change: 2% to 4% is "up 2 points", and
                        // "up 100%" is reliably misread.
                        <span className={`bi-delta ${p.ratePointChange > 0 ? "bi-delta-bad" : p.ratePointChange < 0 ? "bi-delta-good" : "bi-delta-flat"}`}>
                          {p.ratePointChange > 0 ? "▲" : p.ratePointChange < 0 ? "▼" : "="} {Math.abs(p.ratePointChange)} pts
                        </span>
                      )}
                    </td>
                    <td className="num">{p.asins}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* --- per ASIN --- */}
          <h3 className="bi-sub">Highest return rates by ASIN</h3>
          <div className="filters">
            <input type="text" className="edin" placeholder="Search ASIN" value={search} onChange={(e) => setSearch(e.target.value)} />
            <label className="bi-date">
              Minimum units shipped
              <input type="number" min={0} value={minUnits} onChange={(e) => setMinUnits(Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <span className="count">{rows.length.toLocaleString("en-GB")} shown</span>
          </div>
          {rows.length === 0 ? (
            <div className="empty">No ASINs match this filter.</div>
          ) : (
            <div className="tbl-wrap">
              <table className="bi-table">
                <thead>
                  <tr>
                    <th>ASIN</th>
                    <th className="num">Shipped</th>
                    <th className="num">Returned</th>
                    <th className="num">Return rate</th>
                    <th className="num">Periods with returns</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => (
                    <tr key={r.asin}>
                      <td className="mono">{r.asin}</td>
                      <td className="num"><Value text={formatInt(r.shippedUnits)} reason={NOT_REPORTED} /></td>
                      <td className="num"><Value text={formatInt(r.returnedUnits)} reason={NOT_REPORTED} /></td>
                      <td className="num"><Value text={formatPct(r.returnRatePct)} reason="Needs both returned and shipped units." short="—" /></td>
                      <td className="num">{r.periodsWithReturns}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* --- what is missing, and why --- */}
          {data?.unavailable?.length ? (
            <>
              <h3 className="bi-sub">Not available for Vendor returns</h3>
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
