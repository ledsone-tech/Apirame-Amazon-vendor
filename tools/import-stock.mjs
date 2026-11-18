/**
 * Imports a live stock extract into the app's seed data.
 *
 * WHY THIS IS A TOOL AND NOT A FEATURE
 * The Ledsone MCP is a claude.ai connector: it is reachable from a Claude session,
 * not from a browser or a Vercel function (see docs/mcp-integration-plan.md, item I3).
 * So the live query is run in a Claude session and its result imported here, until the
 * server-side `/api/stock/refresh` function is approved and deployed. The app already
 * calls that endpoint when it exists, so nothing in the UI changes when it lands.
 *
 * INPUT  a file in the compact form the query returns:
 *          SKU:f2f3:unit3:unit4:unit18,SKU:...
 * OUTPUT app/public/seed/stock-<market>.json
 *
 * Usage:
 *   node tools/import-stock.mjs <file> --market UK --at "18 Nov 2026 12:27"
 *
 * The query that produces the input is in docs/mcp-integration-plan.md and uses the
 * index-friendly shape measured in Phase 2 (21.6 ms rather than 119.9 ms). It is a
 * SELECT: inventory access is read-only and the dashboard never writes stock.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "..", "app", "public", "seed");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error("usage: node tools/import-stock.mjs <file> [--market UK] [--at '<label>']");
  process.exit(2);
}
if (!existsSync(file)) {
  console.error(`error: ${file} does not exist`);
  process.exit(2);
}

const market = String(arg("market", "UK")).toUpperCase();
if (market !== "UK" && market !== "DE") {
  console.error(`error: --market must be UK or DE, got ${market}`);
  process.exit(2);
}
const at = arg("at", new Date().toISOString().slice(0, 16).replace("T", " "));

const merge = process.argv.includes("--merge");
const raw = readFileSync(file, "utf8").trim();
const table = {};
let skipped = 0;
const anomalies = [];

for (const item of raw.split(",")) {
  const part = item.trim();
  if (!part) continue;
  const [sku, ...nums] = part.split(":");
  const key = String(sku ?? "").trim().toUpperCase();
  if (!key) {
    skipped++;
    continue;
  }
  if (nums.length !== 4) {
    anomalies.push(`${key}: expected 4 warehouse values, got ${nums.length}`);
    skipped++;
    continue;
  }
  const slots = nums.map((n) => {
    const v = Number(n);
    return Number.isFinite(v) ? v : 0;
  });
  if (key in table) anomalies.push(`${key}: duplicate, last value wins`);
  table[key] = slots;
}

const skus = Object.keys(table);
if (!skus.length) {
  console.error("error: no stock rows parsed. Expected 'SKU:a:b:c:d,SKU:...'");
  process.exit(1);
}

// Negative quantities occur in the real data; the domain floors them at 0 when
// deciding, but they are preserved here so the figure on screen matches the database.
const negatives = skus.filter((s) => table[s].some((n) => n < 0)).length;
const allZero = skus.filter((s) => table[s].every((n) => n === 0)).length;

const outFile = join(OUT_DIR, `stock-${market.toLowerCase()}.json`);
const previous = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : null;

// --merge keeps SKUs already in the file and adds/updates the ones in this extract,
// so a top-up for a newly uploaded PO does not discard the existing stock.
const merged = merge && previous?.table ? { ...previous.table, ...table } : table;

// Labelled as an IMPORT, not "live": the figures were queried from Ledsone at this
// moment, but the app cannot refresh them until /api/stock/refresh exists, so
// calling them live would overstate what the operator is looking at.
writeFileSync(outFile, JSON.stringify({ at: `${at} (imported from Ledsone)`, table: merged }));

console.log(`market          ${market}`);
console.log(`as at           ${at}`);
console.log(`SKUs in extract ${skus.length}${skipped ? ` (${skipped} skipped)` : ""}`);
console.log(`SKUs in file    ${Object.keys(merged).length}${merge ? " (merged)" : ""}`);
console.log(`  all-zero      ${allZero}`);
console.log(`  any negative  ${negatives}`);
if (previous) {
  const before = Object.keys(previous.table ?? {}).length;
  console.log(`replaced        ${before} SKUs from "${previous.at}"`);
}
if (anomalies.length) {
  console.log(`\nanomalies (${anomalies.length}):`);
  for (const a of anomalies.slice(0, 10)) console.log(`  ${a}`);
}
console.log(`\nwrote ${outFile}`);
