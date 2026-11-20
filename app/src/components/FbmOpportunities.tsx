/**
 * Module 4 — FBM products worth considering for Vendor Central.
 *
 * Every row on this screen carries a Seller FBM badge and a confidence figure. Both
 * are deliberate: this is the one Business Intelligence screen built from SELLER
 * data, and its score is assembled from however many of four signals happen to exist
 * for each product. A score of 80 built on two signals and one built on four are not
 * the same claim, and the screen refuses to present them as though they were.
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
  formatPct,
  type MetricSource,
} from "./bi/Provenance.js";

interface Row {
  asin: string;
  sku: string | null;
  fbmUnits: number | null;
  fbmOrders: number | null;
  stockQty: number | null;
  sellingPrice: number | null;
  currency: string | null;
  returnRatePct: number | null;
  vendorUnits: number | null;
  score: number | null;
  confidence: number;
  missingSignals: string[];
  reasons: string[];
  eligibility: "REVIEW" | "ALREADY_VENDOR" | "INSUFFICIENT_SIGNALS";
}

interface Payload {
  market: string;
  window?: { from: string; to: string; days: number };
  counts?: {
    candidates: number;
    shortlisted: number;
    alreadyVendor: number;
    insufficientSignals: number;
    withoutStock: number;
    withoutPrice: number;
    unreadableQuantityRows: number;
  };
  shortlist?: Row[];
  excludedStatuses?: string[];
  governance?: { autoApproval: boolean; statement: string };
  unavailable?: { field: string; reason: string }[];
  metric?: MetricSource;
}

export function FbmOpportunities() {
  const { state } = useStore();
  const market = state.market;

  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [minConfidence, setMinConfidence] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see FBM opportunities.");
        const res = await fetch(`/api/vendor/fbm-opportunities?market=${market}&days=90`, {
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

  const rows = useMemo(() => {
    const all = data?.shortlist ?? [];
    const q = search.trim().toUpperCase();
    return all.filter(
      (r) =>
        (!q || r.asin.includes(q) || (r.sku ?? "").toUpperCase().includes(q)) &&
        r.confidence >= minConfidence
    );
  }, [data, search, minConfidence]);

  const exportCsv = () => {
    if (!rows.length) return;
    const lines = [
      "ASIN,SKU,Score,Confidence,FBM units,FBM orders,Stock,Selling price,Return rate %,Missing signals",
    ];
    const cell = (v: number | null) => (v === null ? "not available" : String(v));
    for (const r of rows) {
      lines.push([
        r.asin,
        r.sku ?? "unmapped",
        cell(r.score),
        String(r.confidence),
        cell(r.fbmUnits),
        cell(r.fbmOrders),
        r.stockQty === null ? "unknown" : String(r.stockQty),
        cell(r.sellingPrice),
        cell(r.returnRatePct),
        `"${r.missingSignals.join("; ")}"`,
      ].join(","));
    }
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `fbm-opportunities-${market}-${(data?.window?.to ?? "")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  const c = data?.counts;
  const metric: MetricSource = data?.metric ?? {
    source: "order_management.orders + order_item_info",
    grain: "ASIN over the window",
    channel: "Seller FBM",
  };

  return (
    <div className="bi">
      <MetricHeader title={`FBM → Vendor Opportunities — ${market}`} source={metric}>
        <ChannelBadge channel="Seller FBM" />
      </MetricHeader>

      {data?.governance && (
        <div className="banner banner-warn" role="note">
          <strong>Nothing here is approved automatically.</strong> {data.governance.statement}
        </div>
      )}

      <div className="filters bi-controls">
        <input
          type="text"
          className="edin"
          placeholder="Search ASIN or SKU"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label className="bi-date">
          Minimum confidence
          <select
            value={minConfidence}
            onChange={(e) => setMinConfidence(Number(e.target.value))}
          >
            <option value={0}>any</option>
            <option value={0.5}>2 of 4 signals</option>
            <option value={0.75}>3 of 4 signals</option>
            <option value={1}>all 4 signals</option>
          </select>
        </label>
        <button className="btn btn-ghost" onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
      </div>

      {data?.window && (
        <p className="muted bi-note">
          FBM sales from {data.window.from} to {data.window.to} ({data.window.days} days).
          {data.excludedStatuses?.length
            ? ` ${data.excludedStatuses.join(" and ")} orders are excluded — they are 6.8% of Amazon orders, and counting them would overstate velocity on exactly the products most likely to disappoint.`
            : ""}
        </p>
      )}

      {loading && !data ? (
        <div className="empty">Loading FBM sales…</div>
      ) : (
        <>
          <div className="stats bi-stats">
            <Tile label="Shortlisted" value={formatInt(c?.shortlisted ?? null)} />
            <Tile label="Candidates considered" value={formatInt(c?.candidates ?? null)} />
            <Tile
              label="Already Vendor"
              hint="Already selling 1P, so not a conversion opportunity."
              value={formatInt(c?.alreadyVendor ?? null)}
            />
            <Tile
              label="Too few signals"
              hint="Fewer than two of the four measurable signals exist, so no score is offered."
              value={formatInt(c?.insufficientSignals ?? null)}
            />
          </div>

          {c && (
            <p className="muted bi-note">
              {formatInt(c.withoutStock)} candidates have no stock record and{" "}
              {formatInt(c.withoutPrice)} no listing price — both reduce confidence rather than
              scoring zero.
              {c.unreadableQuantityRows > 0
                ? ` ${formatInt(c.unreadableQuantityRows)} order line(s) had a quantity that could not be read as a number and were counted as unreadable, not as zero.`
                : ""}
            </p>
          )}

          {rows.length === 0 ? (
            <div className="empty">No candidates match this filter.</div>
          ) : (
            <div className="tbl-wrap">
              <table className="bi-table">
                <thead>
                  <tr>
                    <th className="num">Score</th>
                    <th>Confidence</th>
                    <th>ASIN</th>
                    <th>SKU</th>
                    <th className="num">FBM units</th>
                    <th className="num">Stock</th>
                    <th className="num">Price</th>
                    <th className="num">Return rate</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 300).map((r) => (
                    <tr key={r.asin} title={r.reasons.join(" ")}>
                      <td className="num">
                        <strong>{r.score === null ? "—" : r.score}</strong>
                      </td>
                      <td>
                        {/* A score built on two signals is not the same claim as one
                            built on four, and the table says which. */}
                        <span
                          className={`bi-band ${
                            r.confidence >= 1 ? "bi-band-best" : r.confidence >= 0.75 ? "bi-band-steady" : "bi-band-slow"
                          }`}
                          title={`Missing: ${r.missingSignals.join("; ")}`}
                        >
                          {Math.round(r.confidence * 4)} of 4
                        </span>
                      </td>
                      <td className="mono">{r.asin}</td>
                      <td className="mono">{r.sku ?? <span className="bi-gap">unmapped</span>}</td>
                      <td className="num">
                        <Value text={formatInt(r.fbmUnits)} reason="No FBM sales recorded in the window." />
                      </td>
                      <td className="num">
                        <Value
                          text={formatInt(r.stockQty)}
                          reason="No stock record for this SKU. Unknown is not the same as none on hand."
                          short="unknown"
                        />
                      </td>
                      <td className="num">
                        <Value
                          text={formatMoney(r.sellingPrice, r.currency)}
                          reason="No current listing price for this ASIN."
                          short="—"
                        />
                      </td>
                      <td className="num">
                        <Value
                          text={formatPct(r.returnRatePct)}
                          reason="No FBM returns recorded for this ASIN in the window."
                          short="—"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data?.unavailable?.length ? (
            <>
              <h3 className="bi-sub">What the score does not include</h3>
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
}: {
  label: string;
  hint?: string | undefined;
  value: string | null;
}) {
  return (
    <div className="stat bi-stat">
      <span className="bi-stat-label" title={hint}>
        {label}
        {hint ? <abbr title={hint}> ⓘ</abbr> : null}
      </span>
      <strong className="bi-stat-value">{value ?? "—"}</strong>
    </div>
  );
}
