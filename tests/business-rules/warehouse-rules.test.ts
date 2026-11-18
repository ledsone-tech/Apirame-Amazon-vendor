/**
 * BUSINESS RULES — warehouse selection (PDF rules 5 and 6), packs (rule 4),
 * and the Q2 / D5 policy switches.
 *
 * These are synthetic, minimal cases. Unlike the characterisation suite they assert
 * what the PDF REQUIRES, so a failure here means the rule is wrong, not merely changed.
 */
import { describe, it, expect } from "vitest";
import { selectWarehouse, UK_SLOT, isOutStatus } from "../../src/domain/warehouse/select.js";
import { resolveStock, stockQuerySkus } from "../../src/domain/inventory/stock.js";
import {
  isSpecialStockCode,
  mainComponent,
  parsePackSuffix,
  splitCombo,
} from "../../src/domain/mapping/sku.js";
import type { StockTable, WarehouseSelectionSettings } from "../../src/domain/types.js";
import { PACK_THRESHOLD_POLICY, thresholdBasis } from "../../src/domain/policy/policies.js";

const ON: WarehouseSelectionSettings = { threshold: 50, thresholdEnabled: true };
const OFF: WarehouseSelectionSettings = { threshold: 50, thresholdEnabled: false };

/** Build a stock table: slots are [F2&F3, Unit 3, Unit 4, Unit 18]. */
const S = (t: Record<string, [number, number, number, number]>): StockTable => t;

const pick = (
  correctSku: string,
  stock: StockTable,
  settings = ON,
  extra: Partial<Parameters<typeof selectWarehouse>[4]> = {}
) =>
  selectWarehouse(correctSku, stock, "UK", true, { settings, ...extra }).assignment;

