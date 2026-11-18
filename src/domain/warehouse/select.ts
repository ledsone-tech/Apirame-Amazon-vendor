/**
 * Warehouse selection — requirements PDF rules 5 (UK) and 6 (DE).
 *
 * UK rule 5, verbatim:
 *   "The first warehouse where the main product has at least 50 pieces (limit
 *    editable, can be switched off) and every other combo part has stock:
 *    F2&F3 -> Unit 3 -> Unit 4. WCB / CL / CNP skip Unit 4. If only Unit 18
 *    qualifies, ship from F2&F3. If none qualifies -> Out of stock
 *    ('Low stock (<50)' or 'Low stock (combo parts)')."
 *
 * DE rule 6, verbatim:
 *   "No unit split: Duisburg + Trossingen S + Trossingen K together; any stock ->
 *    'Germany'."
 *
 * Two behaviours are routed through explicit options rather than being decided here:
 *   - Q2 (pack threshold: pieces vs equivalent packs) via `PackThresholdPolicy`;
 *   - D5 (whether the Unit 18 fallback checks combo parts) via `unit18ChecksComboParts`.
 */
import type {
  Market,
  MarketConfig,
  StockTable,
  WarehouseAssignment,
  WarehouseSelectionSettings,
} from "../types.js";
import { MARKETS } from "../types.js";
import { mainComponent, splitCombo, SPECIAL_STOCK_CODES } from "../mapping/sku.js";
import { piecesInSlot, resolveStock, totalPieces } from "../inventory/stock.js";
import {
  PACK_THRESHOLD_POLICY,
  thresholdBasis,
  type PackThresholdPolicy,
} from "../policy/policies.js";

/** UK stock slot order, matching MARKETS.UK.warehouseIds = [33, 1, 8, 6]. */
export const UK_SLOT = { F2F3: 0, UNIT3: 1, UNIT4: 2, UNIT18: 3 } as const;

/**
 * Phase 1 defect D5 / question Q4.
 *
 * The original dashboard's Unit 18 fallback is a bare `ok(u18)` — it checks only the
 * MAIN product's Unit 18 stock and skips the combo-parts check that the three
 * preceding branches apply. So a combo can be routed to F2&F3 with no check that its
 * other components exist anywhere.
 *
 * The Phase 2 brief states: "The official PDF requires all relevant combo components
 * to be checked." The PDF's rule 5 is in fact silent about combos on this specific
 * path, so this is treated as a configurable correction, defaulting to the LEGACY
 * behaviour so that extraction changes nothing. Flipping it to `true` is the proposed
 * fix, and both branches are covered by tests that record the different outcomes.
 */
export type Unit18ComboPartsMode = "legacy-skip" | "check-parts";

export interface WarehouseSelectionOptions {
  readonly settings: WarehouseSelectionSettings;
  readonly packThreshold?: PackThresholdPolicy;
  readonly specialCodes?: readonly string[];
  readonly unit18ComboParts?: Unit18ComboPartsMode;
}

export interface WarehouseSelectionResult {
  readonly assignment: WarehouseAssignment;
  /** Label shown in the Stock SKU column, e.g. "ABC" or "ABC x2". */
  readonly stockSkuLabel: string;
  /** Stock shown in the three visible unit columns. "" when there is no record. */
  readonly stockBySlot: readonly (number | "")[];
  readonly tooltip: string;
  /** Diagnostics: which slot qualified, and why the others did not. */
  readonly diagnostics: {
    readonly mainSku: string | undefined;
    readonly packSize: number;
    readonly isSpecialCode: boolean;
    readonly thresholdUsed: number;
    readonly basisBySlot: readonly number[];
    readonly partsOkBySlot: readonly boolean[];
    readonly unit18Fallback: boolean;
  };
}

const EMPTY_RESULT = (reason: WarehouseAssignment): WarehouseSelectionResult => ({
  assignment: reason,
  stockSkuLabel: "",
  stockBySlot: ["", "", ""],
  tooltip: "",
  diagnostics: {
    mainSku: undefined,
    packSize: 1,
    isSpecialCode: false,
    thresholdUsed: 0,
    basisBySlot: [],
    partsOkBySlot: [],
    unit18Fallback: false,
  },
});

/**
 * Selects the shipping warehouse for one line.
 * @param correctSku the mapped Correct SKU, possibly a combo ("A+B") and/or packs
 * @param stock      SKU -> pieces by market slot
 * @param isLiveStock controls the "No stock record" vs "Stock not loaded" wording
 */
