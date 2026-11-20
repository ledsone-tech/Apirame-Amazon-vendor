# Phase 5A — Feasibility Matrix & Limitations Report

Companion to [`database-source-map.md`](database-source-map.md). Every verdict below traces to
a measurement recorded there. Discovery date **2026-11-20**.

---

## 1. Verdict at a glance

| # | Module | Verdict | Build now | Blocked part |
|---|---|---|---|---|
| 1 | PO Alerts & Tracking | **PARTIAL** | ~70% | Amazon-side acceptance/dispatch/delivery/receiving |
| 2 | Three-Month No-Sales | **PARTIAL** | ~80% | stock **value** (no cost) |
| 3 | Return Tracking & Alerts | **PARTIAL** | ~65% | return **reasons**, return **value** |
| 4 | FBM → Vendor Conversion | **PARTIAL** | ~75% | **profit margin**; Vendor-eligibility is unverifiable |
| 5 | Monthly Return Report | **PARTIAL** | ~80% | return **value** |
| 6 | Stock Availability | **PARTIAL** | ~85% | auto listing status (forbidden — by policy) |
| 7 | Balance Price vs PO Price | **BLOCKED** | ~35% | **Balance Price itself**, and all profit/loss |
| 8 | Weekly/Monthly Sales Analytics | **FEASIBLE** | ~95% | DE (no data); current period partial |
| 9 | BTR Tracking | **BLOCKED BY MISSING DATA** | ~60% after registry | BTR identity; Amazon-held inventory |
| 10 | Internal DB Integration | **FEASIBLE** | 100% | — |

**Nothing is 100% as written in the PDF**, because the PDF is written against a Vendor Central
API we do not have. What *is* achievable is a genuinely useful platform: Module 8 is near
complete, Modules 2/5/6 are strong, and the gaps are specific, named and mostly traceable to
**one missing column** (product cost) and **one missing feed** (Amazon-side PO state).

---

## 2. The four root causes

Every blocked item below reduces to one of four causes. Fixing a cause unblocks several
requirements at once, which is why they are worth stating separately from the modules.

### RC1 — No product cost anywhere → **PARTLY RESOLVED 2026-11-20**
No cost/COGS column exists in any of the 18 `ledsone` schemas. A BLOS cost export was
authorised and investigated — see [`cost-source-investigation.md`](cost-source-investigation.md).

**Outcome: a partial unblock, not a full one.** Per-SKU *measured* cost does not exist in BLOS
either: `development.sku_cogs` is an empty shell (0 rows) and
`staging_ai.cppc_cogs_truth_model_v1` has 0 verified values. What exists is one portfolio rate,
`amz_merch_all_uk_cogs_pct = 20%` of selling price, scoped `fulfillment='merchant'` — there is
no Vendor-specific rate.

| Requirement | New status |
|---|---|
| 3.2 stock value, 3.4 margin, 3.5 return value, 3.7 profit/loss | **MODELLED** — computable for **764 of 1,085 (70.4%)** Vendor ASINs that have a UK listing price (100% GBP, avg £16.30) |
| 3.7 minimum profitable price | **STILL BLOCKED** — no minimum-margin key exists (**P5-Q7**) |

Every modelled figure carries a `basis` of `MEASURED` / `MODELLED_RATE` / `NONE` and is labelled
modelled on screen **and in exports**. The 321 ASINs with no UK price render as `NONE`, never as
20% of zero.

### RC2 — No Amazon Vendor Central API
**Blocks:** real-time PO arrival, PO lifecycle status, automatic listing status changes, and
Amazon-held BTR inventory. **Mitigation:** authenticated uploads plus adapter interfaces, so a
future API drops in without a schema change. Honest labelling is mandatory — *"New imported
PO"*, never *"New Amazon PO received"*.

