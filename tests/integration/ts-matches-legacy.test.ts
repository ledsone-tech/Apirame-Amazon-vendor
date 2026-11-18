/**
 * EQUIVALENCE — the extracted TypeScript domain vs the ORIGINAL dashboard.
 *
 * This is the test that makes Phase 3 safe. If it passes, the shared TypeScript rules
 * can replace the inline JavaScript without changing a single operator-visible value.
 * If it fails, the extraction is wrong and must be corrected before anything migrates.
 *
 * Both sides are driven from the same real data: the 517-line UK Weekly PO, the
 * 5,750-row UK mapping and the 21 Oct 2026 UK stock snapshot.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { createLegacy, resetFilters, type LegacyHarness } from "../support/legacy.js";
import { loadUkPo, loadMappingIndex, loadStock, loadBoxSizes } from "../support/fixtures.js";
import { sortByAmazonFc } from "../../src/domain/po/parser.js";
import { resolveBatch, approvedLinesForUnit, isApprovedLine } from "../../src/domain/decisions/resolve.js";
import {
  buildPacklist,
  buildTransfer,
  buildNewFormat,
  buildBarcodeLabels,
  buildBoxSummary,
  newFormatTotals,
} from "../../src/domain/reports/builders.js";
import { encodeEan13 } from "../../src/domain/reports/barcode.js";
import { mainComponent, splitCombo } from "../../src/domain/mapping/sku.js";
import { resolveStock } from "../../src/domain/inventory/stock.js";
import type { ResolvedBatch } from "../../src/domain/decisions/resolve.js";
import type { Unit } from "../../src/domain/types.js";

let L: LegacyHarness;
let batch: ResolvedBatch;
const UNITS: Unit[] = ["F2&F3", "Unit 3", "Unit 4"];

beforeAll(() => {
  L = createLegacy();
  resetFilters(L.window);

  const po = loadUkPo();
  // The original dashboard's `load()` applies a STABLE sort by Amazon FC (A-Z) to its
  // row array before anything else reads it (PDF S5: "PO lines ... sorted by Amazon
  // warehouse A-Z"), so `srows()` and every report run in FC order. The TS pipeline
  // keeps the file's own order in `rowOrdinal` -- which is the canonical identity --
  // and takes display/report order as a separate concern. To compare like with like,
  // feed the TS pipeline the same FC-sorted sequence.
  const displayOrder = sortByAmazonFc(po.lines);
  batch = resolveBatch(displayOrder, {
    batchId: "char-uk-weekly",
    market: "UK",
    mapping: loadMappingIndex("uk"),
    stock: loadStock("uk"),
    warehouse: { threshold: 50, thresholdEnabled: true },
    minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
  });
}, 60_000);

describe("input parity", () => {
  it("both sides see the same PO and mapping", () => {
    expect(batch.lines).toHaveLength(L.state.R.length);
    expect(batch.lines).toHaveLength(517);
  });
});

describe("warehouse selection (rules 3-6) is identical for all 517 lines", () => {
  it("every line's assignment matches", () => {
    const legacyRows = L.fns.srows();
    const mismatches: Array<{ ordinal: number; sku: string; legacy: string; ts: string }> = [];
    for (let i = 0; i < legacyRows.length; i++) {
      const lr = legacyRows[i];
      const tr = batch.lines[i]!;
      // Legacy cell 12 is the warehouse/status; cell 4 is the Correct SKU.
      if (String(lr[4]) !== tr.correctSku) {
        mismatches.push({ ordinal: i + 1, sku: tr.correctSku, legacy: `SKU:${lr[4]}`, ts: `SKU:${tr.correctSku}` });
        continue;
      }
      if (String(lr[12]) !== String(tr.assignment)) {
        mismatches.push({ ordinal: i + 1, sku: tr.correctSku, legacy: String(lr[12]), ts: String(tr.assignment) });
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("every line's Stock SKU label matches, including the U+00D7 pack separator", () => {
    const legacyRows = L.fns.srows();
    for (let i = 0; i < legacyRows.length; i++) {
      expect(String(legacyRows[i][8]), `line ${i + 1}`).toBe(batch.lines[i]!.stockSkuLabel);
    }
  });

  it("every line's three visible stock columns match", () => {
    const legacyRows = L.fns.srows();
    for (let i = 0; i < legacyRows.length; i++) {
      const lr = legacyRows[i];
      expect([lr[9], lr[10], lr[11]], `line ${i + 1}`).toEqual([...batch.lines[i]!.stockBySlot]);
    }
  });

  it("every line's per-component tooltip matches", () => {
    const legacyRows = L.fns.srows();
    for (let i = 0; i < legacyRows.length; i++) {
      expect(legacyRows[i].tip, `line ${i + 1}`).toBe(batch.lines[i]!.tooltip);
    }
  });

  it("Send Qty matches for every line (rule 1)", () => {
    const legacyRows = L.fns.srows();
    for (let i = 0; i < legacyRows.length; i++) {
      expect(legacyRows[i].send, `line ${i + 1}`).toBe(batch.lines[i]!.sendQty);
    }
  });
});

describe("mainComponent and stock resolution match element-for-element", () => {
  it("mainComponent agrees on every distinct Correct SKU", () => {
    const skus = [...new Set(batch.lines.map((l) => l.correctSku).filter(Boolean))];
    expect(skus.length).toBeGreaterThan(200);
    for (const cs of skus) {
      const parts = splitCombo(cs);
      expect(mainComponent(parts), cs).toBe(L.fns.mainComp(parts));
    }
  });

  it("resolveStock agrees on every distinct component", () => {
    const stock = loadStock("uk").table;
    const comps = new Set<string>();
    for (const l of batch.lines) for (const c of splitCombo(l.correctSku)) comps.add(c.toUpperCase());
    // 273 distinct components appear directly in this PO's Correct SKUs. (Phase 1's
    // 328 figure additionally counted the pack BASE SKUs that `stockQuerySkus` derives.)
    expect(comps.size).toBe(273);
    for (const c of comps) {
      const legacy = L.fns.stockOf(c);
      const ts = resolveStock(c, stock);
      if (legacy === null) {
        expect(ts, c).toBeNull();
      } else {
        expect(ts, c).not.toBeNull();
        expect(ts!.sku, c).toBe(legacy.sku);
        expect(ts!.packSize, c).toBe(legacy.n);
        expect([...ts!.pieces], c).toEqual([...legacy.q]);
      }
    }
  });
});

describe("per-FC minimum value (rule 8) and WH numbering (rule 9) match", () => {
  it("fcSummary values and cut decisions match", () => {
    const legacy = L.fns.fcSummary();
    expect(batch.fcValues).toHaveLength(legacy.length);
    for (let i = 0; i < legacy.length; i++) {
      const lf = legacy[i];
      const tf = batch.fcValues[i]!;
      expect(tf.fc, `fc ${i}`).toBe(lf.fc);
      expect(tf.lines, lf.fc).toBe(lf.lines);
      expect(tf.expectedUnits, lf.fc).toBe(lf.units);
      expect(tf.sendUnits, lf.fc).toBe(lf.send);
      expect(tf.value, lf.fc).toBe(lf.val);
      expect(tf.belowMinimum, lf.fc).toBe(lf.low);
      expect(tf.cut, lf.fc).toBe(lf.cut);
    }
  });

  it("WH numbers match exactly", () => {
    expect(batch.whNumbers).toEqual(L.fns.whMap());
  });
});

describe("report builders produce identical rows", () => {
  for (const unit of UNITS) {
    it(`${unit}: Packlist rows are identical`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const legacy = L.fns.plRows(unit).map((r: any) => [...r].map(String));
      const ts = buildPacklist(approvedLinesForUnit(batch, "UK", unit));
      expect(ts).toEqual(legacy);
    });

    it(`${unit}: Transfer rows are identical`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const legacy = L.fns.trRows(unit).map((r: any) => [...r].map(String));
      const ts = buildTransfer(approvedLinesForUnit(batch, "UK", unit));
      expect(ts).toEqual(legacy);
    });

    it(`${unit}: New Format rows and totals are identical`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const legacyRows = L.fns.nfRows(unit);
      const lines = approvedLinesForUnit(batch, "UK", unit);
      const tsRows = buildNewFormat(lines, batch.whNumbers, () => []);

      expect(tsRows).toHaveLength(legacyRows.length);
      for (let i = 0; i < legacyRows.length; i++) {
        const lr = legacyRows[i];
        const tr = tsRows[i]!;
        // legacy row: [whNo, img, sku, addr1, poId, barcode, qty, boxNo]
        expect(tr.whNo, `${unit} row ${i} whNo`).toBe(String(lr[0]));
        expect(tr.lineitemSku, `${unit} row ${i} sku`).toBe(lr[2]);
        expect(tr.address1, `${unit} row ${i} addr1`).toBe(lr[3]);
        expect(tr.poId, `${unit} row ${i} poId`).toBe(lr[4]);
        expect(tr.barcode, `${unit} row ${i} barcode`).toBe(lr[5]);
        expect(tr.quantity, `${unit} row ${i} qty`).toBe(lr[6]);
        expect(tr.isWarehouseStart, `${unit} row ${i} separator`).toBe(!!lr.first);
        expect(tr.fcCode, `${unit} row ${i} fk`).toBe(lr.fk);
      }

      const lt = L.fns.nfTotals(legacyRows);
      const tt = newFormatTotals(tsRows);
      expect(tt.lines).toBe(lt.lines);
      expect(tt.units).toBe(lt.units);
      expect(tt.warehouses).toBe(lt.wh);
      expect(tt.skus).toBe(lt.skus);
    });

    it(`${unit}: Barcode labels are identical in count, order and content`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      const legacy = L.fns.bcRows(unit);
      const ts = buildBarcodeLabels(
        approvedLinesForUnit(batch, "UK", unit),
        batch.whNumbers,
        "06.11.2026"
      );
      expect(ts).toHaveLength(legacy.length);
      for (let i = 0; i < legacy.length; i++) {
        expect(ts[i]!.po, `${unit} label ${i}`).toBe(legacy[i].po);
        expect(ts[i]!.code, `${unit} label ${i}`).toBe(legacy[i].code);
        expect(ts[i]!.sku, `${unit} label ${i}`).toBe(legacy[i].sku);
        // Legacy stores "WH 03"; the TS label appends the operator's date.
        expect(ts[i]!.whLabel, `${unit} label ${i}`).toBe(`${legacy[i].wh} - 06.11.2026`);
      }
    });

    it(`${unit}: Box Summary rows are identical`, () => {
      L.set.UNIT(unit);
      L.set.sWhT(unit);
      L.set.BSALL(false);
      const legacy = L.fns.boxSumData();
      const boxSizes = loadBoxSizes();
      const ts = buildBoxSummary(
        approvedLinesForUnit(batch, "UK", unit),
        (sku) => boxSizes[sku.trim().toUpperCase()] ?? ""
      );
      expect(ts.bySku.map((o) => ({ sku: o.sku, q: o.quantity, box: o.boxSize }))).toEqual(
        legacy.L.map((o: any) => ({ sku: o.sku, q: o.q, box: o.box }))
      );
      expect(ts.byBox.map((o) => ({ box: o.boxSize, units: o.units, skus: o.skus }))).toEqual(
        legacy.B.map((o: any) => ({ box: o.box, units: o.units, skus: o.skus }))
      );
    });
  }
});

describe("EAN-13 encoding matches for every External ID in the PO", () => {
  it("bit strings are identical, including the four UPC-12 promotions", () => {
    const ids = [...new Set(batch.lines.map((l) => l.line.externalId))];
    expect(ids.length).toBe(297);
    let promoted = 0;
    for (const id of ids) {
      const ts = encodeEan13(id);
      expect(ts.bits, id).toBe(L.fns.bcBits(id));
      if (ts.promotedFromUpc12) promoted++;
    }
    // Two DISTINCT 12-digit UPC values exist (827158672428, 691024841726); they appear
    // on 4 PO lines in total because two of them repeat across POs.
    expect(promoted).toBe(2);
  });

  it("UPC-12 values promote to GTIN-13 by prefixing 0", () => {
    const upcLines = batch.lines.filter((l) => l.line.externalIdType === "UPC");
    expect(upcLines).toHaveLength(4);
    for (const l of upcLines) {
      const e = encodeEan13(l.line.externalId);
      expect(l.line.externalId).toHaveLength(12);
      expect(e.promotedFromUpc12).toBe(true);
      expect(e.gtin13).toBe("0" + l.line.externalId);
      expect(e.bits).toBe(L.fns.bcBits(l.line.externalId));
    }
  });
});

describe("the approved-line predicate reproduces rule 11 by construction", () => {
  it("all four chain reports have equal counts for every unit", () => {
    for (const unit of UNITS) {
      const lines = approvedLinesForUnit(batch, "UK", unit);
      expect(buildPacklist(lines)).toHaveLength(lines.length);
      expect(buildTransfer(lines)).toHaveLength(lines.length);
      expect(buildNewFormat(lines, batch.whNumbers, () => [])).toHaveLength(lines.length);
      const labels = buildBarcodeLabels(lines, batch.whNumbers, "06.11.2026");
      expect(labels).toHaveLength(lines.reduce((a, r) => a + r.sendQty, 0));
    }
  });

  it("totals reconcile with the legacy run", () => {
    const legacyRows = L.fns.srows();
    expect(batch.totals.sendUnits).toBe(
      legacyRows.reduce((a: number, r: any) => a + (Number(r.send) || 0), 0)
    );
    expect(batch.totals.expectedUnits).toBe(1980);
    expect(batch.totals.unmappedLines).toBe(0);
    expect(batch.totals.approvedLines).toBe(
      legacyRows.filter((r: any) => isApprovedLineLegacy(r, L.state.PLU)).length
    );
  });
});

function isApprovedLineLegacy(r: any, units: string[]): boolean {
  return !!r[4] && units.includes(String(r[12])) && Number(r.send) > 0;
}
