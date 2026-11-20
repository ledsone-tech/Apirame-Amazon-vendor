/**
 * Module 1 — PO alerts and tracking.
 *
 * The heading of every alert on this screen says "New imported PO". That wording is
 * the whole point: the system detects an operator importing a file, not Amazon
 * issuing a purchase order. There is no PO table in the LEDSone estate and no
 * authorised Vendor Central API, so "New Amazon PO received" would be a claim about
 * Amazon's system that nobody here can stand behind.
 */
import { useEffect, useState } from "react";
import { accessToken } from "../supabase.js";
import { useStore } from "../state/store.js";
import { MetricHeader, type MetricSource } from "./bi/Provenance.js";

interface CurrencyTotal {
  currency: string;
  value: number;
  lines: number;
  units: number;
}

interface Batch {
  batchId: number;
  poType: string;
  filename: string;
  uploadedAt: string;
  summary: {
    poNumbers: string[];
    lineCount: number;
    asinCount: number;
    fcCount: number;
    units: number;
    totals: CurrencyTotal[];
    windowStart: string | null;
    windowEnd: string | null;
  };
  alert: {
    title: string;
    severity: string;
    dedupeKey: string;
    eventId: number | null;
    firstSeenAt: string | null;
    isRead: boolean;
  };
}

interface Payload {
  market: string;
  batches?: Batch[];
  labelling?: { statement: string };
  lifecycle?: { steps: string[]; statement: string };
}

const METRIC: MetricSource = {
  source: "po_batch + po_line (Supabase, from operator uploads)",
  grain: "PO line",
  channel: "Vendor 1P",
  caveat:
    "Detected when a file is imported. This system has no connection to Amazon Vendor " +
    "Central and cannot know when Amazon issues a PO.",
};

export function PoAlerts() {
  const { state } = useStore();
  const market = state.market;

  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const token = await accessToken();
        if (!token) throw new Error("Sign in to see PO alerts.");
        const res = await fetch(`/api/po/alerts?market=${market}`, {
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

  if (error) return <div className="banner banner-bad" role="alert">{error}</div>;

  const batches = data?.batches ?? [];
  const unread = batches.filter((b) => !b.alert.isRead).length;

  return (
    <div className="bi">
      <MetricHeader title={`PO Alerts — ${market}`} source={METRIC} />

      {data?.labelling && (
        <div className="banner banner-info">
          <strong>These are import alerts, not Amazon notifications.</strong>{" "}
          {data.labelling.statement}
        </div>
      )}

      {loading && !data ? (
        <div className="empty">Loading PO imports…</div>
      ) : batches.length === 0 ? (
        <div className="empty bi-unavailable">
          <strong>No PO imports for {market}.</strong>
          <p>
            Upload an Edit Line Items file from the header and it will appear here, with its
            value, ASIN count and delivery window.
          </p>
        </div>
      ) : (
        <>
          <div className="stats bi-stats">
            <div className="stat bi-stat">
              <span className="bi-stat-label">Imported POs</span>
              <strong className="bi-stat-value">{batches.length}</strong>
            </div>
            <div className="stat bi-stat">
              <span className="bi-stat-label">Unread alerts</span>
              <strong className={`bi-stat-value${unread > 0 ? " bi-stat-bad" : ""}`}>{unread}</strong>
            </div>
            <div className="stat bi-stat">
              <span className="bi-stat-label">Lines in the latest</span>
              <strong className="bi-stat-value">
                {batches[0]!.summary.lineCount.toLocaleString("en-GB")}
              </strong>
            </div>
          </div>

          <div className="bi-po-list">
            {batches.map((b) => (
              <article className={`bi-po${b.alert.isRead ? "" : " bi-po-unread"}`} key={b.batchId}>
                <header>
                  <h3>{b.alert.title}</h3>
                  <span className="muted">
                    {b.poType} · {b.filename} · imported{" "}
                    {String(b.uploadedAt).slice(0, 16).replace("T", " ")}
                  </span>
                </header>

                <dl className="bi-po-facts">
                  <div>
                    <dt>PO number(s)</dt>
                    <dd className="mono">{b.summary.poNumbers.join(", ") || "—"}</dd>
                  </div>
                  <div>
                    <dt>Lines / ASINs / FCs</dt>
                    <dd>
                      {b.summary.lineCount} / {b.summary.asinCount} / {b.summary.fcCount}
                    </dd>
                  </div>
                  <div>
                    <dt>Units</dt>
                    <dd>{b.summary.units.toLocaleString("en-GB")}</dd>
                  </div>
                  <div>
                    <dt>Value</dt>
                    <dd>
                      {/* One figure per currency, never a sum. There is no exchange
                          rate in this system and inventing one would fabricate a
                          financial metric. */}
                      {b.summary.totals.length === 0 ? (
                        <span className="bi-gap">no value</span>
                      ) : (
                        b.summary.totals.map((t) => (
                          <div key={t.currency} className="mono">
                            {t.currency}{" "}
                            {t.value.toLocaleString("en-GB", { minimumFractionDigits: 2 })}
                          </div>
                        ))
                      )}
                      {b.summary.totals.length > 1 && (
                        <span className="muted bi-note">
                          Two currencies — shown separately, never added.
                        </span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Delivery window</dt>
                    <dd>
                      {b.summary.windowStart && b.summary.windowEnd
                        ? `${b.summary.windowStart} → ${b.summary.windowEnd}`
                        : "—"}
                    </dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>

          <h3 className="bi-sub">PO status tracking</h3>
          <ul className="bi-gaps">
            <li>
              <strong>Acceptance, dispatch, delivery and receiving are not available from
              Amazon.</strong>{" "}
              {data?.lifecycle?.statement}
            </li>
            <li>
              <strong>Recorded steps are marked manual.</strong> The schema carries an
              <code> amazon </code> source from day one, so a future authorised API can supply
              these instead without the screen ever mistaking a person's entry for Amazon's.
            </li>
          </ul>
        </>
      )}
    </div>
  );
}
