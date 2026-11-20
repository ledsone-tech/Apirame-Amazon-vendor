/**
 * Application store.
 *
 * Holds the loaded PO, sheets, operator decisions and settings, and derives
 * everything else by calling the PROVEN domain rules. No component re-implements a
 * business rule; they all read `batch` from here.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import type {
  KeepCut,
  LineDecision,
  Market,
  ParsedPo,
  PoType,
  StockSnapshot,
} from "@domain/types.js";
import { MARKETS } from "@domain/types.js";
import { parsePoRows, sortByAmazonFc, summarisePo } from "@domain/po/parser.js";
import { MappingIndex, mappingRecordsFromRows } from "@domain/mapping/mapping-index.js";
import { resolveBatch, type ResolvedBatch } from "@domain/decisions/resolve.js";
import { loadSeed } from "./seed.js";
import {
  LocalStorageAdapter,
  DEFAULT_SETTINGS,
  type MappingOverrideRecord,
  type Settings,
  type StorageAdapter,
  type StoredBatch,
  type StoredSheet,
} from "../storage/adapter.js";
import { ApiAdapter, type SaveStatus } from "../storage/api-adapter.js";
import { isSupabaseConfigured } from "../supabase.js";

/**
 * Which store the dashboard is talking to.
 *
 * `ApiAdapter` when the build has Supabase configuration, so decisions are central
 * and two staff members see the same state. `LocalStorageAdapter` otherwise, so the
 * dashboard still runs standalone — but that fallback is announced on screen by
 * `RequireStaff`, because an operator must never believe a decision is shared when
 * it is only in their own browser.
 *
 * The choice is made ONCE, at module load, and deliberately not per call: a store
 * that silently changed identity mid-session would move an operator's decisions
 * somewhere they could not find them.
 *
 * `latestSaveStatus` is where ApiAdapter's saving / saved / failed / conflict
 * transitions land, so the UI can show the truth about a write instead of assuming
 * it worked — the one thing LocalStorage never had to admit.
 */
let latestSaveStatus: SaveStatus | null = null;
const saveStatusListeners = new Set<(s: SaveStatus) => void>();

export function onSaveStatus(fn: (s: SaveStatus) => void): () => void {
  saveStatusListeners.add(fn);
  return () => saveStatusListeners.delete(fn);
}

export function lastSaveStatus(): SaveStatus | null {
  return latestSaveStatus;
}

function publishSaveStatus(s: SaveStatus): void {
  latestSaveStatus = s;
  for (const fn of saveStatusListeners) fn(s);
}

const adapter: StorageAdapter = isSupabaseConfigured()
  ? new ApiAdapter(publishSaveStatus)
  : new LocalStorageAdapter();

/** Shown in the header so it is never a guess which store is in use. */
export const STORAGE_MODE: "central" | "local" = adapter.kind === "api" ? "central" : "local";

export interface AppState {
  readonly ready: boolean;
  readonly market: Market;
  readonly poType: PoType;
  readonly settings: Settings;
  readonly batchMeta: StoredBatch | null;
  readonly mappingSheet: StoredSheet | null;
  readonly boxSheet: StoredSheet | null;
  readonly lineDecisions: Record<string, LineDecision>;
  readonly fcDecisions: Record<string, KeepCut>;
  readonly mappingOverrides: Record<string, MappingOverrideRecord>;
  readonly boxOverrides: Record<string, string>;
  readonly stock: StockSnapshot | null;
  readonly error: string | null;
  readonly notice: string | null;
}

type Action =
  | { type: "hydrate"; payload: Partial<AppState> }
  | { type: "market"; market: Market }
  | { type: "poType"; poType: PoType }
  | { type: "settings"; settings: Settings }
  | { type: "batch"; batch: StoredBatch | null }
  | { type: "mappingSheet"; sheet: StoredSheet | null }
  | { type: "boxSheet"; sheet: StoredSheet | null }
  | { type: "lineDecisions"; decisions: Record<string, LineDecision> }
  | { type: "fcDecisions"; decisions: Record<string, KeepCut> }
  | { type: "mappingOverrides"; overrides: Record<string, MappingOverrideRecord> }
  | { type: "boxOverrides"; overrides: Record<string, string> }
  | { type: "stock"; stock: StockSnapshot | null }
  | { type: "error"; error: string | null }
  | { type: "notice"; notice: string | null };

