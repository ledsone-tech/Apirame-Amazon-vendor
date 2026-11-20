/**
 * Module 8 — Weekly & Monthly Vendor Sales Analytics.
 *
 * The strongest module in Phase 5: every figure here comes from one table with a
 * verified-unique grain, so none of it is estimated or reconstructed.
 *
 * Three things this screen is careful about, each from a real finding:
 *   - It never mixes DAY and MONTH. The grain is a single choice at the top, and
 *     the server refuses a mixed request anyway.
 *   - It says when the newest period is INCOMPLETE. Vendor data runs about four days
 *     behind and the current month is always partial, so an uncaptioned figure
 *     invites a false "sales have collapsed" reading every month.
 *   - For DE it renders an explicit "no Vendor business here" state, not an empty
 *     grid. There is no DE 1P data and there never was; an empty table would imply
 *     a feed that is merely late.
 */
import { useEffect, useMemo, useState } from "react";
import { accessToken } from "../supabase.js";
import { useStore } from "../state/store.js";
import {
  ChannelBadge,
  DeltaBadge,
  MetricHeader,
  Value,
  formatInt,
  formatMoney,
  formatPct,
  type MetricSource,
} from "./bi/Provenance.js";

type Grain = "MONTH" | "DAY";

interface Totals {
  orderedUnits: number | null;
  orderedRevenue: number | null;
  shippedUnits: number | null;
  shippedRevenue: number | null;
  vendorReceipts: number | null;
  customerReturns: number | null;
  returnRatePct: number | null;
  currency: string | null;
  asins: number;
  periods: number;
}

interface Delta {
  current: number | null;
  previous: number | null;
  absolute: number | null;
  percent: number | null;
}

interface AsinRow {
  asin: string;
  band: "best" | "steady" | "slow" | "none";
  lastSaleDate: string | null;
  periodsWithSales: number;
  totals: Totals;
}

interface Payload {
  market: string;
  periodType: Grain;
  available: boolean;
  reason?: string;
  window?: { from: string; to: string };
  previousWindow?: { from: string; to: string };
  totals?: Totals;
  previousTotals?: Totals;
  comparison?: Record<string, Delta>;
  series?: { startDate: string; endDate: string; totals: Totals }[];
  asins?: AsinRow[];
  asinsTruncated?: boolean;
  coverage?: {
    earliestPeriodStart: string | null;
    newestPeriodEnd: string | null;
    lastUpdatedDate: string | null;
    syncedAt: string | null;
    partialCurrentPeriod: boolean;
  };
  lastRun?: { status: string; finished_at: string | null; error: string | null } | null;
  metric?: MetricSource;
}

/** Default windows: 12 months, or the 8 weeks DAY history can actually support. */
function defaultWindow(grain: Grain): { from: string; to: string } {
  const today = new Date();
  const to = today.toISOString().slice(0, 10);
  const back = new Date(today);
  if (grain === "MONTH") back.setUTCMonth(back.getUTCMonth() - 11);
  else back.setUTCDate(back.getUTCDate() - 55);
  const from = grain === "MONTH" ? `${back.toISOString().slice(0, 7)}-01` : back.toISOString().slice(0, 10);
  return { from, to };
}

const BAND_LABEL: Record<AsinRow["band"], string> = {
  best: "Best seller",
  steady: "Steady",
  slow: "Slow mover",
  none: "No sales",
};

