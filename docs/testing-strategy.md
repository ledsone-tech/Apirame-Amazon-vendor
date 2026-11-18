# Testing Strategy

| | |
|---|---|
| **Source** | PDF §10 acceptance criteria; the rules in §7; the defects in `existing-feature-audit.md` §4 |
| **Status** | Proposal for review. **No tests have been written** |
| **Limitation** | The existing dashboard was never executed during Phase 1 — only read and parsed. Every behavioural claim in the audit is from static analysis and should be confirmed by the characterisation suite in §2 |
| **Next step** | Build the characterisation harness (§2) as the first code of Phase 2 |

---

## 1. Fixtures available now

Everything needed for a realistic suite is already in hand, extracted from the supplied material.

| fixture | contents | source |
|---|---|---|
| **PO-UK-517** | 517 lines, 25 POs, 17 Amazon FCs, 297 ASINs, 231 combo lines, 1,980 units, £10,625.86, **GBP** | `INIT` constant in the HTML |
| **PO-DE-13** | 13 lines, 2 POs, 2 Polish FCs, 9 ASINs, 9 combo lines, 53 units, **EUR** | `EditLineItems (56).csv` |
| **MAP-UK-5750** | 5,750 mapping rows, 5,360 distinct ASIN→Correct SKU, 3,033 distinct components | `MAP0` |
| **MAP-DE** | DE mapping, same 8 columns | `MAP_DE` |
| **BOX-1402** | 1,402 box-detail rows | `BOX0` |
| **STOCK-UK-341** | 341 SKUs, "21 Oct 2026 (snapshot)" | `STOCK0` |
| **STOCK-DE-314** | 314 SKUs, "13 Oct 2026 (snapshot)" | `STOCK_DE0` |
| **SALES-30D** | seller UK+DE to 09 Oct 2026, vendor UK 06 Sep–05 Oct 2026 | `SALES0` |

PO-UK-517 is the primary fixture: it matches the PDF's performance target almost exactly ("about 500
lines with a 6,000-row mapping") and is real data, not synthetic.

**Fixtures that do not exist and must be requested:**

| missing | blocks |
|---|---|
| **A real Bulk PO file** | every rule 10 test; merged units; per-warehouse splitting; the **D1** collision test |
| **A PO with `Expected Quantity` = 0** | the "Expected 0" status path — PO-UK-517 has 0 such lines |
| **A PO where `Expected ≠ Requested`** | PO-UK-517 has 0 such lines; both totals are 1,980 |
| **A PO with one ASIN twice in one PO** | the **D1** key-collision test. Can be synthesised, but a real one proves it occurs |
| **The §8 reference artefacts** | New Format / Barcode / Box Summary / Packlist layout fidelity |

---

## 2. Characterisation tests — build these first

The purpose is not to prove the existing code correct. It is to **pin what it does today** so that
extraction (Phase 2) cannot change behaviour unnoticed.

**Method:** run the current dashboard's logic over PO-UK-517 + MAP-UK-5750 + STOCK-UK-341, snapshot every
output, then require the extracted TypeScript package to reproduce each snapshot byte for byte.

| snapshot | assertion |
|---|---|
| `srows()` output, all 517 rows | every field, including suggested warehouse and status strings |
| `fcSummary()`, all 17 FCs | lines, units, send, value, `low`, `cut` |
| `whMap()` | the FC → WH-number map |
| `plRows(u)` per unit | full CSV body |
| `trRows(u)` per unit | full CSV body |
| `nfRows(u)` + `nfTotals(u)` per unit | rows, totals, row-height band per row |
| `bcRows(u)` per unit | label count and ordering |
| `bcBits(code)` | bit string for every distinct `External ID` in the fixture, incl. the 4 UPC-12 values |
| `boxSumData()` | SKU-grouped and box-grouped output |

**Rule: do not fix any defect in Phase 2.** **D2** (pack division), **D3** (`10PK`), **D5** (Unit 18
parts check) and **D6** (MOS auto-cut) are pinned as-is, then changed in Phase 7 once Q2–Q5 are answered.
Mixing extraction with behaviour change makes a regression impossible to attribute.

