# Phase 5A — Implementation Plan

Schema, backend, UI, testing and phasing for the ten modules. Reads on from
[`database-source-map.md`](database-source-map.md) and
[`feasibility-matrix.md`](feasibility-matrix.md).

**Nothing in this document has been built.** It is the plan put forward for review per brief
§20. Implementation begins on an isolated branch after approval, and production deployment
requires separate approval.

---

## 1. Existing system audit — what Phase 5 must not break

Verified from the repository on 2026-11-20 (branch `phase4-supabase-vercel`, 15 commits ahead
of the Phase 3 baseline).

| Asset | State | Phase 5 treatment |
|---|---|---|
| `src/domain/**` | Pure business rules, no DOM/React/Supabase. 323 tests, 99.4% statement coverage. Proven byte-identical to the original dashboard on the real 517-line PO. | **Extend, never modify.** New modules add sibling folders. |
| `src/server/inventory-provider.ts` | Read-only stock access, verified against the live replica 2026-11-19, encodes warehouse ids, implements absent ≠ zero | **Reuse as the only stock path.** Do not write a second one. |
| `src/server/db.ts`, `auth.ts`, `store-actions.ts` | Server-only credential handling and authz | Extend with new actions |
| `api/stock/refresh.ts`, `api/stock/daily.ts` | Working scheduled refresh — the precedent for all Phase 5 jobs | Pattern to copy |
| Supabase `0001`–`0004` | `app_user`, `user_setting`, `po_batch`, `po_line`, `line_decision`, `fc_decision`, `mapping_batch`, `mapping_row`, `mapping_override` + RLS | **Additive migrations only** (`0005`+) |
| `app/src/components/` | Edit Line Sheet, Whole Mapping, Stock Check | **Preserved unchanged**; new modules are new routes |
| `tests/characterisation/` | Pins the original dashboard's behaviour | **Must keep passing.** A Phase 5 change that breaks one is a defect in Phase 5. |

**Already-paid-for assets Phase 5 inherits:** the PO parser, the mapping/pack/combo
decomposition, the warehouse selection rules, the six report generators, theming, and the
deep-linked tab pattern.

---

## 2. Supabase schema additions (migrations `0005`–`0006`) — **BUILT**

Additive only. No existing table or column is altered or dropped.

> **Built as `0005_phase5_foundation.sql` + `0006_phase5_rls.sql`**, validated on a throwaway
> cluster: all 12 new constraint checks pass (`supabase/verify/03_phase5_checks.sql`), the
> existing `01`/`02` checks still pass, and the 480-test suite is unchanged.
>
> **Two corrections the plan below got wrong**, found by reading `0001`–`0003` rather than
> trusting the plan:
> 1. **`stock_snapshot` and `stock_snapshot_row` already exist** in `0001`, carrying
>    `(market, fetched_at, is_live, sku_count, unmatched_sku_count)` and positional
>    per-warehouse slots. Creating them again would have failed with *relation already exists*.
>    Module 6 history **reuses** them — a daily row per market needs no schema change at all.
> 2. **Roles are already `admin` / `operator` / `viewer`** — migration `0003` renamed them from
>    `owner`/`ops`/`warehouse`. That is exactly what brief §17 asks for, so Phase 5 adds no role
>    and needs no mapping.
>
> The nine-table plan below therefore shipped as **13 tables across two migrations**, with
> `stock_snapshot` dropped from the list and `sku_cost` added after the BLOS investigation.

### 0005 — reporting & sync foundation
```
sync_run           id, source, job, started_at, finished_at, status,
                   rows_read, rows_written, window_start, window_end, error, detail jsonb
data_quality_issue id, sync_run_id, severity, code, entity, entity_key, detail jsonb
metric_definition  code PK, title, description, source_table, grain,
                   channel, marketplace, currency, caveat
```
Every figure on screen resolves to a `metric_definition` row, satisfying brief §15: source
name, coverage, grain, channel, and the caveat shown next to it.

