/**
 * The resolve pipeline — rules 1 to 9 applied to a batch, producing the one dataset
 * every report derives from. This is the port of the original dashboard's `srows()`
 * plus `mosApply()`.
 *
 * THE INVARIANT THAT PROTECTS THE ACCEPTANCE CRITERIA
 * There is exactly one definition of an "approved line" (`isApprovedLine`), and all
 * five reports use it. The original achieves count equality (PDF rule 11) by funnelling
 * every report through one `unitLines()` call; that property is reproduced here
 * deliberately rather than left to coincidence.
 *
 * RULE 1 IS ABSOLUTE HERE: with no operator input, Send Qty = Expected Quantity.
 * The undocumented months-of-stock cap is NOT part of this pipeline. It is isolated in
 * `months-of-stock.ts` as a preview-only annotation and can never change `sendQty`.
 */
import type {
  FcValueRow,
  KeepCut,
  LineDecision,
  Market,
  MinimumValueSettings,
  PoLine,
  ResolvedLine,
  Unit,
  WarehouseSelectionSettings,
} from "../types.js";
import { MARKETS } from "../types.js";
import type { MappingIndex } from "../mapping/mapping-index.js";
import type { StockSnapshot } from "../types.js";
import { selectWarehouse, type Unit18ComboPartsMode, isOutStatus } from "../warehouse/select.js";
import { fcCode } from "../po/parser.js";
import { summariseFcValues, warehouseNumbers } from "./minimum-value.js";
import {
  LINE_IDENTITY_POLICY,
  lineIdentity,
  MANUAL_QUANTITY_POLICY,
  MINIMUM_VALUE_POLICY,
  PACK_THRESHOLD_POLICY,
  type LineIdentityPolicy,
  type ManualQuantityPolicy,
  type MinimumValuePolicy,
  type PackThresholdPolicy,
} from "../policy/policies.js";

export interface ResolveOptions {
  readonly batchId: string;
  readonly market: Market;
  readonly mapping: MappingIndex;
  readonly stock: StockSnapshot;
  readonly warehouse: WarehouseSelectionSettings;
  readonly minimumValue: MinimumValueSettings;
  /** Keyed by line identity. */
  readonly decisions?: Readonly<Record<string, LineDecision>>;
  readonly packThreshold?: PackThresholdPolicy;
  readonly identityPolicy?: LineIdentityPolicy;
  readonly manualQuantity?: ManualQuantityPolicy;
  readonly minimumValuePolicy?: MinimumValuePolicy;
  readonly unit18ComboParts?: Unit18ComboPartsMode;
}

export interface ResolvedBatch {
  readonly lines: readonly ResolvedLine[];
  readonly fcValues: readonly FcValueRow[];
  /** FC code -> WH number. Cut FCs are absent. */
  readonly whNumbers: Readonly<Record<string, number>>;
  readonly cutFcCodes: ReadonlySet<string>;
  readonly totals: {
    readonly lines: number;
    readonly expectedUnits: number;
    readonly sendUnits: number;
    readonly approvedLines: number;
    readonly unmappedLines: number;
  };
}

/** Rule 1 + rule 7: the operator's Send Qty, else Expected Quantity. */
export function effectiveSendQty(
  line: PoLine,
  decision: LineDecision | undefined,
  policy: ManualQuantityPolicy = MANUAL_QUANTITY_POLICY
): { sendQty: number; isManual: boolean } {
  const manual = decision?.sendQty;
  if (manual === undefined || manual === null) {
    return { sendQty: line.expectedQuantity, isManual: false };
  }
  const n = Math.floor(Number(manual));
  if (!Number.isFinite(n) || n < 0) {
    // Invalid input is rejected, not silently coerced: fall back to rule 1.
    return { sendQty: line.expectedQuantity, isManual: false };
  }
  const capped = policy.allowAboveExpected ? n : Math.min(line.expectedQuantity, n);
  return { sendQty: capped, isManual: true };
}