const initial: AppState = {
  ready: false,
  market: "UK",
  poType: "Weekly",
  settings: DEFAULT_SETTINGS,
  batchMeta: null,
  mappingSheet: null,
  boxSheet: null,
  lineDecisions: {},
  fcDecisions: {},
  mappingOverrides: {},
  boxOverrides: {},
  stock: null,
  error: null,
  notice: null,
};

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "hydrate":
      return { ...state, ...action.payload, ready: true };
    case "market":
      return { ...state, market: action.market };
    case "poType":
      return { ...state, poType: action.poType };
    case "settings":
      return { ...state, settings: action.settings };
    case "batch":
      return { ...state, batchMeta: action.batch };
    case "mappingSheet":
      return { ...state, mappingSheet: action.sheet };
    case "boxSheet":
      return { ...state, boxSheet: action.sheet };
    case "lineDecisions":
      return { ...state, lineDecisions: action.decisions };
    case "fcDecisions":
      return { ...state, fcDecisions: action.decisions };
    case "mappingOverrides":
      return { ...state, mappingOverrides: action.overrides };
    case "boxOverrides":
      return { ...state, boxOverrides: action.overrides };
    case "stock":
      return { ...state, stock: action.stock };
    case "error":
      return { ...state, error: action.error };
    case "notice":
      return { ...state, notice: action.notice };
  }
}

export interface StoreApi {
  readonly state: AppState;
  /** Parsed PO in file order. `null` when nothing is loaded. */
  readonly parsed: ParsedPo | null;
  /** PDF S5: lines displayed sorted by Amazon FC A-Z, stably. */
  readonly displayLines: ParsedPo["lines"];
  readonly summary: ReturnType<typeof summarisePo> | null;
  readonly mapping: MappingIndex;
  /** Rules 1-9 applied. The single dataset every view and report derives from. */
  readonly batch: ResolvedBatch | null;
  readonly batchId: string;

  setMarket(m: Market): void;
  setPoType(p: PoType): void;
  setSettings(s: Settings): void;
  loadPoRows(filename: string, rows: readonly (readonly string[])[]): Promise<void>;
  loadMappingRows(filename: string, rows: readonly (readonly string[])[]): Promise<void>;
  loadBoxRows(filename: string, rows: readonly (readonly string[])[]): Promise<void>;
  setLineDecision(identity: string, d: LineDecision): Promise<void>;
  setFcDecision(fcCode: string, k: KeepCut | null): Promise<void>;
  setMappingOverride(asin: string, o: MappingOverrideRecord | null): Promise<void>;
  setBoxOverride(correctSku: string, boxSize: string | null): Promise<void>;
  /** `note` records where the figures came from, e.g. an import or a live refresh. */
  setStock(s: StockSnapshot | null, note?: string): void;
  notify(msg: string | null): void;
  fail(msg: string | null): void;
}

