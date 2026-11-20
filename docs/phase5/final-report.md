# Phase 5 — Final Report

Per brief §21. Covers the ten functional modules of
*Vendor Dashboard – Functional Requirements 2.pdf*.

**Date:** 2026-11-20 · **Branch:** `phase5-vendor-bi` · **Deployed:** nothing ·
**Remote databases touched:** none (every statement against `ledsone` was a `SELECT`)

**Build state:** **735 tests pass**, 4 skipped (unchanged, A4 print fidelity — the
reference artefacts were never supplied). Both TypeScript projects typecheck clean under
`strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`. Production bundle
builds. **26 database checks pass** against a throwaway cluster, and **50 static security
checks** pass over every endpoint.

**Deployment:** see [`deployment-readiness.md`](deployment-readiness.md) — ready for a
preview, not for production sign-off, with the exact first-run reconciliation to perform.

---

## 0. The honest headline

**All ten modules are implemented. None is marked COMPLETE AND VERIFIED,** because the
end-to-end path — scheduled sync → Supabase → endpoint → screen — **has not been run**.
No Supabase credentials exist in this environment. What *is* verified is listed per
module below, and it is substantial: the business logic is proven against real
production rows, not fixtures.

Two modules are additionally limited by data that does not exist anywhere readable, and
no amount of further work will change that without a business decision.

---

## 1. Status summary

| # | Module | Status | Verified how |
|---|---|---|---|
| 1 | PO Alerts & Tracking | **PARTIALLY IMPLEMENTED** | domain tested; Amazon-side status unobtainable |
| 2 | Three-Month No-Sales | **IMPLEMENTED BUT NOT VERIFIED** | state logic reproduces the replica's own population |
| 3 | Return Tracking & Alerts | **PARTIALLY IMPLEMENTED** | rate verified; reasons and value unavailable |
| 4 | FBM → Vendor Conversion | **PARTIALLY IMPLEMENTED** | adapter SQL run against the replica; margin excluded |
| 5 | Monthly Return Report | **IMPLEMENTED BUT NOT VERIFIED** | same table, same grain as Module 3 |
| 6 | Stock Availability | **PARTIALLY IMPLEMENTED** | logic tested; auto-listing forbidden by policy |
| 7 | Balance Price vs PO Price | **BLOCKED BY MISSING DATA** | schema + approval path only |
| 8 | Weekly/Monthly Sales Analytics | **IMPLEMENTED BUT NOT VERIFIED** | figures reproduce the replica exactly |
| 9 | BTR Tracking | **PARTIALLY IMPLEMENTED** | registry + comparison tested; BTR identity absent |
| 10 | Internal DB Integration | **IMPLEMENTED BUT NOT VERIFIED** | migrations validated; sync not yet run |

No module is marked complete because its screen renders.

---

## 2. Module detail

### Module 1 — PO Alerts & Tracking · PARTIALLY IMPLEMENTED

| | |
|---|---|
| **Sources** | `po_batch`, `po_line`, `po_lifecycle`, `alert_event`, `notification_read` (Supabase) |
| **Available** | PO number, ASIN, FC, quantity, unit price, value, delivery window — all already carried by `po_line` |
| **Tests** | 10 of 24 in `po-alerts-btr-fbm.test.ts`; 4 in `po-fbm-btr.test.tsx` |
| **Missing** | Amazon-side acceptance / dispatch / delivery / receiving |
| **Limitations** | Detection is of **our import**, not of Amazon issuing a PO. There is no PO table in any of the 18 schemas and no authorised API. |
| **Evidence** | `%purchase%` / `%po_number%` column sweep returns only advertising counters and `suppliers.orders` (inbound containers: no Amazon PO number, no ASIN, no unit price) |
| **Remaining** | A `VendorPoAdapter` if the API is ever authorised; the `source` column already distinguishes `manual` from `amazon` |

Value is reported **per currency and never summed** — the supplied PO sample is 100% EUR
while Vendor sales are 100% GBP, and no exchange rate exists in this system.

### Module 2 — Three-Month No-Sales · IMPLEMENTED BUT NOT VERIFIED

| | |
|---|---|
| **Sources** | `amazon_vendor_sales` (MONTH) + `mapping_resolved` + `stock_snapshot` |
| **Tests** | 15 in `vendor-no-sales.test.ts`; 6 in `no-sales-and-availability.test.tsx`; 1 real-data case |
| **Missing** | Measured stock value (modelled instead) |

**Verified against the replica.** For 2026-08-01 → 2026-10-31, over the 1,115 ASINs with
MONTH history:

| State | Count |
|---|---|
| `SOLD` | 861 |
| **`NO_SALES_DATA`** | **210** |
| `CONFIRMED_ZERO` | **42** |
| `INSUFFICIENT_HISTORY` | 2 |

**A naive "three-month sum is zero" report names 252 non-sellers when there are 42** —
wrong about 210 products Amazon simply did not report in those months. This is the
module's justification, and it is pinned by a test.

