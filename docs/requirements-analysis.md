# Requirements Analysis

| | |
|---|---|
| **Source** | `C:\Users\LED 222\Downloads\Vendor Dashboard — Requirements for Developers (3).pdf` — 12 pages, Nov 4 2026, @Rosanthan Francis |
| **Extraction** | `pdfplumber`, 14,020 characters of text. Full text preserved at `evidence/01_requirements_pdf_text.txt` |
| **Status** | Complete for the text. **Two embedded images were not analysed** — see Limitations |
| **Authority** | This PDF is the only business-rule authority. Nothing in this project may invent a rule not written here or answered in `open-questions.md` |
| **Next step** | Get Q1, Q2, Q9, Q11 answered, then begin Phase 2 |

---

## 1. Scope

| | |
|---|---|
| Markets | Amazon **UK**, Amazon **DE** |
| PO types | **Weekly PO**, **Bulk PO** |
| Inputs | Amazon Vendor Central "Edit Line Items" export (CSV or XLSX), Whole Mapping sheet, Box Details sheet |
| Live data | `ledsone` PostgreSQL via Ledsone MCP — **read-only** |
| Outputs | Packlist CSV, Warehouse Transfer CSV, Barcode labels PDF, New Format A4, Box Summary, ZIP |
| Users | Vendor operations lead (owner), operations staff, warehouse teams (F2&F3, Unit 3, Unit 4, Germany) |

**Definition of success, quoted:** "a PO is uploaded, checked and every warehouse file downloaded from
one screen, and the line and unit counts match across Stock Check, Packlist, Transfer, Barcode and
New Format."

The guiding principle, stated twice: *the dashboard suggests, the operator decides.* "The system does
steps 1–3 automatically. Step 4 is always the operator's decision: the dashboard suggests, it never cuts
quantities on its own. Step 5 must only use what the operator approved."

---

## 2. The eleven business rules

Numbered as in PDF §7. These are the contract.

| # | Rule | Verbatim detail | Audit status |
|---|---|---|---|
| 1 | **Send quantity** | Send Qty = Expected Quantity. The system never cuts quantity automatically; the operator types a new number when needed. Send Qty 0 → Out of stock as "Cut (manual)". Expected Quantity 0 shows as "Expected 0" | Honoured by default; an undocumented opt-in feature violates it (**D6**, Q5) |
| 2 | **Mapping** | ASIN → Correct SKU from Whole Mapping, with saved manual edits applied. No match → "Not in mapping" | COMPLETE |
| 3 | **Main product of a combo** | Split `Correct SKU` on `+`. Main = the Lamp Shade part (`LS…`); if none, the wire cage (`WC…`); else the first part. A combo line always ships from one warehouse | COMPLETE |
| 4 | **Pack SKUs** | `2PK`, `3PK` … and `APK` (= 10) use the single SKU's stock in pieces **divided by the pack size**. Exception: `WCB` / `CL` / `CNP` packs are stocked as their own SKU | Division **not applied** to the threshold; conflicts with rule 5 (**D2**, Q2) |
| 5 | **Warehouse choice — UK** | The first warehouse where the main product has at least **50 pieces** (limit editable, can be switched off) and every other combo part has stock: **F2&F3 → Unit 3 → Unit 4**. `WCB`/`CL`/`CNP` skip Unit 4. If only Unit 18 qualifies, ship from **F2&F3**. If none → Out of stock ("Low stock (<50)" or "Low stock (combo parts)") | COMPLETE, except the Unit 18 branch skips the parts check (**D5**, Q4) |
| 6 | **Warehouse choice — DE** | No unit split: Duisburg + Trossingen S + Trossingen K together; any stock → "Germany" | COMPLETE |
| 7 | **Manual warehouse** | The operator can set any line to F2&F3 / Unit 3 / Unit 4. A manual choice overrides rules 5 and 8 for that line; "Auto" returns it to the rules | COMPLETE (storage is local-only, **D4**) |
| 8 | **£30 minimum per Amazon warehouse** | Send Qty × Unit Cost per Amazon FC must be at least **£30.00** (2 × £15 = £30 **is kept**). Below that the whole FC is cut from all units (auto-cut switchable; Keep/Cut per FC) | Boundary correct; **no currency handling** (**D8**, Q9); Keep/Cut key wrong (**D7**) |
| 9 | **WH number** | Shipped (not cut) Amazon warehouses are numbered A–Z across the whole PO file: WH 01, WH 02 … The same number is used on every screen, dropdown, file name, New Format and barcode label | COMPLETE |
| 10 | **Bulk PO** | After rules 1–9, every unit's files are split per Amazon warehouse, or downloaded as one combined file. Inside a warehouse, lines are grouped by SKU. Bulk PO (UK) also has merged units "F2&F3 + Unit 3" and "F2&F3 + Unit 3 + Unit 4" | COMPLETE; group direction unspecified |
| 11 | **Counts must agree** | A unit's line count = its Packlist = Transfer = New Format lines; Barcode labels = total Send Qty | COMPLETE by construction |