### RC3 — Vendor data is UK-only → **RESOLVED 2026-11-20: there is no DE Vendor business**
`amazon_vendor_sales` is 100% `A1F83G8C2ARO7P` / `GBP`. **P5-Q3 answered by the business: LEDSone
does not trade 1P in Germany.** This is therefore *not* a missing feed and must never be
presented as one.

**Consequences:** Vendor modules (2, 3, 5, 8) are **UK-only by design**. DE renders an explicit
*"no Vendor data for this market"* state — not an empty grid, not a spinner, not a zero. The
`market` dimension still exists throughout the schema, so DE switches on without a migration if
that ever changes. The asymmetry stays important: **DE exists for FBM** (2,885 Amazon DE orders
per 90 days) and for PO upload, so Module 4 and the PO workflow remain genuinely dual-market.

### RC4 — Vendor returns carry no reason or value
`customer_returns` is a bare integer count. The rich reason data in
`customer_service.amazon_returns` is **Seller 3P only** (`fulfilment ∈ {fbm, fba}`, all 17,445
rows). **Blocks:** return reasons and quality/listing diagnosis for Vendor (3.3), return value
(3.5). Using the 3P table here would be the single most damaging error available in this
project — it would look completely correct and be entirely wrong.

---

## 3. Module detail

### Module 1 — PO Alerts · PARTIAL
**Works:** new-batch detection, notification, read/unread, and every display field
(`po`, `asin`, `amazon_fc`, `expected_qty`, `unit_cost`, `currency_code`, window dates) —
all already in `po_line`. SKU and product name arrive via the existing mapping layer.
**Blocked:** acceptance, dispatch, delivery, receiving — Amazon-side state in no source we hold.
**Approach:** operator-set lifecycle with `source='manual'`; `VendorPoAdapter` interface
reserved for a future authorised API.

### Module 2 — No-Sales · PARTIAL
**Works:** the rule itself, from `MONTH` grain (**not** `DAY` — daily history starts
2026-08-16 and would falsely flag everything older). Last-sale date, days-without-sales,
UK filter, and the three distinct states (`CONFIRMED_ZERO` / `NO_SALES_DATA` /
`INSUFFICIENT_HISTORY`). Measured 2026-11-20 over 1,115 ASINs: **861 SOLD, 210 NO_SALES_DATA,
42 CONFIRMED_ZERO, 2 INSUFFICIENT_HISTORY** — so a naive "three-month sum is zero" report names
**252 non-sellers when there are 42**.
**Blocked:** stock value is now **MODELLED** rather than blocked (RC1, partly resolved).
**Risk RETIRED 2026-11-20.** The ASIN→stock bridge was measured through the real
`stockQuerySkus()` decomposition: **1,112 of 1,115 Vendor ASINs (99.7%) reach a correct SKU**,
and **774 of 1,053 component SKUs (73.5%) reach a stock record** — against 150 via the naive
`listings.sku` join, a **5.2× improvement**. Module 2 is viable. The 26.5% with no stock record
report *stock unknown*, never zero.

### Module 3 — Returns · PARTIAL
**Works:** return quantity, return % (numerator and denominator from the same rows of the same
table — structurally immune to join inflation), per-ASIN rates, trend over 38 months, and
rising-rate alerts on a configurable threshold. Verified baseline **4.90%**.
**Blocked:** reasons (RC4), value (RC1/RC4), and therefore any *evidenced* quality-vs-listing
diagnosis — the PDF's "highlight potential quality and listing issues" can only be a
rate-based flag, not a root cause. Say so on screen.

### Module 4 — FBM → Vendor · PARTIAL
**Works:** FBM velocity (27,984 items / 6,392 ASINs in 90 days, 99.99% ASIN+SKU coverage),
stock availability, selling price, FBM return rate (correct channel here), and existing Vendor
presence by ASIN.
**Blocked:** profit margin (RC1). Also **Vendor-conversion *eligibility* is unverifiable** —
whether Amazon would accept an ASIN into the Vendor catalogue is Amazon's decision and appears
in no data we hold. The brief's own rule applies: an FBM SKU is not automatically eligible.
**Approach:** score on the four available signals, publish per-row data-quality flags naming
each missing signal, and require explicit operator approval before any row becomes an
"opportunity". No auto-approval.