describe("TASK 5 — UK warehouse rule matrix (PDF rule 5)", () => {
  it("1. main stock above threshold -> F2&F3", () => {
    expect(pick("LSA", S({ LSA: [100, 0, 0, 0] }))).toBe("F2&F3");
  });

  it("2. main stock EXACTLY at threshold -> qualifies (>= 50, not > 50)", () => {
    expect(pick("LSA", S({ LSA: [50, 0, 0, 0] }))).toBe("F2&F3");
  });

  it("3. main stock below threshold -> Low stock (<50)", () => {
    expect(pick("LSA", S({ LSA: [49, 0, 0, 0] }))).toBe("Low stock (<50)");
  });

  it("4. no stock at all -> No stock", () => {
    expect(pick("LSA", S({ LSA: [0, 0, 0, 0] }))).toBe("No stock");
  });

  it("4b. no stock RECORD -> No stock record when stock is live", () => {
    expect(selectWarehouse("LSA", S({}), "UK", true, { settings: ON }).assignment).toBe(
      "No stock record"
    );
  });

  it("4c. no stock record -> Stock not loaded when stock is a snapshot", () => {
    expect(selectWarehouse("LSA", S({}), "UK", false, { settings: ON }).assignment).toBe(
      "Stock not loaded"
    );
  });

  it("priority order is F2&F3 -> Unit 3 -> Unit 4", () => {
    expect(pick("LSA", S({ LSA: [60, 60, 60, 0] }))).toBe("F2&F3");
    expect(pick("LSA", S({ LSA: [10, 60, 60, 0] }))).toBe("Unit 3");
    expect(pick("LSA", S({ LSA: [10, 10, 60, 0] }))).toBe("Unit 4");
  });

  it("5. combo: all components available in the same warehouse -> that warehouse", () => {
    expect(pick("LSA+WCB2", S({ LSA: [60, 0, 0, 0], WCB2: [5, 0, 0, 0] }))).toBe("F2&F3");
  });

  it("6. combo: one component unavailable in that warehouse -> Low stock (combo parts)", () => {
    expect(pick("LSA+RPR44WH", S({ LSA: [60, 0, 0, 0], RPR44WH: [0, 0, 0, 0] }))).toBe(
      "Low stock (combo parts)"
    );
  });

  it("6b. combo parts need only >0, while the main needs >= threshold", () => {
    // Part has 1 piece: enough. Main has 50: exactly enough.
    expect(pick("LSA+RPR44WH", S({ LSA: [50, 0, 0, 0], RPR44WH: [1, 0, 0, 0] }))).toBe("F2&F3");
  });

  it("6c. combo falls through to the first warehouse where BOTH conditions hold", () => {
    const stock = S({ LSA: [60, 60, 0, 0], RPR44WH: [0, 3, 0, 0] });
    expect(pick("LSA+RPR44WH", stock)).toBe("Unit 3");
  });

  it("7. main component selection follows LS -> WC -> first (rule 3)", () => {
    expect(mainComponent(splitCombo("RPR44WH+LSDO210BG"))).toBe("LSDO210BG");
    expect(mainComponent(splitCombo("RPR44WH+WCVCRR"))).toBe("WCVCRR");
    expect(mainComponent(splitCombo("CRSF100BM+PHMU1PBRGS"))).toBe("CRSF100BM");
  });

  it("7b. with several LS parts the FIRST wins (PDF is silent: recorded as ported)", () => {
    expect(mainComponent(["LSONE", "LSTWO"])).toBe("LSONE");
  });

  it("7c. with several WC parts and no LS, the FIRST WC wins", () => {
    expect(mainComponent(["RPR", "WCONE", "WCTWO"])).toBe("WCONE");
  });

  it("8. WCB/CL/CNP skip Unit 4", () => {
    // Only Unit 4 has stock -> a normal SKU ships from Unit 4...
    expect(pick("LSA", S({ LSA: [0, 0, 60, 0] }))).toBe("Unit 4");
    // ...but a special code may not, so it cannot ship.
    for (const sku of ["WCB1BM", "CL2RBM", "CL2TBM", "CL3RBM", "CL3TBM", "CNPX"]) {
      expect(pick(sku, S({ [sku]: [0, 0, 60, 0] })), sku).toBe("No stock");
    }
  });

  it("8c. for a special code, Unit 4 stock is invisible even to the 'any stock' test", () => {
    // Deliberate and subtle: the choice between "No stock" and "Low stock (<50)" asks
    // whether ANY usable warehouse holds stock, and for a WCB/CL/CNP product Unit 4 is
    // not usable. So 60 pieces sitting only in Unit 4 reads as "No stock", not "Low stock".
    expect(pick("WCB1BM", S({ WCB1BM: [0, 0, 60, 0] }))).toBe("No stock");
    // Put even 1 piece in a usable warehouse and the wording changes.
    expect(pick("WCB1BM", S({ WCB1BM: [1, 0, 60, 0] }))).toBe("Low stock (<50)");
    // A normal SKU does count Unit 4 in that test.
    expect(pick("LSA", S({ LSA: [10, 10, 10, 0] }))).toBe("Low stock (<50)");
  });

  it("8b. special codes still use F2&F3 and Unit 3 normally", () => {
    expect(pick("WCB1BM", S({ WCB1BM: [60, 0, 0, 0] }))).toBe("F2&F3");
    expect(pick("WCB1BM", S({ WCB1BM: [0, 60, 0, 0] }))).toBe("Unit 3");
  });

  it("9. Unit 18 fallback: only Unit 18 qualifies -> ship from F2&F3", () => {
    expect(pick("LSA", S({ LSA: [0, 0, 0, 60] }))).toBe("F2&F3");
    const r = selectWarehouse("LSA", S({ LSA: [0, 0, 0, 60] }), "UK", true, { settings: ON });
    expect(r.diagnostics.unit18Fallback).toBe(true);
  });

  it("12. threshold disabled -> any stock >0 qualifies", () => {
    expect(pick("LSA", S({ LSA: [1, 0, 0, 0] }), OFF)).toBe("F2&F3");
    expect(pick("LSA", S({ LSA: [0, 0, 0, 0] }), OFF)).toBe("No stock");
  });

  it("13. threshold modified -> the new limit is used, and the status text follows it", () => {
    const s100: WarehouseSelectionSettings = { threshold: 100, thresholdEnabled: true };
    expect(pick("LSA", S({ LSA: [60, 0, 0, 0] }), s100)).toBe("Low stock (<100)");
    expect(pick("LSA", S({ LSA: [100, 0, 0, 0] }), s100)).toBe("F2&F3");
  });

  it("out-of-stock statuses are all recognised by the Out-of-stock filter", () => {
    for (const s of [
      "No stock",
      "No stock record",
      "Stock not loaded",
      "Low stock (<50)",
      "Low stock (combo parts)",
      "Cut (manual)",
      "Cut (low value)",
      "Expected 0",
    ]) {
      expect(isOutStatus(s), s).toBe(true);
    }
    for (const s of ["F2&F3", "Unit 3", "Unit 4", "Germany"]) {
      expect(isOutStatus(s), s).toBe(false);
    }
  });
});