**The worked example, quoted** — this is the clearest statement of intent in the document and belongs in
the test suite verbatim:

> Example (PO 5SXTWU4K): `WCB1BM+RPR44WH`, Expected 51, main `WCB1BM`. F2&F3 holds only 39, but a
> container is arriving, so the operator keeps the line on F2&F3 and Send Qty stays 51 — **the dashboard
> must not reduce it.**

Note what this example exercises: a `WCB` special code (skips Unit 4), a combo, a manual warehouse
override that defies the 50-piece rule, and the no-auto-cut guarantee — in one line.

---

## 3. Data contracts

### 3.1 Uploaded files (§4.1)

**PO file — "Edit Amazon Vendor Line Items"**, CSV or XLSX, one file per market + PO type.
17 columns, confirmed identical in both supplied samples:

`PO`, `Vendor`, `Warehouse`, `ASIN`, `External ID`, `External Id Type`, `Model Number`, `Title`,
`Availability`, `Window Type`, `Window start`, `Window end`, `Expected date`, `Quantity Requested`,
`Expected Quantity`, `Unit Cost`, `Currency code`

- `Warehouse` is the Amazon fulfilment centre, formatted `"BHX4 - Coventry, West Midlands"`.
- `External ID` is the EAN barcode (`External Id Type` is `EAN` or `UPC`).
- **"Expected Quantity is the quantity we ship unless the operator changes it."**

**Whole Mapping** — Google Sheet export; UK CSV, DE Excel. One per market. 8 columns:
`ASIN`, `Channel`, `Listings SKU`, `Correct SKU`, `EAN`, `Image Url`, `FBM Price`, `Vendor Price`.
"`Correct SKU` may be a combo (`A+B`) or a pack (`…2PK`, `…APK` = 10)."

**Box Details — "All Listings Details"** — Google Sheet export. 10 columns including
`Box Size`, giving the packing box per SKU (e.g. `"c8box (12126 in)"`, `"Cray bag"`).

### 3.2 Read from `ledsone` via MCP (§4.2)

| Data | Table | Fields | Verified |
|---|---|---|---|
| Stock per warehouse | `inventory.physical_product_stock` + `inventory.products` | SKU, warehouse, quantity. UK: 33 = F2&F3, 1 = Unit 3, 8 = Unit 4, 6 = Unit 18. DE: 5 Duisburg, 7 Trossingen S, 10 Trossingen K | ✔ all seven IDs confirmed, `evidence/08` §3 |
| Product images (fallback) | `inventory.product_images` | SKU, image path | ✔ exists |
| Seller sales, last 30 days *(optional, info)* | `order_management.orders`, `order_item_info`, `order_combo` | component SKU, pieces sold, UK + DE | ✔ exists |
| Vendor sales, last 30 days *(optional, info)* | `order_management.amazon_vendor_sales` | ASIN, units (**UK only**) | ✔ exists; UK-only confirmed, ~14 days stale |

Access is **read-only**: "the dashboard never writes stock."

### 3.3 Created by the dashboard and required to persist (§4.3)

