# Phase 2 — Function Inventory

| | |
|---|---|
| **Source** | `vendor_dashboard (37).html` (read only, never modified). Line numbers refer to `evidence/06_vendor_dashboard37_code_only.js` |
| **Method** | The original script is now **executed** in jsdom by `src/legacy/legacy-harness.mjs`, so behaviour below is observed, not inferred. Phase 1's audit was static only |
| **Status** | Complete for the 42 functions on the business path. 30 of the 72 declared functions are pure DOM rendering and are listed in §4 as out of scope |
| **Evidence** | 276 passing tests; `tests/fixtures/baseline-uk-weekly.json` is the golden record |
| **Next step** | `docs/phase3-implementation-plan.md` step 1 |

---

## 1. How the harness reaches these functions

The dashboard's script is a classic (non-module) script, so its top-level `function`
declarations become globals, while its `let`/`const` bindings stay in script scope.
`legacy-harness.mjs` therefore appends an accessor shim exposing both. Three
transformations are applied **to an in-memory copy only**, and each is asserted by test:

1. the six CDN `<script src>` tags are removed and replaced with local stubs;
   `Papa` is the **real papaparse 5.4.1** — the same version the dashboard loads — so
   parsing fidelity is exact. `XLSX` / `jsPDF` / `JsBarcode` / `JSZip` are stubs that
   **throw** if called, so a faked result can never be mistaken for a real one;
2. the accessor shim is appended;
3. nothing else.

Boot is clean: **0 console errors**, 517 PO lines, 5,750 mapping rows, 341 stock SKUs.

---

## 2. Business-path functions

`CT` = characterisation test coverage. `→` = migration target.

### 2.1 Mapping and SKU decomposition

| Function | Responsibility | In → Out | Depends on | Rule | Observed behaviour | Defects | CT | → |
|---|---|---|---|---|---|---|---|---|
| `smap()` | ASIN → Correct SKU map, plus `.img` sub-map | `()` → `Map` | `MH`, `MR` | 2 | Rebuilt on **every** call; walks all 5,750 rows. First non-empty Correct SKU wins (load-order dependent) | **D9** | pinned over all 517 lines | `MappingIndex` (built once, O(1)) |
| `mainComp(cs)` | Main component of a combo | `string[]` → `string` | — | **3** | `find(/^LS/i) ?? find(/^WC/i) ?? cs[0]`. With several LS parts the **first** wins | none | all 248 distinct Correct SKUs | `mainComponent()` |
| `compPieces(cs)` | Components with pack sizes | `string` → `{sku,n}[]` | `STK` | 4 | Used only by `sales30()`, not by routing | none | indirect | folded into `parsePackSuffix` |
| `needSkus()` | SKU set for the live stock query | `()` → `string[]` | `srows` | — | Adds pack bases; filters `/^[A-Z0-9_\-]+$/`. **328 of 328 real components pass** | **S2** | 328 asserted | `stockQuerySkus()` + `rejectedStockQuerySkus()` |
| `boxMap()` / `boxImg()` | Box size / image per Correct SKU | `()` → `Map` | `BOX0` | — | 1,401 rows → **427** SKUs actually carry a box size | none | 427 pinned | `MappingIndex.boxSize()` |
| `imgCands(asin,csku)` | Image candidate list | `(string,string)` → `string[]` | `MR` | §8 | **Walks all 5,750 mapping rows per call.** Normalises `http→https` and `._SS60_.→._SL200_.` | **D9 (severe)** | measured: >5,000 row reads per call | `MappingIndex.imageCandidates()` |

### 2.2 Stock and warehouse selection