describe("D5 / Q4 — Unit 18 fallback and combo parts", () => {
  const stock = S({ LSMAIN: [0, 0, 0, 60], OTHER: [0, 0, 0, 0] });

  it("legacy-skip (current behaviour): routes to F2&F3 without checking the parts", () => {
    expect(pick("LSMAIN+OTHER", stock, ON, { unit18ComboParts: "legacy-skip" })).toBe("F2&F3");
  });

  it("check-parts (proposed fix): refuses, because the other part has no stock", () => {
    // The main product does have 60 pieces at Unit 18, so the line is reported as
    // low stock rather than no stock -- but crucially it is NOT routed to F2&F3.
    expect(pick("LSMAIN+OTHER", stock, ON, { unit18ComboParts: "check-parts" })).toBe(
      "Low stock (<50)"
    );
    expect(pick("LSMAIN+OTHER", stock, ON, { unit18ComboParts: "check-parts" })).not.toBe("F2&F3");
  });

  it("check-parts still allows it when the parts ARE at Unit 18", () => {
    const ok = S({ LSMAIN: [0, 0, 0, 60], OTHER: [0, 0, 0, 5] });
    expect(pick("LSMAIN+OTHER", ok, ON, { unit18ComboParts: "check-parts" })).toBe("F2&F3");
  });

  it("a single SKU at Unit 18 behaves identically under both modes", () => {
    const solo = S({ LSSOLO: [0, 0, 0, 60] });
    expect(pick("LSSOLO", solo, ON, { unit18ComboParts: "legacy-skip" })).toBe("F2&F3");
    expect(pick("LSSOLO", solo, ON, { unit18ComboParts: "check-parts" })).toBe("F2&F3");
  });
});