The ASIN→stock bridge goes through the mapping's Correct SKU and the existing pack/combo
expansion: **1,112 of 1,115 ASINs (99.7%)** reach a SKU and **774 of 1,053 component SKUs
(73.5%)** reach a stock record, against 150 via a naive `listings.sku` join — 5.2× better.

### Module 3 — Return Tracking & Early Alerts · PARTIALLY IMPLEMENTED

| | |
|---|---|
| **Source** | `amazon_vendor_sales.customer_returns` ÷ `shipped_units`, **same row** |
| **Verified** | 12 months to 2026-10-31: **3,633 / 74,141 = 4.90%** |
| **Tests** | 14 in `vendor-returns.test.ts`; 6 in `return-tracking.test.tsx` |
| **Missing** | **Return reasons** and **return value** |
| **Limitations** | Alerts raise nothing until a threshold is configured (**P5-Q5**) |

Numerator and denominator are on the same row of the same table, so the rate is
structurally immune to join inflation — the safest metric in the project.
`customer_service.amazon_returns` is `fbm`/`fba` only across all 17,445 rows and is
**never** used here.

### Module 4 — FBM → Vendor Conversion · PARTIALLY IMPLEMENTED

| | |
|---|---|
| **Sources** | `orders` ⋈ `order_item_info` (sub_source 8/6/9) · `customer_service.amazon_returns` (correct channel here) · `listings.amazon_listings` · `amazon_vendor_sales` for 1P presence |
| **Verified** | adapter SQL run against the replica; 90 days = 27,979 item rows, 6,392 ASINs |
| **Tests** | 7 in `po-alerts-btr-fbm.test.ts`; 6 in `po-fbm-btr.test.tsx` |
| **Missing** | **Profit margin**; **Vendor eligibility**; return rate by market |

Two data facts the adapter had to handle, both found by measuring rather than assuming:

- **Cancelled and Refunded orders are 6.8%** of Amazon orders (1,164 + 677 of 26,909 in
  90 days) and are excluded — counting them would overstate velocity on exactly the
  products most likely to disappoint.
- **`item_quantity` is `character varying`**, and **1,068 of 27,979 rows (3.8%)** are
  blank or non-numeric. The cast is regex-guarded and unreadable rows are **counted and
  reported**, not silently zeroed.

`marketplace_id` is NULL on every row of `amazon_returns`, so FBM return rates are
all-markets and are labelled as such. Nothing is auto-approved.

### Module 5 — Monthly Return Report · IMPLEMENTED BUT NOT VERIFIED

Single table, single grain, so no many-to-many inflation is possible. Units sold,
returned, rate, month-on-month movement **in percentage points**, per-ASIN performance,
CSV export. **Return value remains unavailable** (no per-return monetary field, no cost).

### Module 6 — Stock Availability · PARTIALLY IMPLEMENTED

| | |
|---|---|
| **Sources** | `stock_snapshot` / `stock_snapshot_row` (written by the existing daily refresh), `sku_stock_threshold`, `user_setting.stock_limit` |
| **Tests** | 20 in `stock-availability.test.ts`; 7 in `no-sales-and-availability.test.tsx` |
| **Blocked** | Automatic *Temporarily Unavailable* / reactivation — **by policy, not data** |

Requirement 3.6 asks for a write to a live Amazon listing. We hold no authorised Vendor
Central write access and brief §17 forbids it. Two of the three states are therefore
named `RECOMMEND_`, **no value in the enum or the type can assert Amazon was changed**,
and the screen states it. A SKU with no stock record is *unknown*, never zero, and never
produces a recommendation. Send Qty is untouched; nothing writes to LEDSone.

### Module 7 — Balance Price vs Vendor PO Price · BLOCKED BY MISSING DATA

| Input | State |
|---|---|
| Vendor PO unit price | **available** (`po_line.unit_cost` + `currency_code`) |
| **Amazon Balance Price** | **ABSENT** — no `balance_price` column anywhere |
| Nearest candidate | `mapping_row.vendor_price`: **405 of 5,750 rows (7.0%)**, free text (`"£62.64"`) |
| Realised vendor price | available: `shipped_cogs / shipped_units` = **£5.7487**; retail **£9.3795**; COGS **61.29%** of retail |
| Product cost / profit | **modelled only** (20% portfolio rate) |

`reference_price` exists with an `approved_by` requirement, so a figure enters the
comparison only when a named person stands behind it. **No comparison screen was built**:
with no reference price it would be a column of "unavailable". **P5-Q2.**

### Module 8 — Weekly & Monthly Sales Analytics · IMPLEMENTED BUT NOT VERIFIED

**The strongest module, and the one checked hardest against real data.** Replaying real
October 2026 rows through the domain reproduces the replica's own `SUM()` exactly:
1,459 units / £14,350.39 / £7,646.34 receipts / 48 returns / 3.29% for the five best
sellers.