/**
 * Resolves a whole batch.
 *
 * Two passes are required, and the order matters (preserved from the original):
 *   pass 1 — mapping, stock and warehouse selection, with Send Qty per rule 1/7,
 *            and NO value cut applied;
 *   pass 2 — the per-FC value check over those Send Qtys, then stamp the cut lines.
 * Computing the value check from already-cut quantities would oscillate.
 */
export function resolveBatch(lines: readonly PoLine[], options: ResolveOptions): ResolvedBatch {
  const {
    batchId,
    market,
    mapping,
    stock,
    warehouse,
    minimumValue,
    decisions = {},
    packThreshold = PACK_THRESHOLD_POLICY,
    identityPolicy = LINE_IDENTITY_POLICY,
    manualQuantity = MANUAL_QUANTITY_POLICY,
    minimumValuePolicy = MINIMUM_VALUE_POLICY,
    unit18ComboParts = "legacy-skip",
  } = options;

  const units = MARKETS[market].units;

  // ---- pass 1 -------------------------------------------------------------
  interface Pass1 {
    line: PoLine;
    identity: string;
    correctSku: string;
    isMapped: boolean;
    stockSkuLabel: string;
    stockBySlot: readonly (number | "")[];
    autoAssignment: ResolvedLine["autoAssignment"];
    assignment: ResolvedLine["assignment"];
    isManualWarehouse: boolean;
    sendQty: number;
    isManualQty: boolean;
    tooltip: string;
  }

  const pass1: Pass1[] = lines.map((line) => {
    const identity = lineIdentity(
      {
        batchId,
        rowOrdinal: line.rowOrdinal,
        po: line.po,
        asin: line.asin,
        amazonFc: line.amazonFc,
        windowStart: line.windowStart,
      },
      identityPolicy
    );
    const decision = decisions[identity];
    const correctSku = mapping.correctSku(line.asin);
    const isMapped = !!correctSku;

    const selection = correctSku
      ? selectWarehouse(correctSku, stock.table, market, stock.isLive, {
          settings: warehouse,
          packThreshold,
          unit18ComboParts,
        })
      : null;

    const autoAssignment = selection ? selection.assignment : "";
    const manualWh = decision?.warehouseManual ?? null;
    // Rule 7: a manual choice overrides rules 5 and 8 for that line.
    const isManualWarehouse = isMapped && manualWh !== null && units.includes(manualWh);
    const assignment = isManualWarehouse ? (manualWh as Unit) : autoAssignment;

    const { sendQty, isManual } = effectiveSendQty(line, decision, manualQuantity);

    return {
      line,
      identity,
      correctSku,
      isMapped,
      stockSkuLabel: selection?.stockSkuLabel ?? "",
      stockBySlot: selection?.stockBySlot ?? ["", "", ""],
      autoAssignment,
      assignment,
      isManualWarehouse,
      sendQty,
      isManualQty: isManual,
      tooltip: selection?.tooltip ?? "",
    };
  });

  // ---- pass 2: per-FC value check over uncut Send Qtys --------------------
  const fcValues = summariseFcValues(
    pass1.map((p) => ({
      amazonFc: p.line.amazonFc,
      expectedQuantity: p.line.expectedQuantity,
      // Only lines actually routed to a unit contribute shipped value.
      sendQty: units.includes(p.assignment as Unit) ? p.sendQty : 0,
      unitCost: p.line.unitCost,
      currencyCode: p.line.currencyCode,
    })),
    minimumValue,
    minimumValuePolicy
  );

  const cutFcCodes = new Set(fcValues.filter((f) => f.cut).map((f) => fcCode(f.fc)));
  const whNumbers = warehouseNumbers(
    lines.map((l) => l.amazonFc),
    cutFcCodes
  );

  // ---- stamp the result ---------------------------------------------------
  const resolved: ResolvedLine[] = pass1.map((p) => {
    // `p.assignment` is the rule-5/6/7 outcome. `p.sendQty` is the rule-1/7 quantity,
    // BEFORE any cut is applied. Both are needed below, so neither is overwritten
    // until the final status is decided.
    const routedByRules = units.includes(p.assignment as Unit);
    const isFcCut =
      p.isMapped && routedByRules && cutFcCodes.has(fcCode(p.line.amazonFc)) && !p.isManualWarehouse;

    let assignment: ResolvedLine["assignment"];
    if (isFcCut) {
      // Rule 8: the whole FC is cut from all units. Rule 7: a manual warehouse wins.
      assignment = "Cut (low value)";
    } else if (routedByRules && p.sendQty === 0) {
      // Rule 1: "Send Qty 0 moves the line to Out of stock as 'Cut (manual)'.
      //          Expected Quantity 0 shows as 'Expected 0'."
      assignment = p.line.expectedQuantity === 0 ? "Expected 0" : "Cut (manual)";
    } else {
      assignment = p.assignment;
    }

    // A line not routed to a shipping unit ships nothing. Its Expected Quantity is
    // untouched, and the operator can still place it manually (the PDF's example).
    const sendQty = units.includes(assignment as Unit) ? p.sendQty : 0;

    return {
      line: p.line,
      identity: p.identity,
      correctSku: p.correctSku,
      isMapped: p.isMapped,
      stockSkuLabel: p.stockSkuLabel,
      stockBySlot: p.stockBySlot,
      assignment,
      autoAssignment: p.autoAssignment,
      isManualWarehouse: p.isManualWarehouse,
      sendQty,
      isManualQty: p.isManualQty,
      isFcCut,
      tooltip: p.tooltip,
    };
  });

  return {
    lines: resolved,
    fcValues,
    whNumbers,
    cutFcCodes,
    totals: {
      lines: resolved.length,
      expectedUnits: resolved.reduce((a, r) => a + r.line.expectedQuantity, 0),
      sendUnits: resolved.reduce((a, r) => a + r.sendQty, 0),
      approvedLines: resolved.filter((r) => isApprovedLine(r, market)).length,
      unmappedLines: resolved.filter((r) => !r.isMapped).length,
    },
  };
}