### 0006 — Vendor sales & returns cache
```
vendor_sales_period  asin, period_type('DAY'|'MONTH'), start_date, end_date,
                     marketplace_id, currency_code,
                     ordered_units, ordered_revenue,
                     shipped_units, shipped_cogs, shipped_revenue,
                     customer_returns, last_updated_date, synced_at
                     PK (asin, period_type, start_date)
```
The PK mirrors the **verified-unique** source grain, so ingestion is idempotent by
construction: re-running a window upserts and cannot duplicate.
`is_period_total` rows are **dropped at ingestion** — the trap is removed once, at the boundary,
rather than guarded in every downstream query.

### 0007 — stock history & thresholds
```
stock_snapshot      id, captured_at, sku, warehouse_id, quantity, reserved_quantity
                    (retention: 400 days)
sku_stock_threshold sku, market, min_qty, is_active, updated_by, updated_at
availability_reco   sku, market, state('AVAILABLE'|'RECOMMEND_UNAVAILABLE'
                    |'RECOMMEND_REACTIVATE'), reason, computed_at,
                    reviewed_by, reviewed_at, review_outcome
```
`availability_reco` is explicitly a **recommendation**, never an applied Amazon status.

### 0008 — alerts & notifications
```
alert_rule          id, module, code, is_enabled(default FALSE), threshold jsonb,
                    severity, updated_by, updated_at
alert_event         id, rule_id, entity_key, market, severity, title, detail jsonb,
                    first_seen_at, last_seen_at, dedupe_key UNIQUE, resolved_at
notification_read   alert_event_id, user_id, read_at   PK (alert_event_id, user_id)
```
`alert_rule.is_enabled` defaults **FALSE** — no business target is invented (P5-Q5).
`dedupe_key UNIQUE` makes re-evaluation idempotent: a recurring condition updates
`last_seen_at` instead of raising a duplicate.

### 0009 — operator-maintained reference data
```
btr_item          id, asin, sku, market, dispatch_date, dispatch_qty,
                  registered_by, registered_at, note
po_lifecycle      po_line_id PK, accepted_at, dispatched_at, delivered_at, received_at,
                  source('manual'|'amazon') default 'manual', updated_by, updated_at
reference_price   id, asin, sku, market, price_type, value numeric(12,4), currency,
                  effective_from, source, approved_by, approved_at
```
`reference_price.price_type` + `approved_by` is the Balance Price path: nothing appears in the
comparison until a named person approves it. `po_lifecycle.source` lets a future API overwrite
manual values without a migration.

**RLS:** every new table carries RLS following the `0002` pattern —
Viewer reads, Operator writes operational rows (`po_lifecycle`, `availability_reco` review,
`btr_item`), Admin only for `alert_rule`, `reference_price` approval and `sku_stock_threshold`.
Service-role key stays server-side.

---

## 3. Backend architecture

```
LEDSone PostgreSQL (read-only, GRANT-enforced)
        │   bounded, parameterised, timeout-capped SELECTs
        ▼
Source adapters            src/server/sources/*.ts
        │   one adapter per physical table; the ONLY place that knows SQL
        ▼
Normalisation + validation src/domain/vendor/*.ts   (pure, testable, no I/O)
        │   drops is_period_total, asserts single currency, records data-quality issues
        ▼
Supabase reporting tables  (upsert on the natural key — idempotent)
        │
        ▼
Rule evaluation            src/domain/alerts/*.ts   (pure)
        │
        ▼
React dashboard, reports, alerts
```

**Principles, each tied to a brief requirement:**

1. **SQL lives only in adapters.** A rule change never edits SQL; a schema change never edits a
   rule. Mirrors the existing `inventory-provider.ts` contract.
2. **Pure domain.** Every calculation is a pure function over normalised input, so return rates,
   no-sales states and scores are unit-testable with no database.
3. **Idempotent ingestion.** Natural-key upserts; re-running a window is a no-op. Satisfies the
   brief's scheduled-job idempotency requirement structurally rather than by convention.
4. **Incremental by default.** Watermark on `synced_at` / `last_updated_date`, with a
   configurable re-scan window (default 7 days) to absorb Amazon's retrospective restatements.
   Full reloads are explicit and rare.
5. **Bounded everywhere.** Statement timeouts, row caps, pagination, batch limits, and bounded
   retries with backoff — the source is a production replica shared with other systems.
