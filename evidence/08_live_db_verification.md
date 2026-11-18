# Evidence 08 — Live database verification (read-only)

**Source:** `ledsone` PostgreSQL, via `Ledsone Database MCP → execute_sql_ledsone` (tool reports `[READ-ONLY MODE]`).
**Date run:** 2026-11-18. **Statements run:** `SELECT` only. No DDL, no DML, no writes of any kind.
**Why this file exists:** `ledsone_postgresql_data_structure (1).xlsx` is a *catalogue*, not DDL. Every schema claim used in the
analysis documents is verified here against the live database instead of being taken from the spreadsheet.

---

## 1. Columns confirmed to exist

All five tables named in the requirements PDF §4.2 exist with the columns the PDF relies on.

### `inventory.physical_product_stock`
| # | column | type | null |
|---|---|---|---|
| 1 | `inventory` | bigint | NO |
| 2 | `warehouse` | integer | NO |
| 3 | `quantity` | integer | NO |
| 4 | `reserved_quantity` | integer | NO |
| 5 | `shelf_quantity` | integer | YES |
| 6 | `shelf_capacity` | integer | YES |
| 7 | `product_shelf_location` | varchar | YES |
| 8 | `product_bulk_location` | varchar | YES |

### `inventory.products`
`id` bigint NOT NULL, `title` text NOT NULL, `sku` varchar NOT NULL, `sku_original` varchar NOT NULL,
`description`, `eng_description`, `chinese_decription`, `instruction_link`, `inventory_bool` bool NOT NULL,
`created_at`, `updated_at`.

### `inventory.product_images`
`id` bigint NOT NULL, `product_id` bigint NOT NULL, `image_path` text, `image_url` text,
`image_ordering` integer, `created_at`, `updated_at`.

### `inventory.warehouse`
`warehouse` integer NOT NULL, `warehouse_name` varchar NOT NULL, `warehouse_location` varchar NOT NULL.

### `order_management.amazon_vendor_sales`
23 columns: `id`, `source_id`, `sub_source`, `market_place`, `marketplace_id`, `report_period`,
`distributor_view`, `selling_program`, `start_date`, `end_date`, `asin`, `customer_returns`,
`ordered_units`, `ordered_revenue`, `shipped_units`, `shipped_cogs`, `shipped_revenue`,
`currency_code`, `last_updated_date`, `source_created_at`, `source_updated_at`, `synced_at`,
`is_period_total`.

---

## 2. Keys and indexes (from `pg_constraint` / `pg_index`)

| table | primary key | unique | notes |
|---|---|---|---|
| `inventory.products` | `(id)` | **`(sku)`** | `sku` is unique and case-sensitive |
| `inventory.physical_product_stock` | *none* | **`(inventory, warehouse)`** | this is the true grain: one row per product per warehouse |
| `inventory.product_images` | `(id)` | — | index on `product_id` |
| `inventory.warehouse` | `(warehouse)` | — | |
| `order_management.amazon_vendor_sales` | `(id)` | `(marketplace_id, report_period, distributor_view, selling_program, start_date, asin)` | |

**No foreign keys exist on any of these five tables.** `physical_product_stock.inventory` is not
FK-enforced against `products.id`, so orphan stock rows are structurally possible and a join can
silently drop rows. Any new backend must treat referential integrity as its own responsibility.

---

## 3. Warehouse IDs — verified

`select warehouse, warehouse_name, warehouse_location from inventory.warehouse order by warehouse;`

| id | warehouse_name | location | role in the dashboard |
|---|---|---|---|
| 1 | `UK Unit3` | UK | **Unit 3** ✔ matches PDF |
| 2 | `France1` | France | not in scope |
| 3 | `Netherlands1` | Netherlands | not in scope |
| 4 | `Canada1` | Canada | not in scope |
| 5 | `Duisburg warehouse` | Germany | **Duisburg** ✔ |
| 6 | `UK Unit18` | UK | **Unit 18** ✔ |
| 7 | `Trossingen schmutter str` | Germany | **Trossingen S** ✔ |
| 8 | `UK Unit4` | UK | **Unit 4** ✔ |
| 10 | `Trossingen kronen str` | Germany | **Trossingen K** ✔ |
| 32 | `US1` | US | not in scope |
| 33 | **`unit5`** | UK | **F2&F3** — ⚠ *still named `unit5` in the database* |

All seven warehouse IDs asserted in the requirements PDF and in the Phase 1 brief are correct.

**Open question 2 in the PDF ("Name warehouse 33 as F2&F3 in `inventory.warehouse`") is still open.**
Warehouse 33 is named `unit5`. The existing dashboard carries a migration for this legacy name:
`for(const k in OVR) if(OVR[k]==="Unit 5") OVR[k]="F2&F3";` (evidence 06, line ~2200).
`inventory.warehouse` also returned **11 rows**, where the spreadsheet catalogue claims 10 — see §6.

---

## 4. `reserved_quantity` — is it material?

```sql
select count(*) rows_total, count(distinct inventory) distinct_products,
       sum(case when reserved_quantity>0 then 1 else 0 end) rows_with_reserved,
       sum(reserved_quantity) total_reserved, sum(quantity) total_quantity
from inventory.physical_product_stock where warehouse in (33,1,8,6);
```

