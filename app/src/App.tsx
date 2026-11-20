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

type Tab =
  | "alerts"
  | "edit"
  | "map"
  | "stock"
  | "sales"
  | "returns"
  | "nosales"
  | "availability"
  | "fbm"
  | "btr";

/**
 * Everything about a purchase order lives in ONE section.
 *
 * The PO alerts, the three working screens and the Weekly/Bulk choice are all one
 * job, so they are one place. They were previously split across a header control and
 * two separate navigation rows, which meant an operator processing a PO had the
 * pieces of that task scattered around the page.
 *
 * The three working screens are the SAME components as before, with the same
 * `role="tab"` names and the same `#edit` / `#map` / `#stock` hashes, so existing
 * links and every characterisation test still work.
 */
const PO_TABS: readonly { tab: Tab; label: (m: string) => string }[] = [
  { tab: "alerts", label: () => "Alerts" },
  { tab: "edit", label: () => "Edit Line Sheet" },
  { tab: "map", label: (m) => `Whole Mapping (${m})` },
  { tab: "stock", label: (m) => `Stock Check (${m})` },
];

/** The top row. PO Management opens on its Alerts tab. */
const SECTIONS: readonly { tab: Tab; label: string }[] = [
  { tab: "alerts", label: "PO Management" },
  { tab: "sales", label: "Sales Analytics" },
  { tab: "returns", label: "Returns" },
  { tab: "nosales", label: "No Sales" },
  { tab: "availability", label: "Stock Availability" },
  { tab: "fbm", label: "FBM Opportunities" },
  { tab: "btr", label: "BTR Tracking" },
];

const PO_TAB_KEYS: readonly Tab[] = PO_TABS.map((t) => t.tab);
const isPoTab = (t: Tab): boolean => PO_TAB_KEYS.includes(t);

const TABS: readonly Tab[] = [...PO_TAB_KEYS, ...SECTIONS.map((s) => s.tab)];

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
          {/* The market and PO type are chosen in PO Management and shown there, so
              repeating them here said the same thing twice — and implied they
              applied to the whole page, which they do not. */}
          <h1>Amazon Vendor Dashboard</h1>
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
          {/* Market and PO type both live in PO Management now. The market is still
              GLOBAL STATE — every screen follows it — but the control sits with the
              PO work, where it is actually chosen. */}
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

        <nav className="tabs" role="tablist" aria-label="Section">
          {SECTIONS.map((s) => (
            <button
              key={s.tab}
              role="tab"
              // PO Management stays selected while any of its four screens is open.
              aria-selected={s.tab === "alerts" ? isPoTab(tab) : tab === s.tab}
              onClick={() => selectTab(s.tab)}
            >
              {s.label}
            </button>
          ))}
        </nav>

        {isPoTab(tab) && (
          <div className="po-bar">
            <nav className="subnav" role="tablist" aria-label="PO screen">
              {PO_TABS.map((t) => (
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
            {/* Market and PO type, together, beside the screens they drive. */}
            <div className="po-bar-controls">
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
            </div>
          </div>
        )}

        <div className="panel" role="tabpanel">
          {!state.ready ? (
            <div className="empty">Loading…</div>
          ) : tab === "edit" ? (
            <EditLineSheet />
          ) : tab === "map" ? (
            <WholeMapping />
          ) : tab === "stock" ? (
            <StockCheck />
          ) : tab === "alerts" ? (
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
