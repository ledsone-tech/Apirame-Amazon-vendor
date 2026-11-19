/**
 * OPERATOR CONTROL — the confirmed business rule.
 *
 * "Operators make the final quantity and warehouse decisions. No automatic quantity
 *  cuts."
 *
 * The original dashboard broke this in one specific, high-impact way: rule 8's
 * per-Amazon-FC minimum defaulted to auto-cut ON, which removed every line of a
 * below-minimum FC from all five reports without anyone choosing to. A warehouse
 * received a shorter packlist than the PO and nothing on screen said why.
 *
 * What this suite pins:
 *   - the shipped default performs NO automatic cut;
 *   - the GBP 30 value is still calculated and still flagged, so the warning survives
 *     the cut being disabled (requirement: warn, do not cut);
 *   - an explicit operator Keep/Cut still works in both directions;
 *   - a stock refresh cannot overwrite a manual Send Qty or a manual warehouse;
 *   - Send Qty 0 remains an operator-controlled cut, distinct from Expected 0.
 *
 * The legacy-parity suites deliberately pass `autoCutEnabled: true` explicitly, so
 * they keep characterising the original behaviour. Only the DEFAULT changes.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/src/storage/adapter.js";
import { summariseFcValues } from "@domain/decisions/minimum-value.js";
import { effectiveSendQty } from "@domain/decisions/resolve.js";
import { MONTHS_OF_STOCK_POLICY } from "@domain/policy/policies.js";
import type { PoLine } from "@domain/types.js";

/** Two lines on one FC worth 20.00 GBP in total — below the 30.00 minimum. */
const belowMinimumFc = [
  {
    amazonFc: "BHX4 - Coventry",
    expectedQuantity: 10,
    sendQty: 10,
    unitCost: 1,
    currencyCode: "GBP",
  },
  {
    amazonFc: "BHX4 - Coventry",
    expectedQuantity: 10,
    sendQty: 10,
    unitCost: 1,
    currencyCode: "GBP",
  },
];

const SETTINGS = (autoCutEnabled: boolean, overrides = {}) => ({
  minimum: 30,
  autoCutEnabled,
  overrides,
});

describe("the shipped default performs no automatic cut", () => {
  it("DEFAULT_SETTINGS.fcAutoCut is off", () => {
    expect(
      DEFAULT_SETTINGS.fcAutoCut,
      "auto-cut on by default silently drops a below-minimum FC from every report"
    ).toBe(false);
  });

  it("the months-of-stock cap is off and can never reach a report", () => {
    expect(MONTHS_OF_STOCK_POLICY.enabled).toBe(false);
    // Hard-wired false: a planning aid may not change what ships.
    expect(MONTHS_OF_STOCK_POLICY.allowInReports).toBe(false);
  });

  it("a below-minimum FC is NOT cut under the shipped default", () => {
    const [row] = summariseFcValues(belowMinimumFc, SETTINGS(DEFAULT_SETTINGS.fcAutoCut));
    expect(row!.value).toBe(20);
    expect(row!.cut, "nothing may be cut without an operator saying so").toBe(false);
  });
});

describe("the rule 8 calculation and warning survive auto-cut being off", () => {
  it("still computes the FC value and still flags it as below the minimum", () => {
    const [row] = summariseFcValues(belowMinimumFc, SETTINGS(false));
    // The requirement is "warn, do not cut" — so belowMinimum must stay true while
    // cut is false. Dropping the calculation with the cut would lose the warning.
    expect(row!.belowMinimum).toBe(true);
    expect(row!.cut).toBe(false);
    expect(row!.value).toBe(20);
    expect(row!.currency).toBe("GBP");
  });

  it("an FC at exactly the minimum is not flagged", () => {
    const at30 = [{ ...belowMinimumFc[0]!, unitCost: 3 }]; // 10 x 3.00 = 30.00
    const [row] = summariseFcValues(at30, SETTINGS(false));
    expect(row!.value).toBe(30);
    // PDF rule 8 boundary is inclusive: exactly 30.00 is kept.
    expect(row!.belowMinimum).toBe(false);
  });
});

describe("explicit operator Keep/Cut still works", () => {
  it("an operator can cut an FC that is above the minimum", () => {
    const above = [{ ...belowMinimumFc[0]!, unitCost: 10 }]; // 100.00
    const [row] = summariseFcValues(above, SETTINGS(false, { BHX4: "cut" }));
    expect(row!.belowMinimum).toBe(false);
    expect(row!.cut, "an operator's explicit cut must be honoured").toBe(true);
    expect(row!.overridden).toBe(true);
  });

  it("an operator can keep a below-minimum FC even with auto-cut switched on", () => {
    const [row] = summariseFcValues(belowMinimumFc, SETTINGS(true, { BHX4: "keep" }));
    expect(row!.belowMinimum).toBe(true);
    expect(row!.cut, "an operator's explicit keep must beat the automatic cut").toBe(false);
    expect(row!.overridden).toBe(true);
  });

  it("auto-cut remains available when an operator turns it on deliberately", () => {
    // The setting is kept, not removed: the business asked for it to be configurable.
    const [row] = summariseFcValues(belowMinimumFc, SETTINGS(true));
    expect(row!.cut).toBe(true);
  });
});

describe("Send Qty is the operator's, and nothing overwrites it", () => {
  const line = (expectedQuantity: number): PoLine =>
    ({
      rowOrdinal: 1,
      po: "P1",
      asin: "A1",
      amazonFc: "BHX4 - Coventry",
      windowStart: "2026-01-01",
      expectedQuantity,
      unitCost: 5,
      currencyCode: "GBP",
    }) as unknown as PoLine;

  it("defaults to Expected Quantity with no operator input (rule 1)", () => {
    const { sendQty, isManual } = effectiveSendQty(line(40), undefined);
    expect(sendQty).toBe(40);
    expect(isManual).toBe(false);
  });

  it("a manual Send Qty is preserved regardless of stock", () => {
    // `effectiveSendQty` takes no stock argument at all, which is the structural
    // guarantee that a stock refresh cannot reduce an operator's quantity. If a
    // future change adds one, this test's intent is the thing to re-read.
    const { sendQty, isManual } = effectiveSendQty(line(40), { sendQty: 12 } as never);
    expect(sendQty).toBe(12);
    expect(isManual).toBe(true);
  });

  it("Send Qty 0 is an operator-controlled cut, and is kept as 0", () => {
    const { sendQty, isManual } = effectiveSendQty(line(40), { sendQty: 0 } as never);
    expect(sendQty).toBe(0);
    // isManual true is what lets the pipeline label this "Cut (manual)" rather than
    // confusing it with a line Amazon never asked for ("Expected 0").
    expect(isManual).toBe(true);
  });

  it("an absent decision is not treated as a zero", () => {
    // The dangerous confusion: `decision?.sendQty ?? 0` would cut every untouched
    // line. Undefined must mean "follow rule 1", not "send nothing".
    const { sendQty } = effectiveSendQty(line(40), {} as never);
    expect(sendQty).toBe(40);
  });
});
