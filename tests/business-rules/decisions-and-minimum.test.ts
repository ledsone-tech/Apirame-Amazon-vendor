/**
 * TASK 8 — manual decisions (PDF rules 1 and 7)
 * TASK 9 — the per-FC minimum value (PDF rule 8) and currency policy (Q9)
 */
import { describe, it, expect } from "vitest";
import {
  resolveBatch,
  effectiveSendQty,
  approvedLinesForUnit,
  isApprovedLine,
  MERGED_UNITS,
} from "../../src/domain/decisions/resolve.js";
import { summariseFcValues, warehouseNumbers, formatWhNumber } from "../../src/domain/decisions/minimum-value.js";
import {
  MINIMUM_VALUE_POLICY,
  MANUAL_QUANTITY_POLICY,
  MONTHS_OF_STOCK_POLICY,
  resolveMinimumThreshold,
  UnresolvedCurrencyPolicyError,
  unresolvedDecisionIds,
} from "../../src/domain/policy/policies.js";
import { MappingIndex } from "../../src/domain/mapping/mapping-index.js";
import type { PoLine, StockSnapshot } from "../../src/domain/types.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function line(over: Partial<PoLine> = {}): PoLine {
  const base: PoLine = {
    // Placeholder: `renumber()` assigns the real 1-based ordinal per batch, so
    // decision keys ("b1#1", "b1#2") are stable and independent between tests.
    rowOrdinal: 0,
    raw: {},
    po: "PO1",
    vendor: "EQ73N",
    amazonFc: "BHX4 - Coventry, West Midlands",
    asin: "B0TEST0001",
    externalId: "5060998962044",
    externalIdType: "EAN",
    modelNumber: "LSA",
    title: "t",
    windowStart: "14/09/2026",
    windowEnd: "14/09/2026",
    quantityRequested: 10,
    expectedQuantity: 10,
    unitCost: 5,
    currencyCode: "GBP",
  };
  return { ...base, ...over };
}

const mapping = (pairs: Record<string, string>) =>
  new MappingIndex(
    Object.entries(pairs).map(([asin, correctSku]) => ({
      asin,
      channel: "LEDSone",
      listingsSku: correctSku,
      correctSku,
      ean: "5060998962044",
      imageUrl: "",
      fbmPrice: "",
      vendorPrice: "",
    }))
  );

const stock = (t: Record<string, [number, number, number, number]>): StockSnapshot => ({
  table: t,
  at: "test",
  isLive: true,
});

/** Assigns 1-based row ordinals, as the parser does for a real uploaded file. */
const renumber = (lines: PoLine[]): PoLine[] =>
  lines.map((l, i) => ({ ...l, rowOrdinal: i + 1 }));

const run = (lines: PoLine[], opts: Partial<Parameters<typeof resolveBatch>[1]> = {}) =>
  resolveBatch(renumber(lines), {
    batchId: "b1",
    market: "UK",
    mapping: mapping({ B0TEST0001: "LSA", B0TEST0002: "LSB" }),
    stock: stock({ LSA: [500, 0, 0, 0], LSB: [500, 0, 0, 0] }),
    warehouse: { threshold: 50, thresholdEnabled: true },
    minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
    ...opts,
  });