describe("TASK 6 — pack SKUs (PDF rule 4)", () => {
  it("2PK, 3PK and other numeric suffixes parse to their pack size", () => {
    for (const [sku, size] of [
      ["ABC2PK", 2],
      ["ABC3PK", 3],
      ["ABC4PK", 4],
      ["ABC5PK", 5],
      ["ABC6PK", 6],
      ["ABC7PK", 7],
      ["ABC9PK", 9],
      ["ABC1PK", 1],
    ] as const) {
      const p = parsePackSuffix(sku);
      expect(p.baseSku, sku).toBe("ABC");
      expect(p.packSize, sku).toBe(size);
      expect(p.isPack, sku).toBe(true);
    }
  });

  it("APK means 10", () => {
    const p = parsePackSuffix("ABCAPK");
    expect(p.baseSku).toBe("ABC");
    expect(p.packSize).toBe(10);
  });

  it("a non-pack SKU parses to itself with pack size 1", () => {
    const p = parsePackSuffix("ENC2971");
    expect(p).toEqual({ baseSku: "ENC2971", packSize: 1, isPack: false });
  });

  it("the single-character capture is correct for digit-bearing SKUs", () => {
    // CCBC122PK is CCBC12 x 2, NOT CCBC1 x 22.
    expect(parsePackSuffix("CCBC122PK")).toEqual({ baseSku: "CCBC12", packSize: 2, isPack: true });
  });

  it("D3 / Q3: '10PK' parses to pack size 0 and is reported as an anomaly", () => {
    const p = parsePackSuffix("STCD4845SL10PK");
    expect(p.baseSku).toBe("STCD4845SL1");
    expect(p.packSize).toBe(0);
    expect(p.anomaly).toBe("zero-pack-size");
  });

  it("piece-to-pack resolution uses the BASE SKU's stock", () => {
    const r = resolveStock("ABC2PK", S({ ABC: [100, 0, 0, 0] }));
    expect(r).not.toBeNull();
    expect(r!.sku).toBe("ABC");
    expect(r!.packSize).toBe(2);
    expect([...r!.pieces]).toEqual([100, 0, 0, 0]);
  });

  it("WCB/CL/CNP packs are stocked as their OWN SKU, not the base", () => {
    // Base exists, but the special pack must use its own record.
    const stock = S({ WCB1BM: [10, 0, 0, 0], WCB1BM2PK: [60, 0, 0, 0] });
    const r = resolveStock("WCB1BM2PK", stock);
    expect(r!.sku).toBe("WCB1BM2PK");
    expect(r!.packSize).toBe(1);
    expect(r!.isSpecialCode).toBe(true);
  });

  it("a special pack with no own record falls back to its base (ported behaviour)", () => {
    const r = resolveStock("WCB1BM2PK", S({ WCB1BM: [60, 0, 0, 0] }));
    expect(r!.sku).toBe("WCB1BM");
    expect(r!.packSize).toBe(2);
  });

  it("isSpecialStockCode covers exactly WCB, CL2R, CL2T, CL3R, CL3T, CNP", () => {
    for (const s of ["WCB1BM", "CL2RBM", "CL2TGD", "CL3RBD", "CL3TXX", "CNPZZ"]) {
      expect(isSpecialStockCode(s), s).toBe(true);
    }
    for (const s of ["CL4RBM", "CL1TBM", "CLXX", "WCVCRR", "LSA"]) {
      expect(isSpecialStockCode(s), s).toBe(false);
    }
  });

  it("zero stock on a pack -> No stock", () => {
    expect(pick("ABC2PK", S({ ABC: [0, 0, 0, 0] }))).toBe("No stock");
  });

  it("combos containing pack SKUs resolve each component independently", () => {
    const stock = S({ LSMS320GY: [120, 0, 0, 0], RPR44WH: [40, 0, 0, 0] });
    expect(pick("LSMS320GY2PK+RPR44WH2PK", stock)).toBe("F2&F3");
  });

  it("stockQuerySkus includes both the pack SKU and its base", () => {
    const skus = stockQuerySkus(["ABC2PK+DEF"]);
    expect(skus.sort()).toEqual(["ABC", "ABC2PK", "DEF"]);
  });
});

describe("TASK 6 / Q2 — the two threshold interpretations, side by side", () => {
  // The example from the Phase 2 brief: base stock 60 pieces, 2-pack, threshold 50.
  const stock = S({ ABC: [60, 0, 0, 0] });

  it("thresholdBasis: pieces reading gives 60", () => {
    expect(thresholdBasis(60, 2, { ...PACK_THRESHOLD_POLICY, mode: "pieces" })).toBe(60);
  });

  it("thresholdBasis: equivalent-packs reading gives 30", () => {
    expect(
      thresholdBasis(60, 2, { ...PACK_THRESHOLD_POLICY, mode: "equivalent-packs" })
    ).toBe(30);
  });

  it("the two readings DISAGREE on this line: ships vs does not ship", () => {
    const asPieces = pick("ABC2PK", stock, ON, {
      packThreshold: { ...PACK_THRESHOLD_POLICY, mode: "pieces" },
    });
    const asPacks = pick("ABC2PK", stock, ON, {
      packThreshold: { ...PACK_THRESHOLD_POLICY, mode: "equivalent-packs" },
    });
    expect(asPieces).toBe("F2&F3");
    expect(asPacks).toBe("Low stock (<50)");
    expect(asPieces).not.toBe(asPacks);
  });

  it("they AGREE when there is plenty: 120 pieces of a 2-pack = 60 packs", () => {
    const plenty = S({ ABC: [120, 0, 0, 0] });
    for (const mode of ["pieces", "equivalent-packs"] as const) {
      expect(pick("ABC2PK", plenty, ON, { packThreshold: { ...PACK_THRESHOLD_POLICY, mode } })).toBe(
        "F2&F3"
      );
    }
  });

  it("equivalent-packs floors partial packs: 101 pieces of a 2-pack = 50 packs", () => {
    const policy = { ...PACK_THRESHOLD_POLICY, mode: "equivalent-packs" as const };
    expect(thresholdBasis(101, 2, policy)).toBe(50);
    expect(pick("ABC2PK", S({ ABC: [101, 0, 0, 0] }), ON, { packThreshold: policy })).toBe("F2&F3");
    expect(thresholdBasis(99, 2, policy)).toBe(49);
    expect(pick("ABC2PK", S({ ABC: [99, 0, 0, 0] }), ON, { packThreshold: policy })).toBe(
      "Low stock (<50)"
    );
  });

  it("the policy defaults to the LEGACY reading, so extraction changes nothing", () => {
    expect(PACK_THRESHOLD_POLICY.mode).toBe("pieces");
    expect(PACK_THRESHOLD_POLICY.mode).toBe(PACK_THRESHOLD_POLICY.legacyMode);
    expect(PACK_THRESHOLD_POLICY.status).toBe("UNRESOLVED");
  });

  it("equivalent-packs never divides by zero on a '10PK' anomaly", () => {
    const policy = { ...PACK_THRESHOLD_POLICY, mode: "equivalent-packs" as const };
    expect(thresholdBasis(60, 0, policy)).toBe(60); // treated as a single, not Infinity
    expect(Number.isFinite(thresholdBasis(60, 0, policy))).toBe(true);
  });
});

