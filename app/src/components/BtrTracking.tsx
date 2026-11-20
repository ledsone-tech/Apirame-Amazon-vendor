/**
 * Module 9 — BTR product sales tracking.
 *
 * The registry is the module. BTR membership cannot be derived from anything we can
 * read — a search of every column in every schema for "btr" returns no hits — so a
 * person records each dispatch here, and everything downstream is then genuinely
 * sourced from Vendor sales around that date.
 *
 * The screen is careful about two things: it will not call a fresh dispatch a
 * failure (Amazon publishes in arrears), and it does not pretend to know how much of
 * the shipment is still sitting at Amazon.
 */
import { useEffect, useState } from "react";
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

type BtrState = "SELLING" | "NO_SALES_SINCE_DISPATCH" | "TOO_EARLY" | "NO_SALES_DATA";

interface Totals {
  shippedUnits: number | null;
  shippedRevenue: number | null;
  currency: string | null;
}

interface Performance {
  item: { id: number; asin: string; sku: string | null; dispatchDate: string; dispatchQty: number; note: string | null };
  state: BtrState;
  daysSinceDispatch: number;
  after: Totals;
  before: Totals;
  unitsPerDay: number | null;
  sellThroughPct: number | null;
  lastSaleDate: string | null;
  reason: string;
  comparison: {
    unitsBefore: number | null;
    unitsAfter: number | null;
    unitsChangePct: number | null;
    likeForLike: boolean;
    periodsBefore: number;
    periodsAfter: number;
  };
}

interface Payload {
  market: string;
  available: boolean;
  reason?: string;
  registryEmpty?: boolean;
  performance?: Performance[];
  counts?: { items: number; selling: number; noSales: number; tooEarly: number; noData: number };
  minDaysBeforeVerdict?: number;
  unavailable?: { field: string; reason: string }[];
  metric?: MetricSource;
}

const LABEL: Record<BtrState, string> = {
  SELLING: "Selling",
  NO_SALES_SINCE_DISPATCH: "No sales since dispatch",
  TOO_EARLY: "Too early to judge",
  NO_SALES_DATA: "No sales data",
};

const CLASS: Record<BtrState, string> = {
  SELLING: "bi-band-best",
  NO_SALES_SINCE_DISPATCH: "bi-band-none",
  TOO_EARLY: "bi-band-steady",
  NO_SALES_DATA: "bi-band-unknown",
};

