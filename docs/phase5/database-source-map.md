# Phase 5A — Database Source Map

**Status:** discovery complete, read-only. No implementation has started.
**Database:** `ledsone` PostgreSQL replica, via authorised read-only MCP (`execute_sql_ledsone`).
**Discovery date:** 2026-11-20. Every figure below was measured on that date, not inherited
from the Phase 1–4 reports or from the supplied skills ZIPs.
**Writes performed:** none. Every statement in this discovery was a `SELECT`.

---

## 0. How to read this document

The brief named a list of *candidate* tables. Candidates are not sources. For each of the
ten modules below the entry states the **actual** physical table, the grain, the filters that
make the number mean what the requirement says it means, and — where the data does not exist
— says so instead of substituting something that merely looks similar.

Three conventions are used throughout:

- **VERIFIED** — measured against the live replica, figure quoted.
- **PARTIAL** — the source exists but does not cover the whole requirement.
- **ABSENT** — searched for and not present. The search is stated so it can be repeated.

---

## 1. Corrections to the brief's assumptions

These matter before anything else, because four of them would each have produced a wrong
number that still rendered on screen.

| # | The brief assumed | Reality (verified) |
|---|---|---|
| C1 | `order_management.vendor_sales` | **No such table.** The real one is `order_management.amazon_vendor_sales`. |
| C2 | Vendor data covers UK and DE | **UK only.** `marketplace_id` is `A1F83G8C2ARO7P` for 100% of rows; `currency_code` is `GBP` for 100% of rows. There is **no DE Vendor row of any kind**. |
| C3 | `customer_service.amazon_returns` might be Vendor returns | **It is not.** `fulfilment` is only ever `fbm` or `fba` across all 17,445 rows. These are Seller 3P returns. |
| C4 | Product cost exists for margin/stock value | **ABSENT.** No cost column exists in `inventory.products`, `suppliers.order_items`, or anywhere else in the catalogue. |
| C5 | `business_reports.amz_traffic_by_asin` | Renamed. The live tables are `amz_sales_and_traffic_by_asin` / `_by_sku` / `_by_date`. |

**Schemas present (18):** `listings` (27 tables), `google_ads` (21), `order_management` (21),
`suppliers` (18), `customer_service` (14), `employee_management` (10), `accounting` (10),
`inventory` (10), `ebay_campaigns` (8+2 views), `amazon_campaigns` (8),
`google_search_console` (7), `business_reports` (7), `public` (4), `configurator` (3),
`customers` (3), `staff` (3), `google_analytics` (2), `amazon_fba` (1).

---

## 2. The one authoritative Vendor 1P source

### `order_management.amazon_vendor_sales` — VERIFIED

This is the **only** table in the entire database that contains Amazon Vendor (1P) data.
Everything else named "amazon" in this database is Seller Central (3P).

**Columns (23):** `id, source_id, sub_source, market_place, marketplace_id, report_period,
distributor_view, selling_program, start_date, end_date, asin, customer_returns,
ordered_units, ordered_revenue, shipped_units, shipped_cogs, shipped_revenue, currency_code,
last_updated_date, source_created_at, source_updated_at, synced_at, is_period_total`

**Grain — verified unique.** `(report_period, asin, start_date)` has **0 duplicate keys**
and `max(rows per key) = 1`, across both period types. No `DISTINCT ON` or de-duplication
is required. This is unusual for this estate and is worth not re-litigating later.

**Two period grains that overlap and must never be summed together:**

| `report_period` | Rows | ASINs | Coverage | Use for |
|---|---|---|---|---|
| `DAY` | 60,673 | 935 | 2026-08-16 → 2026-11-16 | recent trend, weekly reports |
| `MONTH` | 19,125 | 1,115 | 2023-09-01 → 2026-10-31 | the 3-month window, MoM, history |

> **DAY only reaches back to 2026-08-16** — 92 days before discovery. A "rolling three months"
> computed from `DAY` would sit exactly on the edge of its own history and silently report
> every older product as a non-seller. **The 3-month no-sales rule must be computed from
> `MONTH`.** This is the single most consequential finding for Module 2.

