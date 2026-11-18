/**
 * LEGACY BASELINE HARNESS
 * =======================
 * Runs the ORIGINAL `vendor_dashboard (37).html` inside jsdom so its real business
 * logic can be executed and recorded. This is the reference implementation that the
 * new TypeScript domain code is characterised against.
 *
 * WHY THIS EXISTS
 * The Phase 1 audit read the dashboard statically; it was never executed. Every
 * behavioural claim in that audit is therefore a static-analysis conclusion. This
 * harness is what turns those claims into recorded facts, and it is what makes it
 * safe to move logic out of the original file without silently changing it.
 *
 * WHAT IT DOES NOT DO
 * It does not modify the source HTML. The file on disk is read once, as text, and
 * never written. Three transformations are applied to the IN-MEMORY COPY only, and
 * each is listed in `transformations` on the returned object so that any test can
 * assert what was changed:
 *
 *   1. The six CDN <script src> tags are removed and replaced by local stubs.
 *      jsdom does not fetch remote scripts, and we must not depend on the network
 *      for a test suite. `Papa` is the REAL papaparse 5.4.1 -- the same version the
 *      dashboard loads from its CDN -- so parsing fidelity is preserved exactly.
 *      XLSX / jsPDF / JsBarcode / JSZip are stubs; the code paths that need them
 *      (xlsx upload, PDF rendering, ZIP building) are out of scope for logic
 *      characterisation and are reported as NOT RUN rather than faked.
 *
 *   2. An accessor shim is APPENDED to the end of the inline script. The dashboard's
 *      top-level `let`/`const` bindings live in the script's lexical scope and are
 *      not reachable as window properties, so the shim exposes them. It only reads
 *      and writes existing bindings; it defines no business logic.
 *
 *   3. Nothing else. No business logic is patched, reordered or corrected.
 */
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import Papa from "papaparse";

export const SOURCE_HTML =
  process.env.VD_SOURCE_HTML ??
  "C:\\Users\\LED 222\\Downloads\\vendor_dashboard (37).html";

/** Top-level function declarations in the dashboard script that we exercise. */
const FUNCTIONS = [
  // mapping + SKU decomposition
  "smap", "mainComp", "compPieces", "needSkus", "boxMap", "boxImg", "imgCands",
  // stock + warehouse selection
  "stockOf", "stockInfo", "whMap", "fcCode",
  // row assembly + filtering
  "srows", "sfiltered", "filtered", "unitLines", "mosApply",
  // per-FC minimum value
  "fcSummary",
  // report builders
  "plRows", "trRows", "nfRows", "nfTotals", "bcRows", "bcBits", "bcDateStr",
  "boxSumData", "nfHtml", "opRows",
  // loaders / market switching
  "load", "mload", "mkSwitch", "setMarket", "setPtype",
  "loadEditForMarket", "mapDefault", "boxDefault",
  // small helpers worth pinning
  "pad2", "dmy2iso", "iso2dmy", "curFc", "withFc", "fcsOf", "unitMatch",
];

/** Top-level `let`/`const` bindings we read and/or control. */
const READABLE = [
  "H", "R", "MH", "MR", "STK", "STKLIVE", "STKAT", "LOWSTK", "FCV", "OVR", "QOVR",
  "MOSC", "FCCUT", "MARKET", "POTYPE", "PLU", "MKS", "SALES", "UNIT", "sWhT", "sSt",
  "BSALL", "MERGES", "BC", "SHEAD", "PLH", "TRH", "NFH", "OPH", "INIT", "MAP0",
  "MAP_DE", "BOX0", "STOCK0", "STOCK_DE0", "SALES0", "isSpecial", "pkN", "MLIM",
];

/** Bindings declared with `let`, so assignable. */
const WRITABLE = [
  "STK", "STKLIVE", "STKAT", "LOWSTK", "FCV", "OVR", "QOVR", "MOSC", "FCCUT",
  "MARKET", "POTYPE", "SALES", "UNIT", "sWhT", "sSt", "BSALL", "H", "R", "MH", "MR",
];

function buildShim() {
  // Lexical bindings cannot be looked up by string, so each name is referenced
  // literally and guarded with `typeof` so a renamed/absent binding yields
  // undefined instead of a ReferenceError that would kill the whole script.
  const fns = FUNCTIONS.map(
    (n) => `    ${n}: (typeof ${n} !== "undefined" ? ${n} : undefined),`
  ).join("\n");
  const gets = READABLE.map(
    (n) => `    get ${n}() { return typeof ${n} !== "undefined" ? ${n} : undefined; },`
  ).join("\n");
  const sets = WRITABLE.map((n) => `    ${n}: function (v) { ${n} = v; },`).join("\n");
  return `
/* ---- characterisation accessor shim (appended by legacy-harness.mjs) ---- */
window.__legacy = {
  fns: {
${fns}
  },
  state: {
${gets}
  },
  set: {
${sets}
  }
};
window.__legacyReady = true;
`;
}

