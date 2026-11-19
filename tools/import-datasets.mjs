/**
 * Imports the UK/DE mapping sheets, box-size data and PO file into Supabase
 * through the AUTHENTICATED API.
 *
 * WHY THROUGH THE API AND NOT STRAIGHT INTO THE DATABASE
 * Writing directly with the service-role key would be shorter and would skip every
 * check the application makes. Going through POST /api/store means this tool is
 * subject to exactly what an operator is subject to: a real sign-in, the role
 * re-read from `app_user`, the same validation, the same idempotency, and the same
 * audit rows written by trigger. It also means there is one import path rather than
 * two that can drift.
 *
 * WHAT IT READS
 * `app/public/seed/*.json` — the real datasets, produced by `npm run seed` from the
 * original dashboard. These files are git-ignored, excluded by `.vercelignore` and
 * stripped from `dist/` by the build, so importing them into Supabase moves them
 * from a developer's disk into the central store WITHOUT ever exposing them as a
 * public asset. That is the point of the exercise.
 *
 * USAGE
 *   SUPABASE_URL=... SUPABASE_ANON_KEY=... \
 *   IMPORT_EMAIL=... IMPORT_PASSWORD=... \
 *   node tools/import-datasets.mjs --url https://<preview> [--bypass <token>] \
 *        [--what all|po|mapping|box] [--market UK|DE] [--dry-run]
 *
 * `--dry-run` reads and validates the files and prints what WOULD be sent, without
 * a single request. Run that first.
 */
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
const Papa = createRequire(import.meta.url)("papaparse");
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_DIR = join(HERE, "..", "app", "public", "seed");

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}
const has = (name) => process.argv.includes(`--${name}`);

const API_URL = arg("url").replace(/\/+$/, "");
const BYPASS = arg("bypass");
const WHAT = arg("what", "all");
const MARKET = arg("market", "").toUpperCase();
const DRY = has("dry-run");
/** An operator's own PO export, instead of the bundled sample. */
const PO_FILE = arg("po-file");
const PO_TYPE = arg("po-type", "Weekly");

const fail = (msg) => {
  console.error(`error: ${msg}`);
  process.exit(2);
};

if (!DRY && !API_URL) fail("--url is required (or pass --dry-run)");
if (!["all", "po", "mapping", "box", "stock"].includes(WHAT)) fail(`--what must be all|po|mapping|box|stock`);
if (MARKET && MARKET !== "UK" && MARKET !== "DE") fail("--market must be UK or DE");

