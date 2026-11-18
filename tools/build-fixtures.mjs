/**
 * Extracts the real business datasets that `vendor_dashboard (37).html` ships inline,
 * and writes them to tests/fixtures/ as JSON.
 *
 * Why: the original dashboard embeds a real 517-line UK PO, the 5,750-row UK mapping,
 * the DE mapping, 1,402 box-detail rows and two stock snapshots. Those are the only
 * realistic fixtures available (the separately supplied CSV is 13 lines), and they match
 * the performance target in the requirements PDF (~500 PO lines x ~6,000 mapping rows).
 *
 * The source HTML is READ ONLY. Nothing here writes to it.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FIXTURES = join(ROOT, "tests", "fixtures");

const SOURCE_HTML =
  process.env.VD_SOURCE_HTML ??
  "C:\\Users\\LED 222\\Downloads\\vendor_dashboard (37).html";
const SOURCE_CSV =
  process.env.VD_SOURCE_CSV ??
  "C:\\Users\\LED 222\\Downloads\\EditLineItems (56).csv";

const BACKSLASH = String.fromCharCode(92);

/** Brace-matched extraction of `const <name>={...}` that respects string literals. */
function grabObjectLiteral(html, name) {
  const needle = "const " + name + "={";
  const start = html.indexOf(needle);
  if (start < 0) return null;
  let i = start + needle.length - 1; // sit on the '{'
  let depth = 0;
  let quote = null;
  let j = i;
  for (; j < html.length; j++) {
    const c = html[j];
    if (quote) {
      if (c === BACKSLASH) {
        j++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        j++;
        break;
      }
    }
  }
  const text = html.slice(i, j);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`fixture ${name}: embedded literal is not JSON: ${err.message}`);
  }
}

function sheetToRecords(rows) {
  const header = rows[0].map((h) => String(h).replace(/^\uFEFF/, "").trim());
  const data = rows.slice(1).filter((r) => r.length > 1 || (r[0] ?? "") !== "");
  return { header, rows: data };
}

mkdirSync(FIXTURES, { recursive: true });
const html = readFileSync(SOURCE_HTML, "utf8");

const manifest = { generatedFrom: {}, fixtures: {} };
manifest.generatedFrom.html = SOURCE_HTML;
manifest.generatedFrom.htmlBytes = Buffer.byteLength(html);
manifest.generatedFrom.csv = SOURCE_CSV;

// --- datasets embedded in the HTML -----------------------------------------
const EMBEDDED = [
  ["po-uk-weekly", "INIT", "Real UK Weekly PO, 517 lines"],
  ["mapping-uk", "MAP0", "UK Whole Mapping sheet"],
  ["mapping-de", "MAP_DE", "DE Whole Mapping sheet"],
  ["box-details", "BOX0", "Box Details / All Listings Details"],
];

for (const [slug, constName, note] of EMBEDDED) {
  const obj = grabObjectLiteral(html, constName);
  if (!obj) throw new Error(`fixture ${slug}: const ${constName} not found in source HTML`);
  const { header, rows } = sheetToRecords(obj.rows);
  const payload = { note, sourceConstant: constName, name: obj.name ?? null, header, rows };
  writeFileSync(join(FIXTURES, `${slug}.json`), JSON.stringify(payload));
  manifest.fixtures[slug] = { constant: constName, columns: header.length, rows: rows.length };
  console.log(`${slug.padEnd(16)} <- ${constName.padEnd(8)} ${rows.length} rows x ${header.length} cols`);
}

// --- stock + sales snapshots (map/object shaped, not row shaped) ------------
for (const [slug, constName, note] of [
  ["stock-uk", "STOCK0", "UK stock snapshot: SKU -> [F2&F3, Unit 3, Unit 4, Unit 18]"],
  ["stock-de", "STOCK_DE0", "DE stock snapshot: SKU -> [Duisburg, Trossingen S, Trossingen K, n/a]"],
  ["sales-30d", "SALES0", "30-day seller + vendor sales snapshot"],
]) {
  const obj = grabObjectLiteral(html, constName);
  if (!obj) throw new Error(`fixture ${slug}: const ${constName} not found in source HTML`);
  writeFileSync(join(FIXTURES, `${slug}.json`), JSON.stringify({ note, sourceConstant: constName, ...obj }));
  const n = obj.map ? Object.keys(obj.map).length : Object.keys(obj.seller ?? {}).length;
  manifest.fixtures[slug] = { constant: constName, at: obj.at ?? null, entries: n };
  console.log(`${slug.padEnd(16)} <- ${constName.padEnd(8)} ${n} entries (at: ${obj.at ?? "-"})`);
}

// --- the separately supplied DE/EUR CSV ------------------------------------
const csvText = readFileSync(SOURCE_CSV, "utf8");
writeFileSync(join(FIXTURES, "po-de-supplied.csv"), csvText);
manifest.fixtures["po-de-supplied"] = {
  source: "EditLineItems (56).csv",
  bytes: Buffer.byteLength(csvText),
  note: "13 lines, 2 POs, EUR, Polish Amazon FCs. Copied verbatim for parser tests.",
};
console.log(`${"po-de-supplied".padEnd(16)} <- CSV      ${Buffer.byteLength(csvText)} bytes (verbatim copy)`);

writeFileSync(join(FIXTURES, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("\nwrote tests/fixtures/manifest.json");