// ---------------------------------------------------------------------------
describe("TASK 8 — Send Qty (PDF rule 1)", () => {
  it("defaults Send Qty to Expected Quantity", () => {
    const b = run([line({ expectedQuantity: 42 })]);
    expect(b.lines[0]!.sendQty).toBe(42);
    expect(b.lines[0]!.isManualQty).toBe(false);
  });

  it("a manual DECREASE is honoured", () => {
    const b = run([line({ expectedQuantity: 42 })], { decisions: { "b1#1": { sendQty: 10 } } });
    expect(b.lines[0]!.sendQty).toBe(10);
    expect(b.lines[0]!.isManualQty).toBe(true);
  });

  it("Q8: a manual INCREASE above Expected is clamped (current behaviour)", () => {
    const b = run([line({ expectedQuantity: 42 })], { decisions: { "b1#1": { sendQty: 99 } } });
    expect(b.lines[0]!.sendQty).toBe(42);
    expect(MANUAL_QUANTITY_POLICY.allowAboveExpected).toBe(false);
  });

  it("Q8: with the policy flipped, an increase above Expected is allowed", () => {
    const l = line({ expectedQuantity: 42 });
    expect(
      effectiveSendQty(l, { sendQty: 99 }, { ...MANUAL_QUANTITY_POLICY, allowAboveExpected: true })
        .sendQty
    ).toBe(99);
  });

  it("Send Qty 0 moves the line to Out of stock as 'Cut (manual)'", () => {
    // A second line keeps the Amazon FC above the GBP 30 minimum, so rule 8 does not
    // also fire -- see the interaction test below for why that matters.
    const b = run(
      [line({ expectedQuantity: 42 }), line({ asin: "B0TEST0002", expectedQuantity: 10, unitCost: 5 })],
      { decisions: { "b1#1": { sendQty: 0 } } }
    );
    expect(b.lines[0]!.sendQty).toBe(0);
    expect(b.lines[0]!.assignment).toBe("Cut (manual)");
    expect(isApprovedLine(b.lines[0]!, "UK")).toBe(false);
    // The untouched line is unaffected.
    expect(b.lines[1]!.assignment).toBe("F2&F3");
    expect(b.lines[1]!.sendQty).toBe(10);
  });

  it("Expected Quantity 0 shows as 'Expected 0', not 'Cut (manual)'", () => {
    const b = run([
      line({ expectedQuantity: 0 }),
      line({ asin: "B0TEST0002", expectedQuantity: 10, unitCost: 5 }),
    ]);
    expect(b.lines[0]!.assignment).toBe("Expected 0");
  });

  it("UNDOCUMENTED INTERACTION: zeroing the only line in an FC yields 'Cut (low value)'", () => {
    // Rule 1 says Send Qty 0 -> "Cut (manual)". Rule 8 says an FC below GBP 30 is cut.
    // When the operator zeroes the ONLY line in an FC, both fire and the PDF does not
    // say which status wins. This asserts the ORIGINAL dashboard's outcome: the FC cut
    // takes precedence, because its status is stamped first and the line then never
    // reaches the manual-quantity branch.
    //
    // Operationally the line is excluded either way, so nothing ships differently --
    // only the reason shown to the operator differs. Recorded in
    // docs/phase2-business-decisions.md as an open wording question, not silently fixed.
    const b = run([line({ expectedQuantity: 42, unitCost: 5 })], {
      decisions: { "b1#1": { sendQty: 0 } },
    });
    expect(b.fcValues[0]!.value).toBe(0);
    expect(b.fcValues[0]!.cut).toBe(true);
    expect(b.lines[0]!.assignment).toBe("Cut (low value)");
    expect(b.lines[0]!.isFcCut).toBe(true);
    // Either way the line is not approved and ships nothing.
    expect(b.lines[0]!.sendQty).toBe(0);
    expect(isApprovedLine(b.lines[0]!, "UK")).toBe(false);
  });

  it("a NEGATIVE manual quantity is rejected, falling back to rule 1", () => {
    const b = run([line({ expectedQuantity: 42 })], { decisions: { "b1#1": { sendQty: -5 } } });
    expect(b.lines[0]!.sendQty).toBe(42);
    expect(b.lines[0]!.isManualQty).toBe(false);
  });

  it("a NON-INTEGER manual quantity is floored", () => {
    expect(effectiveSendQty(line({ expectedQuantity: 42 }), { sendQty: 7.9 }).sendQty).toBe(7);
  });

  it("a NaN / non-finite manual quantity is rejected", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = effectiveSendQty(line({ expectedQuantity: 42 }), { sendQty: bad });
      expect(r.sendQty).toBe(42);
      expect(r.isManual).toBe(false);
    }
  });

  it("NOTHING reduces Send Qty without operator action, at any stock level", () => {
    // The core promise of the product. Stock is deliberately far below demand.
    for (const qty of [1, 7, 50, 500]) {
      const b = run([line({ expectedQuantity: qty })], {
        stock: stock({ LSA: [60, 0, 0, 0] }),
      });
      if (b.lines[0]!.assignment === "F2&F3") {
        expect(b.lines[0]!.sendQty, `qty ${qty}`).toBe(qty);
      }
    }
  });

  it("the months-of-stock cap is NOT part of the pipeline and can never reach a report", () => {
    expect(MONTHS_OF_STOCK_POLICY.enabled).toBe(false);
    expect(MONTHS_OF_STOCK_POLICY.allowInReports).toBe(false);
    // 1000 units demanded against 60 pieces of stock: still sends 1000.
    const b = run([line({ expectedQuantity: 1000 })], { stock: stock({ LSA: [60, 0, 0, 0] }) });
    expect(b.lines[0]!.assignment).toBe("F2&F3");
    expect(b.lines[0]!.sendQty).toBe(1000);
  });
});