| Data | PDF key | Shared? |
|---|---|---|
| Manual Send Qty per PO line | PO + ASIN | **Yes** |
| Manual warehouse per PO line | PO + ASIN | **Yes** |
| Keep / Cut per Amazon warehouse | **PO file** + Amazon FC | **Yes** |
| Corrected Correct SKU, EAN, Image Url; added mappings for missing ASINs | Market + ASIN | **Yes** |
| Corrected box size | Market + Correct SKU | **Yes** |
| Settings: stock limit (default 50), £ minimum (default 30), theme | User | No |

The "PO + ASIN" key is challenged by Q1. Note the asymmetry the PDF itself draws: Keep/Cut is keyed on
the **PO file**, while quantities and warehouses are keyed on PO + ASIN alone — the existing code gets
this backwards and keys Keep/Cut on the FC only (**D7**).

---

## 4. Screens, filters, reports

**One web page, header + three tabs**, tab names carrying the market (e.g. `Whole Mapping (UK)`).

| Tab | Shows | Actions |
|---|---|---|
| **Edit Line Sheet** | Summary cards (PO lines, POs, Amazon FCs, unique SKUs, combo lines, units, PO value); PO lines **exactly as uploaded**, sorted by Amazon warehouse A–Z; Warehouse value check table (WH No, Amazon warehouse, lines, send/expected units, send value £, Keep/Cut) | Search, filters, show/hide columns, sort, Excel/CSV export, set £ minimum, Keep/Cut a warehouse |
| **Whole Mapping** | Mapping rows with Box Size and product image | Comma-separated multi-search, quick filters, inline edit of Correct SKU / EAN / Image Url / Box Size (✎, Undo), add Correct SKU + image for PO ASINs not in mapping, upload new mapping, upload new box details, export |
| **Stock Check** | PO lines with Correct SKU, stock per warehouse, chosen warehouse, Send Qty; unit and view buttons | Change warehouse per line, change Send Qty, refresh live stock, view/download every report |

**Stock Check button rows** — Row 1: F2&F3, Unit 3, Unit 4 (DE: Germany), then Box Summary and Out of
stock, which cover all units. Row 2 appears only after a unit is chosen: Packlist, Warehouse Transfer,
Barcode, New Format for that unit. "Every button shows its line count, and **a unit's count must equal
its Packlist count.**"

**Filters combine (AND). Exports always download what the filters show.**

Full filter inventory is in PDF §6 and is reproduced in the feature matrix of
`existing-feature-audit.md` §3.8 — all are implemented.

### Reports (§8)

"All reports use Send Qty and the current filters." File names carry market, PO type, unit, WH number
(Bulk) and date, e.g. `Packlist_UK_Bulk_Unit3_WH01_BHX4_2026-11-04.csv`.

| Report | Format | Contract |
|---|---|---|
| **Packlist** | CSV | Order ID (PO), Lineitem name (External ID), Lineitem SKU (Correct SKU), Lineitem quantity, Shipping address line1 ("BHX4 - Coventry"), line2 ("West Midlands") |
| **Warehouse Transfer** | CSV | PO, Vendor, Warehouse, External ID, Model Number, Quantity Requested, Correct |
| **Barcode labels** | PDF A4 | 3 × 9 per page (60.5 × 27.1 mm), dashed cut lines. Each label: "WH 01 - 06.11.2026" (date picked by user), EAN-13 barcode of External ID, number under it. **One label per unit shipped, in Packlist order.** Page number "1 / 25" bottom right |
| **New Format** (picking sheet) | HTML to print / save as PDF, A4 | Top: Line items, Total units, WH No's, Start date, End date (Weekly = PO window, Bulk = current month; **MM/DD/YYYY**), unit name box. Table: WH No, Image, Lineitem SKU, Address 1, PO ID, Barcode, Quantity, Box No. WH No only on a warehouse's first row; red line between warehouses; Box No column 120 px wide; **row height by quantity (1–7 normal, 8–12 four lines, 13–30 six, 31+ eight)** so staff can write box splits |
| **Box Summary** | screen + Excel/CSV | Screen: Lineitem SKU, Quantity, Box size (editable). Download: **Box size, Units only** |
| **All 4 files** | ZIP | Packlist, Transfer, Barcode, New Format for the unit; Bulk: one folder per warehouse ("WH01_BHX4") |
| **Table exports** | Excel/CSV | Edit Line Sheet, Whole Mapping (with Box Size), Stock Check |