const Ctx = createContext<StoreApi | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const hydratedFor = useRef<string>("");

  // --- hydrate on boot and whenever market / PO type changes ---------------
  useEffect(() => {
    const key = `${state.market}/${state.poType}`;
    if (hydratedFor.current === key) return;
    hydratedFor.current = key;
    let cancelled = false;
    // React StrictMode mounts, unmounts and remounts in development. The guard above
    // would make the second mount bail out while the first mount's async hydration
    // had already been cancelled, leaving the app on "Loading..." forever. Releasing
    // the guard on cleanup lets the remount redo the work.
    let completed = false;
    (async () => {
      try {
        const [batch, mappingSheet, boxSheet, mappingOverrides, boxOverrides, settings, storedStock] =
          await Promise.all([
            adapter.getBatch(state.market, state.poType),
            adapter.getMappingSheet(state.market),
            adapter.getBoxSheet(state.market),
            adapter.getMappingOverrides(state.market),
            adapter.getBoxOverrides(state.market),
            adapter.getSettings(),
            // Stock is loaded here rather than left to a refresh. It used to live
            // only in React state, so Stock Check emptied itself on every reload and
            // every line read as "no stock record" until somebody re-imported.
            adapter.getStock(state.market),
          ]);
        const batchId = batch?.id ?? "";
        const [lineDecisions, fcDecisions] = batchId
          ? await Promise.all([
              adapter.getLineDecisions(batchId),
              adapter.getFcDecisions(batchId),
            ])
          : [{}, {}];
        if (cancelled) return;
        completed = true;
        // Hydrate from stored state IMMEDIATELY. Sample data is optional and is
        // applied afterwards, so a slow or missing /seed/ can never leave the
        // dashboard stuck on "Loading...".
        dispatch({
          type: "hydrate",
          payload: {
            batchMeta: batch,
            mappingSheet,
            boxSheet,
            mappingOverrides,
            boxOverrides,
            settings,
            lineDecisions,
            fcDecisions,
            stock: storedStock,
          },
        });

        // Fill only the gaps with sample data, so a missing mapping is seeded even
        // when a PO already exists. An operator's own upload lives in storage and is
        // therefore never replaced.
        const seed = await loadSeed({
          market: state.market,
          poType: state.poType,
          hasBatch: !!batch,
          hasMapping: !!mappingSheet,
          hasBox: !!boxSheet,
          // Was hard-coded false, which made sample stock overwrite whatever was
          // stored every time the page loaded. Now that stock is persisted, a stored
          // snapshot is an operator's own data and must not be replaced.
          hasStock: !!storedStock,
        });
        if (cancelled || !seed.notes.length) return;
        if (seed.batch) {
          // Same rule as an upload: the store decides the id, not the seed file.
          const seededId = await adapter.putBatch(seed.batch);
          dispatch({ type: "batch", batch: { ...seed.batch, id: seededId } });
          const [ld, fd] = await Promise.all([
            adapter.getLineDecisions(seededId),
            adapter.getFcDecisions(seededId),
          ]);
          if (cancelled) return;
          dispatch({ type: "lineDecisions", decisions: ld });
          dispatch({ type: "fcDecisions", decisions: fd });
        }
        if (seed.mapping) {
          await adapter.putMappingSheet(state.market, seed.mapping);
          dispatch({ type: "mappingSheet", sheet: seed.mapping });
        }
        if (seed.box) {
          await adapter.putBoxSheet(state.market, seed.box);
          dispatch({ type: "boxSheet", sheet: seed.box });
        }
        if (seed.stock) dispatch({ type: "stock", stock: seed.stock });
        dispatch({
          type: "notice",
          notice: `Loaded sample data: ${seed.notes.join(", ")}. Upload your own files to replace it.`,
        });
      } catch (err) {
        if (!cancelled) {
          completed = true;
          dispatch({ type: "error", error: describe(err) });
          dispatch({ type: "hydrate", payload: {} });
        }
      }
    })();
    return () => {
      cancelled = true;
      // Only release the guard if this run never finished; otherwise a remount
      // would needlessly re-fetch and re-seed.
      if (!completed) hydratedFor.current = "";
    };
  }, [state.market, state.poType]);

  // --- derived: parsed PO ---------------------------------------------------
  const parsed = useMemo<ParsedPo | null>(() => {
    if (!state.batchMeta) return null;
    try {
      return parsePoRows(state.batchMeta.rows);
    } catch (err) {
      console.error("parse failed on stored batch", err);
      return null;
    }
  }, [state.batchMeta]);

  const displayLines = useMemo(
    () => (parsed ? sortByAmazonFc(parsed.lines) : []),
    [parsed]
  );

  const summary = useMemo(
    () => (parsed ? summarisePo(parsed.lines) : null),
    [parsed]
  );

  // --- derived: mapping index (built ONCE per input change) ----------------
  const mapping = useMemo(() => {
    const records = state.mappingSheet
      ? mappingRecordsFromRows(state.mappingSheet.header, state.mappingSheet.rows)
      : [];
    const boxSizes: Record<string, string> = {};
    if (state.boxSheet) {
      const h = state.boxSheet.header.map((x) => String(x ?? "").trim());
      const cs = h.indexOf("Correct SKU");
      const bs = h.findIndex((x) => /box\s*size/i.test(x));
      if (cs >= 0 && bs >= 0) {
        for (const r of state.boxSheet.rows) {
          const k = String(r[cs] ?? "").trim().toUpperCase();
          const v = String(r[bs] ?? "").trim();
          if (k && v && !(k in boxSizes)) boxSizes[k] = v;
        }
      }
    }
    return new MappingIndex(records, {
      overrides: state.mappingOverrides,
      boxSizes,
      boxOverrides: state.boxOverrides,
    });
  }, [state.mappingSheet, state.boxSheet, state.mappingOverrides, state.boxOverrides]);

  const batchId = state.batchMeta?.id ?? "";

  // --- derived: the resolved batch (rules 1-9) ------------------------------
  const batch = useMemo<ResolvedBatch | null>(() => {
    if (!parsed || !batchId) return null;
    const stock: StockSnapshot =
      state.stock ?? { table: {}, at: "no stock loaded", isLive: false };
    try {
      return resolveBatch(displayLines, {
        batchId,
        market: state.market,
        mapping,
        stock,
        warehouse: {
          threshold: state.settings.stockLimit,
          thresholdEnabled: state.settings.stockLimitEnabled,
        },
        minimumValue: {
          minimum: state.settings.fcMinimum,
          autoCutEnabled: state.settings.fcAutoCut,
          overrides: state.fcDecisions,
        },
        decisions: state.lineDecisions,
      });
    } catch (err) {
      // A mixed-currency Amazon FC throws by design (Q9). Surface it, do not crash.
      console.error("resolveBatch failed", err);
      return null;
    }
  }, [
    parsed,
    displayLines,
    batchId,
    state.market,
    mapping,
    state.stock,
    state.settings,
    state.fcDecisions,
    state.lineDecisions,
  ]);

  // Report a resolve failure to the user rather than rendering an empty screen.
  const resolveError = useMemo(() => {
    if (!parsed || !batchId || batch) return null;
    try {
      resolveBatch(displayLines, {
        batchId,
        market: state.market,
        mapping,
        stock: state.stock ?? { table: {}, at: "", isLive: false },
        warehouse: {
          threshold: state.settings.stockLimit,
          thresholdEnabled: state.settings.stockLimitEnabled,
        },
        minimumValue: {
          minimum: state.settings.fcMinimum,
          autoCutEnabled: state.settings.fcAutoCut,
          overrides: state.fcDecisions,
        },
        decisions: state.lineDecisions,
      });
      return null;
    } catch (err) {
      return describe(err);
    }
  }, [parsed, batch, batchId, displayLines, state, mapping]);

  // --- actions --------------------------------------------------------------
  const api = useMemo<StoreApi>(() => {
    const reloadDecisions = async (id: string) => {
      const [lineDecisions, fcDecisions] = await Promise.all([
        adapter.getLineDecisions(id),
        adapter.getFcDecisions(id),
      ]);
      dispatch({ type: "lineDecisions", decisions: lineDecisions });
      dispatch({ type: "fcDecisions", decisions: fcDecisions });
    };

    return {
      state: { ...state, error: state.error ?? resolveError },
      parsed,
      displayLines,
      summary,
      mapping,
      batch,
      batchId,

      setMarket: (m) => dispatch({ type: "market", market: m }),
      setPoType: (p) => dispatch({ type: "poType", poType: p }),
      setSettings: (s) => {
        dispatch({ type: "settings", settings: s });
        void adapter.putSettings(s).catch((e) => dispatch({ type: "error", error: describe(e) }));
      },

      async loadPoRows(filename, rows) {
        try {
          // Parse BEFORE storing, so an invalid file is rejected with a clear
          // message and never replaces a good batch.
          const p = parsePoRows(rows);
          // A PLACEHOLDER id. The store must not keep it: the database assigns the
          // real one, and po_line.batch_id is a bigint, so decisions keyed on this
          // string were rejected with `invalid input syntax for type bigint`.
          const placeholder = `${state.market}-${state.poType}-${Date.now().toString(36)}`;
          const draft: StoredBatch = {
            id: placeholder,
            market: state.market,
            poType: state.poType,
            filename,
            uploadedAt: new Date().toISOString(),
            lineCount: p.lines.length,
            header: p.header,
            rows: rows.map((r) => r.map((c) => String(c ?? ""))),
          };

          // Store FIRST, then remove what it supersedes. The other order loses the
          // existing PO if the upload then fails, which is the one outcome an
          // operator cannot recover from.
          const id = await adapter.putBatch(draft);
          const stored: StoredBatch = { ...draft, id };

          // A new upload REPLACES the previous PO for this market and type.
          // Without this every upload stacked up and only the newest was visible,
          // so an operator could not tell which PO they were looking at — and the
          // hidden ones kept their decisions, waiting to resurface.
          await adapter.clearBatch(state.market, state.poType, id);

          dispatch({ type: "batch", batch: stored });
          await reloadDecisions(id);
          dispatch({
            type: "notice",
            notice:
              `Loaded ${p.lines.length} PO lines from ${filename}` +
              (p.droppedBlankRows.length
                ? ` (${p.droppedBlankRows.length} blank row(s) skipped)`
                : "") +
              (p.parseErrors.length ? ` — ${p.parseErrors.length} parser warning(s)` : ""),
          });
          dispatch({ type: "error", error: null });
        } catch (err) {
          dispatch({ type: "error", error: describe(err) });
        }
      },

      async loadMappingRows(filename, rows) {
        const sheet: StoredSheet = {
          filename,
          uploadedAt: new Date().toISOString(),
          header: (rows[0] ?? []).map((x) => String(x ?? "").trim()),
          rows: rows.slice(1).filter((r) => r.length > 1 || (r[0] ?? "") !== ""),
        };
        await adapter.putMappingSheet(state.market, sheet);
        dispatch({ type: "mappingSheet", sheet });
        dispatch({ type: "notice", notice: `Loaded ${sheet.rows.length} mapping rows` });
      },

      async loadBoxRows(filename, rows) {
        const sheet: StoredSheet = {
          filename,
          uploadedAt: new Date().toISOString(),
          header: (rows[0] ?? []).map((x) => String(x ?? "").trim()),
          rows: rows.slice(1).filter((r) => r.length > 1 || (r[0] ?? "") !== ""),
        };
        await adapter.putBoxSheet(state.market, sheet);
        dispatch({ type: "boxSheet", sheet });
        dispatch({ type: "notice", notice: `Loaded ${sheet.rows.length} box-detail rows` });
      },

      async setLineDecision(identity, d) {
        if (!batchId) {
          // Was a silent `return`. An operator changing a warehouse with no batch
          // loaded saw the control snap back and no reason why.
          dispatch({
            type: "error",
            error: "No PO is loaded, so there is nothing to save that decision against.",
          });
          return;
        }

        const previous = state.lineDecisions;
        const next = { ...previous };
        const isEmpty =
          (d.sendQty === undefined || d.sendQty === null) &&
          (d.warehouseManual === undefined || d.warehouseManual === null);
        if (isEmpty) delete next[identity];
        else next[identity] = d;

        // OPTIMISTIC: show the operator's choice immediately. The update used to
        // happen only AFTER the server replied, so a failed save left the control
        // silently reverted — the change looked as though it had simply not
        // registered, which is indistinguishable from a broken dropdown.
        dispatch({ type: "lineDecisions", decisions: next });

        try {
          if (isEmpty) await adapter.clearLineDecision(batchId, identity);
          else await adapter.setLineDecision(batchId, identity, d);
        } catch (err) {
          // Put the old value back AND say so. Never leave a decision on screen
          // that the server rejected.
          dispatch({ type: "lineDecisions", decisions: previous });
          dispatch({
            type: "error",
            error: `That change was NOT saved: ${describe(err)}`,
          });
          throw err;
        }
      },

      async setFcDecision(fcCode, k) {
        if (!batchId) {
          dispatch({ type: "error", error: "No PO is loaded, so Keep/Cut cannot be saved." });
          return;
        }
        const previous = state.fcDecisions;
        const next = { ...previous };
        if (k === null) delete next[fcCode];
        else next[fcCode] = k;
        dispatch({ type: "fcDecisions", decisions: next });
        try {
          await adapter.setFcDecision(batchId, fcCode, k);
        } catch (err) {
          dispatch({ type: "fcDecisions", decisions: previous });
          dispatch({ type: "error", error: `Keep/Cut was NOT saved: ${describe(err)}` });
          throw err;
        }
      },

      async setMappingOverride(asin, o) {
        const next = { ...state.mappingOverrides };
        if (o === null) delete next[asin];
        else next[asin] = o;
        await adapter.setMappingOverride(state.market, asin, o);
        dispatch({ type: "mappingOverrides", overrides: next });
      },

      async setBoxOverride(correctSku, boxSize) {
        const key = correctSku.trim().toUpperCase();
        const next = { ...state.boxOverrides };
        if (boxSize === null) delete next[key];
        else next[key] = boxSize;
        await adapter.setBoxOverride(state.market, correctSku, boxSize);
        dispatch({ type: "boxOverrides", overrides: next });
      },

      setStock: (s, note) => {
        dispatch({ type: "stock", stock: s });
        // Persisted so Stock Check survives a refresh. Optimistic on screen, but a
        // failure is reported rather than swallowed: the figures would then be in
        // this tab only, and the next reload would quietly lose them.
        if (s) {
          void adapter
            .putStock(state.market, s, note)
            .catch((e) =>
              dispatch({
                type: "error",
                error:
                  `Stock is shown here but was NOT saved centrally (${describe(e)}). ` +
                  `It will be lost on reload.`,
              })
            );
        }
      },
      notify: (msg) => dispatch({ type: "notice", notice: msg }),
      fail: (msg) => dispatch({ type: "error", error: msg }),
    };
  }, [state, parsed, displayLines, summary, mapping, batch, batchId, resolveError]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useStore(): StoreApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore must be used inside <StoreProvider>");
  return v;
}

/** Units valid for the current market (PDF rules 5 and 6). */
export function useUnits(): readonly string[] {
  const { state } = useStore();
  return MARKETS[state.market].units;
}

export function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export { adapter };
