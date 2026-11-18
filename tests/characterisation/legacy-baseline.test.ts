/**
 * CHARACTERISATION — executes the ORIGINAL dashboard and pins what it does.
 *
 * These tests make no judgement about whether the behaviour is correct. Their only
 * job is to fail if the original's behaviour is ever different from what Phase 2
 * recorded, which is what makes extraction safe.
 *
 * Where the recorded behaviour CONTRADICTS the requirements PDF, the test says so in
 * its name and asserts the legacy behaviour anyway, with the conflict documented in
 * docs/phase2-defect-verification.md.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { createLegacy, resetFilters, type LegacyHarness } from "../support/legacy.js";
import { loadBaseline } from "../support/fixtures.js";

let L: LegacyHarness;
const baseline = loadBaseline();

beforeAll(() => {
  L = createLegacy();
  resetFilters(L.window);
}, 60_000);

describe("harness integrity", () => {
  it("boots the original dashboard with no script errors", () => {
    expect(L.consoleErrors).toEqual([]);
  });

  it("only ever applied the three documented in-memory transformations", () => {
    // 6 CDN tag removals + stubs + shim = 8
    expect(L.transformations).toHaveLength(8);
    expect(L.transformations.filter((t) => t.includes("CDN <script src>"))).toHaveLength(6);
    expect(L.transformations).toContain("prepended CDN library stubs to the inline script");
    expect(L.transformations).toContain("appended the accessor shim to the inline script");
  });

  it("resolves every function and state binding the harness claims to expose", () => {
    const unresolved = Object.entries(L.fns).filter(([, v]) => typeof v !== "function");
    expect(unresolved.map(([k]) => k)).toEqual([]);
    const missingState = Object.keys(L.state).filter((k) => L.state[k] === undefined);
    expect(missingState).toEqual([]);
  });
});

describe("boot state and documented defaults", () => {
  it("loads the real 517-line UK Weekly PO and 5,750-row mapping", () => {
    expect(L.state.MARKET).toBe("UK");
    expect(L.state.POTYPE).toBe("Weekly");
    expect(L.state.R).toHaveLength(517);
    expect(L.state.H).toHaveLength(17);
    expect(L.state.MR).toHaveLength(5750);
    expect(L.state.MH).toHaveLength(8);
  });

  it("defaults the stock threshold to 50, enabled (PDF rule 5)", () => {
    expect(L.state.LOWSTK).toEqual({ on: true, min: 50 });
  });

  it("defaults the per-FC minimum to 30 with auto-cut on (PDF rule 8)", () => {
    expect(L.state.FCV).toEqual({ min: 30, auto: true, ovr: {} });
  });

  it("defaults the undocumented months-of-stock auto-cut to OFF (defect D6)", () => {
    // This is the mitigating fact: out of the box, PDF rule 1 is honoured.
    expect(L.state.MOSC).toEqual({ on: false, months: 2 });
  });

  it("exposes UK units and the verified warehouse ids", () => {
    expect(L.state.PLU).toEqual(["F2&F3", "Unit 3", "Unit 4"]);
    expect(L.state.MKS.UK.wh).toEqual([33, 1, 8, 6]);
    expect(L.state.MKS.DE.wh).toEqual([5, 7, 10, -1]);
    expect(L.state.MKS.DE.units).toEqual(["Germany"]);
  });

  it("uses a stock snapshot, not live stock, under test", () => {
    expect(L.state.STKLIVE).toBe(false);
    expect(L.state.STKAT).toBe("21 Oct 2026 (snapshot)");
    expect(Object.keys(L.state.STK)).toHaveLength(341);
  });
});

describe("srows() — the central row assembly", () => {
  it("produces exactly one row per PO line, with no mapping gaps", () => {
    const rows = L.fns.srows();
    expect(rows).toHaveLength(517);
    expect(rows.filter((r: any) => !r[4])).toHaveLength(0);
  });

  it("reproduces the recorded warehouse-status distribution exactly", () => {
    const rows = L.fns.srows();
    const got: Record<string, number> = {};
    for (const r of rows) {
      const k = String(r[12] ?? "");
      got[k] = (got[k] ?? 0) + 1;
    }
    expect(got).toEqual(baseline.srows.byWarehouseStatus);
  });

  it("reproduces every recorded row cell-for-cell", () => {
    const rows = L.fns.srows();
    const got = rows.map((r: any) => ({
      cells: [...r],
      key: r.key,
      fc: r.fc,
      send: r.send,
      cut: r.cut,
    }));
    const want = baseline.srows.all.map((r) => ({
      cells: r.cells,
      key: r.key,
      fc: r.fc,
      send: r.send,
      cut: r.cut,
    }));
    expect(got).toEqual(want);
  });

  it("keys every row as PO|ASIN — the legacy identity (defect D1)", () => {
    const rows = L.fns.srows();
    for (const r of rows) {
      expect(r.key).toBe(`${r[0]}|${r[1]}`);
    }
  });

  it("sets Send Qty = Expected Quantity for every line routed to a unit (PDF rule 1)", () => {
    const rows = L.fns.srows();
    const routed = rows.filter((r: any) => L.state.PLU.includes(r[12]));
    expect(routed.length).toBeGreaterThan(0);
    for (const r of routed) {
      expect(r.send).toBe(Number(r[5]));
    }
  });

  it("leaves Send Qty 0 on lines that no warehouse rule could place", () => {
    // Not a "cut": these are the Out-of-stock lines awaiting an operator decision.
    const rows = L.fns.srows();
    const unplaced = rows.filter((r: any) => !L.state.PLU.includes(r[12]));
    expect(unplaced.length).toBe(103);
    for (const r of unplaced) expect(r.send).toBe(0);
  });
});

describe("fcSummary() — PDF rule 8, the per-FC minimum", () => {
  it("reproduces the recorded per-FC values", () => {
    const got = L.fns.fcSummary().map((o: any) => ({ ...o }));
    expect(got).toEqual(baseline.fcSummary);
  });

  it("cuts nothing on this PO: all 17 FCs clear 30", () => {
    const rows = L.fns.fcSummary();
    expect(rows).toHaveLength(17);
    expect(rows.filter((o: any) => o.cut)).toHaveLength(0);
    expect(rows.filter((o: any) => o.low)).toHaveLength(0);
  });

  it("ignores Currency code entirely (defect D8): it is not in the row shape", () => {
    const row = L.fns.fcSummary()[0];
    expect(Object.keys(row).sort()).toEqual(
      ["fc", "lines", "units", "send", "val", "low", "cut"].sort()
    );
    expect(row).not.toHaveProperty("currency");
  });
});

describe("whMap() — PDF rule 9, WH numbering", () => {
  it("numbers all 17 Amazon FCs alphabetically from 1", () => {
    const m = L.fns.whMap();
    expect(m).toEqual(baseline.whMap);
    const codes = Object.keys(m);
    expect(codes).toEqual([...codes].sort());
    expect(Object.values(m).sort((a, b) => (a as number) - (b as number))).toEqual(
      Array.from({ length: 17 }, (_, i) => i + 1)
    );
  });
});

describe("count equality — PDF rule 11", () => {
  for (const unit of ["F2&F3", "Unit 3", "Unit 4"]) {
    it(`${unit}: unit lines = Packlist = Transfer = New Format`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const n = L.fns.unitLines(unit, "").length;
      expect(L.fns.plRows(unit)).toHaveLength(n);
      expect(L.fns.trRows(unit)).toHaveLength(n);
      expect(L.fns.nfRows(unit)).toHaveLength(n);
      expect(n).toBe(baseline.units[unit]!.unitLines);
    });

    it(`${unit}: barcode labels = SUM(Send Qty)`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const lines = L.fns.unitLines(unit, "");
      const sumSend = lines.reduce((a: number, r: any) => a + (Number(r.send) || 0), 0);
      const labels = L.fns.bcRows(unit);
      expect(labels).toHaveLength(sumSend);
      expect(labels).toHaveLength(baseline.units[unit]!.barcode.count);
    });
  }

  it("Box Summary is SKU-grouped, so its count differs by design", () => {
    L.set.UNIT("F2&F3");
    L.set.sWhT("F2&F3");
    L.set.BSALL(false);
    // boxSumData() returns { L: per-Correct-SKU rows, B: per-box-size rows }.
    const { L: bySku, B: byBox } = L.fns.boxSumData();
    const packlistLines = L.fns.plRows("F2&F3").length;
    expect(bySku.length).toBeGreaterThan(0);
    expect(byBox.length).toBeGreaterThan(0);
    // Strictly fewer SKU rows than PO lines: several lines share one Correct SKU.
    expect(bySku.length).toBeLessThan(packlistLines);
    // And the units still reconcile to the Packlist's Send Qty total.
    const boxUnits = bySku.reduce((a: number, o: any) => a + o.q, 0);
    const plUnits = L.fns
      .plRows("F2&F3")
      .reduce((a: number, r: any) => a + (Number(r[3]) || 0), 0);
    expect(boxUnits).toBe(plUnits);
  });
});

describe("report row shapes", () => {
  it("Packlist matches the recorded rows and PDF S8 column order", () => {
    L.set.UNIT("Unit 3");
    L.set.sWhT("Unit 3");
    expect(L.state.PLH).toEqual([
      "Order ID",
      "Lineitem name",
      "Lineitem SKU",
      "Lineitem quantity",
      "Shipping address line1",
      "Shipping address line2",
    ]);
    const got = L.fns.plRows("Unit 3").map((r: any) => [...r]);
    expect(got).toEqual(baseline.units["Unit 3"]!.packlist.rows);
  });

  it("Transfer header says 'Quantity Requested' but the value is Send Qty", () => {
    L.set.UNIT("Unit 3");
    L.set.sWhT("Unit 3");
    expect(L.state.TRH[5]).toBe("Quantity Requested");
    const lines = L.fns.unitLines("Unit 3", "");
    const rows = L.fns.trRows("Unit 3");
    for (let i = 0; i < rows.length; i++) {
      expect(rows[i][5]).toBe(lines[i].send);
    }
  });

  it("New Format totals match the recording", () => {
    for (const unit of ["F2&F3", "Unit 3", "Unit 4"]) {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const rows = L.fns.nfRows(unit);
      expect(L.fns.nfTotals(rows)).toEqual(baseline.units[unit]!.newFormat.totals);
    }
  });
});

describe("pure helpers, pinned over real data", () => {
  it("mainComp reproduces every recorded main component (PDF rule 3)", () => {
    for (const [cs, want] of Object.entries(baseline.helpers.mainComp)) {
      const parts = cs.split("+").map((x) => x.trim()).filter(Boolean);
      expect(L.fns.mainComp(parts)).toBe(want);
    }
  });

  it("stockInfo reproduces every recorded result", () => {
    for (const [cs, want] of Object.entries(baseline.helpers.stockInfo)) {
      expect(L.fns.stockInfo(cs)).toEqual(want);
    }
  });

  it("bcBits reproduces every recorded barcode bit string", () => {
    for (const [id, want] of Object.entries(baseline.helpers.bcBits)) {
      expect(L.fns.bcBits(id)).toBe(want);
    }
  });

  it("pkN maps 'A' to 10 — and '0' to 0, which is defect D3", () => {
    expect(baseline.helpers.pkN["A"]).toBe(10);
    expect(baseline.helpers.pkN["0"]).toBe(0);
    expect(L.state.pkN("A")).toBe(10);
    expect(L.state.pkN("0")).toBe(0);
  });

  it("isSpecial matches WCB/CL2R/CL2T/CL3R/CL3T/CNP and nothing else", () => {
    for (const [sku, want] of Object.entries(baseline.helpers.isSpecial)) {
      expect(!!L.state.isSpecial(sku)).toBe(want);
    }
    expect(!!L.state.isSpecial("WCB1BM")).toBe(true);
    expect(!!L.state.isSpecial("CL2RBM")).toBe(true);
    expect(!!L.state.isSpecial("CNPX")).toBe(true);
    // A hypothetical future CL code the regex would miss.
    expect(!!L.state.isSpecial("CL4RBM")).toBe(false);
  });
});
