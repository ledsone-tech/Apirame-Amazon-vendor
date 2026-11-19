/**
 * A STOCK REFRESH MUST NOT TOUCH AN OPERATOR'S DECISIONS.
 *
 * The confirmed rule has two halves, and this file is the second one:
 *   "Stock refresh never overwrites manual Send Qty."
 *   "Stock refresh never overwrites manual warehouse selection."
 *
 * Why it needs its own suite now: before Phase 4, stock lived only in React state,
 * so a refresh was a fresh page and the question barely arose. Stock is now
 * persisted and reloaded, and `resolveBatch` is re-run against whatever stock is
 * current — so if decisions were ever derived from stock rather than merely combined
 * with it, a refresh would silently rewrite what an operator chose. That is the
 * failure this pins.
 *
 * The structural guarantee is that `resolveBatch` takes `stock` and `decisions` as
 * separate inputs and never writes to the latter. These tests hold that guarantee to
 * its observable consequences, with stock changed as violently as the data allows:
 * plentiful -> zero, zero -> plentiful, and the SKU disappearing from the table
 * altogether.
 */
import { describe, expect, it } from "vitest";
import { resolveBatch } from "@domain/decisions/resolve.js";
import { MappingIndex } from "@domain/mapping/mapping-index.js";
import type { LineDecision, PoLine, StockSnapshot } from "@domain/types.js";

function line(over: Partial<PoLine> = {}): PoLine {
  const base: PoLine = {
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
    quantityRequested: 100,
    expectedQuantity: 100,
    unitCost: 5,
    currencyCode: "GBP",
  };
  return { ...base, ...over };
}

const renumber = (lines: PoLine[]): PoLine[] => lines.map((l, i) => ({ ...l, rowOrdinal: i + 1 }));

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

const snapshot = (
  t: Record<string, [number, number, number, number]>,
  at = "2026-11-19T09:00:00.000Z",
  isLive = true
): StockSnapshot => ({ table: t, at, isLive });

const MAPPING = mapping({ B0TEST0001: "LSA", B0TEST0002: "LSB" });

/** Resolve the same two lines and the same decisions against whatever stock. */
function resolveWith(
  stock: StockSnapshot,
  decisions: Record<string, LineDecision>,
  fcOverrides: Record<string, "keep" | "cut"> = {}
) {
  return resolveBatch(
    renumber([line(), line({ asin: "B0TEST0002", modelNumber: "LSB" })]),
    {
      batchId: "b1",
      market: "UK",
      mapping: MAPPING,
      stock,
      warehouse: { threshold: 50, thresholdEnabled: true },
      minimumValue: { minimum: 30, autoCutEnabled: false, overrides: fcOverrides },
      decisions,
    }
  );
}

/** Plenty everywhere, then nothing anywhere: the most violent refresh possible. */
const PLENTIFUL = snapshot({ LSA: [500, 500, 500, 500], LSB: [500, 500, 500, 500] });
const EMPTIED = snapshot({ LSA: [0, 0, 0, 0], LSB: [0, 0, 0, 0] }, "2026-11-19T17:00:00.000Z");
const VANISHED = snapshot({}, "2026-11-19T18:00:00.000Z");