export function BtrTracking() {
  const { state } = useStore();
  const market = state.market;

  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ asin: "", sku: "", dispatchDate: "", dispatchQty: "" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see BTR tracking.");
        const res = await fetch(`/api/vendor/btr?market=${market}`, {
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
  }, [market, reloadKey]);

  const register = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const token = await accessToken();
      if (!token) throw new Error("Sign in to register a BTR dispatch.");
      const res = await fetch("/api/vendor/btr", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          asin: form.asin.trim().toUpperCase(),
          sku: form.sku.trim() || null,
          market,
          dispatchDate: form.dispatchDate,
          dispatchQty: Number(form.dispatchQty),
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
      setForm({ asin: "", sku: "", dispatchDate: "", dispatchQty: "" });
      setReloadKey((k) => k + 1);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  const c = data?.counts;
  const metric: MetricSource = data?.metric ?? {
    source: "btr_item (staff registry) + amazon_vendor_sales",
    grain: "ASIN x month around a dispatch",
    channel: "Vendor 1P",
  };

  return (
    <div className="bi">
      <MetricHeader title={`BTR Tracking — ${market}`} source={metric}>
        <ChannelBadge channel="Vendor 1P" />
      </MetricHeader>

      <div className="banner banner-info">
        <strong>BTR membership is recorded by staff, not derived.</strong> No system we can read
        identifies a BTR product — a search of every column in every schema for "btr" returns no
        hits — and the brief rules out assuming every transfer to Amazon is a BTR event. Once a
        dispatch is recorded here, the sales figures around it are real.
      </div>

      {/* --- registry form --- */}
      <form className="filters bi-controls" onSubmit={register}>
        <label className="bi-date">
          ASIN
          <input
            type="text"
            className="edin"
            placeholder="B0XXXXXXXX"
            maxLength={10}
            value={form.asin}
            onChange={(e) => setForm((f) => ({ ...f, asin: e.target.value }))}
            required
          />
        </label>
        <label className="bi-date">
          SKU (optional)
          <input
            type="text"
            className="edin"
            value={form.sku}
            onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
          />
        </label>
        <label className="bi-date">
          Dispatch date
          <input
            type="date"
            value={form.dispatchDate}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setForm((f) => ({ ...f, dispatchDate: e.target.value }))}
            required
          />
        </label>
        <label className="bi-date">
          Quantity sent
          <input
            type="number"
            min={1}
            value={form.dispatchQty}
            onChange={(e) => setForm((f) => ({ ...f, dispatchQty: e.target.value }))}
            required
          />
        </label>
        <button className="btn" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Register dispatch"}
        </button>
      </form>
      {formError && <div className="banner banner-bad">{formError}</div>}

      {loading && !data ? (
        <div className="empty">Loading…</div>
      ) : data?.registryEmpty ? (
        <div className="empty bi-unavailable">
          <strong>No BTR dispatches registered yet.</strong>
          <p>{data.reason}</p>
        </div>
      ) : (
        <>
          <div className="stats bi-stats">
            <Tile label="Registered" value={formatInt(c?.items ?? null)} />
            <Tile label="Selling" value={formatInt(c?.selling ?? null)} />
            <Tile label="No sales since dispatch" value={formatInt(c?.noSales ?? null)} tone="bad" />
            <Tile
              label="Too early to judge"
              hint={`A verdict is offered after ${data?.minDaysBeforeVerdict ?? 35} days, because Amazon publishes Vendor figures in arrears.`}
              value={formatInt(c?.tooEarly ?? null)}
            />
          </div>

          <div className="tbl-wrap">
            <table className="bi-table">
              <thead>
                <tr>
                  <th>ASIN</th>
                  <th>Dispatched</th>
                  <th className="num">Sent</th>
                  <th>State</th>
                  <th className="num">Units since</th>
                  <th className="num">Sell-through</th>
                  <th className="num">Units/day</th>
                  <th className="num">Before → after</th>
                </tr>
              </thead>
              <tbody>
                {(data?.performance ?? []).map((p) => (
                  <tr key={p.item.id} title={p.reason}>
                    <td className="mono">{p.item.asin}</td>
                    <td>
                      {p.item.dispatchDate}
                      <span className="muted"> ({p.daysSinceDispatch}d)</span>
                    </td>
                    <td className="num">{formatInt(p.item.dispatchQty)}</td>
                    <td>
                      <span className={`bi-band ${CLASS[p.state]}`}>{LABEL[p.state]}</span>
                    </td>
                    <td className="num">
                      <Value
                        text={formatInt(p.after.shippedUnits)}
                        reason="Amazon has published no figures covering the period since dispatch."
                      />
                    </td>
                    <td className="num">
                      <Value text={formatPct(p.sellThroughPct)} reason="Needs reported units since dispatch." short="—" />
                    </td>
                    <td className="num">
                      {p.unitsPerDay === null ? <span className="muted">—</span> : p.unitsPerDay}
                    </td>
                    <td className="num">
                      {p.comparison.unitsBefore === null || p.comparison.unitsAfter === null ? (
                        <span className="muted">—</span>
                      ) : (
                        <>
                          {p.comparison.unitsBefore} → {p.comparison.unitsAfter}
                          {/* An item dispatched recently has one partial period
                              against one whole one, which is misleading unless said. */}
                          {!p.comparison.likeForLike && (
                            <abbr title={`${p.comparison.periodsBefore} period(s) before vs ${p.comparison.periodsAfter} after — not like for like.`}>
                              {" "}*
                            </abbr>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data?.performance?.some((p) => !p.comparison.likeForLike) && (
            <p className="muted bi-note">
              * Before and after cover a different number of periods, so that comparison is not
              like for like.
            </p>
          )}

          {data?.unavailable?.length ? (
            <>
              <h3 className="bi-sub">Not available</h3>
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
      <strong className={`bi-stat-value${tone === "bad" ? " bi-stat-bad" : ""}`}>{value ?? "—"}</strong>
    </div>
  );
}