| rows_total | distinct_products | rows_with_reserved | total_reserved | total_quantity |
|---|---|---|---|---|
| 28,496 | 8,116 | 73 | 301 | 3,192,225 |

Reserved stock is **0.009%** of UK quantity, across 73 of 28,496 rows. The existing dashboard uses
`quantity` and ignores `reserved_quantity`, consistent with the PDF, which names only "quantity".
Immaterial today, but *undefined as a rule* — see open question Q6.

---

## 5. Two defect hypotheses tested and **cleared**

Both were raised by the key definitions in §2 and both turned out not to be live problems.
Recording them so a future developer does not re-investigate.

**(a) Does `upper(sku)` collapse distinct products?**
The dashboard keys its stock map by `upper(p.sku)` while `products.sku` is unique *case-sensitively*.
If two SKUs differed only by case, the JS `nm[k]=…` assignment would keep the last and silently lose stock.

```sql
select count(*) from (select upper(sku) u from inventory.products group by upper(sku) having count(*)>1) t;
-- result: 0
```
**Cleared** — no case collisions exist today. Not structurally guaranteed; worth a data check in CI.

**(b) Does the vendor-sales query double-count?**
The natural key includes `distributor_view` and `selling_program`, and the dashboard's query filters on
neither, nor on `market_place`.

| check | value |
|---|---|
| distinct `marketplace_id` | `A1F83G8C2ARO7P` (amazon.co.uk) — one only |
| distinct `distributor_view` | `MANUFACTURING` — one only |
| distinct `selling_program` | `RETAIL` — one only |
| max rows per (`asin`,`start_date`) for `report_period='DAY'` | **1** |

**Cleared** — no double-counting today, because the table holds exactly one marketplace / view / program.
This also **confirms PDF open question 1**: there is *no DE vendor sales data in the database at all*.
The query is correct now but fragile: adding DE data would immediately make the unfiltered
`sum(ordered_units)` wrong, because nothing restricts it to the UK marketplace.

**Data freshness:** `max(end_date)` for `report_period='DAY'` = **2026-11-04**, i.e. ~14 days stale as at
2026-11-18. Vendor sales is marked "optional, for info" in the PDF, so this does not block the workflow,
but the dashboard must show the figure's date rather than imply it is current.

---

## 6. The spreadsheet is a stale catalogue, not a schema

`ledsone_postgresql_data_structure (1).xlsx` → sheet `Notes`: database `ledsone` (PostgreSQL 18.4),
host `169.58.91.229`, 127 tables, 71,166,442 rows. Sheet `Data Structure` has 128 rows of
*subject / description / business entities / table location / rows* — prose column hints, not DDL,
with no types, nullability, keys or indexes.

Divergences found against the live database:

| item | spreadsheet | live DB |
|---|---|---|
| `inventory.warehouse` row count | 10 | **11** |
| `inventory.physical_product_stock` row count | 72,283 | 28,496 **for UK warehouses 33/1/8/6 alone** |
| `order_management.amazon_vendor_sales` | **absent from the catalogue** | exists, 23 columns |

**Conclusion: the spreadsheet must not be used as proof of schema.** It is useful only as a map of what
tables exist and what they are for. Everything in §1–§5 above comes from the live database.

---

## 7. Finding: there is no authoritative bill-of-materials in `ledsone`

The spreadsheet's own description of `inventory.physical_product_stock` says:

> "Combo/derived product stock is not in this table — combo stock is calculated from component stock
> **via GetInvStock**."

Two checks were run:

```sql
-- any stock/combo routine in this database?
select n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where p.proname ilike '%invstock%' or p.proname ilike '%getinv%' or p.proname ilike '%stock%';
-- result: 0 rows

-- any bill-of-materials table?
select table_schema, table_name from information_schema.tables
where table_name ilike '%combo%' or table_name ilike '%bom%' or table_name ilike '%component%';
-- result: configurator.components_sot_attribute_values,
--         configurator.components_sot_attributes,
--         configurator.components_sot_skus,
--         order_management.order_combo
```

`GetInvStock` does **not** exist in the `ledsone` replica — it lives in the source OMS application.
There is no `inv_product_combo`-style bill-of-materials table here either; `order_management.order_combo`
is a record of components *as sold on past orders*, not a product definition.

**Consequence for design:** within the approved `ledsone` MCP integration, splitting the mapping sheet's
`Correct SKU` on `+` (PDF rule 3) is the *only* available way to decompose a combo. That makes rule 3
operative rather than optional — but it means the dashboard's combo logic has no authoritative
counterpart to be reconciled against inside this database. See open question Q7.

---

## 8. Statements run (full list, for audit)

1. `information_schema.columns` for the five tables — read.
2. `inventory.warehouse` full table — read (11 rows).
3. `information_schema.table_constraints` + `key_column_usage` — read (returned 0 rows; privileges).
4. `pg_constraint` + `pg_index` for the five tables — read (41 rows).
5. Aggregate over `inventory.physical_product_stock` where `warehouse in (33,1,8,6)` — read.
6. Six-probe `VALUES` CTE against `products` / `physical_product_stock` for pack-suffix SKUs — read.
7. Aggregates over `order_management.amazon_vendor_sales` — read.
8. `pg_proc` function search — read.
9. `information_schema.tables` name search — read.

**No production system was modified.**