**The `is_period_total` trap.** 93 `DAY` rows and 38 `MONTH` rows carry
`is_period_total = true` and share **one sentinel `asin` value**. These are report totals, not
products. Every query in this project must carry `WHERE is_period_total = false`. Omitting it
roughly doubles revenue totals and invents a phantom best-seller.

**Fixed dimensions (no filtering decision needed, but assert them):**
`distributor_view = MANUFACTURING`, `selling_program = RETAIL`, `marketplace_id =
A1F83G8C2ARO7P`, `currency_code = GBP` — single-valued across all 79,929 rows.

**Freshness.** `max(synced_at) = 2026-11-20` (same day). `max(last_updated_date) = 2026-11-16`
for DAY; `2026-11-02` for MONTH. So the feed is live, but **Vendor data lags ~4 days** and the
current month is always partial. Reports must label the window, not imply completeness.

**The metric columns, and what each one actually means:**

| Column | Nulls | Meaning | Verified figure (MONTH, 12m to 2026-10-31) |
|---|---|---|---|
| `ordered_units` | 0 | units Amazon's customers ordered | 74,453 |
| `shipped_units` | 0 | units actually shipped | 74,141 |
| `shipped_revenue` | 0 | **Amazon's retail selling price** × units | £677,949.08 |
| `shipped_cogs` | 0 | **what Amazon paid LEDSone** | see §6 |
| `customer_returns` | 0 | **Vendor 1P returned units** | 3,633 |

`ordered` vs `shipped` differ by only 0.4%, so either answers "sales"; **`shipped_*` is the
correct basis** for revenue and for the return denominator, because returns can only arise
from shipped units.

---

## 3. Module-by-module source map

### Module 1 — PO Alerts & Tracking · source: **Supabase only**

| | |
|---|---|
| **Requirement** | Detect new Amazon Vendor POs; notify; show PO/ASIN/SKU/qty/unit price/value/dates; track acceptance, dispatch, delivery, receiving |
| **LEDSone source** | **ABSENT.** No PO table exists. Searched every column in every schema for `%purchase%`, `%po_number%` — the only hits are advertising `purchases_14d` counters and `suppliers.orders` (inbound supplier container orders, a different business object with no Amazon PO number, no ASIN and no unit price). |
| **Actual source** | `po_batch` + `po_line` in **Supabase** — already built and already carrying every display field the requirement asks for: `po`, `asin`, `amazon_fc`, `expected_qty`, `unit_cost numeric(12,4)`, `currency_code`, `window_start`, `window_end`. |
| **Grain** | one row per PO line; identity `(batch_id, row_ordinal)` |
| **UK/DE filter** | `po_batch.market` (the existing upload carries the market) |
| **Channel** | Vendor 1P by construction — the file is a Vendor Central export |
| **Freshness** | event-driven: whenever an operator uploads |
| **Completeness** | **PARTIAL.** Everything *on the PO file* is available. Acceptance / dispatch / delivery / receiving status is **ABSENT** — it is Amazon-side state that appears in no file we hold and in no table. |
| **Implementation** | Notify on **new imported PO batch**, labelled *"New imported PO"* — never *"New Amazon PO received"*. Add the four lifecycle states as **operator-set** fields with an explicit `source = 'manual'`, so an API adapter can later overwrite them with `source = 'amazon'` without a migration. |

### Module 2 — Three-Month No-Sales · source: **`amazon_vendor_sales` (MONTH) + mapping + stock**

| | |
|---|---|
| **Requirement** | Vendor stock on hand, zero Vendor sales for 3 months; show SKU, stock, **stock value**, last sale date |
| **Sales source** | `order_management.amazon_vendor_sales`, `report_period='MONTH'`, `is_period_total=false` |
| **Window** | `start_date >= date_trunc('month', now()) - interval '3 months'`; "sold" = `sum(shipped_units) > 0` |
| **ASIN→SKU** | `listings.amazon_listings` — see the warning below |
| **Stock** | `inventory.physical_product_stock` joined `s.inventory = p.id` on `inventory.products` |
| **Stock value** | **BLOCKED — no cost column exists** (see §5). Quantity only. |
| **Completeness** | **PARTIAL** — the alert is computable; the money column is not |