/**
 * THE single definition of an approved line. Every report must use this and nothing else.
 *
 * "has a Correct SKU AND resolves to a shipping unit AND Send Qty > 0 AND its Amazon FC
 *  is not cut" — the FC-cut condition is already folded into `assignment`.
 */
export function isApprovedLine(line: ResolvedLine, market: Market): boolean {
  return (
    line.isMapped &&
    (MARKETS[market].units as readonly string[]).includes(line.assignment) &&
    line.sendQty > 0
  );
}

/** Lines approved for one unit, in report order. */
export function approvedLinesForUnit(
  batch: ResolvedBatch,
  market: Market,
  unit: Unit | string,
  options: { readonly poFilter?: string; readonly fcFilter?: string; readonly groupBySku?: boolean } = {}
): ResolvedLine[] {
  const { poFilter = "", fcFilter = "", groupBySku = false } = options;
  const merged: readonly Unit[] | undefined = MERGED_UNITS[unit as keyof typeof MERGED_UNITS];
  const matches = (a: string) =>
    merged ? (merged as readonly string[]).includes(a) : a === unit;

  const selected = batch.lines.filter(
    (r) =>
      isApprovedLine(r, market) &&
      matches(r.assignment) &&
      (!poFilter || r.line.po === poFilter) &&
      (!fcFilter || fcCode(r.line.amazonFc) === fcFilter)
  );

  // Group by Amazon FC, preserving FC-group order, as `unitLines()` does.
  const byFc = new Map<string, ResolvedLine[]>();
  for (const r of selected) {
    const k = fcCode(r.line.amazonFc);
    const list = byFc.get(k);
    if (list) list.push(r);
    else byFc.set(k, [r]);
  }
  // Rule 10: for Bulk, lines inside a warehouse are grouped by SKU.
  if (groupBySku) {
    for (const list of byFc.values()) {
      list.sort((a, b) => b.correctSku.localeCompare(a.correctSku));
    }
  }
  return [...byFc.values()].flat();
}

/** Rule 10: Bulk UK merged units. */
export const MERGED_UNITS = {
  "F2&F3 + Unit 3": ["F2&F3", "Unit 3"],
  "F2&F3 + Unit 3 + Unit 4": ["F2&F3", "Unit 3", "Unit 4"],
} as const satisfies Record<string, readonly Unit[]>;

export { isOutStatus };
export type { KeepCut };