describe("TASK 8 — manual warehouse (PDF rule 7)", () => {
  it("a manual warehouse overrides the rule-5 selection", () => {
    // Stock only at F2&F3, so the rule would pick F2&F3.
    const b = run([line()], { decisions: { "b1#1": { warehouseManual: "Unit 4" } } });
    expect(b.lines[0]!.autoAssignment).toBe("F2&F3");
    expect(b.lines[0]!.assignment).toBe("Unit 4");
    expect(b.lines[0]!.isManualWarehouse).toBe(true);
  });

  it("'Auto' (null) returns the line to the rules", () => {
    const b = run([line()], { decisions: { "b1#1": { warehouseManual: null } } });
    expect(b.lines[0]!.assignment).toBe("F2&F3");
    expect(b.lines[0]!.isManualWarehouse).toBe(false);
  });

  it("the PDF's worked example: a manual choice defies the 50-piece rule", () => {
    // PO 5SXTWU4K, WCB1BM+RPR44WH, Expected 51, F2&F3 holds only 39.
    const b = resolveBatch(
      [
        {
          ...line({
            po: "5SXTWU4K",
            asin: "B0WCB00001",
            expectedQuantity: 51,
            modelNumber: "WCB1BM+RPR44WH",
            unitCost: 2,
          }),
          rowOrdinal: 1,
        },
      ],
      {
        batchId: "b1",
        market: "UK",
        mapping: mapping({ B0WCB00001: "WCB1BM+RPR44WH" }),
        stock: stock({ WCB1BM: [39, 0, 0, 0], RPR44WH: [500, 0, 0, 0] }),
        warehouse: { threshold: 50, thresholdEnabled: true },
        minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
        decisions: { "b1#1": { warehouseManual: "F2&F3" } },
      }
    );
    // The rule alone would refuse: 39 < 50.
    expect(b.lines[0]!.autoAssignment).toBe("Low stock (<50)");
    // The operator keeps it on F2&F3 and the quantity is NOT reduced.
    expect(b.lines[0]!.assignment).toBe("F2&F3");
    expect(b.lines[0]!.sendQty).toBe(51);
    expect(isApprovedLine(b.lines[0]!, "UK")).toBe(true);
  });

  it("a manual warehouse not valid for the market is ignored", () => {
    const b = run([line()], { decisions: { "b1#1": { warehouseManual: "Germany" as never } } });
    expect(b.lines[0]!.isManualWarehouse).toBe(false);
    expect(b.lines[0]!.assignment).toBe("F2&F3");
  });

  it("decisions are scoped to the batch: another batch's id does not apply", () => {
    const b = run([line()], { decisions: { "OTHER_BATCH#1": { warehouseManual: "Unit 4" } } });
    expect(b.lines[0]!.assignment).toBe("F2&F3");
  });
});