That test also pins the most valuable finding of the phase: **Amazon's report-total row
restates the whole month**, so including it doubles October precisely — 8,271 units →
16,542 and £83,703.87 → £167,407.72. Its ASIN is an **empty string**, so code looking for
an odd-looking sentinel would not catch it.

UK only (RC3). Tests: 18 + 17 + 7 + 9.

### Module 9 — BTR Tracking · PARTIALLY IMPLEMENTED

A `%btr%` sweep of every column in every schema returns **zero hits**, so membership is a
staff registry. Once a dispatch is recorded, the figures around it are real.

A period **straddling** the dispatch date is excluded from "after" — it mixes pre- and
post-dispatch sales and would flatter every item. `TOO_EARLY` is a real state (Amazon
publishes in arrears). **Remaining inventory at Amazon is reported as unavailable**, not
inferred by subtraction: returns, damages and Amazon's own movements sit in that gap.
Tests: 7 + 5. **P5-Q4.**

### Module 10 — Internal DB Integration · IMPLEMENTED BUT NOT VERIFIED

Read-only adapters, pure normalisation, idempotent upserts on the source's verified-unique
key, incremental windows with a restatement re-scan, sync logging, data-quality issues,
and a daily cron at 06:00. Not yet run against a real Supabase project.

---

## 3. Security findings

| Finding | State |
|---|---|
| **An RLS bypass was nearly re-opened** | Migration `0004` had fixed `mapping_resolved` executing as its owner (readable with the public anon key) and warned that a later `create or replace view` would undo it. `0007` is that migration. `security_invoker` and the `anon` revoke are re-asserted and **CHECK 13 now proves both** — the next person to touch it gets a failing test, not a silent leak. |
| LEDSone access | Read-only by **GRANT** (`dbhub_readonly`: INSERT/UPDATE/DELETE false) *and* every transaction opened `read only`. Every discovery statement was a `SELECT`. |
| Credentials | `INVENTORY_DATABASE_URL` and the service-role key are server-only; `db.ts` never returns, logs or attaches the DSN to an error. A build-time test asserts no secret reaches the bundle (`data-exposure.test.ts`). |
| SQL injection | Every value is bound. `vendor-sales-source.test.ts` asserts the window and marketplace never appear in the SQL text. |
| RLS on new tables | All 14 Phase 5 tables have RLS enabled with read-only policies and **no write policy** — a leaked anon key cannot approve a price, enable a rule or mark a product for deactivation. CHECK 12 proves it. |
| Per-user state | `notification_read` is keyed `(alert_event_id, user_id)` with own-row policies only. |
| PII | No buyer name, address or order id is copied into Supabase; Module 4 aggregates order lines to ASIN before anything is stored. |
| Scheduler auth | Both cron endpoints require `CRON_SECRET` or an authenticated operator; comparison is constant-time-ish. |

---

## 4. Operational limitations (the four root causes)

| | Cause | Blocks |
|---|---|---|
| **RC1** | No per-SKU **measured cost** anywhere — BLOS's `development.sku_cogs` is an empty shell (0 rows) | stock value, margin, return value, profit/loss. All now **modelled** at 20%; minimum profitable price stays blocked |
| **RC2** | No Vendor Central API | real-time PO arrival, PO status, listing writes, Amazon-held inventory |
| **RC3** | Vendor data is **UK-only** — and that is a fact about the business, confirmed, not a missing feed | DE for Modules 2, 3, 5, 8 |
| **RC4** | Vendor returns carry **no reason and no value** | return reasons, return value, evidenced quality diagnosis |

---

## 5. Open questions

| # | Question | Unblocks |
|---|---|---|
| **P5-Q1** | Populate `development.sku_cogs` with measured per-SKU cost? | every money figure, properly |
| **P5-Q2** | Authoritative Balance Price source? | **Module 7** |
| **P5-Q4** | Which SKUs are BTR? | Module 9's registry has nothing in it |
| **P5-Q5** | Return-rate and stock alert thresholds | Modules 3 and 6 alerts are built but silent |
| **P5-Q7** | Minimum acceptable margin for Vendor? | 3.7's "minimum profitable price" |
| **P5-Q8** | Is the merchant 20% rate acceptable as a Vendor proxy? | accuracy of every modelled figure |

Phase 2's Q2 (pack threshold) and Q9 (£30 under EUR) remain open and unaffected.

---

## 6. Remaining work — Phase 5F

1. **Deploy to a Supabase project and run the sync once.** Everything in §0 turns on this.
2. Verify the first real ingest: row counts, `is_period_total` exclusions, idempotency on
   a second run.
3. Apply migrations `0005`–`0007` remotely (separate approval required, brief §20).
4. Remote RLS tests per role (`tests/remote/` has the pattern).
5. Browser checks and A4 print verification once the reference artefacts exist.
6. Performance pass over 38 months × 1,115 ASINs.
7. Module 7's comparison screen, once P5-Q2 is answered.
8. Clear the dev-dependency advisories when CI is set up.

**Nothing may be deployed to production without separate approval.**