export function selectWarehouse(
  correctSku: string,
  stock: StockTable,
  market: Market,
  isLiveStock: boolean,
  options: WarehouseSelectionOptions
): WarehouseSelectionResult {
  const config: MarketConfig = MARKETS[market];
  const specialCodes = options.specialCodes ?? SPECIAL_STOCK_CODES;
  const packPolicy = options.packThreshold ?? PACK_THRESHOLD_POLICY;
  const unit18Mode = options.unit18ComboParts ?? "legacy-skip";

  const components = splitCombo(correctSku);
  if (!components.length) return EMPTY_RESULT("");

  const main = mainComponent(components)!;
  const mainStock = resolveStock(main, stock, specialCodes);

  const tooltip = buildTooltip(components, stock, config, specialCodes);

  if (!mainStock) {
    return {
      ...EMPTY_RESULT(isLiveStock ? "No stock record" : "Stock not loaded"),
      // When nothing resolves, the Stock SKU column still shows the MAIN component
      // name so the operator can see what was looked up. The original does
      // `stockSku: st ? ... : main` -- an empty string here would blank the column.
      stockSkuLabel: main,
      tooltip,
      diagnostics: { ...EMPTY_RESULT("").diagnostics, mainSku: main },
    };
  }

  // NOTE: the separator is U+00D7 MULTIPLICATION SIGN, exactly as the original
  // dashboard emits it ("ABC ×2"). Using a plain ASCII "x" here would be a
  // visible change to an operator-facing column, so it is pinned by test.
  const label = mainStock.sku + (mainStock.packSize > 1 ? ` ×${mainStock.packSize}` : "");
  const visible = mainStock.pieces.slice(0, 3).map((v) => (typeof v === "number" ? v : ""));

  // ---- DE: rule 6, one combined unit, no threshold --------------------------
  if (market === "DE") {
    return {
      assignment: totalPieces(mainStock) > 0 ? "Germany" : "No stock",
      stockSkuLabel: label,
      stockBySlot: visible,
      tooltip,
      diagnostics: {
        mainSku: main,
        packSize: mainStock.packSize,
        isSpecialCode: mainStock.isSpecialCode,
        thresholdUsed: 0,
        basisBySlot: [],
        partsOkBySlot: [],
        unit18Fallback: false,
      },
    };
  }

  // ---- UK: rule 5 ----------------------------------------------------------
  const threshold = options.settings.thresholdEnabled ? options.settings.threshold : 1;
  const special = mainStock.isSpecialCode;

  const others = components
    .filter((c) => c !== main)
    .map((c) => resolveStock(c, stock, specialCodes));

  /** Every OTHER combo part must have stock > 0 in the SAME slot. */
  const partsOk = (slot: number): boolean =>
    others.every((o) => o !== null && piecesInSlot(o, slot) > 0);

  /** The figure compared against the threshold — this is where Q2 takes effect. */
  const basis = (slot: number): number =>
    thresholdBasis(piecesInSlot(mainStock, slot), mainStock.packSize, packPolicy);

  const slotQualifies = (slot: number): boolean => basis(slot) >= threshold && partsOk(slot);

  const basisBySlot = [0, 1, 2, 3].map(basis);
  const partsOkBySlot = [0, 1, 2, 3].map(partsOk);

  let assignment: WarehouseAssignment;
  let unit18Fallback = false;

  if (slotQualifies(UK_SLOT.F2F3)) {
    assignment = "F2&F3";
  } else if (slotQualifies(UK_SLOT.UNIT3)) {
    assignment = "Unit 3";
  } else if (!special && slotQualifies(UK_SLOT.UNIT4)) {
    assignment = "Unit 4";
  } else if (
    // Unit 18 fallback. `legacy-skip` reproduces the original (main stock only);
    // `check-parts` additionally requires the combo parts at Unit 18.
    unit18Mode === "check-parts"
      ? slotQualifies(UK_SLOT.UNIT18)
      : basis(UK_SLOT.UNIT18) >= threshold
  ) {
    assignment = "F2&F3";
    unit18Fallback = true;
  } else {
    // Which "out of stock" wording applies?
    const anyPositive = (special ? [0, 1, 3] : [0, 1, 2, 3]).some(
      (slot) => piecesInSlot(mainStock, slot) > 0
    );
    const partsBlockedIt =
      others.length > 0 && [0, 1, 2].some((slot) => basis(slot) >= threshold);
    if (partsBlockedIt) {
      assignment = "Low stock (combo parts)";
    } else if (options.settings.thresholdEnabled && anyPositive) {
      assignment = `Low stock (<${options.settings.threshold})`;
    } else {
      assignment = "No stock";
    }
  }

  return {
    assignment,
    stockSkuLabel: label,
    stockBySlot: visible,
    tooltip,
    diagnostics: {
      mainSku: main,
      packSize: mainStock.packSize,
      isSpecialCode: special,
      thresholdUsed: threshold,
      basisBySlot,
      partsOkBySlot,
      unit18Fallback,
    },
  };
}

/** Per-component stock tooltip, matching the original's text exactly. */
function buildTooltip(
  components: readonly string[],
  stock: StockTable,
  config: MarketConfig,
  specialCodes: readonly string[]
): string {
  const labels = config.columns;
  return components
    .map((c) => {
      const x = resolveStock(c, stock, specialCodes);
      if (!x) return `${c}: no stock record`;
      const body = `${labels[0]} ${x.pieces[0]} / ${labels[1]} ${x.pieces[1]} / ${labels[2]} ${x.pieces[2]}`;
      const suffix = x.packSize > 1 ? ` (pieces of ${x.sku}, pack of ${x.packSize})` : "";
      return `${c}: ${body}${suffix}`;
    })
    .join("\n");
}

/** Statuses that mean "not assigned to a shipping unit" (the Out-of-stock view). */
export function isOutStatus(value: unknown): boolean {
  const v = String(value ?? "");
  return (
    v === "No stock" ||
    v === "No stock record" ||
    v === "Stock not loaded" ||
    /^(Cut|Low stock|Expected 0)/.test(v)
  );
}