/** Reads a seed file, or returns null when it is absent. */
function seed(name) {
  const p = join(SEED_DIR, `${name}.json`);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

/**
 * What to import. Each entry names the action and the payload shape the server
 * expects, so this file carries no knowledge of the schema.
 */
function plan() {
  const items = [];
  const wantMarket = (m) => !MARKET || MARKET === m;

  if (WHAT === "all" || WHAT === "mapping") {
    for (const m of ["UK", "DE"]) {
      if (!wantMarket(m)) continue;
      const s = seed(`mapping-${m.toLowerCase()}`);
      if (!s) continue;
      items.push({
        label: `${m} mapping sheet`,
        action: "putMappingSheet",
        rows: s.rows.length,
        body: {
          market: m,
          sheet: { filename: s.filename, header: s.header, rows: s.rows },
        },
      });
    }
  }

  if (WHAT === "all" || WHAT === "box") {
    // Box details are UK-only in the source data, as the original dashboard had them.
    if (wantMarket("UK")) {
      const s = seed("box-uk");
      if (s) {
        items.push({
          label: "UK box details",
          action: "putBoxSheet",
          rows: s.rows.length,
          body: {
            market: "UK",
            sheet: { filename: s.filename, header: s.header, rows: s.rows },
          },
        });
      }
    }
  }

  if (WHAT === "all" || WHAT === "stock") {
    for (const m of ["UK", "DE"]) {
      if (!wantMarket(m)) continue;
      const s = seed(`stock-${m.toLowerCase()}`);
      if (!s) continue;
      items.push({
        label: `${m} stock snapshot`,
        action: "putStockSnapshot",
        rows: Object.keys(s.table ?? {}).length,
        body: {
          market: m,
          table: s.table,
          // The extract's own as-at label, not now: these figures were true when
          // they were queried, and `isLive` false says they are a snapshot rather
          // than a live read. Presenting them as live would be a lie the stock-age
          // display would then repeat.
          at: s.at,
          isLive: false,
          note: `imported extract (${s.at})`,
        },
      });
    }
  }

  if (WHAT === "all" || WHAT === "po") {
    // An explicit --po-file wins over the bundled sample: this is the real path an
    // operator's own Amazon export takes.
    if (PO_FILE) {
      if (!existsSync(PO_FILE)) fail(`--po-file not found: ${PO_FILE}`);
      const text = readFileSync(PO_FILE, "utf8").replace(/^﻿/, "");
      const parsedCsv = Papa.parse(text.trim(), { skipEmptyLines: true });
      if (parsedCsv.errors?.length) {
        const first = parsedCsv.errors[0];
        fail(`CSV parse error at row ${first.row}: ${first.message}`);
      }
      const rows = parsedCsv.data.map((r) => r.map((c) => String(c ?? "")));
      if (rows.length < 2) fail(`${PO_FILE} has no data rows.`);
      items.push({
        label: `PO from file`,
        action: "putBatch",
        rows: rows.length,
        body: {
          market: MARKET || "UK",
          poType: PO_TYPE,
          filename: PO_FILE.split(/[\/]/).pop(),
          header: rows[0],
          rows,
        },
      });
    } else if (wantMarket("UK")) {
      const s = seed("po-uk-weekly");
      if (s) {
        items.push({
          label: "UK Weekly PO",
          action: "putBatch",
          rows: s.rows.length,
          body: {
            market: "UK",
            poType: "Weekly",
            filename: s.filename,
            header: s.header,
            rows: s.rows,
          },
        });
      }
    }
  }

  return items;
}

/** Signs in as a real member of staff. The JWT is never printed. */
async function signIn() {
  const url = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  const anon = process.env.SUPABASE_ANON_KEY ?? "";
  const email = process.env.IMPORT_EMAIL ?? "";
  const password = process.env.IMPORT_PASSWORD ?? "";
  const missing = [
    !url && "SUPABASE_URL",
    !anon && "SUPABASE_ANON_KEY",
    !email && "IMPORT_EMAIL",
    !password && "IMPORT_PASSWORD",
  ].filter(Boolean);
  if (missing.length) fail(`missing environment: ${missing.join(", ")}`);

  const r = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const b = await r.json();
  if (!b.access_token) {
    fail(`sign-in failed (HTTP ${r.status}): ${b.error_description ?? b.msg ?? "no token"}`);
  }
  console.log(`signed in as ${email}`);
  return b.access_token;
}

async function send(token, item) {
  const headers = {
    "content-type": "application/json",
    Authorization: `Bearer ${token}`,
    ...(BYPASS ? { "x-vercel-protection-bypass": BYPASS } : {}),
  };
  const started = Date.now();
  const res = await fetch(`${API_URL}/api/store`, {
    method: "POST",
    headers,
    body: JSON.stringify({ action: item.action, ...item.body }),
  });
  const ms = Date.now() - started;
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* handled by the status check */
  }
  return { ok: res.ok, status: res.status, body, ms };
}

// ---------------------------------------------------------------------------

const items = plan();
if (items.length === 0) {
  fail(
    `nothing to import. Expected files in ${SEED_DIR}. ` +
      `Run \`npm run seed\` to produce them.`
  );
}

const bytes = (o) => Buffer.byteLength(JSON.stringify(o));

console.log(`\n${DRY ? "DRY RUN — nothing will be sent" : `target ${API_URL}`}`);
console.log("plan:");
for (const it of items) {
  console.log(
    `  ${it.label.padEnd(20)} ${it.action.padEnd(17)} ` +
      `${String(it.rows).padStart(6)} rows  ${(bytes(it.body) / 1024).toFixed(0)} KB`
  );
}

// Vercel caps a request body. Say so before sending rather than after failing.
const TOO_BIG = 4 * 1024 * 1024;
for (const it of items) {
  if (bytes(it.body) > TOO_BIG) {
    fail(
      `${it.label} is ${(bytes(it.body) / 1024 / 1024).toFixed(1)} MB, over the ~4.5 MB ` +
        `request limit. It needs chunking before it can be imported this way.`
    );
  }
}

if (DRY) {
  console.log("\ndry run complete; no request was made.");
  process.exit(0);
}

const token = await signIn();
let failures = 0;

for (const it of items) {
  const r = await send(token, it);
  if (r.ok) {
    const extra = [
      r.body.reused === true ? "already imported, reused" : null,
      r.body.lineCount !== undefined ? `${r.body.lineCount} lines` : null,
      r.body.rowCount !== undefined ? `${r.body.rowCount} rows` : null,
      r.body.batchId ? `batch ${r.body.batchId}` : null,
      r.body.sheetId ? `sheet ${r.body.sheetId}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(`  OK      ${it.label} (${r.ms} ms)${extra ? ` — ${extra}` : ""}`);
  } else {
    failures++;
    console.log(`  FAILED  ${it.label} — HTTP ${r.status}: ${r.body.error ?? "(no message)"}`);
  }
}

console.log(
  failures === 0
    ? `\nimported ${items.length} dataset(s). Nothing was written to a public asset.`
    : `\n${failures} of ${items.length} dataset(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