6. **Credentials server-side only.** `INVENTORY_DATABASE_URL` and the service-role key never
   enter a browser bundle; a build-time assertion fails the build if they appear.
7. **Absent ≠ zero, end to end.** Preserved from ingestion through to the UI cell.
8. **No customer PII copied.** Module 4 reads order *lines* aggregated to ASIN/SKU; no buyer
   name, address or order id is written to Supabase.

**Scheduled jobs** (Vercel cron, following `api/stock/daily.ts`, each scheduler-credentialled):

| Job | Cadence | Reads | Writes |
|---|---|---|---|
| `sync-vendor-sales` | daily 06:00 | `amazon_vendor_sales` (watermark + 7d re-scan) | `vendor_sales_period` |
| `snapshot-stock` | daily, after stock refresh | `physical_product_stock` | `stock_snapshot` |
| `sync-fbm-velocity` | daily | `orders` ⋈ `order_item_info` | FBM aggregate table |
| `evaluate-alerts` | after each sync | Supabase only | `alert_event` |

---

## 4. UI architecture

Existing navigation is preserved exactly. `#edit`, `#map`, `#stock` keep their deep links and
their components are untouched. Phase 5 adds a second navigation group:

```
Operations (existing)            Business Intelligence (new)
  Edit Line Sheet   #edit          Overview            #overview
  Whole Mapping     #map           PO Alerts           #po-alerts
  Stock Check       #stock         No Sales            #no-sales
                                   Returns             #returns
                                   FBM Opportunities   #fbm
                                   Stock Availability  #availability
                                   Price Comparison    #price
                                   Sales Analytics     #sales
                                   BTR Tracking        #btr
                                   Sync Health         #sync
```

Reused as-is: `DataTable` (virtualised, sort/filter/column control), `SaveIndicator`,
theming, the export pipeline, and the auth provider.

**Four new shared components**, because every module needs the same honesty primitives:

- `<MetricHeader>` — title plus a source chip resolved from `metric_definition`: table, grain,
  coverage window, channel, currency, freshness. One hover answers "where does this number come
  from".
- `<DataGap>` — the standard rendering for unavailable data. Shows *why*
  ("no cost source — stock value unavailable"), never a `0`, never a dash that reads as zero.
- `<ChannelBadge>` — `Vendor 1P` / `Seller FBM` / `Seller FBA` on every table carrying either.
  Given RC4, mislabelling is the most expensive mistake available; the badge makes it visible.
- `<RecommendationNotice>` — states that an availability action is an internal recommendation and
  has **not** changed any Amazon listing.

**Cross-cutting UI rules:** UK/DE filter (DE shows an explicit "no Vendor data for this market"
state, not an empty grid); date ranges; search, sort, pagination; CSV/XLSX export; loading and
empty states distinguished from unavailable states; responsive to phone width; light/dark.
**No demo figures anywhere** — a screen with no data says so.

---

## 5. Testing plan

Extends the existing structure; all 323 tests keep passing.

| Suite | Adds |
|---|---|
| `tests/business-rules/` | 3-month window boundaries (month-grain, partial current month); the three no-sales states; return % numerator/denominator compatibility; threshold comparisons; FBM score with missing signals; currency-mismatch refusal |
| `tests/integration/` | adapter → normalise → upsert against fixtures captured from the real replica; `is_period_total` exclusion; DAY/MONTH never summed; `DISTINCT ON` ASIN de-duplication |
| `tests/app/` | new routes mount; `<DataGap>` renders instead of `0`; channel badges on every mixed table; DE empty-state copy; exports match on-screen rows |
| `tests/characterisation/` | **unchanged and must stay green** — the regression gate for the existing PO workflow |
| `tests/remote/` | RLS per role on every new table; scheduled endpoints reject missing scheduler credentials |
| `tests/performance/` | 38 months × 1,115 ASINs aggregation; 60k-row DAY scans |

**Specific traps that get a dedicated test each** — a named test is cheaper than rediscovering
the trap in production:

1. `is_period_total` rows excluded (else revenue roughly doubles).
2. DAY and MONTH never summed together (they overlap).
3. `listings.amazon_listings` de-duplicated per ASIN (else Vendor sales multiply by up to 12×).
4. Seller returns never counted as Vendor returns.
5. EUR PO never compared to GBP vendor price without a stated rate.
6. Absent stock renders "unknown", never `0`.
7. Re-running any sync job changes no row (idempotency).
8. A repeated alert condition updates `last_seen_at` rather than inserting a duplicate.

**Production-data safety, per brief §18:** test batches carry a unique identifier prefix;
cleanup deletes **only** rows it created, matched on that prefix; no test may delete a real
uploaded PO batch; destructive remote tests are not run against shared production datasets;
LEDSone access in tests is read-only, as enforced by GRANT.

---

## 6. Phasing

| Phase | Work | Exit criteria |
|---|---|---|
| **5A** | Discovery, source map, feasibility, this plan | **Complete — awaiting review** |
| **5B** | Migrations; adapters; normalisation; sync jobs; data-quality layer; mapping-bridge measurement | **Complete** — `0005`/`0006` validated (12 checks), ingestion idempotent by key, bridge measured at 99.7% / 73.5% |
| **5C** | Module 8 Sales Analytics, then Modules 3 + 5 Returns | **Complete — see §9** |
| **5D** | Module 2 No-Sales; Module 6 Stock + availability recommendations | **Complete — see §10** |
| **5E** | Module 1 PO Alerts; Module 4 FBM; Module 9 BTR registry | Notifications labelled "New imported PO"; FBM scores publish missing signals |
| **5E** | Module 1 PO Alerts; Module 4 FBM; Module 9 BTR registry | **Complete** |
| **5F** | Full QA, security audit, export validation, benchmarks, readiness report | **Complete** — see [`deployment-readiness.md`](deployment-readiness.md) and [`final-report.md`](final-report.md). Remaining: Module 7's screen (gated on P5-Q2) and the first real deployment |

**Sequencing rationale:** 5C starts with the module that has zero open questions and the
cleanest source, so the first delivered screen is also the most trustworthy. The modules gated
on business answers (7, 9) come last, so an answer arriving late costs no rework.

---

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Mapping bridge covers fewer SKUs than hoped | Modules 2/5/6 thin | **Measure first in 5B**, before building on it |
| P5-Q1 (cost) answered late or "no" | 5 requirements stay blocked | `<DataGap>` from day one; nothing is designed assuming cost arrives |
| Replica load from new daily jobs | Shared production replica degrades | Incremental windows, row caps, off-peak schedule, timeouts |
| Amazon restates history retrospectively | Figures shift after publication | 7-day re-scan window; `last_updated_date` surfaced in the UI |
| DAY history too short for weekly trends | Module 8 weekly view thin until ~Feb 2027 | Label coverage explicitly; monthly carries the long view |
| Scope: 10 modules at once | Nothing finished properly | Strict phase gates; a module ships complete and verified or stays marked PARTIAL |

---

## 8. Final-report format (brief §21)

Each module will be reported as: requirement · actual source tables · verified data
availability · implementation status · tests performed · missing functionality · operational
limitations · security findings · evidence · remaining work.

Statuses: `COMPLETE AND VERIFIED` · `IMPLEMENTED BUT NOT VERIFIED` · `PARTIALLY IMPLEMENTED` ·
`BLOCKED BY MISSING DATA` · `NOT STARTED`.

**No module is marked complete because its screen renders.**

---

## 9. Phase 5C status (2026-11-20)

### What was built

| Layer | Files |
|---|---|
| Domain (pure) | `src/domain/vendor/{types,normalise,analytics,returns,sync-window}.ts` |
| Server | `src/server/{vendor-sales-source,vendor-store,vendor-read}.ts` |
| Endpoints | `api/vendor/{sync,analytics,returns}.ts` — cron at 06:00 |
| UI | `SalesAnalytics.tsx`, `ReturnTracking.tsx`, `bi/Provenance.tsx` |
| Tests | 94 new across business-rules, server, integration and app |

Totals: **574 tests pass**, 4 skipped as before, both TypeScript projects typecheck clean,
the production bundle builds. The three existing screens are untouched and every
characterisation test still passes.

### Module 8 — Sales Analytics · **COMPLETE, VERIFIED AGAINST REAL DATA**

