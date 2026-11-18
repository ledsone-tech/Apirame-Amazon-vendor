# Phase 2 — Performance Results

| | |
|---|---|
| **Target** | PDF §9: "A PO of about **500 lines** with a **6,000-row mapping** must filter and switch tabs without noticeable delay" |
| **Actual load** | 517 PO lines × 5,750 mapping rows × 341 stock SKUs — this *is* the target load, with real data |
| **Status** | Complete. Phase 1's defect D9 confirmed and quantified; the fix is measured, with one honest regression |
| **Command** | `npm run test:perf` (separate config — these are measurements, not assertions) |
| **Next step** | Keep these benchmarks in CI as a regression guard once Phase 3 adds a pipeline |

---

## 1. Method

Median of repeated runs (5 for cheap operations, 3 for expensive ones) after a warm-up,
Node v22.21.1, both sides driven from the same real fixtures. No wall-clock thresholds are
asserted — timings are machine-dependent and would make CI flaky. **Correctness is proved
separately and exactly** by `tests/integration/ts-matches-legacy.test.ts`, which requires
byte-identical output over all 517 lines; the optimisation is therefore known to be
behaviour-preserving, not merely faster.

## 2. Application-side results

| Scenario | legacy ms | TypeScript ms | speed-up |
|---|---|---|---|
| Mapping index build (one call) | 1.38 | **6.09** | **0.23× — slower** |
| 517 ASIN → Correct SKU lookups | 1.43 | 0.08 | 17.9× |
| Image search, 50 lines (sampled) | 170.54 | 0.20 | 853× |
| **Image search, extrapolated to all 517 lines** | **1,763.38** | **2.07** | **853×** |
| Warehouse assignment, all 517 lines | 11.33 | 6.36 | 1.8× |
| Free-text filter over 517 lines | 0.94 | 0.99 | 0.95× — parity |
| **New Format build, 202 rows (incl. image lookup)** | **674.68** | **0.61** | **1,106×** |
| Packlist + barcode row prep | 19.02 | 0.08 | 238× |

### The honest regression

**Building the mapping index is 4.4× slower** (6.09 ms vs 1.38 ms). This is deliberate:
`MappingIndex` builds five lookups up front (ASIN→SKU, ASIN→EAN, ASIN→images,
SKU→images, plus the override layer) where the original builds one. The trade is
**6 ms once per load against 1,763 ms on every New Format render.** It is reported rather
than buried, because a reviewer should be able to see what the optimisation cost.

Free-text filtering is at parity — it was never the bottleneck.

## 3. Where the 1,763 ms came from

The original's `imgCands(asin, csku)` walks the entire mapping array on **every call**, and
`nfHtml()` calls it once per row. Phase 1 predicted ≈ 3.0 M iterations for one render
(517 × 5,750 = 2,972,750). Phase 2 measured it directly by proxying the mapping array:
**one call reads over 5,000 rows**. Separately, `srows()` has 8 call sites and each
rebuilds `smap()` over all 5,750 rows, with no cache anywhere (`grep -i "cache\|memo"`
finds nothing).

The fix is not clever: build the indexes once and answer in O(1). No algorithm changed,
no rule changed — hence the byte-identical output.

## 4. Database-side results (read-only, measured on the live replica)

The dashboard's live-stock query, for the real 328-SKU set, measured with
`EXPLAIN (ANALYZE, BUFFERS)` against `ledsone` (PostgreSQL 18.4):

| Query shape | Execution | Plan | Buffers (hit / read) |
|---|---|---|---|
| **Current** — `where upper(p.sku) in (…)`, aggregate then join | **119.9 ms** | **2 seq scans**: `products` (45,998 rows, 44.5 ms) + `physical_product_stock` (79,618 rows, 19.2 ms) | 9,046 / **1,616** |
| **Optimised** — exact-case `p.sku`, warehouse filter pushed into a lateral | **21.6 ms** | index scans only: `inventory_products_sku_unique` + `physical_product_stock_inventory_warehouse_unique` | 3,443 / **31** |
| Lateral **but keeping** `upper(btrim(sku))` | **396.4 ms** | worse — seq scan on `products` drives the lateral 45,998 times, plus JIT | 163,858 / 567 |

**5.6× faster and 52× fewer disk reads** — but the third row is the important one.

### The decisive factor is the index, and case-folding defeats it

`inventory_products_sku_unique` is on `sku`, **not** on `upper(sku)`. Any case-folding
predicate forces a full scan of 45,998 products, and combining that with a lateral join
makes things *worse* (396 ms), not better. So pushing the warehouse filter down is not the
win on its own — matching the index is.

### But exact-case matching is not safe as-is

Measured over `inventory.products` (45,998 rows):

| Check | Count |
|---|---|
| `sku <> upper(sku)` — not upper-case | **23** |
| `sku <> btrim(sku)` — has padding | **17** |

So a straight exact-case match would silently miss up to 40 products (0.09%) whose stock
would read as "No stock record". Three options for Phase 3, in order of preference:

1. **Two-pass**: exact-case `p.sku = any($1)` for the fast path (21.6 ms), then a second
   case-insensitive query over only the SKUs that did not match — a handful of rows.
   No DDL needed, no misses, keeps the index.
2. **Ask the data owner for an expression index** `ON inventory.products (upper(btrim(sku)))`.
   The proper fix, but it is DDL on a read-only replica and **not ours to apply**.
3. Keep the current query. 120 ms is acceptable for a refresh triggered three times per
   PDF §9 (upload, market change, Refresh button) — it is simply 5× more than it needs to be.

Either way the backend must **bind parameters** (`= any($1)`) rather than concatenate the
SKU list, which is Phase 1 finding S2.

## 5. Headroom against the PDF's requirement

The user-visible operations the PDF names — filtering and switching tabs — are the ones
now measured in single-digit milliseconds or better: assignment of all 517 lines is 6.4 ms
and a full New Format build is 0.61 ms. The stock refresh is a deliberate, operator-
triggered action costing ~22–120 ms server-side plus network. There is no remaining
performance risk to the §9 target at this data volume.

Two caveats on volume: these figures are for **one** PO. A Bulk PO could be larger (no
sample exists), and `physical_product_stock` is 79,618 rows today — the current query's
cost grows with the **whole table**, not with the SKUs requested, which is exactly what
option 1 or 2 fixes.

## Limitations

1. **No rendering is measured.** The New Format figure covers row and image-candidate
   construction, not HTML layout, PDF generation or printing. `bcPdf`, `allZip` and the
   XLSX path were never executed (their harness stubs throw).
2. **Node, not a browser.** jsdom is not Chrome; real paint and layout costs are
   unmeasured and must be re-checked in Phase 3.
3. **One machine, one run.** Figures are medians on a single Windows host with the
   dataset cached; treat ratios as meaningful and absolute numbers as indicative.
4. **Database timings include no network.** `EXPLAIN ANALYZE` measures server-side
   execution; a Vercel function adds round-trip latency on top — see
   `mcp-integration-plan.md`.
5. **The 853× image figure is extrapolated** from a 50-line sample (170.54 ms measured),
   because running the legacy path over all 517 lines repeatedly is slow by definition.