**Bridge measurement (2026-11-20) — MEASURED, risk retired.** Both bridges were run over the
same 1,115 Vendor ASINs, against the same four UK warehouses (33 F2&F3, 1 Unit 3, 8 Unit 4,
6 Unit 18), using the real `stockQuerySkus()` from `src/domain/inventory/stock.ts` rather than
a reimplementation — so these are the numbers the application itself would get.

| Step | Naive `listings.sku` | **Whole Mapping + pack decomposition** |
|---|---|---|
| Vendor ASINs (MONTH history) | 1,115 | 1,115 |
| Reached a SKU | 792 (71.0%) | **1,112 (99.7%)** |
| Distinct component SKUs to query | 792 | 1,053 |
| Matched a product in `inventory.products` | 406 | **978 (92.9%)** |
| **Has a stock record** | **150 (13.5%)** | **774 (73.5%)** |
| Stock > 0 | 128 | **679 (64.5%)** |

> **The mapping bridge is 5.2× better on stock coverage**, and only 3 of 1,115 Vendor ASINs are
> absent from the Whole Mapping sheet entirely. The naive join fails because
> `listings.amazon_listings.sku` is a *listing* SKU — for combos and packs it is not a base
> inventory SKU, so the join silently drops two thirds of the catalogue. The difference is not a
> warehouse-id artefact: the naive figure is 150 with the correct warehouse set too.
>
> **Conclusion: Module 2 and Module 6 are viable.** They must resolve stock through
> `mapping_row.correct_sku` → `stockQuerySkus()`, never through a fresh SQL join on
> `listings.sku`. The remaining 26.5% without a stock record are reported as
> *stock unknown*, never as zero.

The earlier no-sales counts in this section were computed on the naive bridge and understate
the population; they are superseded by the table above and will be recomputed in 5C.

**Four states must stay distinct and must never collapse into "0".** Measured on the replica
2026-11-20 for the window 2026-08-01 → 2026-10-31; these sum to the 1,115 ASINs with MONTH
history:

| State | Count | Meaning |
|---|---|---|
| `SOLD` | 861 | units shipped in the window |
| **`NO_SALES_DATA`** | **210** | has history, but **no rows at all** in the window |
| `CONFIRMED_ZERO` | **42** | rows cover the window and every one reported 0 |
| `INSUFFICIENT_HISTORY` | 2 | first period starts after the window opens |

> **A naive "three-month sum is zero" report names 252 non-sellers when there are 42** — a
> sixfold overstatement, wrong about 210 products that Amazon simply did not report in those
> months. This is the single strongest argument for the module existing at all.
>
> An earlier draft of this document put 144 ASINs in `INSUFFICIENT_HISTORY`. That was wrong:
> 144 ASINs are *newer* than the window, but 142 of them sold, so only 2 land in that state.
> The state is rare today and still worth keeping — it is the difference between a launch and
> a failure, and the count moves with every launch.

### Module 3 — Return Tracking · source: **`amazon_vendor_sales.customer_returns`**

| | |
|---|---|
| **Requirement** | Return qty, **reasons**, %, affected ASIN/SKU, trends, increasing-return alerts |
| **Source** | `amazon_vendor_sales.customer_returns` — ASIN × period, 0 nulls |
| **Verified** | 12 months to 2026-10-31: **3,633 returns / 74,141 shipped = 4.90%** |
| **Denominator** | `shipped_units` **from the same table, same rows** — so numerator and denominator are the same channel, same ASIN, same period by construction. No cross-table join, therefore no many-to-many inflation. This is the safest metric in the whole project. |
| **Return reasons** | **ABSENT for Vendor.** `customer_service.amazon_returns` has rich `reason`, `detailed_disposition`, `refunded_amount` — but `fulfilment ∈ {fbm, fba}` only. **Those are Seller returns and must never be shown as Vendor returns.** |
| **Return value** | **BLOCKED** — no per-return monetary field on the Vendor side. An *approximation* at `customer_returns × (shipped_cogs/shipped_units)` is possible but is a derived estimate and must be labelled as one, not reported as a return value. |
| **Completeness** | **PARTIAL** — quantity, rate, trend and alerts are fully supported; reasons and value are not |

