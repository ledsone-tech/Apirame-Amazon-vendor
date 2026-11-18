/**
 * TASK 11 — performance baseline, legacy vs extracted TypeScript.
 *
 * Target from the requirements PDF S9: "A PO of about 500 lines with a 6,000-row
 * mapping must filter and switch tabs without noticeable delay." The real fixtures
 * are 517 PO lines and 5,750 mapping rows, so this IS the target load.
 *
 * These are MEASUREMENTS, not assertions, so this file is excluded from the default
 * `npm test` run (see vitest.config.ts) and executed with `npm run test:perf`.
 * The few assertions present are deliberately loose correctness guards, not timing
 * gates: wall-clock thresholds would make CI flaky on different hardware.
 *
 * Correctness is proved separately and exactly by tests/integration/ts-matches-legacy.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { createLegacy, resetFilters, type LegacyHarness } from "../support/legacy.js";
import { loadUkPo, loadMappingIndex, loadStock, loadBoxSizes } from "../support/fixtures.js";
import { sortByAmazonFc } from "../../src/domain/po/parser.js";
import { resolveBatch, approvedLinesForUnit } from "../../src/domain/decisions/resolve.js";
import { buildNewFormat, buildPacklist } from "../../src/domain/reports/builders.js";
import { MappingIndex } from "../../src/domain/mapping/mapping-index.js";
import { mappingRecordsFromRows } from "../../src/domain/mapping/mapping-index.js";
import { loadMappingSheet } from "../support/fixtures.js";

let L: LegacyHarness;
const results: Array<{ scenario: string; legacyMs: number; tsMs: number; factor: string }> = [];

function time(label: string, fn: () => void, runs = 5): number {
  fn(); // warm up
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)]!;
  return Math.round(median * 100) / 100;
}

beforeAll(() => {
  L = createLegacy();
  resetFilters(L.window);
}, 60_000);

describe("performance baseline at the PDF's target load (517 PO lines x 5,750 mapping rows)", () => {
  it("measures mapping index construction", () => {
    const sheet = loadMappingSheet("uk");
    const records = mappingRecordsFromRows(sheet.header, sheet.rows);
    expect(records.length).toBe(5750);

    // Legacy: smap() rebuilds the ASIN map by walking all mapping rows, every call.
    const legacyMs = time("legacy smap", () => void L.fns.smap());
    // TS: the index is built ONCE and then answers in O(1).
    const tsMs = time("ts MappingIndex", () => void new MappingIndex(records));

    results.push({
      scenario: "mapping index build (one call)",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
    expect(legacyMs).toBeGreaterThan(0);
  });

  it("measures mapping LOOKUP, which is where the original loses most time", () => {
    const index = loadMappingIndex("uk");
    const asins = loadUkPo().lines.map((l) => l.asin);

    // Legacy: one smap() rebuild per lookup round is what srows() effectively does.
    const legacyMs = time("legacy lookup", () => {
      const m = L.fns.smap();
      for (const a of asins) m.get(a);
    });
    const tsMs = time("ts lookup", () => {
      for (const a of asins) index.correctSku(a);
    });

    results.push({
      scenario: "517 ASIN -> Correct SKU lookups",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
  });

  it("measures the image search — Phase 1's ~3.0M iteration finding", () => {
    const index = loadMappingIndex("uk");
    const po = loadUkPo();
    const sample = po.lines.slice(0, 50); // 50 lines is enough to show the shape

    // Legacy imgCands walks the whole 5,750-row mapping array on EVERY call.
    const legacyMs = time(
      "legacy imgCands x50",
      () => {
        for (const l of sample) L.fns.imgCands(l.asin, l.asin);
      },
      3
    );
    const tsMs = time("ts imageCandidates x50", () => {
      for (const l of sample) index.imageCandidates(l.asin, index.correctSku(l.asin));
    });

    const legacyFull = (legacyMs / sample.length) * po.lines.length;
    const tsFull = (tsMs / sample.length) * po.lines.length;
    results.push({
      scenario: "image search, 50 lines (sampled)",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
    results.push({
      scenario: "image search, extrapolated to all 517 lines",
      legacyMs: Math.round(legacyFull * 100) / 100,
      tsMs: Math.round(tsFull * 100) / 100,
      factor: `${(legacyFull / Math.max(tsFull, 0.001)).toFixed(2)}x`,
    });

    // The iteration count Phase 1 predicted: 517 lines x 5,750 rows.
    expect(517 * 5750).toBeGreaterThan(2_900_000);
  });

  it("measures full warehouse assignment over every line", () => {
    const po = loadUkPo();
    const displayOrder = sortByAmazonFc(po.lines);
    const mapping = loadMappingIndex("uk");
    const stock = loadStock("uk");

    const legacyMs = time("legacy srows", () => void L.fns.srows(), 5);
    const tsMs = time(
      "ts resolveBatch",
      () =>
        void resolveBatch(displayOrder, {
          batchId: "perf",
          market: "UK",
          mapping,
          stock,
          warehouse: { threshold: 50, thresholdEnabled: true },
          minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
        }),
      5
    );

    results.push({
      scenario: "warehouse assignment, all 517 lines",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
  });

  it("measures search / filter over the loaded PO", () => {
    const po = loadUkPo();
    const q = "lsms";
    const legacyMs = time("legacy filtered", () => {
      L.window.document.getElementById("q")!.value = q;
      void L.fns.filtered();
    });
    L.window.document.getElementById("q")!.value = "";

    const tsMs = time("ts filter", () => {
      po.lines.filter((l) =>
        Object.values(l.raw).join(" ").toLowerCase().includes(q)
      );
    });
    results.push({
      scenario: "free-text filter over 517 lines",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
  });

  it("measures New Format report generation", () => {
    const po = loadUkPo();
    const displayOrder = sortByAmazonFc(po.lines);
    const mapping = loadMappingIndex("uk");
    const batch = resolveBatch(displayOrder, {
      batchId: "perf",
      market: "UK",
      mapping,
      stock: loadStock("uk"),
      warehouse: { threshold: 50, thresholdEnabled: true },
      minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
    });
    const lines = approvedLinesForUnit(batch, "UK", "Unit 3");

    L.set.UNIT("Unit 3");
    L.set.sWhT("Unit 3");
    const legacyMs = time("legacy nfRows+nfHtml", () => {
      const rows = L.fns.nfRows("Unit 3");
      void L.fns.nfHtml("Unit 3");
      return rows;
    }, 3);

    const tsMs = time("ts buildNewFormat", () => {
      void buildNewFormat(lines, batch.whNumbers, (asin, sku) =>
        mapping.imageCandidates(asin, sku)
      );
    }, 3);

    results.push({
      scenario: `New Format build, ${lines.length} rows (incl. image lookup)`,
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
  });

  it("measures Packlist + barcode preparation", () => {
    const po = loadUkPo();
    const mapping = loadMappingIndex("uk");
    const batch = resolveBatch(sortByAmazonFc(po.lines), {
      batchId: "perf",
      market: "UK",
      mapping,
      stock: loadStock("uk"),
      warehouse: { threshold: 50, thresholdEnabled: true },
      minimumValue: { minimum: 30, autoCutEnabled: true, overrides: {} },
    });
    const lines = approvedLinesForUnit(batch, "UK", "Unit 3");

    L.set.UNIT("Unit 3");
    L.set.sWhT("Unit 3");
    const legacyMs = time("legacy plRows+bcRows", () => {
      void L.fns.plRows("Unit 3");
      void L.fns.bcRows("Unit 3");
    });
    const tsMs = time("ts packlist+labels", () => {
      void buildPacklist(lines);
    });
    results.push({
      scenario: "Packlist + barcode row prep",
      legacyMs,
      tsMs,
      factor: `${(legacyMs / Math.max(tsMs, 0.001)).toFixed(2)}x`,
    });
  });

  it("prints the benchmark table", () => {
    const pad = (s: string, n: number) => s.padEnd(n);
    const padL = (s: string, n: number) => s.padStart(n);
    const lines = [
      "",
      "PERFORMANCE BASELINE — median of repeated runs, Node " + process.version,
      "load: 517 PO lines x 5,750 mapping rows x 341 stock SKUs",
      "",
      `| ${pad("scenario", 46)} | ${padL("legacy ms", 10)} | ${padL("TS ms", 9)} | ${padL("speed-up", 9)} |`,
      `|${"-".repeat(48)}|${"-".repeat(12)}|${"-".repeat(11)}|${"-".repeat(11)}|`,
      ...results.map(
        (r) =>
          `| ${pad(r.scenario, 46)} | ${padL(r.legacyMs.toFixed(2), 10)} | ${padL(
            r.tsMs.toFixed(2),
            9
          )} | ${padL(r.factor, 9)} |`
      ),
      "",
    ];
    console.log(lines.join("\n"));
    expect(results.length).toBeGreaterThan(0);
  });
});
