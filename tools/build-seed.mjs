/**
 * Builds the app's seed data from the datasets embedded in the original dashboard.
 *
 * WHY: `vendor_dashboard (37).html` ships with real data baked in, so it opens with
 * 517 PO lines already on screen. The React app starts from empty storage, which made
 * it look broken ("no data showing"). This writes the same datasets into
 * app/public/seed/ as static files, which the app loads on first run.
 *
 * They are loaded LAZILY as separate assets, so they stay out of the JS bundle.
 * Operators can still upload their own files, which replace the seed.
 *
 * The source HTML is READ ONLY. Nothing here writes to it.
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const OUT = join(ROOT, "app", "public", "seed");

const SOURCE_HTML =
  process.env.VD_SOURCE_HTML ??
  "C:\\Users\\LED 222\\Downloads\\vendor_dashboard (37).html";

const BACKSLASH = String.fromCharCode(92);

function grabObjectLiteral(html, name) {
  const needle = "const " + name + "={";
  const start = html.indexOf(needle);
  if (start < 0) return null;
  let i = start + needle.length - 1;
  let depth = 0;
  let quote = null;
  let j = i;
  for (; j < html.length; j++) {
    const c = html[j];
    if (quote) {
      if (c === BACKSLASH) { j++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) { j++; break; } }
  }
  return JSON.parse(html.slice(i, j));
}

/** Header + data rows, blank rows dropped, every value as text. */
function sheet(obj) {
  const header = obj.rows[0].map((h) => String(h ?? "").replace(/^\uFEFF/, "").trim());
  const rows = obj.rows
    .slice(1)
    .filter((r) => r.length > 1 || (r[0] ?? "") !== "")
    .map((r) => r.map((c) => String(c ?? "")));
  return { header, rows };
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const html = readFileSync(SOURCE_HTML, "utf8");
const manifest = { generatedAt: new Date().toISOString(), source: "vendor_dashboard (37).html", files: {} };

function emit(name, payload) {
  const text = JSON.stringify(payload);
  writeFileSync(join(OUT, `${name}.json`), text);
  manifest.files[name] = Math.round(Buffer.byteLength(text) / 1024) + " KB";
  return text;
}

// --- PO: the real 517-line UK Weekly purchase order -------------------------
{
  const init = grabObjectLiteral(html, "INIT");
  const { header, rows } = sheet(init);
  emit("po-uk-weekly", {
    filename: init.name,
    header,
    // The adapter stores the raw matrix with the header first.
    rows: [header, ...rows],
    lineCount: rows.length,
  });
  console.log(`po-uk-weekly    ${rows.length} lines x ${header.length} cols`);
}

// --- mapping sheets ---------------------------------------------------------
for (const [name, constant] of [["mapping-uk", "MAP0"], ["mapping-de", "MAP_DE"]]) {
  const obj = grabObjectLiteral(html, constant);
  const { header, rows } = sheet(obj);
  emit(name, { filename: obj.name, header, rows });
  console.log(`${name.padEnd(15)} ${rows.length} rows`);
}

// --- box details ------------------------------------------------------------
{
  const obj = grabObjectLiteral(html, "BOX0");
  const { header, rows } = sheet(obj);
  emit("box-uk", { filename: obj.name, header, rows });
  console.log(`box-uk          ${rows.length} rows`);
}

// --- stock snapshots --------------------------------------------------------
for (const [name, constant] of [["stock-uk", "STOCK0"], ["stock-de", "STOCK_DE0"]]) {
  const obj = grabObjectLiteral(html, constant);
  emit(name, { at: obj.at, table: obj.map });
  console.log(`${name.padEnd(15)} ${Object.keys(obj.map).length} SKUs (${obj.at})`);
}

writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("\nwrote app/public/seed/ :");
for (const [k, v] of Object.entries(manifest.files)) console.log(`  ${k.padEnd(16)} ${v}`);