Verified by replaying real October 2026 rows through the domain and comparing with the
replica's own `SUM()`: 1,459 units / £14,350.39 / £7,646.34 receipts / 48 returns / 3.29%
for the five best sellers, reproduced exactly.

That test also pins the most valuable finding of the phase. Amazon's report-total row
**restates the whole month**, so including it does not add noise — it doubles October
precisely: 8,271 units → 16,542, and £83,703.87 → £167,407.72. Its ASIN is an **empty
string**, so code looking for an odd-looking sentinel would not catch it.

### Modules 3 + 5 — Returns · **COMPLETE WITHIN WHAT THE DATA ALLOWS**

Quantity, rate, trend, per-ASIN, period-on-period movement and the monthly report, all
from one table. Return **reasons** and return **value** are reported as unavailable with
the reason stated on screen (RC4, RC1). Rising-returns alerts exist but raise nothing
until `alert_rule.VENDOR_RETURN_RATE_RISING` is configured and enabled — **P5-Q5**.

### Not yet verified — stated plainly

The end-to-end path **sync → Supabase → endpoint → screen has not been run**, because no
Supabase credentials are available in this environment. What is proven: the domain
reproduces the replica's own figures; the adapter binds every parameter and pages
correctly; the migrations apply and their constraints hold; the screens render correctly
against fixture payloads shaped like the endpoint's output. What is not: that the
deployed function reaches the replica, and that the first real sync writes what is
expected. Those are the first items of 5F, and they need a deployment.

Per brief §20, **nothing has been deployed and no remote database has been touched**.

---

## 10. Phase 5D status (2026-11-20)

### Module 2 — No Sales · **COMPLETE WITHIN WHAT THE DATA ALLOWS**

Four states, measured against the replica for 2026-08-01 → 2026-10-31 over the 1,115
ASINs with MONTH history:

| State | Count |
|---|---|
| `SOLD` | 861 |
| **`NO_SALES_DATA`** | **210** |
| `CONFIRMED_ZERO` | **42** |
| `INSUFFICIENT_HISTORY` | 2 |

**A naive report names 252 non-sellers when there are 42.** The 210 are products with
history but no rows at all in the window — Amazon did not report them, which is not the
same as their having failed to sell. This is the module's strongest justification, and
it is pinned by a test.

*Correction:* an earlier draft claimed 144 ASINs were `INSUFFICIENT_HISTORY`. 144 are
newer than the window, but 142 of them sold, so only 2 land in that state.

**Stock value is MODELLED** at 20% of the sheet's FBM price, from the authorised BLOS
rate seeded in `0007` with its provenance. Marked `modelled` inline so the caveat
survives a screenshot, and `NONE` where either quantity or price is missing — never £0.

### Module 6 — Stock Availability · **COMPLETE; AUTO-LISTING BLOCKED BY POLICY**

Per-SKU thresholds (falling back to the existing global default of 50), low-stock and
back-in-stock detection, stock history from the snapshots the daily refresh already
writes, days-of-cover as an explicit *indicator*, and unmatched-threshold warnings.

Requirement 3.6's automatic listing change is **not implemented and will not be**: two of
the three states are named `RECOMMEND_`, no value in the enum or the type can assert that
Amazon was changed, and the screen states it. Nothing writes to LEDSone; Send Qty is
untouched.

### Migration `0007` — and a trap avoided

Adds `cost_rate` and exposes `fbm_price` / `vendor_price` on `mapping_resolved`.

Replacing that view was the risk: migration `0004` fixed a real RLS bypass on it and
warned in its own comments that *"a future create or replace view that forgot the setting
would re-open it"*. This was that migration. `security_invoker = true` and the `anon`
revoke are re-asserted, and **CHECK 13** now proves both — so the next person to touch
the view finds a failing test rather than a silent data leak. 16 constraint checks pass.

### Still not verified

Unchanged from §9: the end-to-end path has not been run, because no Supabase credentials
exist here. 5D adds two dependencies worth naming — the No Sales screen needs a mapping
sheet loaded and at least one stock snapshot, and back-in-stock needs **two** snapshots,
since it is a transition. Both are stated on screen when absent rather than rendering as
zeros.