describe("TASK 9 — the per-FC minimum (PDF rule 8)", () => {
  const fc = (value: number, currencyCode = "GBP") => [
    { amazonFc: "BHX4 - Coventry", expectedQuantity: 1, sendQty: 1, unitCost: value, currencyCode },
  ];
  const settings = { minimum: 30, autoCutEnabled: true, overrides: {} };

  it("29.99 is BELOW the threshold and is cut", () => {
    const [row] = summariseFcValues(fc(29.99), settings);
    expect(row!.value).toBe(29.99);
    expect(row!.belowMinimum).toBe(true);
    expect(row!.cut).toBe(true);
  });

  it("30.00 MEETS the threshold and is kept (2 x 15 = 30 is kept)", () => {
    const [row] = summariseFcValues(fc(30.0), settings);
    expect(row!.belowMinimum).toBe(false);
    expect(row!.cut).toBe(false);
  });

  it("30.01 meets the threshold and is kept", () => {
    const [row] = summariseFcValues(fc(30.01), settings);
    expect(row!.belowMinimum).toBe(false);
  });

  it("2 x 15.00 = exactly 30.00 is kept — the PDF's own example", () => {
    const [row] = summariseFcValues(
      [
        { amazonFc: "BHX4 - Coventry", expectedQuantity: 2, sendQty: 2, unitCost: 15, currencyCode: "GBP" },
      ],
      settings
    );
    expect(row!.value).toBe(30);
    expect(row!.cut).toBe(false);
  });

  it("aggregates MULTIPLE lines within one Amazon FC", () => {
    const [row] = summariseFcValues(
      [
        { amazonFc: "BHX4 - Coventry", expectedQuantity: 1, sendQty: 2, unitCost: 10, currencyCode: "GBP" },
        { amazonFc: "BHX4 - Coventry", expectedQuantity: 1, sendQty: 1, unitCost: 5, currencyCode: "GBP" },
      ],
      settings
    );
    expect(row!.lines).toBe(2);
    expect(row!.sendUnits).toBe(3);
    expect(row!.value).toBe(25);
    expect(row!.cut).toBe(true);
  });

  it("aggregates across MULTIPLE POs within one FC", () => {
    const b = run([
      line({ po: "POA", expectedQuantity: 2, unitCost: 8 }),
      line({ po: "POB", asin: "B0TEST0002", expectedQuantity: 2, unitCost: 8 }),
    ]);
    expect(b.fcValues).toHaveLength(1);
    expect(b.fcValues[0]!.value).toBe(32);
    expect(b.fcValues[0]!.cut).toBe(false);
  });

  it("separates distinct Amazon FCs", () => {
    const rows = summariseFcValues(
      [
        { amazonFc: "AAA1 - A", expectedQuantity: 1, sendQty: 1, unitCost: 10, currencyCode: "GBP" },
        { amazonFc: "BBB2 - B", expectedQuantity: 1, sendQty: 1, unitCost: 100, currencyCode: "GBP" },
      ],
      settings
    );
    expect(rows.map((r) => [r.fc, r.cut])).toEqual([
      ["AAA1 - A", true],
      ["BBB2 - B", false],
    ]);
  });

  it("a Keep override rescues an FC below the minimum", () => {
    const [row] = summariseFcValues(fc(10), { ...settings, overrides: { BHX4: "keep" } });
    expect(row!.belowMinimum).toBe(true);
    expect(row!.cut).toBe(false);
    expect(row!.overridden).toBe(true);
  });

  it("a Cut override cuts an FC far above the minimum", () => {
    const [row] = summariseFcValues(fc(1000), { ...settings, overrides: { BHX4: "cut" } });
    expect(row!.belowMinimum).toBe(false);
    expect(row!.cut).toBe(true);
  });

  it("auto-cut disabled keeps everything, absent an override", () => {
    const [row] = summariseFcValues(fc(1), { ...settings, autoCutEnabled: false });
    expect(row!.belowMinimum).toBe(true);
    expect(row!.cut).toBe(false);
  });

  it("recalculates when Send Qty changes", () => {
    const base = [line({ expectedQuantity: 10, unitCost: 4 })]; // 40 -> keep
    expect(run(base).fcValues[0]!.cut).toBe(false);
    // Operator cuts the quantity to 5 -> 20 -> now below 30.
    const after = run(base, { decisions: { "b1#1": { sendQty: 5 } } });
    expect(after.fcValues[0]!.value).toBe(20);
    expect(after.fcValues[0]!.cut).toBe(true);
  });

  it("a cut FC removes its lines from every unit, and a manual warehouse survives it", () => {
    const lines = [
      line({ expectedQuantity: 1, unitCost: 1 }), // FC value 2 -> cut
      line({ asin: "B0TEST0002", expectedQuantity: 1, unitCost: 1 }),
    ];
    const cut = run(lines);
    expect(cut.fcValues[0]!.cut).toBe(true);
    expect(cut.lines.every((l) => l.assignment === "Cut (low value)")).toBe(true);
    expect(approvedLinesForUnit(cut, "UK", "F2&F3")).toHaveLength(0);

    // Rule 7: a manual choice overrides rule 8 for that line.
    const rescued = run(lines, { decisions: { "b1#1": { warehouseManual: "F2&F3" } } });
    expect(rescued.lines[0]!.assignment).toBe("F2&F3");
    expect(rescued.lines[1]!.assignment).toBe("Cut (low value)");
  });

  it("mixed currencies within one FC are REFUSED, not silently compared", () => {
    expect(() =>
      summariseFcValues(
        [
          { amazonFc: "BHX4 - C", expectedQuantity: 1, sendQty: 1, unitCost: 20, currencyCode: "GBP" },
          { amazonFc: "BHX4 - C", expectedQuantity: 1, sendQty: 1, unitCost: 20, currencyCode: "EUR" },
        ],
        settings
      )
    ).toThrow(/more than one currency/);
  });
});

