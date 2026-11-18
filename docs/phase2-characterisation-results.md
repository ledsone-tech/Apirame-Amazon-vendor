# Phase 2 — Characterisation Results

| | |
|---|---|
| **Status** | Complete. **276 passed, 4 NOT RUN, 0 failed.** Domain coverage 99.41% statements |
| **Method** | The original dashboard is executed in jsdom and its behaviour recorded; the extracted TypeScript is then asserted to reproduce it |
| **Headline** | The TypeScript domain reproduces the original **exactly** across all 517 PO lines, 3 units and 5 reports — so Phase 3 can migrate the logic without changing a single operator-visible value |
| **Next step** | `docs/phase3-implementation-plan.md` |

---

## 1. Commands

```bash
npm install            # 185 packages
npm run fixtures       # extract real datasets from the dashboard HTML (read-only)
node tools/record-baseline.mjs   # record the golden file
npm test               # the whole suite
npm run coverage       # suite + coverage report
npm run test:perf      # benchmarks (separate config; measurements, not assertions)
npm run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
```

`npm run fixtures` and `record-baseline` must be run before `npm test`; the suite fails
with a clear message if a fixture is missing rather than silently skipping.

## 2. Results

```
Test Files  7 passed (7)
     Tests  276 passed | 4 skipped (280)
```

| Suite | File | Tests | Result |
|---|---|---|---|
| Characterisation — legacy baseline | `tests/characterisation/legacy-baseline.test.ts` | 34 | **PASS** |
| Characterisation — defects D1–D10 | `tests/characterisation/defects.test.ts` | 25 + 4 NOT RUN | **PASS** |
| Business rules — warehouse, packs, DE | `tests/business-rules/warehouse-rules.test.ts` | 52 | **PASS** |
| Business rules — PO parsing | `tests/business-rules/po-parsing.test.ts` | 33 | **PASS** |
| Business rules — decisions, £30, WH no. | `tests/business-rules/decisions-and-minimum.test.ts` | 76 | **PASS** |
| Business rules — mapping, reports | `tests/business-rules/mapping-and-reports.test.ts` | 56 | **PASS** |
| Integration — **TS vs legacy equivalence** | `tests/integration/ts-matches-legacy.test.ts` | 29 | **PASS** |
| Performance (separate config) | `tests/performance/baseline.test.ts` | 8 | **PASS** (measurements) |

`typecheck`: clean, under `strict`, `noUncheckedIndexedAccess` and
`exactOptionalPropertyTypes`.

### Coverage (domain only; the legacy harness is excluded as the code under test)

```
All files          |   99.41 % stmts | 86.66 % branch | 98.66 % funcs
 warehouse/select.ts |   100   |  95.00   <- rules 5 and 6
 reports/barcode.ts  |   100   |  96.29
 reports/builders.ts |   100   |  90.90
 decisions/*.ts      |   99.59 |  90.69
 mapping/*.ts        |   98.70 |  80.41
 po/parser.ts        |   98.07 |  80.88
 policy/policies.ts  |   99.38 |  87.50
 inventory/stock.ts  |   100   |  77.50
```

## 3. The golden record

`tests/fixtures/baseline-uk-weekly.json` holds the original dashboard's output over the
real 517-line UK Weekly PO. Recorded figures, all now test-enforced:

| Measure | Value |
|---|---|
| PO lines | 517 |
| Mapping rows / stock SKUs | 5,750 / 341 (as at "21 Oct 2026 (snapshot)") |
| Unmapped lines | **0** |
| Total Expected Quantity | 1,980 |
| Total Send Qty | **1,366** |
| Warehouse statuses | `Unit 3` 202 · `F2&F3` 168 · `Low stock (<50)` 68 · `Unit 4` 44 · `No stock` 19 · `Stock not loaded` 9 · `Low stock (combo parts)` 7 |
| Amazon FCs | 17, numbered WH 01–17 alphabetically |
| FCs cut by the £30 rule | **0** (all 17 clear it) |
| Distinct Correct SKUs / External IDs | 248 / 297 |

**Why Send Qty (1,366) is less than Expected (1,980) and this is *not* an automatic cut:**
414 lines route to a unit and carry their full Expected Quantity; the other **103** lines
could not be placed by rule 5 (low stock, no stock, or no stock record) and sit at 0,
awaiting an operator decision. They appear in the Out-of-stock view and the operator can
place them manually — which is exactly the PDF's worked example. Rule 1 is intact: a test
asserts that **every** line routed to a unit has `Send Qty === Expected Quantity`.

## 4. Rule 11 verified by execution, per unit

| Unit | unit lines | Packlist | Transfer | New Format | Barcode labels | Σ Send Qty |
|---|---|---|---|---|---|---|
| F2&F3 | 168 | 168 | 168 | 168 | **542** | **542** |
| Unit 3 | 202 | 202 | 202 | 202 | **711** | **711** |
| Unit 4 | 44 | 44 | 44 | 44 | **113** | **113** |

Box Summary is deliberately outside this chain: it groups by Correct SKU, so for F2&F3 it
yields 75 SKU rows against 168 Packlist lines. A test asserts it is **strictly fewer** and
that its unit total still reconciles to the Packlist's Send Qty total — the Phase 1
"three grains" interpretation, now executable.

## 5. Equivalence: TypeScript vs the original

29 tests, all passing, over the full real dataset:

| What was compared | Scope | Result |
|---|---|---|
| Warehouse assignment | all **517** lines | identical |
| Stock SKU label | all 517 | identical, incl. the `×` (U+00D7) pack separator |
| Three visible stock columns | all 517 | identical |
| Per-component tooltip text | all 517 | identical |
| Send Qty | all 517 | identical |
| `mainComponent` | all 248 distinct Correct SKUs | identical |
| `resolveStock` | all **273** distinct components | identical (sku, pack size, pieces) |
| `fcSummary` | all 17 FCs | identical value, `low`, `cut` |
| WH numbering | 17 FCs | identical |
| Packlist rows | 3 units, 414 rows | **byte-identical** |
| Transfer rows | 3 units, 414 rows | **byte-identical** |
| New Format rows + totals | 3 units, 414 rows | identical incl. separators |
| Barcode labels | 1,366 labels | identical count, order, PO, code, SKU, WH |
| Box Summary | 3 units | identical per-SKU and per-box |
| EAN-13 bits | all **297** External IDs | identical bit strings |

### Two real differences found and fixed in the port

Both were in the new TypeScript, found *because* the equivalence test exists:

1. **`×` vs `x`.** The original labels a pack `"ABC ×2"` using U+00D7. The port used ASCII
   `x`, which would have silently changed an operator-facing column.
   `src/domain/warehouse/select.ts` now uses `×`, pinned by test.
2. **Blank Stock SKU on an unresolved line.** The original shows the main component name
   when nothing resolves (`stockSku: st ? … : main`); the port returned `""`, blanking the
   column for the 9 "Stock not loaded" lines.

A third bug was found by the business-rule suite: the resolve pipeline overwrote the
rule-8 `"Cut (low value)"` status with `"Cut (manual)"`, because it tested the
already-zeroed quantity. Fixed by deciding the status before zeroing.

### Ordering: a real semantic difference, reconciled deliberately

The original's `load()` applies a **stable sort by Amazon FC** to its row array, so every
downstream read runs in FC order. The TypeScript keeps the file's own order and carries
`rowOrdinal` as the canonical identity, treating display order as a separate concern
(`sortByAmazonFc`). The equivalence test feeds the TS pipeline the FC-sorted sequence so
like is compared with like. This is a design choice, documented here so it is not
mistaken for a defect: **identity must not depend on display order**, which is precisely
the Q1 problem.

## 6. The PDF's worked example, as a test

```
PO 5SXTWU4K · WCB1BM+RPR44WH · Expected 51 · main WCB1BM
F2&F3 holds only 39 · operator keeps F2&F3 · Send Qty stays 51
```

Asserted in `decisions-and-minimum.test.ts`: the rule alone yields `Low stock (<50)`;
with the manual warehouse the line becomes `F2&F3` with **Send Qty 51** and counts as
approved. One test exercising a WCB special code, a combo, a manual override defeating
the 50-piece rule, and the no-auto-cut guarantee.

## 7. Figure correction

The Phase 2 brief states "Phase 1 reported 530 lines and 27 POs. Confirm these figures
from the source file." Confirmed and corrected:

| Dataset | Lines | POs |
|---|---|---|
| `EditLineItems (56).csv` — the separately supplied file | **13** | **2** |
| `INIT` — the real PO embedded in the dashboard HTML | **517** | **25** |
| **Combined** | **530** | **27** |

530 / 27 is the **combined** total, not the supplied CSV. The supplied CSV alone is 13
lines, 2 POs, 2 Polish FCs, **EUR**. Both figures are now asserted by test.

## 8. NOT RUN — 4 tests, deliberately skipped rather than claimed

| Test | Why |
|---|---|
| A4 print fidelity of New Format and Barcode from Chrome | needs a real browser print |
| Barcode PDF visual diff vs `Barcode.pdf` | reference artefact **not supplied** |
| Packlist byte-diff vs the sample Packlist CSV | reference artefact **not supplied** |
| Bulk PO rule 10 end-to-end | **no Bulk PO sample exists** in any supplied material |

Additionally **not executed at all**: `bcPdf` (jsPDF), `allZip` (JSZip) and the XLSX
upload path. Their harness stubs throw, so no result from them can be mistaken for a pass.

## 9. Safe, minimal fixes applied

Only three, all in the **new** TypeScript, all driven by a failing test. **The original
dashboard was not modified.**

| Fix | File | Driven by |
|---|---|---|
| `×` (U+00D7) pack separator | `warehouse/select.ts` | equivalence test |
| Main component name shown when stock does not resolve | `warehouse/select.ts` | equivalence test |
| Status decided before the quantity is zeroed | `decisions/resolve.ts` | business-rule test |
| `MERGED_UNITS` widening | `decisions/resolve.ts` | `tsc` under strict |

No defect found in the original was "fixed on the way past": **D2**, **D3**, **D5**,
**D6** are all reproduced as-is and gated behind explicit policies.

## Limitations

1. **Static rendering, PDF generation, ZIP building and XLSX ingestion are unverified.**
2. **No Bulk PO and no DE PO** exist as real fixtures; both are covered by synthetic cases only.
3. The suite proves the TypeScript **matches the original**. Where the original contradicts
   the PDF (D2, D5, D6), matching it is the *intended* outcome of Phase 2, not an
   endorsement — see `phase2-business-decisions.md`.
4. **Dev-dependency advisories:** `npm audit` reports 11 (4 moderate, 4 high, 3 critical)
   in vitest transitives (`tinypool`, `picomatch`, `minimatch`, `glob`, `@vitest/mocker`) —
   all ReDoS/DoS classes in the local test runner, none in any shipped path. Not force-upgraded,
   because `audit fix --force` bumps vitest across a major version and would risk the harness.
   To be revisited when Phase 3 sets up CI.
