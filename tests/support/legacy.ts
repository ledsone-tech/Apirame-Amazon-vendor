/**
 * Typed wrapper around the untyped `.mjs` legacy harness.
 *
 * The harness itself is deliberately plain JavaScript — it manipulates the original
 * dashboard's loosely-typed globals and should not pretend to be type-safe. This
 * module gives the test suites a single typed surface so that `strict` +
 * `noUncheckedIndexedAccess` stay switched on everywhere else.
 */
// @ts-expect-error -- plain .mjs harness, intentionally untyped
import { createLegacy as createLegacyRaw, resetFilters as resetFiltersRaw, setFilter as setFilterRaw } from "../../src/legacy/legacy-harness.mjs";

/** Mutable state bindings the harness can write. */
export interface LegacySetters {
  STK(v: unknown): void;
  STKLIVE(v: unknown): void;
  STKAT(v: unknown): void;
  LOWSTK(v: unknown): void;
  FCV(v: unknown): void;
  OVR(v: unknown): void;
  QOVR(v: unknown): void;
  MOSC(v: unknown): void;
  FCCUT(v: unknown): void;
  MARKET(v: unknown): void;
  POTYPE(v: unknown): void;
  SALES(v: unknown): void;
  UNIT(v: unknown): void;
  sWhT(v: unknown): void;
  sSt(v: unknown): void;
  BSALL(v: unknown): void;
  H(v: unknown): void;
  R(v: unknown): void;
  MH(v: unknown): void;
  MR(v: unknown): void;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type LegacyFn = (...args: any[]) => any;

/**
 * The function names the harness exposes. Kept as a literal union (not an index
 * signature) so `noUncheckedIndexedAccess` does not make every call site optional,
 * while a typo in a test still fails to compile.
 * Must stay in step with FUNCTIONS in src/legacy/legacy-harness.mjs — the
 * "resolves every function" characterisation test fails if they drift.
 */
export type LegacyFnName =
  | "smap" | "mainComp" | "compPieces" | "needSkus" | "boxMap" | "boxImg" | "imgCands"
  | "stockOf" | "stockInfo" | "whMap" | "fcCode"
  | "srows" | "sfiltered" | "filtered" | "unitLines" | "mosApply"
  | "fcSummary"
  | "plRows" | "trRows" | "nfRows" | "nfTotals" | "bcRows" | "bcBits" | "bcDateStr"
  | "boxSumData" | "nfHtml" | "opRows"
  | "load" | "mload" | "mkSwitch" | "setMarket" | "setPtype"
  | "loadEditForMarket" | "mapDefault" | "boxDefault"
  | "pad2" | "dmy2iso" | "iso2dmy" | "curFc" | "withFc" | "fcsOf" | "unitMatch";

export type LegacyFns = Record<LegacyFnName, LegacyFn>;

export interface LegacyHarness {
  readonly window: any;
  readonly dom: any;
  /** Top-level function declarations from the original dashboard script. */
  readonly fns: LegacyFns;
  /** Read-only view of the dashboard's top-level bindings. */
  readonly state: Record<string, any>;
  readonly set: LegacySetters;
  readonly transformations: string[];
  readonly consoleErrors: string[];
  readonly sourceBytes: number;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function createLegacy(options?: { silent?: boolean }): LegacyHarness {
  return createLegacyRaw(options) as LegacyHarness;
}

export function resetFilters(window: unknown): void {
  resetFiltersRaw(window);
}

export function setFilter(window: unknown, id: string, value: string): void {
  setFilterRaw(window, id, value);
}

/** The inline dashboard script's source text, for assertions about the source itself. */
export function legacySourceText(h: LegacyHarness): string {
  const el = h.window.document.querySelector("script:not([src])");
  return String(el?.textContent ?? "");
}

/** The source text with the embedded seed-data constants skipped. */
export function legacyCodeText(h: LegacyHarness): string {
  const src = legacySourceText(h);
  const i = src.indexOf("const MAP0");
  return i < 0 ? src : src.slice(i);
}

/** Restores the UK stock snapshot after a test has substituted a synthetic table. */
export function restoreUkStock(h: LegacyHarness): void {
  h.set.STK({ ...h.state.STOCK0.map });
  h.set.STKLIVE(false);
}