### Module 5 — Monthly Return Report · PARTIAL
**Works:** units sold, units returned, return %, MoM comparison, high-return products,
ASIN-wise, and CSV/XLSX export via existing report infrastructure. Single table, single grain,
**no many-to-many inflation possible**.
**Blocked:** return value (RC1). SKU-wise depends on the mapping bridge.
**Caveat:** the current month is always partial (~4-day lag) — label it, never compare a
part-month against a full month without marking it.

### Module 6 — Stock Availability · PARTIAL, best-prepared
**Works:** per-SKU configurable thresholds, low-stock and back-in-stock alerts, stock history
(via new snapshots — the source holds current stock only), UK/DE separation, last-refresh
timestamp, unmatched-SKU warnings. `src/server/inventory-provider.ts` is already verified
read-only, already encodes warehouse ids, and already implements **absent ≠ zero**. The daily
refresh job already exists.
**Blocked by policy, not data:** automatic *Temporarily Unavailable* / reactivation is a write
to Amazon — forbidden by the brief and impossible without the API. Internal recommendation plus
reviewable pending action, behind a `VendorListingAdapter` whose only implementation throws.
**Preserved:** operator-controlled Send Qty; never auto-reduced.

### Module 7 — Price Comparison · BLOCKED
**Works:** PO number, Amazon FC, ASIN, SKU, Vendor PO unit price and currency (all in
`po_line`), variance against a reference once one exists, severity, and a hard currency guard.
**Blocked:** **Balance Price has no source.** The nearest candidate, `mapping_row.vendor_price`,
is **405 of 5,750 rows (7.0%)**, free text (`"£62.64"`), with undocumented semantics. Expected
profit/loss additionally needs cost (RC1).
**What ships honestly:** Vendor PO price vs **realised COGS per unit** (`shipped_cogs /
shipped_units` = £5.7487; Amazon retail £9.3795; COGS = 61.29% of retail) — fully sourced and
clearly labelled as realised historic COGS, *not* Balance Price. The Balance Price column reads
**"Balance Price unavailable"** until an approved reference-price source exists.
**Currency guard is not optional:** the supplied PO sample is 100% EUR; Vendor sales are 100%
GBP. Comparing them without a stated rate is meaningless — refuse, do not convert silently.

### Module 8 — Sales Analytics · FEASIBLE
The strongest module. Ordered and shipped units, revenue, ASIN-wise, weekly (from `DAY`),
monthly (from `MONTH`, 38 months), best sellers, slow movers, non-sellers, previous-period
comparison, export — **all verified available from one clean table with a unique grain**.
The brief's worry about period semantics is resolved: rows carry *both* ordered and shipped,
so report both and default to shipped.
**Limits:** UK only (RC3) — do not build an empty DE tab that implies pending data; current
period partial; SKU-wise needs the mapping bridge. GBP-only means no cross-currency total can
arise.

### Module 9 — BTR · BLOCKED BY MISSING DATA
A search of every column in every schema for `%btr%` returns **zero hits**. BTR membership
cannot be derived, and the brief forbids assuming every transfer is a BTR event.
**After a staff-managed registry** (`btr_item`), everything downstream *is* sourced: post-dispatch
Vendor sales, velocity, before/after comparison, and no-sales alerts all come from
`amazon_vendor_sales` around the recorded dispatch date.
**Permanently blocked:** *remaining inventory at Amazon* — we hold our warehouse stock, not
Amazon's.

