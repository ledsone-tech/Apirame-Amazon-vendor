# Phase 5B — BLOS Cost Source Investigation

**Trigger:** Phase 5A found no product cost in `ledsone` (RC1, blocking five requirements).
A BLOS cost export was authorised. This records what BLOS actually holds.
**Investigated:** 2026-11-20, read-only, against `order_management_copy` (the BLOS / PH estate).

---

## Finding, stated plainly

**Per-SKU measured cost does not exist in BLOS either.** What exists is a single
**portfolio-level percentage rate**. This is a *partial* unblock, not the full one.

| Candidate | Shape | Verdict |
|---|---|---|
| `development.sku_cogs` | `sku, channel, marketplace, cogs_gbp, cogs_pct, source, effective_from, effective_to, created_by` | **EMPTY — 0 rows.** Exactly the right design, no data in it. |
| `staging_ai.cppc_cogs_truth_model_v1` | `cogs_gbp_verified, cogs_pct_verified, cogs_status` | **100 rows, 87 SKUs, but 0 with a verified GBP value.** Status tracking only. |
| `public.thresholds` → `amz_merch_all_uk_cogs_pct` | `value = 20`, `percentage`, `%` | **ACTIVE and usable** — see below |
| `blos.{fbm,fba,ebay,shopify}_expense_rules` | `product_cost_expected/min/max` | Channel-level expectation bands, not per-SKU cost |

### The one usable figure

```
threshold_key  amz_merch_all_uk_cogs_pct
value          20            value_type  percentage      unit  %
fulfillment    merchant      channel     amazon          site  uk
domain         product economics         status  active
effective_from 2026-05-30
```

**It is 20% of selling price, and it is scoped `fulfillment = 'merchant'`.** There is no
Vendor-specific COGS rate in BLOS. Applying a merchant rate to Vendor 1P economics is an
assumption, not a measurement, and must be labelled as one wherever it surfaces.

---

## What this makes computable

Modelled cost per unit = `0.20 × UK listing price`.

Verified coverage (2026-11-20): of **1,085** Vendor ASINs active in the last 6 months,
**764 (70.4%)** have a UK listing price, **100% of them GBP**, average **£16.30** — so the
modelled unit cost averages about **£3.26**. The remaining 321 ASINs have no UK listing price
and therefore no modelled cost at all.

| Requirement | Before | After | Caveat |
|---|---|---|---|
| 3.2 stock value | BLOCKED | **MODELLED** (70% of ASINs) | rate-based, merchant-scoped |
| 3.4 profit margin | BLOCKED | **MODELLED** | rate-based |
| 3.5 return value | BLOCKED | **MODELLED** | rate × returned units |
| 3.7 expected profit/loss | BLOCKED | **MODELLED** | rate-based |
| 3.7 minimum profitable price | BLOCKED | **STILL BLOCKED** | no minimum-margin key exists in BLOS |

---

## A terminology trap that must not reach the code

Two different things in this project are called "COGS":

| Term | Means | Source |
|---|---|---|
| `amazon_vendor_sales.shipped_cogs` | **what Amazon paid LEDSone** — i.e. LEDSone's *vendor revenue* | real money, measured, 0 nulls |
| product COGS | **what the goods cost LEDSone** to make or buy | does not exist; now modelled at 20% |

They are not the same number and must never be subtracted from one another by accident.
**Vendor gross margin** = `shipped_cogs` (received) − modelled product cost. Naming in the
codebase will be `vendor_receipts` and `modelled_product_cost`, never bare `cogs`, so the two
cannot be transposed silently.

---

## Decisions taken

1. Build the cost layer against the **shape of `development.sku_cogs`** (sku, channel,
   marketplace, cogs_gbp, cogs_pct, source, effective_from/to). It is the house design, it is
   empty rather than wrong, and matching it means a future populated export drops straight in.
2. Store a per-unit cost with an explicit **`basis`**: `MEASURED` | `MODELLED_RATE` |
   `NONE`. The UI shows the basis next to every money figure.
3. `MODELLED_RATE` values are rendered as **modelled, not actual**, everywhere — including in
   exports, where a number otherwise loses its caveat the moment it is pasted elsewhere.
4. Minimum profitable price stays **BLOCKED**; no minimum-margin threshold exists and the brief
   forbids inventing one. (Open question **P5-Q7**.)
5. Where an ASIN has no UK listing price (321 of 1,085), the figure is **`NONE`** and renders
   via `<DataGap>` — never silently 20% of zero.

---

## New open questions

| # | Question | Blocks |
|---|---|---|
| **P5-Q7** | Is there a minimum acceptable margin / maximum cost % for Vendor? | 3.7 "minimum profitable price" alert |
| **P5-Q8** | Is the merchant 20% rate acceptable as a Vendor proxy, or is there a Vendor rate? | accuracy of every modelled figure |
| **P5-Q9** | Should `development.sku_cogs` be populated at source (benefiting every system), rather than Phase 5 holding its own copy? | long-term ownership of cost data |

**P5-Q9 is worth raising with the business:** the table already exists, is correctly designed,
and is empty. Populating it once would unblock this project and every other consumer of BLOS
economics, instead of Phase 5 building a private cost store that nothing else can see.