describe("TASK 9 / Q9 — currency policy", () => {
  it("GBP always resolves to the documented 30.00", () => {
    const r = resolveMinimumThreshold("GBP");
    expect(r.threshold).toBe(30);
    expect(r.isUnverifiedForCurrency).toBe(false);
  });

  it("default mode reproduces current behaviour for EUR, but FLAGS it as unverified", () => {
    const r = resolveMinimumThreshold("EUR");
    expect(r.threshold).toBe(30);
    expect(r.currency).toBe("EUR");
    expect(r.isUnverifiedForCurrency).toBe(true);
    expect(r.explanation).toContain("Q9 UNRESOLVED");
    expect(r.explanation).toContain("NOT a verified business rule");
  });

  it("per-currency mode REFUSES an unconfigured currency rather than guessing", () => {
    expect(() =>
      resolveMinimumThreshold("EUR", { ...MINIMUM_VALUE_POLICY, mode: "per-currency-threshold" })
    ).toThrow(UnresolvedCurrencyPolicyError);
  });

  it("per-currency mode works once the business supplies a figure", () => {
    const r = resolveMinimumThreshold("EUR", {
      ...MINIMUM_VALUE_POLICY,
      mode: "per-currency-threshold",
      thresholdsByCurrency: { GBP: 30, EUR: 35 },
    });
    expect(r.threshold).toBe(35);
    expect(r.isUnverifiedForCurrency).toBe(false);
  });

  it("conversion mode REFUSES to invent an exchange rate", () => {
    expect(() =>
      resolveMinimumThreshold("EUR", { ...MINIMUM_VALUE_POLICY, mode: "convert-to-gbp" })
    ).toThrow(/Refusing to invent a rate/);
  });

  it("conversion mode works with an explicitly sourced rate, and records the source", () => {
    const r = resolveMinimumThreshold("EUR", {
      ...MINIMUM_VALUE_POLICY,
      mode: "convert-to-gbp",
      rates: [
        { from: "EUR", to: "GBP", rate: 0.85, source: "Business-supplied, treasury sheet", asOf: "2026-11-18" },
      ],
    });
    expect(r.threshold).toBeCloseTo(35.29, 2);
    expect(r.explanation).toContain("treasury sheet");
  });

  it("conversion mode rejects a nonsensical rate", () => {
    expect(() =>
      resolveMinimumThreshold("EUR", {
        ...MINIMUM_VALUE_POLICY,
        mode: "convert-to-gbp",
        rates: [{ from: "EUR", to: "GBP", rate: 0, source: "x", asOf: "y" }],
      })
    ).toThrow(/positive finite number/);
  });

  it("no EUR threshold or rate is configured, because none has been supplied", () => {
    expect(MINIMUM_VALUE_POLICY.thresholdsByCurrency).toEqual({ GBP: 30 });
    expect(MINIMUM_VALUE_POLICY.rates).toEqual([]);
    expect(MINIMUM_VALUE_POLICY.status).toBe("UNRESOLVED");
  });
});