| Function | Responsibility | In → Out | Depends on | Rule | Observed behaviour | Defects | CT | → |
|---|---|---|---|---|---|---|---|---|
| `stockOf(sku)` | Resolve a SKU to the stock it draws on | `string` → `{sku,n,q}` \| `null` | `STK`, `isSpecial` | **4** | Pack → base SKU's pieces; WCB/CL/CNP use their own record, falling back to base if absent | **D3** latent | all 273 components match TS exactly | `resolveStock()` |
| `stockInfo(correct)` | The whole of rule 5/6 in one expression | `string` → `{stockSku,q,wh,tip}` | `stockOf`, `mainComp`, `LOWSTK`, `MARKET` | **5, 6** | Branch cascade; threshold on **raw pieces**; Unit 18 branch omits the parts check | **D2**, **D5** | all 248 SKUs pinned | `selectWarehouse()` |
| `isSpecial(s)` | WCB/CL/CNP test | `string` → `bool` | — | 4 | `/^(WCB\|CL2R\|CL2T\|CL3R\|CL3T\|CNP)/i`. **0 misses** across 3,033 real components | assumption | asserted per component | `isSpecialStockCode()` (configurable list) |
| `pkN(x)` | Pack size char → number | `string` → `number` | — | 4 | `"A"→10`; **`"0"→0`** | **D3** | all 11 chars pinned | `packSizeFromChar()` |
| `whMap(u)` | WH numbers across the PO file | `()` → `Record<code,int>` | `R`, `FCCUT` | **9** | Non-cut FCs, `localeCompare`, 1-based. 17 FCs → 1..17 | none | exact match | `warehouseNumbers()` |

### 2.3 Row assembly, decisions and value check

| Function | Responsibility | In → Out | Depends on | Rule | Observed behaviour | Defects | CT | → |
|---|---|---|---|---|---|---|---|---|
| `srows()` | The central row assembly | `()` → `Row[]` | everything | 1–9 | 517 rows. `row.key = PO+"\|"+ASIN`. **No cache**; 8 call sites | **D1**, **D9** | every row pinned cell-for-cell | `resolveBatch()` |
| `mosApply(rows,m)` | Send Qty + the undocumented MOS cap | mutates rows | `MOSC`, `SALES`, `QOVR` | 1 | Default `{on:false}` ⇒ `send = Expected`. When **enabled** it cuts automatically from a shared, order-dependent pool | **D6** | both states measured | **excluded** from the pipeline; `MONTHS_OF_STOCK_POLICY` only |
| `fcSummary()` | Per-FC minimum value | `()` → `Row[]` | `R`, `FCV`, `srows` | **8** | `val < min` (strict `<`, so 30.00 is kept). Runs **after** the stock check with `FCCUT` suspended. **`Currency code` never used** | **D7**, **D8** | all 17 FCs exact | `summariseFcValues()` |
| `unitLines(u,po,allFc)` | Approved lines for a unit | `(…)` → `Row[]` | `srows`, filters | 10, 11 | `r[4] && unitMatch && send>0`; grouped by FC; Bulk sorts by SKU **descending** | none | counts + rows exact | `approvedLinesForUnit()` |
| `sfiltered()` | Stock Check filtering | `()` → `Row[]` | DOM filters | 6 | AND-composed | none | indirect | `ResolvedBatch` + selectors |

### 2.4 Report builders

| Function | Responsibility | Rule | Observed behaviour | CT | → |
|---|---|---|---|---|---|
| `plRows(u)` | Packlist rows | §8 | 6 columns; address split at the **first** comma | **all rows identical** | `buildPacklist()` |
| `trRows(u)` | Transfer rows | §8 | 7 columns; the `Quantity Requested` header carries **Send Qty** | **all rows identical** | `buildTransfer()` |
| `nfRows(u)` / `nfTotals(pr)` | New Format rows + totals | §8 | WH No on a warehouse's first row only; `.first` marks separators | **all rows + totals identical** | `buildNewFormat()` |
| `bcRows(u)` | One label per unit, Packlist order | §8, 11 | 542 / 711 / 113 labels = Σ Send Qty per unit | **exact** | `buildBarcodeLabels()` |
| `bcBits(code)` | EAN-13 encoder | §8 | 95 bits; 12-digit UPC promoted by prefixing `0`; CODE128 fallback | **all 297 External IDs byte-identical** | `encodeEan13()` |
| `boxSumData()` | Box Summary | §8 | Returns `{L, B}`: per-SKU then per-box. **SKU-grouped by design** | **identical** | `buildBoxSummary()` |
| `nfHtml(u)` | New Format HTML | §8 | `MM/DD/YYYY`; row heights 50/88/132/176 px | row data pinned; **HTML rendering NOT RUN** | Phase 3 renderer |
| `bcPdf(u)` | Barcode PDF | §8 | Needs jsPDF | **NOT RUN** (stub throws) | Phase 3, server-side |
| `opRows()` / `opHtml()` | "Other Packlist" | **not in PDF** | Undocumented 7th report | not characterised | **decision required** |