---

## 3. Unit tests by business rule

### Rule 1 — Send quantity

| case | expected |
|---|---|
| No operator input | Send Qty = Expected Quantity, every line |
| Operator enters 10 on an Expected-25 line | Send Qty 10, status unchanged |
| Operator enters 0 | moves to Out of stock, status `"Cut (manual)"` |
| Expected Quantity 0 | status `"Expected 0"` (**no fixture — synthesise**) |
| Operator enters above Expected | **Q8 — undefined.** Current code clamps to Expected. Pin after ruling |
| **No automatic reduction** | a property test: for any stock state, with no operator input, Send Qty = Expected Quantity |

The last row is the most important test in the suite. It is the core promise of the product and the
thing **D6** violates when enabled.

### Rule 3 — Combo main product

| `Correct SKU` | main | why |
|---|---|---|
| `LSMS320GY2PK+RPR44WH2PK` | `LSMS320GY2PK` | LS wins |
| `WCB1BM+RPR44WH` | `WCB1BM` | no LS; WC wins (the PDF's own example) |
| `CRSF1205BM+PHNW2RBC5PK+SPUPBM5PK` | `CRSF1205BM` | no LS, no WC; first wins |
| `PLHCBS+LSFT220BS3PK` | `LSFT220BS3PK` | LS wins even in second position |
| single SKU | itself | |
| trailing `" R"` / `" O"` / `" D"` on `Listings SKU` | must not leak into the component | real data carries these suffixes |

### Rule 4 — Packs

| case | expected |
|---|---|
| `X2PK`, base `X` exists | base `X`, size 2 |
| `X3PK`, `X5PK`, `X6PK` | sizes 3, 5, 6 — all present in real data |
| `XAPK` | size **10** |
| `CCBC122PK` | base `CCBC12`, size 2 — **not** `CCBC1` × 22. Single-char capture is deliberate |
| `STCD4845SL10PK`, `STRF50IYE10PK` | **D3 / Q3.** Currently base `…SL1`, size **0**. Verified latent: neither base nor full SKU exists in `inventory.products`, so the line shows "No stock record" either way. Pin, then fix per Q3 |
| `STMT4845WH1PK` | base `STMT4845WH` (exists, 1,016 UK units), size 1 |
| `WCB…`, `CL2R…`, `CL2T…`, `CL3R…`, `CL3T…`, `CNP…` packs | treated as **their own SKU**, no base lookup |
| threshold on a pack | **D2 / Q2 — blocking.** `X2PK` with 60 base pieces, limit 50: pieces reading ships; packs reading (30 < 50) does not |

A data-driven test over all 3,033 real components should assert the special-code regex still misses
nothing: the Phase 1 run found CL prefixes limited to `CL2R`, `CL2T`, `CL3R`, `CL3T` — 200 components,
**0 missed**. Make that a recurring check, since new product codes would break the assumption silently.

### Rule 5 — UK warehouse choice

| main stock (F2&F3, U3, U4, U18) | parts | special? | expected |
|---|---|---|---|
| 100, 0, 0, 0 | ok | no | F2&F3 |
| 10, 100, 0, 0 | ok | no | Unit 3 |
| 10, 10, 100, 0 | ok | no | Unit 4 |
| 10, 10, 100, 0 | ok | **yes** | skips Unit 4 → `Low stock (<50)` |
| 0, 0, 0, 100 | ok | no | **F2&F3** (Unit 18 fallback) |
| 50, 0, 0, 0 | ok | no | F2&F3 — **boundary: ≥ 50, not > 50** |
| 49, 0, 0, 0 | ok | no | `Low stock (<50)` |
| 100, 0, 0, 0 | a part has 0 at F2&F3 | no | `Low stock (combo parts)` |
| 10, 10, 10, 10 | ok | no | `Low stock (<50)` |
| all 0 | — | — | `No stock` |
| no stock record | — | — | `No stock record` / `Stock not loaded` |
| limit switched off | 1, 0, 0, 0 | ok | F2&F3 (threshold becomes 1) |
| 0, 0, 0, 100 | a part has 0 everywhere | no | **D5 / Q4 — undefined.** Current code returns F2&F3 with no parts check |

### Rule 6 — DE

Any stock across warehouses 5 + 7 + 10 → `Germany`; all zero → `No stock`; **no 50-threshold applies**;
`PLU` must be `["Germany"]` after a market switch (it is mutated in `mkSwitch()`, so test the switch,
not just the initial state).

### Rule 7 — Manual warehouse

Manual choice overrides rules 5 and 8; `"Auto"` restores the rule; a manual choice survives a reload
**and is visible to a second user** (criterion 5 — needs Phase 5); manual bypasses the MOS cap
(`r.manual` in the code); legacy `"Unit 5"` migrates to `"F2&F3"`.

### Rule 8 — £30 minimum

| per-FC value | auto-cut | override | expected |
|---|---|---|---|
| 29.99 | on | — | **cut** |
| **30.00** | on | — | **kept** — the PDF's "2 × £15 = £30 is kept" |
| 30.01 | on | — | kept |
| 29.99 | **off** | — | kept |
| 29.99 | on | `keep` | kept |
| 100.00 | on | `cut` | cut |
| EUR PO | on | — | **D8 / Q9 — blocking.** Undefined |

Also assert: a cut FC is excluded from all five reports; a cut FC gets **no** WH number and the remaining
numbers stay contiguous; the value check runs **after** the stock check (the existing code suspends
`FCCUT` while calling `srows()` from `fcSummary()` — that ordering must be preserved).

### Rule 9 — WH numbering

Alphabetical over non-cut FCs, 1-based, zero-padded; the **same** number on the value check table, every
dropdown, every filename, the New Format and every barcode label. A single-source test: assert all
consumers read one `whMap()`.

### Rule 11 — Count equality

For every unit and both PO types:

```
unit line count == Packlist rows == Transfer rows == New Format rows
barcode labels  == Σ Send Qty for that unit
```

And the deliberate exception, asserted so it is never mistaken for a bug:

```
Box Summary rows == distinct (Correct SKU, box size)   -- SKU-grouped, NOT row-grouped
```

---

## 4. Report tests

| report | assertions |
|---|---|
| **Packlist** | 6 columns in §8 order; address split at the first comma — pin `"MAN1 - Altrincham, Manchester, Manchester"` → line1 `"MAN1 - Altrincham"`, line2 `"Manchester, Manchester"` and confirm acceptable; filename matches §8 |
| **Transfer** | 7 columns; **the `Quantity Requested` header carries Send Qty** — pin current behaviour and confirm against §8's "All reports use Send Qty" |
| **Barcode** | 27 labels/page (3×9); 60.5 × 27.1 mm; one label per unit; Packlist order; `"WH 01 - 06.11.2026"`; `"1 / 25"` bottom right; EAN-13 of `External ID`; **the 4 UPC-12 values promote to GTIN-13 via leading `0`** (`827158672428` → `0827158672428`); invalid check digits flagged |
| **New Format** | dates `MM/DD/YYYY`; Weekly = min `Window start` / max `Window end` (fixture: all `14/09/2026`, parsed `dd/MM/yyyy`); Bulk = current month 1st→last; row heights 1–7 normal / 8–12 four lines / 13–30 six / 31+ eight; WH No only on a warehouse's first row; red separator between warehouses; Box No column 120 px |
| **Box Summary** | screen = SKU/Quantity/Box size; download = `["Box size","Units"]` only; covers all units when "all" is selected |
| **ZIP** | 4 files per unit; Bulk = one folder per warehouse named `WH01_BHX4`; filename `All_Files_UK_Bulk_Unit3_<date>.zip` |
| **Filters** | every report respects the active filters (§6) |

---

## 5. Data integrity tests

Recurring checks over live data, from `evidence/08`:

| check | current result | why |
|---|---|---|
| `upper(sku)` collisions in `inventory.products` | **0** | the dashboard keys stock by `upper(sku)`; a collision would silently lose stock |
| rows dropped by `products` ⋈ `physical_product_stock` | — | **no foreign keys exist**; count and surface, never lose quietly |
| `(inventory, warehouse)` uniqueness | UNIQUE index present | guarantees the `sum(case when …)` pivot cannot double-count |
| warehouse IDs 33, 1, 8, 6, 5, 7, 10 all present | all present | warehouse 33 is still named `unit5`, so map by **id**, never by name |
| `amazon_vendor_sales` rows per (ASIN, day) | **max 1** | no double-count today; would break if DE data is added (Q10) |
| `amazon_vendor_sales` `max(end_date)` | 2026-11-04 | ~14 days stale; assert an as-at date is displayed |
| **`ledsone` is unwritable** | — | assert `INSERT`/`UPDATE` is **refused by the database**, not merely unattempted |

That last one is the most important test in this section. §9 says "the dashboard never writes stock";
the only trustworthy proof is a failing write.

---

## 6. Non-functional tests

| requirement | test |
|---|---|
| Performance (§9) | PO-UK-517 + MAP-UK-5750: filter, sort and tab-switch within budget. Specifically target **D9** — `imgCands()` currently walks all 5,750 mapping rows per row, ≈3.0 M iterations for one New Format render |
| Printing (§9) | manual Chrome A4 print of New Format and Barcode; compare against the §8 reference artefacts **once obtained** |
| Theme | light, dark and auto render every tab and every report preview |
| Concurrency (§9, criterion 5) | two sessions edit the same batch; both see each other's decisions; last-write-wins is explicit, not accidental |
| Security | unauthenticated access refused on every route; role checks per §2; SQL uses bound parameters (**S2**); SRI on CDN libraries (**S5**); `esc()` widened to cover `'` (**S6**) |

---

## 7. Acceptance suite — the Phase 10 gate

The eight §10 criteria, automated. Each maps to tests above:

| # | criterion | covered by |
|---|---|---|
| 1 | Every line exactly as in the file | §2 parser test; `line_count` assertion |
| 2 | Send Qty = Expected Quantity unless changed | §3 rule 1, incl. the property test |
| 3 | Counts match; labels = Σ Send Qty | §3 rule 11 |
| 4 | Warehouse choice follows rule 5 | §3 rule 5 table |
| 5 | **Manual choice survives reload and is visible to another user** | §6 concurrency — **cannot pass before Phase 5** |
| 6 | WH numbers consistent and skip cuts | §3 rule 9 |
| 7 | DE shows one Germany unit, uses the DE mapping | §3 rule 6 |
| 8 | Bulk downloads per-warehouse or combined | §4 ZIP — **needs a real Bulk PO** |

Plus the PDF's worked example, verbatim, as a single named test:

> PO 5SXTWU4K · `WCB1BM+RPR44WH` · Expected 51 · main `WCB1BM` · F2&F3 holds 39 · operator keeps F2&F3
> · **Send Qty stays 51.**

One line that exercises a `WCB` special code, a combo, a manual override defeating the 50-piece rule,
and the no-auto-cut guarantee. If this test passes, the core of the product works.

---

## Limitations

1. **Nothing has been executed.** Phase 1 read and parsed the dashboard; it never ran it. The audit's
   behavioural claims are static-analysis conclusions, and §2's characterisation suite is what will
   confirm or correct them.
2. **Two blocking ambiguities cannot be tested yet.** Q2 (pack threshold) and Q9 (currency) have no
   correct answer to assert against. Tests for them are written as "pin current behaviour", to be
   replaced once ruled.
3. **No Bulk PO fixture exists**, so every rule 10 test and criterion 8 are unimplementable today.
4. **No §8 reference artefacts**, so report layout can only be checked against the PDF's prose.
5. **Three fixtures must be synthesised** — Expected Quantity 0, Expected ≠ Requested, and one ASIN twice
   in one PO — because the real data contains none. Synthetic fixtures prove the code path works; they do
   not prove the case occurs in practice, which is what Q1 asks.