const STUBS = `
/* ---- local stand-ins for the six CDN libraries (appended by legacy-harness.mjs) ---- */
window.__stubCalls = [];
function __notImplemented(lib) {
  return function () {
    window.__stubCalls.push(lib);
    throw new Error("STUB:" + lib + " is not implemented in the characterisation harness");
  };
}
/* Papa is injected as the real papaparse by the harness before this runs. */
window.XLSX = { read: __notImplemented("XLSX.read"), utils: { sheet_to_json: __notImplemented("XLSX.utils.sheet_to_json"), book_new: __notImplemented("XLSX.utils.book_new"), json_to_sheet: __notImplemented("XLSX.utils.json_to_sheet"), book_append_sheet: __notImplemented("XLSX.utils.book_append_sheet"), aoa_to_sheet: __notImplemented("XLSX.utils.aoa_to_sheet") }, writeFile: __notImplemented("XLSX.writeFile"), write: __notImplemented("XLSX.write") };
window.jspdf = { jsPDF: __notImplemented("jsPDF") };
window.jsPDF = window.jspdf.jsPDF;
window.JsBarcode = __notImplemented("JsBarcode");
window.JSZip = __notImplemented("JSZip");
`;

/**
 * Boots the original dashboard in jsdom.
 * @returns {{window: object, fns: object, state: object, set: object, dom: object,
 *            transformations: string[], consoleErrors: string[]}}
 */
export function createLegacy({ silent = true } = {}) {
  const original = readFileSync(SOURCE_HTML, "utf8");
  const transformations = [];

  // (1) remove CDN script tags
  let html = original.replace(
    /<script src="https:\/\/cdnjs\.cloudflare\.com[^"]*"><\/script>/g,
    () => {
      transformations.push("removed one CDN <script src> tag");
      return "";
    }
  );

  // (2) inject stubs + shim around the inline script
  const openIdx = html.indexOf("<script>");
  if (openIdx < 0) throw new Error("legacy harness: inline <script> not found");
  const closeIdx = html.lastIndexOf("</script>");
  if (closeIdx < 0) throw new Error("legacy harness: inline </script> not found");

  html =
    html.slice(0, openIdx) +
    "<script>" +
    STUBS +
    html.slice(openIdx + "<script>".length, closeIdx) +
    buildShim() +
    html.slice(closeIdx);
  transformations.push("prepended CDN library stubs to the inline script");
  transformations.push("appended the accessor shim to the inline script");

  const consoleErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => consoleErrors.push(String(e.message ?? e)));
  virtualConsole.on("error", (...a) => consoleErrors.push(a.map(String).join(" ")));
  if (!silent) virtualConsole.sendTo(console);

  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://localhost/vendor-dashboard",
    pretendToBeVisual: true,
    virtualConsole,
  });
  const { window } = dom;

  // Papa must be the REAL library, and must exist before the inline script runs.
  window.Papa = Papa;

  // Execute the inline script ourselves so we control ordering and can give it
  // the real Papa. `runScripts: "outside-only"` means jsdom parsed the document
  // but did not run page scripts.
  const scripts = [...window.document.querySelectorAll("script")];
  const inline = scripts.filter((s) => !s.src && s.textContent.trim().length > 0);
  if (inline.length !== 1) {
    throw new Error(`legacy harness: expected 1 inline script, found ${inline.length}`);
  }
  window.eval(inline[0].textContent);

  if (!window.__legacyReady) {
    throw new Error(
      "legacy harness: shim did not install -- the dashboard script threw before the end. " +
        "Errors: " + consoleErrors.join(" | ")
    );
  }

  return {
    window,
    dom,
    fns: window.__legacy.fns,
    state: window.__legacy.state,
    set: window.__legacy.set,
    transformations,
    consoleErrors,
    sourceBytes: Buffer.byteLength(original),
  };
}

/** Sets the value of a filter <input>/<select> the way the dashboard reads it. */
export function setFilter(window, id, value) {
  const el = window.document.getElementById(id);
  if (!el) throw new Error(`setFilter: #${id} not found`);
  el.value = value;
  return el;
}

/** Resets every filter the row/report builders read, so runs are independent. */
export function resetFilters(window) {
  for (const id of ["q", "fPO", "fWH", "sq", "sPO", "sFcF", "mq"]) {
    const el = window.document.getElementById(id);
    if (el) el.value = "";
  }
}