export function SalesAnalytics() {
  const { state } = useStore();
  const market = state.market;

  const [grain, setGrain] = useState<Grain>("MONTH");
  const [window, setWindow] = useState(() => defaultWindow("MONTH"));
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [bandFilter, setBandFilter] = useState<"all" | AsinRow["band"]>("all");
  const [search, setSearch] = useState("");

  // Changing the grain resets the window: a 12-month window asked of DAY would read
  // far more history than DAY actually has (it begins 2026-08-16).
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
        if (!token) throw new Error("Sign in to see Vendor sales analytics.");
        const qs = new URLSearchParams({
          market,
          periodType: grain,
          from: window.from,
          to: window.to,
        });
        const res = await fetch(`/api/vendor/analytics?${qs}`, {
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
    return all.filter(
      (r) => (bandFilter === "all" || r.band === bandFilter) && (!q || r.asin.includes(q))
    );
  }, [data, bandFilter, search]);

  const exportCsv = () => {
    if (!data?.asins) return;
    const cur = data.totals?.currency ?? "";
    const head = [
      "ASIN",
      "Band",
      "Shipped units",
      `Shipped revenue (${cur})`,
      `Vendor receipts (${cur})`,
      "Returned units",
      "Return rate %",
      "Last sale",
      "Periods with sales",
    ];
    // "not reported" is written through to the file. A blank cell would read as zero
    // in a spreadsheet, which is exactly the confusion the screen avoids.
    const cell = (v: number | null) => (v === null ? "not reported" : String(v));
    const lines = [head.join(",")];
    for (const r of rows) {
      lines.push(
        [
          r.asin,
          BAND_LABEL[r.band],
          cell(r.totals.shippedUnits),
          cell(r.totals.shippedRevenue),
          cell(r.totals.vendorReceipts),
          cell(r.totals.customerReturns),
          cell(r.totals.returnRatePct),
          r.lastSaleDate ?? "never in window",
          String(r.periodsWithSales),
        ].join(",")
      );
    }
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `vendor-sales-${market}-${grain.toLowerCase()}-${window.from}-to-${window.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // --- states ---------------------------------------------------------------

  if (error) {
    return (
      <div className="banner banner-bad" role="alert">
        {error}
      </div>
    );
  }

  if (data && !data.available) {
    // Not an empty table. An empty table says "nothing yet"; this says "there is no
    // such business", which is the true and actionable answer.
    return (
      <div className="empty bi-unavailable">
        <strong>No Amazon Vendor (1P) data for {data.market}.</strong>
        <p>{data.reason}</p>
        <p className="muted">
          Switch the market to UK to see Vendor sales. Seller (FBM/FBA) activity in{" "}
          {data.market} is unaffected and is reported elsewhere.
        </p>
      </div>
    );
  }

  const totals = data?.totals;
  const cmp = data?.comparison;
  const currency = totals?.currency ?? null;
  const metric: MetricSource = data?.metric ?? {
    source: "order_management.amazon_vendor_sales (ledsone)",
    grain: grain === "MONTH" ? "ASIN x calendar month" : "ASIN x day",
    channel: "Vendor 1P",
  };

  const NOT_REPORTED = "Amazon did not report this figure for the selected window. This is not zero.";

  return (
    <div className="bi">
      <MetricHeader title={`Vendor Sales Analytics — ${market}`} source={metric}>
        <ChannelBadge channel="Vendor 1P" />
      </MetricHeader>

      {/* --- controls --- */}
      <div className="filters bi-controls">
        <div className="seg" aria-label="Reporting grain">
          {(["MONTH", "DAY"] as Grain[]).map((g) => (
            <button key={g} aria-pressed={grain === g} onClick={() => chooseGrain(g)}>
              {g === "MONTH" ? "Monthly" : "Weekly / daily"}
            </button>
          ))}
        </div>
        <label className="bi-date">
          From
          <input
            type="date"
            value={window.from}
            max={window.to}
            onChange={(e) => setWindow((w) => ({ ...w, from: e.target.value }))}
          />
        </label>
        <label className="bi-date">
          To
          <input
            type="date"
            value={window.to}
            min={window.from}
            onChange={(e) => setWindow((w) => ({ ...w, to: e.target.value }))}
          />
        </label>
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
      </div>

      {/* --- provenance and caveats --- */}
      {data?.coverage?.partialCurrentPeriod && (
        <div className="banner banner-warn">
          <strong>The newest period is incomplete.</strong> Amazon has published Vendor figures up
          to {data.coverage.lastUpdatedDate ?? data.coverage.newestPeriodEnd ?? "an earlier date"},
          so the latest {grain === "MONTH" ? "month" : "day"} is still filling. Do not read it as a
          finished period or compare it with a complete one.
        </div>
      )}
      {grain === "DAY" && data?.coverage?.earliestPeriodStart && (
        <div className="banner banner-info">
          Daily history begins {data.coverage.earliestPeriodStart}. For anything longer than that,
          use the monthly grain — which reaches back to 2023.
        </div>
      )}
      {data?.lastRun && data.lastRun.status === "failed" && (
        <div className="banner banner-bad">
          The last sync failed{data.lastRun.finished_at ? ` at ${data.lastRun.finished_at.slice(0, 16).replace("T", " ")}` : ""}.
          Figures below are from the previous successful run. {data.lastRun.error}
        </div>
      )}

      {loading && !data ? (
        <div className="empty">Loading Vendor sales…</div>
      ) : (
        <>
          {/* --- headline totals --- */}
          <div className="stats bi-stats">
            <Stat
              label="Shipped units"
              value={formatInt(totals?.shippedUnits ?? null)}
              reason={NOT_REPORTED}
              delta={cmp?.["shippedUnits"]}
            />
            <Stat
              label="Shipped revenue"
              hint="What Amazon's customers paid."
              value={formatMoney(totals?.shippedRevenue ?? null, currency)}
              reason={NOT_REPORTED}
              delta={cmp?.["shippedRevenue"]}
            />
            <Stat
              label="Vendor receipts"
              hint="What Amazon paid LEDSone. This is not our product cost."
              value={formatMoney(totals?.vendorReceipts ?? null, currency)}
              reason={NOT_REPORTED}
              delta={cmp?.["vendorReceipts"]}
            />
            <Stat
              label="Returned units"
              value={formatInt(totals?.customerReturns ?? null)}
              reason={NOT_REPORTED}
              delta={cmp?.["customerReturns"]}
              invertDelta
            />
            <Stat
              label="Return rate"
              hint="Returned units over units shipped, both from the same rows."
              value={formatPct(totals?.returnRatePct ?? null)}
              reason="Needs both returned units and shipped units to be reported."
              delta={cmp?.["returnRatePct"]}
              invertDelta
            />
            <Stat
              label="ASINs with activity"
              value={formatInt(totals?.asins ?? null)}
              reason={NOT_REPORTED}
            />
          </div>

          {data?.previousWindow && (
            <p className="muted bi-note">
              Compared with {data.previousWindow.from} to {data.previousWindow.to} — the equal-length
              period immediately before this one.
            </p>
          )}

          {/* --- trend --- */}
          <h3 className="bi-sub">Trend</h3>
          <Trend series={data?.series ?? []} currency={currency} />

          {/* --- per-ASIN --- */}
          <h3 className="bi-sub">Per-ASIN performance</h3>
          <div className="filters">
            <div className="seg" aria-label="Band">
              {(["all", "best", "steady", "slow", "none"] as const).map((b) => (
                <button key={b} aria-pressed={bandFilter === b} onClick={() => setBandFilter(b)}>
                  {b === "all" ? "All" : BAND_LABEL[b]}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="edin"
              placeholder="Search ASIN"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span className="count">{rows.length.toLocaleString("en-GB")} shown</span>
          </div>

          {rows.length === 0 ? (
            <div className="empty">No ASINs match this filter in the selected window.</div>
          ) : (
            <div className="tbl-wrap">
              <table className="bi-table">
                <thead>
                  <tr>
                    <th>ASIN</th>
                    <th>Band</th>
                    <th className="num">Shipped units</th>
                    <th className="num">Shipped revenue</th>
                    <th className="num">Vendor receipts</th>
                    <th className="num">Returned</th>
                    <th className="num">Return rate</th>
                    <th>Last sale</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => (
                    <tr key={r.asin}>
                      <td className="mono">{r.asin}</td>
                      <td>
                        <span className={`bi-band bi-band-${r.band}`}>{BAND_LABEL[r.band]}</span>
                      </td>
                      <td className="num">
                        <Value text={formatInt(r.totals.shippedUnits)} reason={NOT_REPORTED} />
                      </td>
                      <td className="num">
                        <Value
                          text={formatMoney(r.totals.shippedRevenue, r.totals.currency)}
                          reason={NOT_REPORTED}
                        />
                      </td>
                      <td className="num">
                        <Value
                          text={formatMoney(r.totals.vendorReceipts, r.totals.currency)}
                          reason={NOT_REPORTED}
                        />
                      </td>
                      <td className="num">
                        <Value text={formatInt(r.totals.customerReturns)} reason={NOT_REPORTED} />
                      </td>
                      <td className="num">
                        <Value
                          text={formatPct(r.totals.returnRatePct)}
                          reason="Needs both returned and shipped units."
                          short="—"
                        />
                      </td>
                      <td>
                        {r.lastSaleDate ?? (
                          <span className="muted">never in this window</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > 500 && (
            <p className="muted bi-note">
              Showing the first 500 of {rows.length.toLocaleString("en-GB")}. Export the CSV for the
              full list.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Stat({
  label,
  hint,
  value,
  reason,
  delta,
  invertDelta,
}: {
  label: string;
  hint?: string | undefined;
  value: string | null;
  reason: string;
  delta?: Delta | undefined;
  invertDelta?: boolean | undefined;
}) {
  return (
    <div className="stat bi-stat">
      <span className="bi-stat-label" title={hint}>
        {label}
        {hint ? <abbr title={hint}> ⓘ</abbr> : null}
      </span>
      <strong className="bi-stat-value">
        <Value text={value} reason={reason} />
      </strong>
      {delta ? <DeltaBadge delta={delta} invert={invertDelta} /> : null}
    </div>
  );
}

/**
 * A plain bar trend.
 *
 * Deliberately not a charting library: this is one series of at most ~55 points, and
 * a dependency would cost more than it returns. Bars are scaled against the largest
 * REPORTED value; a period with nothing reported renders as a gap, not a zero bar.
 */
function Trend({
  series,
  currency,
}: {
  series: { startDate: string; endDate: string; totals: Totals }[];
  currency: string | null;
}) {
  if (series.length === 0) return <div className="empty">No periods in this window.</div>;

  const max = series.reduce((m, p) => Math.max(m, p.totals.shippedUnits ?? 0), 0);

  return (
    <div className="bi-trend" role="img" aria-label="Shipped units by period">
      {series.map((p) => {
        const units = p.totals.shippedUnits;
        const pct = units !== null && max > 0 ? Math.max(2, (units / max) * 100) : 0;
        const money = formatMoney(p.totals.shippedRevenue, currency);
        return (
          <div className="bi-trend-col" key={p.startDate}>
            <div
              className={units === null ? "bi-bar bi-bar-gap" : "bi-bar"}
              style={{ height: `${pct}%` }}
              title={
                units === null
                  ? `${p.startDate}: not reported`
                  : `${p.startDate} to ${p.endDate}\n${units.toLocaleString("en-GB")} units` +
                    (money ? `\n${money}` : "")
              }
            />
            <span className="bi-trend-label">{p.startDate.slice(0, 7)}</span>
          </div>
        );
      })}
    </div>
  );
}