### Module 10 — Internal Integration · FEASIBLE
No data dependency. Read-only adapters, normalised models, scheduled incremental ingestion,
Supabase reporting tables, snapshots, data-quality validation, alert engine, notifications with
read/unread, sync logs, admin settings. The existing daily stock refresh is the working
precedent. **Hard rule:** `INVENTORY_DATABASE_URL` is server-only and must never enter a browser
bundle.

---

## 4. API & integration limitations (formal statement)

| Capability the PDF assumes | Status | Consequence |
|---|---|---|
| Vendor Central PO feed | **Not authorised** | POs arrive by authenticated upload; alerts say *"New imported PO"* |
| Vendor Central PO status | **Not available** | Lifecycle is operator-maintained, marked `source='manual'` |
| Listing status write (Temporarily Unavailable / reactivate) | **Not authorised, and forbidden by brief §17** | Internal recommendation + pending action only; never presented as a changed Amazon status |
| Balance Price | **No source** | Column shows "unavailable" pending an approved reference-price import |
| Vendor return reasons | **No source** | Quantity and rate only; 3P reasons must not be substituted |
| Amazon-held BTR inventory | **No source** | Omitted; our warehouse stock shown instead, labelled as such |
| Product cost / margin | **No source** | All five money requirements blocked (RC1) |
| DE Vendor sales | **No rows** | DE unavailable for Vendor modules; FBM DE *is* available |

**Explicitly not done, per the brief:** no invented endpoints, no scraping of protected pages,
no fabricated sales/returns/prices, no estimates presented as verified Amazon data, and no
writes to LEDSone (every discovery statement was a `SELECT`; `dbhub_readonly` has
INSERT/UPDATE/DELETE = false on `inventory.*`).

---

## 5. Decisions needed before Phase 5B closes

| # | Question | Unblocks | Default if unanswered |
|---|---|---|---|
| **P5-Q1** | Authorise a per-SKU cost source? | 5 requirements (RC1) | Money columns show "cost unavailable" |
| **P5-Q2** | Authoritative Balance Price source? | Module 7 | Show "Balance Price unavailable" |
| **P5-Q3** | Is there DE Vendor business at all? | Modules 2,3,5,8 | Label DE "no Vendor data for this market" |
| **P5-Q4** | Which SKUs are BTR? | Module 9 | Empty staff-managed registry |
| **P5-Q5** | Alert thresholds | Modules 3,6,7 | Alerts **off** by default — no invented targets |
| **P5-Q6** | Operator-maintained PO lifecycle acceptable? | Module 1 | Status column hidden |

Each default is deliberately the *honest-empty* option: no screen fabricates a number to look
finished. Phase 2's Q2 (pack threshold) and Q9 (£30 under EUR) remain open and unaffected.

---

## 6. Recommended build order

Sequenced by **verified-data strength first**, so the earliest work is the least likely to be
rebuilt after a business answer arrives.

| Order | Work | Why first |
|---|---|---|
| 1 | Module 10 foundation + ~~mapping-bridge coverage measurement~~ | Everything else sits on it. **Bridge measured 2026-11-20 — 99.7% ASIN, 73.5% stock; risk retired, Module 2 confirmed viable.** Migrations `0005`/`0006` built and validated. |
| 2 | Module 8 Sales Analytics | 95% feasible, zero open questions, highest immediate value |
| 3 | Modules 3 + 5 Returns | Same table, structurally safe metric, 4.90% baseline verified |
| 4 | Module 2 No-Sales | Needs the bridge from step 1 |
| 5 | Module 6 Stock | Reuses the verified provider; needs snapshots |
| 6 | Module 1 PO Alerts | Supabase-only; independent of LEDSone |
| 7 | Module 4 FBM | Largest join surface; needs care on channel/market filters |
| 8 | Module 9 BTR registry | Gated on P5-Q4 |
| 9 | Module 7 Price | Gated on P5-Q1/Q2 — build the shell, leave the column honest |

**Nothing is deployed to production in this sequence without separate approval**, per brief §20.