### Module 4 — FBM → Vendor Conversion · source: **`orders` + `order_item_info` + listings**

| | |
|---|---|
| **FBM sales** | `order_management.orders` ⋈ `order_item_info` on `oi.order_id = o.id` |
| **Channel filter** | `o.sub_source_id IN (8, 6, 9)` → `amazon Ledsone`, `amazon Dcvoltage`, `amazon SRM Amazon` |
| **Market filter** | `o.market_place` (varchar) → `market_place.id::text`; **UK = 23, DE = 10** |
| **Verified** | 90 days: 27,984 line items, 6,392 distinct ASINs, `item_asin` and `real_sku` populated on 27,982 (**99.99%**) |
| **Vendor presence** | `asin IN (SELECT asin FROM amazon_vendor_sales …)` — tells us whether we already sell it 1P |
| **Return rate** | available for FBM from `customer_service.amazon_returns` (correct channel here — this is where that table legitimately belongs) |
| **Selling price** | `listings.amazon_listings.price` + `currency` |
| **Profit margin** | **BLOCKED — no cost data** (§5) |
| **Completeness** | **PARTIAL.** Four of the five signals the PDF names are available. The score must be built from those four and must publish which signals were missing per row, rather than imputing a margin. |

> `o.market_place` is `character varying` while `market_place.id` is `integer`. The join needs
> an explicit cast (`mp.id::text = o.market_place::text`) or it raises
> `operator does not exist: character varying = integer`. Encountered and resolved in discovery.

### Module 5 — Monthly Return Report · source: **`amazon_vendor_sales` (MONTH)**

Single-table, single-grain, therefore compatible numerator and denominator and **no join
inflation risk at all**. Units sold, units returned, return %, MoM comparison, ASIN-wise
performance: all **VERIFIED available**. SKU-wise needs the mapping bridge (§3 Module 2).
**Return value is BLOCKED** — report it as "not available" rather than as a computed number.
Export (CSV/XLSX) reuses the existing report infrastructure.

### Module 6 — Stock Availability Monitoring · source: **`inventory.*`**

| | |
|---|---|
| **Source** | `inventory.physical_product_stock` (`inventory, warehouse, quantity, reserved_quantity, shelf_quantity, shelf_capacity, product_shelf_location, product_bulk_location`) ⋈ `inventory.products` on `s.inventory = p.id` |
| **Existing asset** | `src/server/inventory-provider.ts` — already verified read-only against the live replica on 2026-11-19, already encodes the warehouse-id set, and already implements **absent ≠ zero**. **Reuse it; do not write a second stock path.** |
| **Privileges** | role `dbhub_readonly`: SELECT true, INSERT/UPDATE/DELETE **false** on `inventory.*`. Read-only is enforced by GRANT, not by convention. |
| **Thresholds** | per-SKU minimum → **new Supabase table** (`sku_stock_threshold`); `user_setting.stock_limit` already holds the global default of 50 |
| **History / back-in-stock** | requires snapshots → **new Supabase table** (`stock_snapshot`), because the source holds current stock only, with no history |
| **Auto "Temporarily Unavailable"** | **BLOCKED by design, not by data** — see §4 |

### Module 7 — Balance Price vs Vendor PO Price · **the weakest module**