describe("a manual Send Qty survives any change in stock", () => {
  const decisions: Record<string, LineDecision> = { "b1#1": { sendQty: 37 } };

  it("is honoured while the line can be placed", () => {
    const before = resolveWith(PLENTIFUL, decisions);
    expect(before.lines[0]!.sendQty).toBe(37);
    expect(before.lines[0]!.isManualQty).toBe(true);
  });

  it("TWO DIFFERENT THINGS: the stored decision, and the quantity that ships", () => {
    // This distinction is the whole subject, and asserting it the lazy way gets it
    // backwards. When stock empties, no unit qualifies, so the line is not routed
    // anywhere and the RESOLVED sendQty is 0 — it ships nothing, because there is
    // nowhere to ship it from. That is rule 5 doing its job.
    //
    // What must never happen is the stored DECISION changing. It does not: the
    // operator's 37 is still 37, `isManualQty` is still true, and the instant stock
    // returns the line goes out as 37 with no re-entry.
    const after = resolveWith(EMPTIED, decisions);

    expect(after.lines[0]!.sendQty, "ships nothing while unroutable").toBe(0);
    expect(after.lines[0]!.isManualQty, "but it is still the operator's line").toBe(true);
    // Not a unit: the line is held, not cut, and not silently reduced.
    expect(["F2&F3", "Unit 3", "Unit 4"]).not.toContain(after.lines[0]!.assignment);

    // The decision itself, untouched.
    expect(decisions["b1#1"]!.sendQty).toBe(37);

    // And honoured again the moment stock comes back.
    expect(resolveWith(PLENTIFUL, decisions).lines[0]!.sendQty).toBe(37);
  });

  it("is unchanged when the SKU disappears from the stock table entirely", () => {
    // Worse than zero: "no stock record" rather than "none in stock". A line with
    // no record cannot be routed, so it ships nothing — but the DECISION stands,
    // and the moment stock returns the 37 is still 37.
    const after = resolveWith(VANISHED, decisions);
    const restored = resolveWith(PLENTIFUL, decisions);

    expect(after.lines[0]!.isMapped).toBe(true);
    expect(restored.lines[0]!.sendQty).toBe(37);
    expect(restored.lines[0]!.isManualQty).toBe(true);
  });

  it("an operator's cut to 0 is not re-inflated when stock arrives", () => {
    // The dangerous direction: a refresh that found plenty of stock must not decide
    // the operator "must have meant" the full quantity.
    const cut: Record<string, LineDecision> = { "b1#1": { sendQty: 0 } };
    const afterEmpty = resolveWith(EMPTIED, cut);
    const afterPlenty = resolveWith(PLENTIFUL, cut);

    expect(afterEmpty.lines[0]!.sendQty).toBe(0);
    expect(afterPlenty.lines[0]!.sendQty).toBe(0);
    expect(afterPlenty.lines[0]!.assignment).toBe("Cut (manual)");
  });

  it("a line with no decision still follows rule 1 after a refresh", () => {
    const b = resolveWith(PLENTIFUL, decisions);
    // Line 2 was never touched: Send Qty = Expected Quantity, both times.
    expect(b.lines[1]!.sendQty).toBe(100);
    expect(b.lines[1]!.isManualQty).toBe(false);
    expect(resolveWith(EMPTIED, decisions).lines[1]!.isManualQty).toBe(false);
  });
});

describe("a manual warehouse survives any change in stock", () => {
  const decisions: Record<string, LineDecision> = {
    "b1#1": { warehouseManual: "Unit 4" },
  };

  it("stays on the chosen unit when that unit runs out", () => {
    // Rule 7: a manual choice overrides rules 5 and 6 for that line. If a refresh
    // could move it, the override would mean nothing the moment stock moved.
    const plenty = resolveWith(PLENTIFUL, decisions);
    expect(plenty.lines[0]!.assignment).toBe("Unit 4");
    expect(plenty.lines[0]!.isManualWarehouse).toBe(true);

    const empty = resolveWith(EMPTIED, decisions);
    expect(empty.lines[0]!.assignment).toBe("Unit 4");
    expect(empty.lines[0]!.isManualWarehouse).toBe(true);
  });

  it("stays put even when the SKU leaves the stock table", () => {
    const gone = resolveWith(VANISHED, decisions);
    expect(gone.lines[0]!.assignment).toBe("Unit 4");
    expect(gone.lines[0]!.isManualWarehouse).toBe(true);
  });

  it("a line left on Auto still re-routes, which is the point of Auto", () => {
    // The override must be inert for OTHER lines: line 2 has no manual warehouse,
    // so it follows the rules and a refresh is allowed to move it. A test that
    // froze everything would be asserting the wrong thing.
    const plenty = resolveWith(PLENTIFUL, decisions);
    const empty = resolveWith(EMPTIED, decisions);
    expect(plenty.lines[1]!.isManualWarehouse).toBe(false);
    expect(empty.lines[1]!.isManualWarehouse).toBe(false);
    expect(plenty.lines[1]!.assignment).not.toBe(empty.lines[1]!.assignment);
  });

  it("both a manual quantity and a manual warehouse survive together", () => {
    const both: Record<string, LineDecision> = {
      "b1#1": { sendQty: 12, warehouseManual: "Unit 3" },
    };
    for (const stock of [PLENTIFUL, EMPTIED, VANISHED]) {
      const r = resolveWith(stock, both);
      expect(r.lines[0]!.sendQty, `sendQty at ${stock.at}`).toBe(12);
      expect(r.lines[0]!.assignment, `warehouse at ${stock.at}`).toBe("Unit 3");
    }
  });
});