**Image precedence, quoted:** "use the Whole Mapping image; if the link fails, the Box Details image;
then the Ledsone DB image."

---

## 5. Non-functional requirements (§9)

| Requirement | Verbatim | Current state |
|---|---|---|
| **Shared data** | "stored centrally so every user sees the same state (**today they live in each browser only**)" | **Not met** — the PDF already names this gap |
| **Live data** | Stock and images load on upload, on market/PO-type change, and on Refresh; show the stock date. "Read-only access — the dashboard never writes stock" | Partly met; works only inside claude.ai |
| **Performance** | "A PO of about **500 lines** with a **6,000-row mapping** must filter and switch tabs without noticeable delay" | At risk — no memoisation (**D9**) |
| **Printing** | "New Format and Barcode print correctly on A4 from Chrome" | Not verified |
| **Access** | "Internal LEDSone staff only, **behind a login**" | **Not met** — no auth exists |
| **Theme** | Light and dark | Met (Light/Dark/Auto) |

## 6. Acceptance criteria (§10) — verbatim, as the Phase 10 gate

1. Uploading a PO shows **every line exactly as in the file** (same count, same values).
2. Send Qty **equals Expected Quantity** unless the operator changes it.
3. A line's unit count equals its Packlist, Transfer and New Format line counts; **Barcode labels equal
   total Send Qty**.
4. Warehouse choice follows rule 5 (F2&F3 → Unit 3 → Unit 4, stock ≥ 50, combo parts present,
   WCB/CL/CNP skip Unit 4).
5. A manual warehouse or quantity **survives a page reload and is visible to another user**.
6. WH numbers are the same on the value check table, dropdowns, file names, New Format and labels, and
   **skip cut warehouses**.
7. DE POs show one Germany unit and use the DE mapping.
8. Bulk PO downloads one file per Amazon warehouse or one combined file.

Criterion 5 is the only one that **cannot pass** in the current implementation, and it is the reason
Phase 5 (centralized persistence) is on the critical path.

---

## 7. Where the PDF is silent or self-contradictory

Catalogued fully in `open-questions.md`. In brief:

| Gap | Where |
|---|---|
| Pack threshold: pieces or packs? | Rule 4 vs rule 5 contradict each other (Q2) |
| Currency for the £30 rule | Rule 8 says £; the supplied PO is EUR (Q9) |
| Is PO + ASIN unique? | §4.3 asserts the key; nothing guarantees it (Q1) |
| Combo parts on the Unit 18 path | Rule 5 is silent (Q4) |
| May Send Qty exceed Expected? | Rule 1 only forbids automatic cuts (Q8) |
| `quantity` vs `reserved_quantity` | §4.2 names only "quantity" (Q6) |
| Bulk SKU grouping direction | Rule 10 says "grouped by SKU", not how (noted in audit §3.8) |
| Where a backend may run | Not addressed at all (Q11) |

---

## Limitations

1. **Two embedded images were not analysed.** Page 2 carries the "end-to-end workflow · 5 steps"
   diagram; page 6 carries the "Stock Check wireframe · example data from PO 5SXTWU4K". Their content is
   not in the extracted text. The page 6 wireframe is the **only** picture of the intended Stock Check
   layout and must be reviewed by eye before Phase 3.
2. **The reference files named in §8 were not supplied** — "the user's reference files New Format Unit 3 /
   Unit 5 PDFs, Barcode.pdf sample, Box Summary sheet screenshot, Packlist CSV sample". Report layout was
   therefore compared against the PDF's prose only. The barcode label geometry in the existing code
   (60.5 × 27.1 mm) is described in its own comment as "measured from the sample Barcode.pdf", so that
   sample existed at some point and should be requested.
3. **This document paraphrases nothing that matters.** Where a rule's exact wording carries the decision,
   it is quoted. The full extracted text is at `evidence/01_requirements_pdf_text.txt`; prefer it over
   this summary in any dispute.