| Input | Source | State |
|---|---|---|
| Vendor PO unit price | `po_line.unit_cost` + `currency_code` (Supabase) | **VERIFIED, already stored** |
| **Amazon Balance Price** | — | **ABSENT.** No `balance_price` column exists anywhere in the database. |
| Nearest candidate | `mapping_row.vendor_price` (Whole Mapping column 7) | **Weak: 405 of 5,750 rows = 7.0% populated**, free text (`"£62.64"`), semantics undocumented |
| Realised vendor price | `shipped_cogs / shipped_units` | **VERIFIED** — but this is *historic realised COGS*, **not** Balance Price |
| Amazon retail price | `shipped_revenue / shipped_units` | **VERIFIED** |
| Product cost / profit | — | **BLOCKED** (§5) |

**Verified economics (MONTH, 6 months to 2026-10-31):** `shipped_cogs` £232,600.08 vs
`shipped_revenue` £379,504.19 → COGS is **61.29%** of Amazon retail; **£5.7487 per unit paid to
us** vs **£9.3795 per unit retail**. Independently, the 405 populated `vendor_price` mapping
rows sit at ~57% of `fbm_price` — consistent, which is reassuring but is **not** proof that
either figure is the Balance Price.

**Therefore:** ship a *Vendor PO Price vs realised COGS-per-unit* comparison, which is fully
sourced and honest, and leave the Balance Price column reading **"Balance Price unavailable"**
behind an approved reference-price import. Do not relabel `vendor_price` as Balance Price.
**Currency guard:** PO lines are EUR in the supplied sample while Vendor sales are 100% GBP —
a comparison across those two without a stated rate is meaningless and must be refused, not
rounded.

### Module 8 — Weekly & Monthly Sales Analytics · source: **`amazon_vendor_sales`**

**Fully VERIFIED and the strongest module.** Period semantics resolved: rows carry *both*
`ordered_*` and `shipped_*`, so the ambiguity the brief worried about does not arise — report
both, default to `shipped_*`. Weekly from `DAY` (2026-08-16 onward only); monthly from `MONTH`
(2023-09-01 onward, 38 months). Best/slow/non-sellers and previous-period comparison all derive
from the same single table. **UK only** — a DE tab would be permanently empty and must not be
built as if it were awaiting data. **GBP only**, so no cross-currency total can occur.

### Module 9 — BTR Tracking · **ABSENT**

Searched every column name in every schema for `%btr%`: **zero hits**. No table, column, flag
or enum identifies BTR membership or a BTR dispatch event. There is no way to distinguish a BTR
dispatch from any other transfer, and the brief explicitly forbids assuming every transfer is one.

**Implementation:** a staff-managed **BTR registry** in Supabase (`btr_item`: asin, sku,
dispatch_date, dispatch_qty, registered_by, note). Once a dispatch date exists, everything
downstream *is* sourced: post-dispatch Vendor sales, velocity, and the before/after comparison
all come from `amazon_vendor_sales` around that date. **Remaining inventory at Amazon is
ABSENT** — we hold our own warehouse stock, not Amazon's.

### Module 10 — Internal Integration · architecture, not a data source

See §7. The one hard constraint: `INVENTORY_DATABASE_URL` is **server-only** and must never
reach a browser bundle.

---

## 4. What is blocked by policy rather than by data

Requirement 3.6 asks the system to *automatically set a product Temporarily Unavailable and
reactivate it*. That is a **write to a live Amazon listing**. We have no authorised Vendor
Central API, and the brief forbids both inventing one and scraping. It is additionally
forbidden by §17 of the brief ("Do not change Amazon listings, product availability…").

**Resolution:** compute and store an *internal availability recommendation*
(`AVAILABLE` / `RECOMMEND_UNAVAILABLE` / `RECOMMEND_REACTIVATE`), surface it as a reviewable
pending action, and define a `VendorListingAdapter` interface with a single
`NotAuthorisedAdapter` implementation that throws. The UI must state plainly that this is an
internal recommendation and **not** a changed Amazon listing status. Existing operator control
of Send Qty is untouched, and Send Qty is never auto-reduced on a stock shortage.

---

## 5. The cost gap — one missing column, five broken requirements

