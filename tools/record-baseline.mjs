/**
 * Records the ORIGINAL dashboard's behaviour over the real 517-line PO fixture.
 * Output: tests/fixtures/baseline-uk-weekly.json  (the golden file)
 *
 * This is the Phase 2 safety net. Nothing may be extracted or refactored until
 * these recordings exist, because they are the only evidence of what the current
 * software actually does.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createLegacy, resetFilters } from "../src/legacy/legacy-harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "..", "tests", "fixtures");
mkdirSync(FIXTURES, { recursive: true });

const L = createLegacy();
const { fns, state } = L;
resetFilters(L.window);

const out = {
  recordedAt: new Date().toISOString(),
  source: "vendor_dashboard (37).html",
  sourceBytes: L.sourceBytes,
  harnessTransformations: L.transformations,
  consoleErrors: L.consoleErrors,
  env: { market: state.MARKET, poType: state.POTYPE },
  defaults: {
    LOWSTK: state.LOWSTK,
    FCV: state.FCV,
    MOSC: state.MOSC,
    PLU: state.PLU,
    MKS: state.MKS,
    BC: state.BC,
    headers: { SHEAD: state.SHEAD, PLH: state.PLH, TRH: state.TRH, NFH: state.NFH, OPH: state.OPH },
  },
  input: {
    poLines: state.R.length,
    poColumns: state.H,
    mappingRows: state.MR.length,
    mappingColumns: state.MH,
    stockEntries: Object.keys(state.STK).length,
    stockAt: state.STKAT,
    stockIsLive: state.STKLIVE,
  },
};

// ---- srows(): the central row assembly -------------------------------------
const rows = fns.srows();
out.srows = {
  count: rows.length,
  // every row, fully: this is the golden record
  all: rows.map((r) => ({
    cells: [...r],
    key: r.key,
    fc: r.fc,
    vendor: r.vendor,
    ws: r.ws,
    we: r.we,
    qr: r.qr,
    auto: r.auto,
    manual: r.manual ?? false,
    fcCut: r.fcCut ?? false,
    send: r.send,
    cut: r.cut,
    qman: r.qman ?? false,
    sales: r.sales,
    mos: r.mos,
    mosSku: r.mosSku,
    unitWas: r.unitWas,
    img: r.img,
  })),
};

// distribution summaries, useful for eyeballing and for assertions
const byStatus = {};
const byFc = {};
for (const r of rows) {
  const st = String(r[12] ?? "");
  byStatus[st] = (byStatus[st] ?? 0) + 1;
  byFc[r.fc] = (byFc[r.fc] ?? 0) + 1;
}
out.srows.byWarehouseStatus = byStatus;
out.srows.byAmazonFc = byFc;
out.srows.totalExpected = rows.reduce((a, r) => a + (+r[5] || 0), 0);
out.srows.totalSend = rows.reduce((a, r) => a + (+r.send || 0), 0);
out.srows.unmappedLines = rows.filter((r) => !r[4]).length;

// ---- fcSummary(): the GBP-30 per-FC minimum --------------------------------
out.fcSummary = fns.fcSummary().map((o) => ({ ...o }));

// ---- whMap(): WH numbering -------------------------------------------------
out.whMap = fns.whMap();

// ---- per-unit report builders ---------------------------------------------
out.units = {};
for (const unit of state.PLU) {
  L.set.UNIT(unit);
  L.set.sWhT(unit);
  const pl = fns.plRows(unit);
  const tr = fns.trRows(unit);
  const nf = fns.nfRows(unit);
  const bc = fns.bcRows(unit);
  out.units[unit] = {
    unitLines: fns.unitLines(unit, "").length,
    packlist: { count: pl.length, rows: pl.map((r) => [...r]) },
    transfer: { count: tr.length, rows: tr.map((r) => [...r]) },
    newFormat: {
      count: nf.length,
      totals: fns.nfTotals(nf),
      rows: nf.map((r) => ({ cells: [...r], first: r.first, fk: r.fk, asin: r.asin, csku: r.csku, ws: r.ws, we: r.we })),
    },
    barcode: { count: bc.length, labels: bc },
    boxSummary: fns.boxSumData(),
  };
}

// ---- pure helpers, pinned over the real data -------------------------------
// mainComp / stockOf / stockInfo across every distinct Correct SKU in the PO
const mapping = fns.smap();
const correctSkus = [...new Set(state.R.map((r) => mapping.get(String(r[3]).trim()) || "").filter(Boolean))].sort();
out.helpers = {
  correctSkuCount: correctSkus.length,
  stockInfo: {},
  mainComp: {},
  stockOf: {},
  isSpecial: {},
};
for (const cs of correctSkus) {
  const parts = cs.split("+").map((x) => x.trim()).filter(Boolean);
  const main = fns.mainComp(parts);
  out.helpers.mainComp[cs] = main;
  out.helpers.stockInfo[cs] = fns.stockInfo(cs);
  for (const p of parts) {
    const up = p.toUpperCase();
    if (!(up in out.helpers.stockOf)) out.helpers.stockOf[up] = fns.stockOf(up);
    if (!(up in out.helpers.isSpecial)) out.helpers.isSpecial[up] = !!state.isSpecial(up);
  }
}

// bcBits over every distinct External ID (incl. the 4 UPC-12 values)
const extIds = [...new Set(state.R.map((r) => String(r[4]).trim()))].sort();
out.helpers.bcBits = {};
for (const id of extIds) out.helpers.bcBits[id] = fns.bcBits(id);
out.helpers.extIdCount = extIds.length;

// pkN / pack parsing
out.helpers.pkN = {};
for (const ch of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "A"]) {
  out.helpers.pkN[ch] = state.pkN(ch);
}

writeFileSync(join(FIXTURES, "baseline-uk-weekly.json"), JSON.stringify(out, null, 1));
console.log("srows                :", out.srows.count);
console.log("total Expected / Send:", out.srows.totalExpected, "/", out.srows.totalSend);
console.log("unmapped lines       :", out.srows.unmappedLines);
console.log("warehouse statuses   :", JSON.stringify(out.srows.byWarehouseStatus));
console.log("fcSummary rows       :", out.fcSummary.length, "cut:", out.fcSummary.filter((o) => o.cut).length);
console.log("whMap                :", JSON.stringify(out.whMap));
for (const [u, d] of Object.entries(out.units)) {
  console.log(
    `unit ${u.padEnd(7)} lines=${String(d.unitLines).padStart(3)} pl=${String(d.packlist.count).padStart(3)} tr=${String(d.transfer.count).padStart(3)} nf=${String(d.newFormat.count).padStart(3)} labels=${String(d.barcode.count).padStart(4)} units=${d.newFormat.totals.units}`
  );
}
console.log("distinct Correct SKUs:", out.helpers.correctSkuCount);
console.log("distinct External IDs:", out.helpers.extIdCount);
console.log("pkN                  :", JSON.stringify(out.helpers.pkN));
console.log("\nwrote tests/fixtures/baseline-uk-weekly.json");