describe("TASK 7 — DE warehouse rules (PDF rule 6)", () => {
  // DE slots are [Duisburg(5), Trossingen S(7), Trossingen K(10), unused]
  const de = (
    correctSku: string,
    stock: StockTable,
    settings = ON
  ) => selectWarehouse(correctSku, stock, "DE", true, { settings }).assignment;

  it("aggregates the three German warehouses into one Germany unit", () => {
    expect(de("LSA", S({ LSA: [1, 0, 0, 0] }))).toBe("Germany");
    expect(de("LSA", S({ LSA: [0, 1, 0, 0] }))).toBe("Germany");
    expect(de("LSA", S({ LSA: [0, 0, 1, 0] }))).toBe("Germany");
    expect(de("LSA", S({ LSA: [1, 2, 3, 0] }))).toBe("Germany");
  });

  it("ANY stock is enough: the 50-piece threshold does NOT apply to DE", () => {
    expect(de("LSA", S({ LSA: [1, 0, 0, 0] }), ON)).toBe("Germany");
    const r = selectWarehouse("LSA", S({ LSA: [1, 0, 0, 0] }), "DE", true, { settings: ON });
    expect(r.diagnostics.thresholdUsed).toBe(0);
  });

  it("no stock -> No stock", () => {
    expect(de("LSA", S({ LSA: [0, 0, 0, 0] }))).toBe("No stock");
  });

  it("no stock record -> No stock record / Stock not loaded", () => {
    expect(selectWarehouse("LSA", S({}), "DE", true, { settings: ON }).assignment).toBe(
      "No stock record"
    );
    expect(selectWarehouse("LSA", S({}), "DE", false, { settings: ON }).assignment).toBe(
      "Stock not loaded"
    );
  });

  it("negative stock values are floored at 0 when aggregating", () => {
    // The real snapshot contains negative quantities, so this is not hypothetical.
    expect(de("LSA", S({ LSA: [-5, 0, 0, 0] }))).toBe("No stock");
    expect(de("LSA", S({ LSA: [-5, 7, 0, 0] }))).toBe("Germany");
  });

  it("DE ignores the combo-parts check, because there is no per-unit split", () => {
    // Rule 6 says only "any stock -> Germany"; the parts check is a rule-5 concept.
    expect(de("LSA+OTHER", S({ LSA: [10, 0, 0, 0], OTHER: [0, 0, 0, 0] }))).toBe("Germany");
  });

  it("packs still resolve to their base SKU in DE", () => {
    const r = selectWarehouse("ABC2PK", S({ ABC: [10, 0, 0, 0] }), "DE", true, { settings: ON });
    expect(r.assignment).toBe("Germany");
    expect(r.stockSkuLabel).toBe("ABC ×2");
  });

  it("UK slot indices are the documented order", () => {
    expect(UK_SLOT).toEqual({ F2F3: 0, UNIT3: 1, UNIT4: 2, UNIT18: 3 });
  });
});