describe("rule 9 — WH numbering", () => {
  const fcs = ["EMA1 - Derby", "BRS2 - Swindon", "NCL2 - Stockton"];

  it("numbers non-cut FCs alphabetically from 1", () => {
    expect(warehouseNumbers(fcs, new Set())).toEqual({ BRS2: 1, EMA1: 2, NCL2: 3 });
  });

  it("cut FCs get NO number and the rest stay contiguous", () => {
    expect(warehouseNumbers(fcs, new Set(["BRS2"]))).toEqual({ EMA1: 1, NCL2: 2 });
    expect(warehouseNumbers(fcs, new Set(["EMA1"]))).toEqual({ BRS2: 1, NCL2: 2 });
  });

  it("is zero-padded for display", () => {
    expect(formatWhNumber(1)).toBe("01");
    expect(formatWhNumber(17)).toBe("17");
  });

  it("the same map is used by the resolve pipeline", () => {
    const b = run([line({ amazonFc: "EMA1 - Derby" }), line({ amazonFc: "BRS2 - Swindon", asin: "B0TEST0002" })]);
    expect(b.whNumbers).toEqual({ BRS2: 1, EMA1: 2 });
  });
});

describe("rule 10 — Bulk merged units", () => {
  it("merged units cover their constituent units", () => {
    expect(MERGED_UNITS["F2&F3 + Unit 3"]).toEqual(["F2&F3", "Unit 3"]);
    expect(MERGED_UNITS["F2&F3 + Unit 3 + Unit 4"]).toEqual(["F2&F3", "Unit 3", "Unit 4"]);
  });

  it("a merged unit returns the union of its units' approved lines", () => {
    const b = run(
      [line({ expectedQuantity: 5, unitCost: 10 }), line({ asin: "B0TEST0002", expectedQuantity: 5, unitCost: 10 })],
      { decisions: { "b1#2": { warehouseManual: "Unit 3" } } }
    );
    expect(approvedLinesForUnit(b, "UK", "F2&F3")).toHaveLength(1);
    expect(approvedLinesForUnit(b, "UK", "Unit 3")).toHaveLength(1);
    expect(approvedLinesForUnit(b, "UK", "F2&F3 + Unit 3")).toHaveLength(2);
  });

  it("Bulk groups lines by SKU inside a warehouse", () => {
    const b = run(
      [
        line({ asin: "B0TEST0001", expectedQuantity: 5, unitCost: 10 }),
        line({ asin: "B0TEST0002", expectedQuantity: 5, unitCost: 10 }),
        line({ asin: "B0TEST0001", expectedQuantity: 5, unitCost: 10 }),
      ]
    );
    const grouped = approvedLinesForUnit(b, "UK", "F2&F3", { groupBySku: true });
    const skus = grouped.map((r) => r.correctSku);
    // Same SKU values are adjacent after grouping.
    expect(skus).toEqual([...skus].sort((a, z) => z.localeCompare(a)));
  });
});

describe("unresolved-decision registry", () => {
  it("reports every open question so the UI can show a banner", () => {
    expect(unresolvedDecisionIds().sort()).toEqual(["Q1", "Q2", "Q5", "Q6", "Q8", "Q9"]);
  });
});