describe("Keep/Cut survives any change in stock", () => {
  it("an explicit cut stays cut however much stock arrives", () => {
    const r = resolveWith(PLENTIFUL, {}, { BHX4: "cut" });
    expect(r.fcValues[0]!.cut).toBe(true);
    expect(r.fcValues[0]!.overridden).toBe(true);
    // A cut FC gets no WH number, and rule 9 keeps the rest contiguous.
    expect(r.whNumbers.BHX4).toBeUndefined();
  });

  it("an explicit keep stays kept when stock empties", () => {
    const empty = resolveWith(EMPTIED, {}, { BHX4: "keep" });
    expect(empty.fcValues[0]!.cut).toBe(false);
    expect(empty.fcValues[0]!.overridden).toBe(true);
  });

  it("the FC value is recomputed from the operator's quantities, not from stock", () => {
    // The value DOES move with stock, because an unroutable line ships nothing and
    // so contributes nothing. That is rule 8 working. What must not move is the
    // operator's Keep/Cut, which is asserted above.
    const manual: Record<string, LineDecision> = { "b1#1": { sendQty: 2 } };
    const plenty = resolveWith(PLENTIFUL, manual);
    const empty = resolveWith(EMPTIED, manual);

    // 2 x 5.00 + 100 x 5.00 with everything routed.
    expect(plenty.fcValues[0]!.value).toBe(510);
    // Nothing routed, so nothing ships, so the value is 0 — and with auto-cut off
    // the FC is still not cut.
    expect(empty.fcValues[0]!.value).toBe(0);
    expect(empty.fcValues[0]!.cut).toBe(false);
    expect(empty.fcValues[0]!.belowMinimum).toBe(true);
  });
});

describe("the resolve pipeline does not mutate the decisions it is given", () => {
  it("leaves the caller's decision object byte-identical", () => {
    // The cheapest way for a refresh to corrupt a decision is for the pipeline to
    // write back into the object it was handed. A frozen copy proves it does not.
    const decisions: Record<string, LineDecision> = {
      "b1#1": { sendQty: 25, warehouseManual: "Unit 3" },
      "b1#2": { sendQty: 0 },
    };
    const snapshotJson = JSON.stringify(decisions);
    Object.freeze(decisions);
    Object.freeze(decisions["b1#1"]);
    Object.freeze(decisions["b1#2"]);

    // Would throw in strict mode if the pipeline assigned into any of these.
    resolveWith(PLENTIFUL, decisions);
    resolveWith(EMPTIED, decisions);
    resolveWith(VANISHED, decisions);

    expect(JSON.stringify(decisions)).toBe(snapshotJson);
  });

  it("does not mutate the stock table either", () => {
    const table: Record<string, [number, number, number, number]> = {
      LSA: [500, 0, 0, 0],
      LSB: [500, 0, 0, 0],
    };
    const before = JSON.stringify(table);
    resolveWith(snapshot(table), { "b1#1": { sendQty: 5 } });
    expect(JSON.stringify(table)).toBe(before);
  });
});