### 2.5 Loaders and market switching

| Function | Responsibility | Observed behaviour | CT |
|---|---|---|---|
| `load(name,rows)` | Load a PO | Strips BOM, trims **header only**, drops blank rows, applies a **stable sort by Amazon FC** | 517 lines; sort stability asserted |
| `mload(…)` / `mapDefault()` | Load mapping | UK → `MAP0` (5,750), DE → `MAP_DE` (487) | both counted |
| `mkSwitch()` | Market switch | **Mutates `PLU` in place**: UK `["F2&F3","Unit 3","Unit 4"]` → DE `["Germany"]` | asserted |
| `setMarket` / `setPtype` | Header switches | Persist to `localStorage` | — |

---

## 3. localStorage keys observed at runtime

| Key | Holds | Scoped by |
|---|---|---|
| `vd-edit-<MKT>[-Bulk]` | the uploaded PO | market + PO type ✔ |
| `vd-mapping[-MKT]`, `vd-box3[-MKT]` | sheets | market ✔ |
| `vd-mapfield-<MKT>`, `vd-mapedit-<MKT>`, `vd-mapadd-<MKT>`, `vd-boxedit-<MKT>` | corrections | market ✔ |
| **`vd-wh-ovr`**, **`vd-qty-ovr`** | manual warehouse / quantity | **nothing — D1** |
| **`vd-fcv`** | £ min, auto-cut, Keep/Cut | **nothing — D7** |
| `vd-lowstk`, `vd-mos2`, `vd-market`, `vd-potype` | settings | user |

Asserted: no `sessionStorage`, no `indexedDB`, **no `fetch` and no `XMLHttpRequest`** anywhere.

---

## 4. Out of scope (30 of 72 functions)

Pure DOM rendering and event wiring, replaced wholesale by React in Phase 3 and
therefore deliberately not characterised: `render`, `brender`, `mrender`, `fcRender`,
`boxSumRender`, `maRow`, `maAppend`, `meCell`, `meSet`, `meApply`, `feCell`, `feSet`,
`feApply`, `mBox`, `mBoxMaps`, `bLoadMarket`, `bfiltered`, `bload`, `mfiltered`,
`mkSwitch` helpers, `setTheme`, `fillSel`, `ensureMerge`, `decode`, `readFile`,
`imgLoad`, `nfPreload`, `nfPdf`, `opImg`, `sales30`.

Two of these carry logic that Phase 3 must re-implement rather than discard:
`readFile` (CSV/XLSX ingestion — ported as `parsePoCsv`/`parsePoRows`) and
`decode` (character-encoding detection — **not yet ported**, see Phase 3 step 1).

---

## Limitations

1. **Rendering is unverified.** `nfHtml` row *data* is pinned, but no HTML was rendered,
   no PDF produced and nothing printed. `bcPdf`, `allZip` and the XLSX paths are
   **NOT RUN** — their stubs throw rather than return a plausible fake.
2. **DE is characterised by rule, not by a real DE run.** `MAP_DE` (487 rows) and
   `STOCK_DE0` (314 SKUs) exist, but no DE PO is embedded in the dashboard, so the
   DE end-to-end path is exercised only by synthetic cases plus the 13-line supplied CSV.
3. **Bulk PO is uncharacterised.** No Bulk PO sample exists in any supplied material,
   so rule 10, merged units and per-warehouse splitting are covered by synthetic tests only.
4. **`decode()` is not ported.** The original sniffs character encoding before parsing;
   the TS parser assumes UTF-8. A Windows-1252 export would differ.