**Searched:** every column in all 18 schemas matching `%cost%`. **Every hit is a different
kind of cost** — `shipping_cost`, advertising `cost`/`cost_micros`, `label_cost`,
`estimated_storage_cost_next_month`, `cost_per_click`. Confirmed directly:

- `inventory.products` = `id, title, sku, sku_original, description, eng_description,
  chinese_decription, instruction_link, inventory_bool, created_at, updated_at` — **no cost**
- `suppliers.order_items` = pcs, cartons, dimensions, CBM, images — **no unit price at all**
- `inventory.physical_product_stock` — quantities and locations only

**There is no product cost, landed cost or COGS anywhere in the `ledsone` database.**

| Requirement | Needs | Status |
|---|---|---|
| 3.2 stock **value** | unit cost | **BLOCKED** |
| 3.4 **profit margin** | unit cost | **BLOCKED** |
| 3.5 return **value** | unit cost or refund amount | **BLOCKED** (Vendor side) |
| 3.7 **expected profit/loss** | unit cost | **BLOCKED** |
| 3.7 **minimum profitable price** | unit cost | **BLOCKED** |

> A per-SKU cost is known to exist in **BLOS**, a separate system outside this database. It is
> not reachable from here and is not an authorised source for this project today. If it were
> authorised — or if a cost import were approved — all five requirements above unblock at once.
> **This is the single highest-value question to put to the business.**

---

## 6. Freshness and coverage summary

| Source | Grain | Coverage | Freshness | Confidence |
|---|---|---|---|---|
| `amazon_vendor_sales` (MONTH) | ASIN × month | 2023-09 → 2026-10 | synced daily, ~4d lag | **high** |
| `amazon_vendor_sales` (DAY) | ASIN × day | 2026-08-16 → 2026-11-16 | synced daily, ~4d lag | **high**, short history |
| `inventory.physical_product_stock` | product × warehouse | current only, no history | live | **high** |
| `listings.amazon_listings` | ASIN × site × account | current | live | medium — multi-row per ASIN |
| `orders` + `order_item_info` | order line | 90d probed, longer exists | live (orders today) | **high** |
| `customer_service.amazon_returns` | return line | 2025-01-01 → 2026-11-19 | live | high — **but 3P only** |
| `po_line` (Supabase) | PO line | per upload | event-driven | **high** |
| `mapping_row.vendor_price` | ASIN | 7.0% populated | per upload | **low** |

---

## 7. Join rules that must be obeyed

1. **Always** `WHERE is_period_total = false` on `amazon_vendor_sales`.
2. **Never** mix `DAY` and `MONTH` rows in one aggregate — they overlap.
3. `listings.amazon_listings` is **many rows per ASIN** (UK, Germany, Spain, Italy, Ireland,
   Poland, Netherlands, Belgium, France, Sweden, Mexico, US, Turkey… × accounts 6 and 8 ×
   statuses). A plain join multiplies Vendor sales by up to a dozen. Always reduce with
   `DISTINCT ON (asin)` pinned to `site = 'UK'` and a deterministic tiebreak, or aggregate first.
4. `orders.market_place` is varchar; `market_place.id` is integer — cast explicitly.
5. Returns: use `customer_returns` for **Vendor**; `customer_service.amazon_returns` for
   **FBM/FBA only**. Never cross them.
6. Stock: `physical_product_stock.inventory` → `products.id`. **There is no foreign key**, so a
   join can silently drop rows — count what dropped and report it.
7. An absent stock row is **"unknown"**, never `0`.

---

## 7a. Review of the supplied skills ZIPs

Both archives (`skills_minimal_pack 2 (2) 2.zip`, `skills 3 (1) (3) 1.zip`) were extracted to
isolated directories and read. **They document a different database.**

Every table they define is `public.*` — `public.ppc_performance` (61 references),
`public.ppc` (53), `public.order_transaction` (23), `public.location_wise_inv_stock` (21),
`public.inv_final_stock` (15), `public.amazon_returns` (13), `public.thresholds` (6). None of
these exist in the `ledsone` database mapped above; they belong to the BLOS / PH estate
(connection `order_management_copy`). The brief's warning is confirmed in the strongest form:

> `public.amazon_returns` (skills) and `customer_service.amazon_returns` (ledsone) are **not the
> same table**. No SQL from these skills may be reused against `ledsone` unchanged.

Two things in them were still worth having:

1. **A `vendor` sub-source exists in `public.order_transaction`** — listed among the Amazon
   sub-sources, which looked like a possible second Vendor feed (and a possible route to DE).
   **Checked: it is vestigial.** 2 rows, both dated 2023-05-22, **0 distinct ASINs**, null
   marketplace. It is not a usable source, and `order_management.amazon_vendor_sales` in
   `ledsone` remains the only Vendor 1P data in the estate. RC3 (UK-only) stands.
2. **`public.thresholds` is a live, documented threshold-configuration store** — `rule_id`,
   `threshold_key`, `value`, `value_type`, `unit`, `direction`, `domain`, `status`, read at
   runtime and never hardcoded. It is the house pattern for exactly what brief §5 asks for
   ("configure alert thresholds… without inventing default business targets"), and
   `alert_rule` in migration `0008` deliberately mirrors its shape. Whether Phase 5 should read
   that table directly or keep its own copy in Supabase is folded into **P5-Q5**.

No BTR definition, Balance Price definition, or product cost appears anywhere in either
archive — independently confirming §5 and Module 9.

---

## 8. Open questions for the business

| # | Question | Blocks | Why it cannot be guessed |
|---|---|---|---|
| **P5-Q1** | Is a per-SKU **cost** source authorised (BLOS export or import)? | 5 requirements | Every money figure in Modules 2/4/5/7 depends on it |
| **P5-Q2** | What is the authoritative **Balance Price** source? Is `vendor_price` it? | Module 7 | 7% populated, free text, undocumented meaning |
| **P5-Q3** | DE Vendor: does the business trade 1P in DE at all? | Modules 2,3,5,8 | Zero DE rows — is this no feed, or no business? |
| **P5-Q4** | Which ASINs/SKUs are **BTR**? | Module 9 | No identifier exists in any system we can read |
| **P5-Q5** | Alert thresholds (return-rate rise, low stock, price variance) | Modules 3,6,7 | The brief forbids inventing business targets |
| **P5-Q6** | Should PO lifecycle states be operator-maintained meanwhile? | Module 1 | Amazon-side status is unobtainable |

Phase 2's unresolved questions (Q2 pack threshold, Q9 the £30 rule under EUR) remain open and
are unaffected by this phase.

---

## 9. Verification log

| Check | Result |
|---|---|
| Schema catalogue, 18 schemas | counted |
| `amazon_vendor_sales` columns | 23, listed |
| Grain uniqueness | 0 duplicate keys, both periods |
| Marketplace/currency spread | single-valued: `A1F83G8C2ARO7P` / `GBP` |
| `is_period_total` sentinel rows | 93 DAY + 38 MONTH, 1 sentinel ASIN |
| `customer_returns` nulls | 0 |
| Return rate, 12m | 3,633 / 74,141 = 4.90% |
| `shipped_cogs` vs `shipped_revenue`, 6m | £232,600.08 / £379,504.19 = 61.29% |
| `amazon_returns` channel | `fbm`/`fba` only — no Vendor rows |
| Vendor ASIN → listing coverage | 1,085 / 1,085 have a SKU; 854 have `mapped_sku` |
| Vendor ASIN → stock coverage (naive bridge) | 150 / 792 — bridge inadequate, see Module 2 |
| FBM order items, 90d | 27,984 items / 6,392 ASINs / 99.99% ASIN+SKU |
| Marketplace ids | UK 23 → `A1F83G8C2ARO7P`; DE 10 → `A1PA6795UKMFR9` |
| `%btr%` column search | 0 hits |
| `%balance_price%` column search | 0 hits |
| `%cost%` column search | 0 product-cost hits |
| PO table search | none; `suppliers.orders` is a different object |
| Writes performed | **none** |
