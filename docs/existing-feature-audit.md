# Existing Feature Audit — `vendor_dashboard (37).html`

| | |
|---|---|
| **Source audited** | `C:\Users\LED 222\Downloads\vendor_dashboard (37).html` — 1,556,291 bytes, 718 lines, modified 2026-11-18 11:32 |
| **Requirement baseline** | `Vendor Dashboard — Requirements for Developers (3).pdf`, 12 pages, dated Nov 4 2026, @Rosanthan Francis |
| **Status** | Complete for the HTML artefact. Runtime behaviour **not** executed — see Limitations. |
| **Evidence** | `evidence/06_vendor_dashboard37_code_only.js` (faithful re-indent, `node --check` clean). Line numbers below refer to that file. |
| **Next step** | Resolve the 11 open questions in `open-questions.md` before Phase 2 begins. |

---

## How to read the line references

The original HTML keeps nearly all JavaScript on a handful of enormous lines (line 190 alone is
838,832 characters). To make it auditable it was re-indented with a purpose-built formatter that
understands string, template-literal and regex-literal boundaries; the result passes `node --check`,
which is the check that the reformat did not corrupt the code. Embedded seed-data lines over
4,000 characters are elided in the evidence copy and marked inline.

---

## 1. What this file actually is

**This is not a standalone web application. It is a claude.ai Artifact.** That single fact drives most
of the architecture conclusions, so the evidence is given first:

| capability | how it is obtained | consequence |
|---|---|---|
| Live stock | `window.claude.use("mcp")` → `mcp.callTool("Ledsone MCP","execute_sql_ledsone",{sql})` (≈ line 3163, 3187) | Works **only** inside claude.ai |
| File download | `window._dls.save({filename, data})` — 12 call sites | Works **only** inside claude.ai |
| Everything else | inline JS + 6 CDN libraries | Works anywhere |

The code says so itself (≈ line 3172):

```js
if(!mcp){
  REFMSG="Live stock works only on the claude.ai page (this copy shows saved stock).";
  ...
}
```

A copy of this file opened from disk therefore shows **snapshot** stock and **cannot download any
report**. There are **zero** `fetch()` / `XMLHttpRequest` calls and no server of any kind.

**Libraries** (all CDN, all pinned): PapaParse 5.4.1, SheetJS xlsx 0.18.5, jsPDF 2.5.1,
jspdf-autotable 3.8.2, JsBarcode 3.11.6, JSZip 3.10.1.

**Embedded seed data** — the file ships with real business data baked in, which is the bulk of its 1.5 MB:

| constant | contents | size |
|---|---|---|
| `MAP0` | `Amazon_Vendor_Whole_Mapping_-_UK_-_Main_Data.csv` | 5,751 rows × 8 cols |
| `MAP_DE` | `Vendor_Whole_Mapping_Sheet_-_DE.xlsx` | DE mapping, same 8 cols |
| `INIT` | `EditLineItems_-_2026-09-14T110237_496.csv` | 518 rows × 17 cols (**517 PO lines**) |
| `BOX0` | `Amazon Vendor All Listings Details - 2026` | 1,402 rows × 10 cols |
| `STOCK0` | UK stock snapshot, 341 SKUs | "21 Oct 2026 (snapshot)" |
| `STOCK_DE0` | DE stock snapshot, 314 SKUs | "13 Oct 2026 (snapshot)" |
| `SALES0` | seller UK+DE to 09 Oct 2026, vendor UK 06 Sep–05 Oct 2026 | |

---

## 2. Structure

**UI** — one page, header + three tabs, exactly as PDF §5:

- Header: `#mktTag` badge, `#mkt` (UK/DE), `#ptype` (Weekly/Bulk), `#theme` (Light/Dark/**Auto**),
  `#fileIn` upload, `#fname` loaded-file line.
- Tabs (`nav.tabs`): `Edit Line Sheet`, `Whole Mapping (UK)`, `Stock Check (UK)` — labels carry the market ✔
- Panels: `#tab-edit`, `#tab-map`, `#tab-stock`, plus `#tab-box` (the Box Summary sub-view) and
  `#boxWrap` / `#splWrap` inside the Stock Check panel.
- Stock Check sub-navs: `#sUnit` (unit row) and `#sWh` (report row) — the two button rows of PDF §5.

**Code** — 72 function declarations, no module system, no build step, no tests, no memoisation.

---

## 3. Feature matrix

Status key: **COMPLETE** · **PARTIAL** · **MISSING** · **INCORRECT** · **NOT VERIFIED**

### 3.1 Upload and line preservation

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| CSV + XLSX PO upload | §4.1 "CSV or XLSX" | `readFile()` — XLSX via `XLSX.read` → `sheet_to_json({header:1, raw:false, defval:""})`; CSV via `Papa.parse(…,{skipEmptyLines:true})` after `decode()` | COMPLETE | Port as-is. `raw:false` keeps values as strings, which is what preserves them verbatim |
| Show every line as received | §10 "same count, same values" | `load()` keeps `R` as raw row arrays; strips BOM and trims only the **header**; filters only truly blank rows (`r.length>1||r[0]`) | COMPLETE | Keep. Add a line-count assertion on upload |
| Sort by Amazon FC A–Z | §5 "sorted by Amazon warehouse A–Z" | `load()` does a stable sort on the `Warehouse` column (index-paired `localeCompare`) | COMPLETE | Keep; stability matters, preserve it |
| Only the first sheet is read | not specified | `wb.Sheets[wb.SheetNames[0]]` | PARTIAL | A multi-sheet vendor export silently loses the other sheets. Detect and warn, or let the user pick |
| Stable source-row identity | §4.3 keys manual data on "PO + ASIN" | `row.key = PO + "|" + ASIN` (line ~2655) | **INCORRECT** | See §4, defect **D1** — the most important finding in this audit |

### 3.2 Mapping

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| ASIN → Correct SKU | §7 rule 2 | `smap()` builds `Map(ASIN → Correct SKU)`, first non-empty wins | COMPLETE | Keep the first-wins rule — it is load-order dependent; make it explicit |
| Mapping fields | §4.1 | All 8 present: ASIN, Channel, Listings SKU, Correct SKU, EAN, Image Url, FBM Price, Vendor Price | COMPLETE | — |
| Box size per SKU | §4.1 Box Details | `BOX0` 1,402 rows; `boxMap()`, `boxDefault()`, `mBox()` | COMPLETE | — |
| Inline edit of Correct SKU / EAN / Image / Box | §5 "edit inline (✎, Undo)" | `meSet/meApply/meCell` (`vd-mapedit-<MKT>`), `feSet/feApply/feCell` (`vd-mapfield-<MKT>`), `bxKey()` for box | COMPLETE *(local only)* | Move to the server — see defect **D4** |
| Add mapping for PO ASINs not in mapping | §5 | `maRow/maAppend` (`vd-mapadd-<MKT>`), `poMissing()` | COMPLETE *(local only)* | Move to the server |
| Quick filters | §6 | All four present: All, PO ASINs not in mapping, SKU mismatch, No box size, Edited (`#mFix`) | COMPLETE | — |
| Comma-separated multi-search | §6 "several SKUs / ASINs / EANs separated by commas… on the Search button or Enter, resets quick filter to All" | `#mq` + `#mGo` | COMPLETE | — |
| DE mapping | §4.1 "One per market" | `MAP_DE` embedded and selected by `mapDefault()` | COMPLETE | — |

### 3.3 Combo and pack logic

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| Split Correct SKU on `+` | §7 rule 3 | `String(correct).split("+").map(trim).filter(Boolean)` in `stockInfo()` (line ~2263) | COMPLETE | — |
| Main = LS…, else WC…, else first | §7 rule 3 | `mainComp(cs) = cs.find(/^LS/i) \|\| cs.find(/^WC/i) \|\| cs[0]` (line ~2239) | COMPLETE | Exactly the rule. Keep verbatim |
| Combo ships from one warehouse | §7 rule 3 | one `wh` per row; `partsOk(i)` requires every other component to have stock **in the same warehouse index** | COMPLETE | — |
| Pack suffixes | §7 rule 4 "2PK, 3PK … and APK (= 10)" | `/^(.*?)(\d|A)PK$/` + `pkN = x => x==="A" ? 10 : +x` | PARTIAL | See defect **D3** — two-digit pack sizes parse to 0 |
| WCB/CL/CNP stocked as own SKU | §7 rule 4 exception | `isSpecial = /^(WCB\|CL2R\|CL2T\|CL3R\|CL3T\|CNP)/i` (line ~2243) | COMPLETE *(verified)* | The narrowing of "CL" to four codes is **correct for current data**: the full 5,750-row mapping contains 3,033 distinct components whose only CL prefixes are CL2R, CL2T, CL3R, CL3T — 200 components, **0 missed**. Keep, but make it a configurable code list, not a hard-coded regex |
| Pack stock **divided** by pack size | §7 rule 4 "stock in pieces **divided by the pack size**" | **Not applied to the warehouse threshold.** `stockOf()` returns `{sku, n, q}` but `stockInfo()` tests `ok(v) = (+v\|\|0) >= mn` on **raw pieces**. The only division by `st.n` anywhere is line 2584, inside the MOS cap | **INCORRECT / AMBIGUOUS** | See defect **D2** — the PDF contradicts itself here; needs a business ruling, not a code fix |

### 3.4 Warehouse selection

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| UK priority F2&F3 → Unit 3 → Unit 4 | §7 rule 5 | `wh = okW(0)?"F2&F3" : okW(1)?"Unit 3" : (!sp&&okW(2))?"Unit 4" : ok(u18)?"F2&F3" : …` | COMPLETE | — |
| Threshold 50, editable, switchable | §7 rule 5 | `LOWSTK = {on:true, min:50}`, `vd-lowstk`, `#lsOn`/`#lsMin` | COMPLETE | Default 50 ✔, on by default ✔ |
| Every combo part must have stock | §7 rule 5 | `partsOk(i) = others.every(o => o && (+o.q[i]\|\|0) > 0)` | COMPLETE | Note: parts need **>0**, main needs **≥50** — asymmetric, and that is what the PDF says |
| WCB/CL/CNP skip Unit 4 | §7 rule 5 | `(!sp && okW(2))` | COMPLETE | — |
| Unit 18 qualifies → ship F2&F3 | §7 rule 5 | `ok(u18) ? "F2&F3"` | PARTIAL | Matches the letter of the rule, but the Unit 18 branch tests **only** the main product's Unit 18 stock — it skips `partsOk()` entirely, so a combo can be routed to F2&F3 with no check that its other parts exist anywhere. See **D5** |
| Out-of-stock statuses | §7 rule 5 | `"Low stock (<50)"` / `"Low stock (combo parts)"` / `"No stock"` / `"No stock record"` / `"Stock not loaded"` | COMPLETE | Wording matches the PDF |
| DE = one combined unit | §7 rule 6 | `MARKET==="DE"` → `st.q.reduce(sum) > 0 ? "Germany" : "No stock"`; `MKS.DE.units=["Germany"]`, `wh:[5,7,10,-1]` | COMPLETE | Any stock ⇒ Germany, no 50-threshold ✔ |
| Warehouse IDs | §4.2 | `MKS.UK.wh=[33,1,8,6]`, `MKS.DE.wh=[5,7,10,-1]` | COMPLETE *(verified live)* | All seven IDs confirmed against `inventory.warehouse` — `evidence/08` §3 |
| Manual override + Auto | §7 rule 7 | `OVR` (`vd-wh-ovr`), `row.manual`, per-row `<select class="whsel">`; legacy `"Unit 5"` auto-migrated to `"F2&F3"` | PARTIAL | Logic correct; storage is local-only (**D4**) and the key is unscoped (**D1**) |
| Never auto-reduce Send Qty | §7 rule 1, §10 | `MOSC = {on:false, months:2}` → **off by default**, so `send = qty` | **INCORRECT when enabled** | See defect **D6** — an undocumented feature that does exactly what the PDF forbids |

### 3.5 £30 minimum per Amazon FC

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| Send Qty × Unit Cost per FC | §7 rule 8 | `fcSummary()`: `o.val += q * (+r[6]\|\|0)`, rounded to 2dp | COMPLETE | — |
| Threshold £30, editable | §7 rule 8 | `FCV = {min:30, auto:true, ovr:{}}`, `#fcMin` | COMPLETE | — |
| £30 exactly is **kept** | §7 rule 8 "2 × £15 = £30 is kept" | `const low = o.val < FCV.min` — strict `<` | COMPLETE | Boundary is correct. Pin it with a test |
| Auto-cut switchable | §7 rule 8 | `#fcAuto` → `FCV.auto` | COMPLETE | — |
| Keep/Cut per FC | §7 rule 8 | `o.cut = ov ? ov==="cut" : (FCV.auto && low)` — manual wins | COMPLETE | Logic correct |
| Keep/Cut key | §4.3 "PO file + Amazon FC" | `FCV.ovr[o.fc]` — **keyed on the FC string alone** | **INCORRECT** | See **D7**: decisions leak between uploaded PO files |
| Cut FCs excluded from reports | §7 rule 8, §8 | `FCCUT` set; `srows()` stamps `"Cut (low value)"`; `unitLines()` filters `r.send>0` | COMPLETE | — |
| Value check applied after stock check | §7 ordering | Comment at `fcSummary()`: "value is checked AFTER stock / MOS check"; it calls `srows()` with `FCCUT` temporarily emptied, then restores it | COMPLETE | Subtle and correct — preserve this ordering deliberately |
| Currency conversion | — | **`Currency code` is carried as a display column only** (`SHEAD`, line 2221) and never used in the calculation | **MISSING** | See **D8**. The user-supplied PO is **EUR** and the threshold is **£30** |

### 3.6 WH numbering

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| A–Z across the whole PO file, cuts skipped | §7 rule 9 | `whMap()`: distinct non-cut FCs, `localeCompare` sort, 1-based; `fcCode()` takes the code before `" - "` | COMPLETE | — |
| Same number everywhere | §7 rule 9, §10 | one `whMap()` used by `fillSel`, `srender`, `nfRows`, `bcRows`, the ZIP namer and the dropdowns | COMPLETE | Single source — keep that property |
| `WH 01 — BHX4 - Coventry` label format | §6 | `` `WH ${pad2(wn.get(k))} — ${fm.get(k)}` `` | COMPLETE | — |

### 3.7 Reports

| Report | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| **Packlist** CSV | §8: Order ID, Lineitem name, Lineitem SKU, Lineitem quantity, Shipping address line1/line2 | `PLH` + `plRows()` → `[PO, External ID, Correct SKU, send, addr1, addr2]` | COMPLETE | Address split is `indexOf(",")` — first comma only. `"MAN1 - Altrincham, Manchester, Manchester"` yields line2 `"Manchester, Manchester"`. Confirm acceptable |
| **Warehouse Transfer** CSV | §8: PO, Vendor, Warehouse, External ID, Model Number, Quantity Requested, Correct | `TRH` + `trRows()` → `[PO, vendor, fc, External ID, Model Number, send, Correct SKU]` | PARTIAL | Column **header** says `Quantity Requested` but the **value** is Send Qty. §8's preamble ("All reports use Send Qty") says the value is right and the header is misleading. Confirm, then rename the header |
| **Barcode labels** PDF | §8: A4, 3×9, 60.5×27.1 mm, dashed cuts, `"WH 01 - 06.11.2026"`, EAN-13 of External ID, number under, one per unit, Packlist order, `"1 / 25"` bottom right | `BC={cols:3,rows:9,per:27,w:171.5,h:76.9,…}` (171.5pt = 60.5 mm ✔, 76.9pt = 27.1 mm ✔); `bcRows()` emits one label per unit; `bcBits()` is a hand-rolled EAN-13 encoder (`EL`/`EPAR`/`ER`/`EG` tables) | COMPLETE | Geometry, count and page numbering all match. 12-digit UPCs are correctly promoted: `if(/^\d{12}$/.test(c)) c="0"+c` → valid GTIN-13. No check-digit validation — add one |
| **New Format** HTML/A4 | §8 layout + row heights + MM/DD/YYYY | `NFH`, `nfRows()`, `nfTotals()`, `nfHtml()`; dates via `mdy()` → `MM/DD/YYYY` ✔; Weekly = min Window start / max Window end, Bulk = current month ✔; heights `q>30?8×22 : q>12?6×22 : q>7?4×22 : 50` ✔ (8–12→4 lines, 13–30→6, 31+→8); `.whstart` red separator; WH No only on a warehouse's first row | COMPLETE | Row-height bands match the PDF exactly. Verify the Box No column is 120 px and that print output is correct on A4 from Chrome |
| **Box Summary** | §8: screen = SKU/Quantity/Box size; download = Box size + Units only | `boxSumData()` groups by Correct SKU then by box; download header `["Box size","Units"]` | COMPLETE | Note it is **SKU-grouped**, so its line count intentionally differs from the Packlist — see §5 |
| **ZIP** | §8: 4 files per unit; Bulk = one folder per warehouse `WH01_BHX4` | `#allZip` → JSZip; `dir = fc ? zip.folder("WH"+pad2+"_"+fc) : zip`; 4 files | COMPLETE | Filename pattern reproduces the PDF's example **exactly**: `Packlist_UK_Bulk_Unit3_WH01_BHX4_2026-11-04.csv` |
| **Table exports** | §8 | Edit Line Sheet, Whole Mapping (with Box Size), Stock Check — all Excel + CSV | COMPLETE | — |
| **"Other Packlist"** | *not in the PDF* | `OPH`, `opRows()`, `opHtml()`, `opImg()`, `sWhT==="OtherPL"` — a 7th, image-card report | **NOT VERIFIED** | Undocumented. Ask whether it is in use before porting or dropping it |

### 3.8 Filters

| Feature | PDF requirement | Existing implementation | Status |
|---|---|---|---|
| Filters combine with AND | §6 | `filtered()`, `mfiltered()`, `sfiltered()` all chain `&&` | COMPLETE |
| Exports follow the filters | §6 | report builders call `unitLines()`/`sfiltered()`, which read the live filter inputs | COMPLETE |
| Edit Line Sheet: search / PO / FC / line type / column show-hide / sort | §5, §6 | `#q`, `#fPO`, `#fWH`, `#fType`, `#colList`, `sortK`/`sortD` | COMPLETE |
| Stock Check: search / PO / FC / mapping / unit | §6 | `#sq`, `#sPO`, `#sFcF`, `#sSt`, `#sUnit` | COMPLETE |
| Bulk report views: all-separate / all-combined / one warehouse | §6, §7 rule 10 | `#splFc` with `"*"` = combined; `fcsOf()`, `withFc()` | COMPLETE |
| Bulk merged units | §7 rule 10 "F2&F3 + Unit 3" and "+ Unit 4" | `MERGES`, `ensureMerge()`, `unitMatch(v,u)`, gated on `POTYPE==="Bulk" && MARKET==="UK"` | COMPLETE |
| Bulk groups lines by SKU inside a warehouse | §7 rule 10 | `if(POTYPE==="Bulk") g.forEach(v => v.sort((x,y) => String(y[4]).localeCompare(String(x[4]))))` | PARTIAL — grouping achieved but **descending** (`y` before `x`). Direction is unspecified in the PDF; confirm intent |

### 3.9 Non-functional

| Feature | PDF requirement | Existing implementation | Status | Required action |
|---|---|---|---|---|
| **Shared central data** | §9 "stored centrally so every user sees the same state (today they live in each browser only)" | 13+ `localStorage` keys. Nothing shared | **MISSING** | **D4** — the single largest gap, and the PDF already names it |
| Live stock from the DB | §9 | `execute_sql_ledsone` via claude.ai MCP; SQL is a `SELECT` over `physical_product_stock` + `products` | PARTIAL | Read-only ✔, but platform-locked. The SQL is string-concatenated — see §6 |
| Stock date shown | §9 | `STKAT` = `new Date().toLocaleString() + " (live)"`, else the snapshot label | COMPLETE | — |
| Refresh button | §9 | `#sRef`, revealed only when MCP is present | PARTIAL | Hidden off-platform |
| Read-only inventory | §9 "never writes stock" | Only `SELECT`; MCP tool is `[READ-ONLY MODE]` | COMPLETE | Honour this absolutely in Phase 6 |
| Performance: 500 PO lines × 6,000 mapping rows | §9 "without noticeable delay" | 517-line PO and 5,750-row mapping are both embedded, so the target load is the *default* load | PARTIAL | **D9** — no memoisation; `srows()` has 8 call sites and each rebuilds `smap()` |
| A4 printing from Chrome | §9 | `@page{size:A4;…}`, `print-color-adjust:exact`, print-triggering popup | NOT VERIFIED | Needs a manual print test |
| Light/dark theme | §9 | `#theme` with Light/Dark/**Auto** | COMPLETE | Exceeds the requirement |
| **Login / access control** | §9 "Internal LEDSone staff only, behind a login" | **Nothing.** No login, no session, no roles, no audit trail | **MISSING** | **D10** |
| Audit history | §4.3 implies shared edits | None | MISSING | Add with the server |

---

## 4. Defects, with evidence

### D1 — Manual-decision key is unscoped and not proven unique · **HIGH**

`row.key = PO + "|" + ASIN` (line ~2655), and the two override stores are **global** localStorage keys:

```js
OVR  = JSON.parse(localStorage.getItem("vd-wh-ovr")  || "{}")   // warehouse overrides
QOVR = JSON.parse(localStorage.getItem("vd-qty-ovr") || "{}")   // quantity overrides
```

Compare with the PO file itself, which **is** scoped: `editKey() = "vd-edit-" + MARKET + (POTYPE==="Weekly" ? "" : "-"+POTYPE)`.

Two distinct problems:

1. **No market / PO-type scoping.** A UK Weekly line and a DE Bulk line that share a PO and ASIN share
   one override. The mapping, box and field stores are all market-scoped; these two are not.
2. **PO+ASIN is not structurally unique.** It holds in all available data, but only by accident:

   | dataset | lines | POs | FCs | PO+ASIN collisions |
   |---|---|---|---|---|
   | `INIT` (embedded, UK, GBP) | 517 | 25 | 17 | **0** |
   | `EditLineItems (56).csv` (DE, EUR) | 13 | 2 | 2 | **0** |

   The *reason* it holds is that **0 of 25 POs span more than one Amazon FC** — one PO, one FC. 124 ASINs
   appear on more than one line, but always in different POs. The moment one PO covers two FCs — which is
   precisely what a Bulk PO is for — `PO|ASIN` collides and the two lines silently share one manual
   quantity and one manual warehouse. **No Bulk PO sample exists to test this.**

**Action:** persist decisions against a stable row identity — the uploaded batch id plus the row's
ordinal position in the file, with (PO, ASIN, FC, window) stored alongside as human-readable context.
Scope every store by market and PO type. See `open-questions.md` Q1.

### D2 — Pack division is not applied to the warehouse threshold · **HIGH, and the PDF is self-contradictory**

The PDF says two different things:

- **Rule 4:** packs "use the single SKU's stock **in pieces divided by the pack size**".
- **Rule 5:** pick the first warehouse where "the main product has at least **50 pieces**".

The code implements **rule 5's wording**: `ok(v) = (+v||0) >= mn` compares raw pieces. `stockOf()` does
return the pack size as `n`, and `compPieces()` computes it too, but the only division by `st.n` in the
entire file is line 2584, inside the MOS cap — never in the warehouse decision.

Worked example — SKU `X2PK`, base `X` has **60 pieces** at F2&F3, threshold 50:

| reading | computation | outcome |
|---|---|---|
| pieces (current code) | 60 ≥ 50 | ships from F2&F3 |
| packs (rule 4) | 60 / 2 = 30 packs, 30 < 50 | **does not** ship from F2&F3 |

This is not a typo to fix — it is a genuine ambiguity in the requirements that changes routing for a
large share of lines. The mapping contains 465 `2PK`, 297 `3PK`, 131 `5PK`, 135 `APK` components.
**Do not "fix" this without a business ruling.** See Q2.

### D3 — Two-digit pack sizes parse to zero · **LOW (latent)**

`/^(.*?)(\d|A)PK$/` captures exactly one character of pack size. For `STCD4845SL10PK` this yields base
`STCD4845SL1` and size `"0"`, so `pkN("0") = 0`.

The single-character capture is *deliberate and correct* for the common case: `CCBC122PK` means
`CCBC12` × 2, not `CCBC1` × 22. But two genuine 10-packs exist in the 5,750-row mapping:

| component | parsed base | parsed size | example ASIN |
|---|---|---|---|
| `STCD4845SL10PK` | `STCD4845SL1` | 0 | B0FFSWPT7S |
| `STRF50IYE10PK` | `STRF50IYE1` | 0 | B0DBHG5419 |

**Verified not currently firing.** A live probe shows neither the parsed base nor the full SKU exists in
`inventory.products`, so `stockOf()` returns `null` and the line shows "No stock record" either way
(`evidence/08` §5). It becomes a live bug — a divide-by-zero in the MOS path and a wrong pack size — the
day either SKU is stocked. Note `APK` is the established encoding for 10, so `10PK` may simply be a data
error in the mapping sheet. See Q3.

### D4 — All state is browser-local · **HIGH; already acknowledged in the PDF**

Thirteen-plus `localStorage` keys: `vd-edit-<MKT>[-Bulk]`, `vd-mapping[-MKT]`, `vd-mapfield-<MKT>`,
`vd-mapedit-<MKT>`, `vd-mapadd-<MKT>`, `vd-box3[-MKT]`, `vd-boxedit-<MKT>`, `vd-wh-ovr`, `vd-qty-ovr`,
`vd-fcv`, `vd-lowstk`, `vd-mos2`, `vd-market`, `vd-potype`.

Every one of them is per-browser. PDF §4.3 marks six of these data classes "Shared between users? **Yes**",
and §9 states the gap outright. Consequences: the acceptance criterion "a manual warehouse or quantity…
is visible to another user" **cannot pass today**; two operators working one PO will diverge; and clearing
browser data destroys a day's decisions with no recovery.

### D5 — The Unit 18 fallback skips the combo-parts check · **MEDIUM**

```js
wh = okW(0) ? "F2&F3"
   : okW(1) ? "Unit 3"
   : (!sp && okW(2)) ? "Unit 4"
   : ok(u18) ? "F2&F3"                      // <-- ok() only, no partsOk()
   : (others.length && [0,1,2].some(i=>ok(st.q[i]))) ? "Low stock (combo parts)"
   : none;
```

`okW(i) = ok(st.q[i]) && partsOk(i)` for the first three branches, but the Unit 18 branch is bare `ok(u18)`.
A combo whose main product has 50+ at Unit 18 is routed to **F2&F3** without any check that its other
components exist — at Unit 18 *or* at F2&F3. The PDF's rule 5 ("If only Unit 18 qualifies, ship from
F2&F3") is silent on combos, so this is under-specified rather than plainly wrong. See Q4.

### D6 — An undocumented feature automatically cuts Send Qty · **HIGH**

PDF §1: "the dashboard suggests, it never cuts quantities on its own." §7 rule 1: "The system never cuts
quantity automatically." §10: "Send Qty equals Expected Quantity unless the operator changes it."

The file contains a months-of-stock cap that does exactly that (line ~2584):

```js
const send = mq !== null ? mq
           : (!MOSC.on || r.manual) ? qty
           : Math.max(0, Math.min(qty, Math.floor(p.left / st.n)));
...
if(send === 0){ r.unitWas = r[12]; r[12] = qty===0 ? "Expected 0" : mq!==null ? "Cut (manual)" : "Cut (MOS / stock)"; }
```

with `pool[k] = { tot, used:0, left: MOSC.on ? tot - Math.ceil(MOSC.months * s) : tot, s }`, where `s` is
30-day sales. It reserves `months × 30-day sales` of cover and caps every line to what is left, consuming
a **shared pool** across lines (`p.left -= send * st.n`) — so the result is order-dependent: earlier rows
consume stock and later rows get cut.

**Mitigating fact, verified:** the default is `MOSC = {on:false, months:2}`, so out of the box
`send = qty` and the PDF's rule is honoured. The feature is opt-in via the `#mosOn` checkbox, and a manual
warehouse choice (`r.manual`) bypasses it.

Also note the manual-quantity path is clamped upward: `Math.min(qty, +QOVR[qk]||0)` — an operator
**cannot** enter a Send Qty above Expected Quantity. The PDF neither permits nor forbids this.

**Action:** do not port silently. Either drop it or carry it forward as a clearly labelled, off-by-default
planning aid that can never alter an approved report. See Q5 and Q8.

### D7 — Keep/Cut is keyed on the FC alone · **MEDIUM**

PDF §4.3 keys Keep/Cut on "**PO file** + Amazon FC". The code uses `FCV.ovr[o.fc]` inside the single
global `vd-fcv` key. Upload a new PO file and yesterday's Keep/Cut decisions for `EMA1 - Derby, England`
still apply — invisibly, because nothing displays which file a decision came from. Key it by batch + FC.

### D8 — No currency handling for a GBP threshold · **HIGH for DE**

`Currency code` is read into `SHEAD` for display and never used in arithmetic. `fcSummary()` sums
`q * (+r[6]||0)` and compares against `FCV.min`, default 30, labelled "£" throughout the UI.

This is not hypothetical. The PO file supplied with this brief is **entirely EUR**:

```
Currency codes: {'EUR': 13}
Amazon FCs: POZ1 - Sady · WRO5 - Okmiany, Dolnoslaskie voivodeship   (Poland — DE network)
Per-FC value: POZ1 243.18 · WRO5 268.98
```

Both FCs clear 30 under either currency, so this sample happens not to expose it — but a €30 PO is
£26 and the rule is undefined. Three candidate readings (threshold is a plain number in the PO's own
currency / a separate EUR threshold / convert at a rate) give different cut decisions. **Business ruling
required** — see Q9. The embedded UK PO is `{'GBP': 517}`, so each market is internally consistent;
it is the *threshold* that is market-blind.

### D9 — No memoisation; O(lines × mapping) work per render · **MEDIUM**

`srows()` has 8 call sites and is called from `fcSummary()`, `sfiltered()`, `srender()`, `unitLines()`,
`boxSumData()` and `needSkus()`. Each call:

- rebuilds `smap()` by walking all 5,750 mapping rows, and
- runs `stockInfo()` per PO line, which re-splits the combo and re-runs `stockOf()` per component.

Worse, `imgCands(asin, csku)` walks the entire `MR` mapping array **per row**, and `nfHtml()` calls it for
every row: 517 × 5,750 ≈ 3.0 M iterations for one New Format render. Nothing is cached — a grep for
`cache|memo` returns nothing. The PDF's target (500 PO lines × 6,000 mapping rows) is the *default* load,
so this is on the critical path. Fixes are cheap: build `smap()` and an ASIN→image index once per load.

### D10 — No authentication · **HIGH**

No login, no session, no roles, no audit trail. Zero `fetch`/`XMLHttpRequest`. Access control today is
entirely "whoever can open the claude.ai artifact". PDF §9 requires a login.

---

## 5. The row-level vs grouped-SKU count question

The brief asks for a consistent interpretation. The code and the PDF already agree; it only needs stating.

PDF rule 11 defines **one** equality chain:

> A unit's line count = its Packlist = Transfer = New Format lines; Barcode labels = total Send Qty.

Box Summary is deliberately **not** in that chain. `boxSumData()` groups by Correct SKU
(`sk` map keyed on `r[4]`) and then by box size, so its row count is the number of distinct SKUs, not
the number of PO lines. This is correct and intended — a packer needs "how many boxes of each size",
not one row per PO line.

In the code, the four chain members are all derived from the same `unitLines(u, po)` call, which applies
one filter set — `r[4] && unitMatch(r[12],u) && r.send>0` plus the active PO/FC filters — so the equality
holds **by construction** rather than by coincidence. Barcode is `plRows()` expanded one label per unit.

**Recommended interpretation to approve:**

1. **Row grain** — Packlist, Transfer, New Format. One row per approved PO line. Counts must be equal.
2. **Unit grain** — Barcode. One label per unit of Send Qty. Count = Σ Send Qty.
3. **Aggregate grain** — Box Summary. One row per (SKU, box size). Count is expected to differ, and the
   UI should say so rather than appear inconsistent.

A line is "approved" iff it has a Correct SKU, resolves to the selected unit, has Send Qty > 0, and its
Amazon FC is not cut. That single predicate must live in one place in Phase 2 and be reused by all five
reports.

---

## 6. Security limitations

| # | Issue | Severity | Detail |
|---|---|---|---|
| S1 | No authentication or authorization | HIGH | D10. Anyone with the link has full access |
| S2 | SQL built by string concatenation | MEDIUM | `"… upper(p.sku) in (" + skus.map(x=>"'"+x+"'").join(",") + ")"`. **Mitigated:** `needSkus()` whitelists with `/^[A-Z0-9_\-]+$/`, which excludes quotes and semicolons, and a run over the real data shows 328 of 328 components pass the filter with 0 dropped. Nonetheless the mapping sheet is operator-uploaded input reaching a SQL string — use bound parameters in Phase 5 |
| S3 | Business data embedded in a shared file | MEDIUM | 5,750 mapping rows with vendor prices, 517 PO lines, two stock snapshots, 30-day sales — all in a 1.5 MB file that travels wherever the HTML is copied |
| S4 | No audit trail | MEDIUM | Decisions that change what ships have no author and no timestamp |
| S5 | Six CDN dependencies, no SRI | LOW | Versions are pinned but no `integrity` attributes; a CDN compromise executes in the page |
| S6 | `document.write` into a popup for printing | LOW | `w.document.write(html.replace("</body>", '<script>…'))`. Content is internally generated and escaped via `esc()`, but `esc()` covers only `& < > "` — not `'` — so a single-quoted attribute context would be exposed |
| S7 | Browser-local state as the system of record | MEDIUM | D4. No backup, no recovery, no server-side validation |

---

## 7. What should be preserved

The business logic in this file is the most valuable asset in the project. It is dense, specific, and
in most places matches the PDF exactly. Phase 2 should port it function-by-function, not reinvent it:

- `mainComp()` — the LS → WC → first rule, three lines, exactly right.
- `stockInfo()`'s branch cascade — the whole of rule 5 in one expression.
- `isSpecial()` — verified against 3,033 real components with 0 misses.
- `bcBits()` — a correct hand-rolled EAN-13 encoder, including UPC-12 → GTIN-13 promotion.
- `BC{}` — label geometry measured from the real sample PDF; 60.5 × 27.1 mm confirmed to 0.1 mm.
- New Format row-height bands — match the PDF's four bands exactly.
- `whMap()` — one numbering source feeding every consumer.
- `fcSummary()`'s ordering — value checked *after* the stock check, with `FCCUT` temporarily cleared.
- The ZIP filename pattern — reproduces the PDF's worked example character for character.

---

## Limitations of this audit

1. **Static analysis only.** The file was read, re-indented and verified to parse; it was **not executed**.
   No rendering, printing, download or MCP call was exercised. Every "COMPLETE" means *the code implements
   the rule as written*, not *the behaviour was observed*.
2. **Row-height, Box No width and print fidelity are unverified** — they need a real A4 print from Chrome.
3. **No Bulk PO sample exists.** Every Bulk-specific rule (rule 10, merged units, per-warehouse splitting,
   and the D1 collision risk) is unexercised by any available data.
4. **`EditLineItems (56).csv` is 13 lines.** It is a DE/EUR sample, not a representative PO. The 517-line
   `INIT` constant embedded in the HTML is the only realistic PO available.
5. **The reference files named in PDF §8** — "New Format Unit 3 / Unit 5 PDFs, Barcode.pdf sample, Box
   Summary sheet screenshot, Packlist CSV sample" — were **not supplied**, so report *layout* was compared
   against the PDF's prose description only, never against the real artefacts.
6. **PDF pages 2 and 6 each contain an embedded image** — the "end-to-end workflow · 5 steps" diagram and
   the "Stock Check wireframe · example data from PO 5SXTWU4K". Neither is in the extracted text, so
   neither was analysed. The wireframe on page 6 is the only picture of the intended Stock Check layout,
   so it must be reviewed by eye before Phase 3 (Dashboard UI) starts.
