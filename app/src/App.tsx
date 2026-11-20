import { useEffect, useState } from "react";
import { useStore } from "./state/store.js";
import { ingestFile } from "./state/ingest.js";
import { unresolvedDecisionIds } from "@domain/policy/policies.js";
import { EditLineSheet } from "./components/EditLineSheet.js";
import { WholeMapping } from "./components/WholeMapping.js";
import { StockCheck } from "./components/StockCheck.js";
import { SalesAnalytics } from "./components/SalesAnalytics.js";
import { ReturnTracking } from "./components/ReturnTracking.js";
import { NoSales } from "./components/NoSales.js";
import { StockAvailability } from "./components/StockAvailability.js";
import { PoAlerts } from "./components/PoAlerts.js";
import { FbmOpportunities } from "./components/FbmOpportunities.js";
import { BtrTracking } from "./components/BtrTracking.js";
import { SaveIndicator } from "./components/SaveIndicator.js";
import { StockAge } from "./components/StockAge.js";
import type { Market, PoType } from "@domain/types.js";

/**
 * Operations tabs came first and are unchanged. Phase 5 adds Business Intelligence
 * screens alongside them rather than inside them, so the PO workflow an operator
 * uses every day is exactly where it was.
 */
type Tab =
  | "edit"
  | "map"
  | "stock"
  | "po"
  | "sales"
  | "returns"
  | "nosales"
  | "availability"
  | "fbm"
  | "btr";

/**
 * Two groups, because they are two jobs.
 *
 * Operations is the daily PO workflow and is EXACTLY as it was before Phase 5 — same
 * components, same hashes, same behaviour. Business Intelligence is read-only
 * reporting added alongside it. Keeping them in one undifferentiated row of seven
 * tabs would have buried the workflow an operator uses every morning.
 */
const OPERATIONS: readonly { tab: Tab; label: (m: string) => string }[] = [
  { tab: "edit", label: () => "Edit Line Sheet" },
  { tab: "map", label: (m) => `Whole Mapping (${m})` },
  { tab: "stock", label: (m) => `Stock Check (${m})` },
];

const INTELLIGENCE: readonly { tab: Tab; label: (m: string) => string }[] = [
  { tab: "po", label: () => "PO Alerts" },
  { tab: "sales", label: () => "Sales Analytics" },
  { tab: "returns", label: () => "Returns" },
  { tab: "nosales", label: () => "No Sales" },
  { tab: "availability", label: () => "Stock Availability" },
  { tab: "fbm", label: () => "FBM Opportunities" },
  { tab: "btr", label: () => "BTR Tracking" },
];

const TABS: readonly Tab[] = [...OPERATIONS, ...INTELLIGENCE].map((t) => t.tab);

export function App() {
  const store = useStore();
  const { state } = store;
  // The tab lives in the URL hash so a screen can be linked or bookmarked
  // (#edit / #map / #stock), and so a reload keeps the operator where they were.
  const [tab, setTab] = useState<Tab>(() => {
    const h = window.location.hash.replace("#", "") as Tab;
    return TABS.includes(h) ? h : "edit";
  });
  const selectTab = (t: Tab) => {
    setTab(t);
    if (window.location.hash !== `#${t}`) window.history.replaceState(null, "", `#${t}`);
  };
  const [busy, setBusy] = useState(false);

  // Theme: Light / Dark / Auto, applied as data-theme on <html>.
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const t = state.settings.theme;
      const dark =
        t === "dark" ||
        (t === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      root.setAttribute("data-theme", dark ? "dark" : "light");
    };
    apply();
    if (state.settings.theme !== "auto") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [state.settings.theme]);

  const onUploadPo = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await ingestFile(file);
      for (const w of r.warnings) console.warn(w);
      await store.loadPoRows(file.name, r.rows);
      if (r.warnings.length) store.notify(r.warnings.join(" · "));
    } catch (err) {
      store.fail(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const open = unresolvedDecisionIds();

  return (
    <>
      <header className="app">
        <div>
          <h1>
            Amazon Vendor PO Dashboard
            <span className="mkttag">
              {state.market} · {state.poType} PO
            </span>
          </h1>
          <div className="file">
            {state.batchMeta
              ? `${state.batchMeta.filename} — ${state.batchMeta.lineCount} lines, loaded as-is`
              : "No PO loaded"}
            {state.mappingSheet ? ` · mapping ${state.mappingSheet.rows.length} rows` : " · no mapping"}
          </div>
          {/* The stock date is a requirement (PDF S9), and since stock became
              persistent `at` is an ISO timestamp. StockAge renders when, how and
              how old, and flags a stale snapshot. */}
          <div className="file" style={{ marginTop: 4 }}>
            <StockAge stock={state.stock} />
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {/* Who is signed in, and whether the last write actually landed. */}
          <SaveIndicator />
          <div className="seg" aria-label="Market">
            {(["UK", "DE"] as Market[]).map((m) => (
              <button
                key={m}
                aria-pressed={state.market === m}
                onClick={() => store.setMarket(m)}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="seg" aria-label="PO type">
            {(["Weekly", "Bulk"] as PoType[]).map((p) => (
              <button
                key={p}
                aria-pressed={state.poType === p}
                onClick={() => store.setPoType(p)}
              >
                {p} PO
              </button>
            ))}
          </div>
          <div className="seg" aria-label="Theme">
            {(["light", "dark", "auto"] as const).map((t) => (
              <button
                key={t}
                aria-pressed={state.settings.theme === t}
                onClick={() => store.setSettings({ ...state.settings, theme: t })}
              >
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <label className="drop">
            {busy ? "Reading…" : "Upload a new Edit Line Items CSV"}
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              disabled={busy}
              onChange={(e) => {
                void onUploadPo(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </header>

      <div className="page">
        {state.error && (
          <div className="banner banner-bad" role="alert">
            {state.error}{" "}
            <button className="btn-clear" onClick={() => store.fail(null)}>
              Dismiss
            </button>
          </div>
        )}
        {state.notice && !state.error && (
          <div className="banner banner-info">
            {state.notice}{" "}
            <button className="btn-clear" onClick={() => store.notify(null)}>
              Dismiss
            </button>
          </div>
        )}
        {open.length > 0 && (
          <div className="banner banner-warn">
            <strong>{open.length} business rules are still unconfirmed</strong> ({open.join(", ")}).
            Warehouse routing and the £{state.settings.fcMinimum} minimum currently follow the
            existing dashboard's behaviour. See <code>docs/phase2-business-decisions.md</code>.
          </div>
        )}

        <nav className="tabs" role="tablist" aria-label="Operations">
          <span className="tabs-group">Operations</span>
          {OPERATIONS.map((t) => (
            <button
              key={t.tab}
              role="tab"
              aria-selected={tab === t.tab}
              onClick={() => selectTab(t.tab)}
            >
              {t.label(state.market)}
            </button>
          ))}
        </nav>
        <nav className="tabs tabs-bi" role="tablist" aria-label="Business intelligence">
          <span className="tabs-group">Business Intelligence</span>
          {INTELLIGENCE.map((t) => (
            <button
              key={t.tab}
              role="tab"
              aria-selected={tab === t.tab}
              onClick={() => selectTab(t.tab)}
            >
              {t.label(state.market)}
            </button>
          ))}
        </nav>

        <div className="panel" role="tabpanel">
          {!state.ready ? (
            <div className="empty">Loading…</div>
          ) : tab === "edit" ? (
            <EditLineSheet />
          ) : tab === "map" ? (
            <WholeMapping />
          ) : tab === "stock" ? (
            <StockCheck />
          ) : tab === "po" ? (
            <PoAlerts />
          ) : tab === "sales" ? (
            <SalesAnalytics />
          ) : tab === "returns" ? (
            <ReturnTracking />
          ) : tab === "nosales" ? (
            <NoSales />
          ) : tab === "availability" ? (
            <StockAvailability />
          ) : tab === "fbm" ? (
            <FbmOpportunities />
          ) : (
            <BtrTracking />
          )}
        </div>
      </div>
    </>
  );
}
