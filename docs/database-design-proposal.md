# Database Design Proposal

| | |
|---|---|
| **Source** | Requirements PDF §4.2 / §4.3 / §9; live schema verified in `evidence/08_live_db_verification.md` |
| **Status** | Proposal for review. **No schema has been created. No production database was modified** |
| **Blocked by** | Q11 (which server hosts this database) and Q1 (the row-identity decision, which fixes the key of two core tables) |
| **Next step** | Settle Q1 before writing the first migration — it determines the primary key of `line_decision` |

---

## 1. Two databases, one direction of travel

```
  ledsone (existing, PostgreSQL 18.4)          vendor_dashboard (new)
  ───────────────────────────────────          ──────────────────────
  inventory.physical_product_stock             po_batch
  inventory.products                 ──READ──> po_line
  inventory.product_images             ONLY    line_decision
  inventory.warehouse                          fc_decision
  order_management.*                           mapping_row / mapping_override
                                               box_override
                                               app_user / user_setting
                                               audit_event
                                               stock_snapshot
```

**The dashboard never writes to `ledsone`.** PDF §9: "Read-only access — the dashboard never writes
stock." This is enforced at the database with a role granted `SELECT` on five tables and nothing else,
not by discipline in application code.

A new schema inside `ledsone` is **not** an option: it is a read replica, and the MCP tool that reaches
it reports `[READ-ONLY MODE]`.

---

## 2. What is verified about the source database

From `evidence/08`, not from the spreadsheet:

| fact | value | why it matters here |
|---|---|---|
| Stock grain | `physical_product_stock` UNIQUE `(inventory, warehouse)` | The `sum(case when warehouse=…)` pivot cannot double-count |
| SKU join key | `products` UNIQUE `(sku)`, case-sensitive | `upper(sku)` matching is safe **today**: 0 case collisions across 43,936 products. Not guaranteed — worth a CI data check |
| Foreign keys | **none on any of the five tables** | A join can silently drop orphan stock rows. Count and surface drops |
| Warehouse IDs | 33, 1, 8, 6 (UK) and 5, 7, 10 (DE) all present | All seven IDs in the PDF confirmed correct |
| Warehouse 33's name | **`unit5`**, not `F2&F3` | PDF §11 rename still open. Never hard-code the *name*; map from the *id* |
| `reserved_quantity` | 301 units of 3,192,225 UK — 0.009% | Immaterial, but the rule is undefined (Q6) |
| Vendor sales | UK marketplace only; ≤1 row per ASIN/day; `max(end_date)` = 2026-11-04 | Confirms PDF §11 q1; the feed is ~14 days stale |
| Combo bill-of-materials | **does not exist here** — no `GetInvStock`, no BoM table | `Correct SKU` string-splitting is the only method (Q7) |
| The spreadsheet | 10 warehouse rows vs 11 live; `amazon_vendor_sales` absent entirely | **Stale catalogue. Not proof of schema** |

---

## 3. Proposed schema

Postgres dialect. Types indicative; names are the point.

### 3.1 Uploaded PO batches and lines — *preserve the original, always*

```sql
create table po_batch (
  id              bigserial primary key,
  market          text        not null check (market in ('UK','DE')),
  po_type         text        not null check (po_type in ('Weekly','Bulk')),
  source_filename text        not null,
  source_sha256   text        not null,          -- same file re-uploaded? detectable
  header_json     jsonb       not null,          -- the 17 column names, in file order
  line_count      integer     not null,          -- asserted against po_line on commit
  uploaded_by     bigint      not null references app_user(id),
  uploaded_at     timestamptz not null default now(),
  unique (market, po_type, source_sha256)
);

create table po_line (
  id            bigserial primary key,
  batch_id      bigint   not null references po_batch(id) on delete cascade,
  row_ordinal   integer  not null,               -- 1-based position in the uploaded file
  raw           jsonb    not null,               -- the row verbatim, every column, as text
  -- extracted for indexing and filtering only; `raw` remains authoritative
  po            text     not null,
  asin          text     not null,
  amazon_fc     text     not null,
  external_id   text,
  model_number  text,
  window_start  date,
  window_end    date,
  qty_requested integer,
  expected_qty  integer  not null,
  unit_cost     numeric(12,4),
  currency_code text,
  unique (batch_id, row_ordinal)
);
create index on po_line (batch_id, po);
create index on po_line (batch_id, asin);
create index on po_line (batch_id, amazon_fc);
```

**Three deliberate choices:**

1. **`raw jsonb` holds the row verbatim, as text, every column.** PDF §10 criterion 1: "Uploading a PO
   shows every line exactly as in the file (same count, same values)." Typed columns are a *projection*
   for filtering; `raw` is the record. This also makes the existing parser's `raw:false` behaviour
   (SheetJS returns strings, not coerced numbers) something we preserve rather than lose.
2. **`row_ordinal` is part of the identity.** This is the answer to Q1 — see §4.
3. **`line_count` is asserted**, not assumed. The ingest transaction fails if the persisted count differs
   from the parsed count. Criterion 1 then holds by construction.

### 3.2 Operator decisions — the data the PDF marks "shared: Yes"

```sql
create table line_decision (
  po_line_id       bigint primary key references po_line(id) on delete cascade,
  send_qty         integer,          -- null = follow rule 1 (Send Qty = Expected Quantity)
  warehouse_manual text,             -- null = 'Auto'; else 'F2&F3' | 'Unit 3' | 'Unit 4' | 'Germany'
  note             text,
  updated_by       bigint      not null references app_user(id),
  updated_at       timestamptz not null default now()
);

create table fc_decision (
  batch_id   bigint not null references po_batch(id) on delete cascade,
  amazon_fc  text   not null,
  keep_cut   text   not null check (keep_cut in ('keep','cut')),
  updated_by bigint      not null references app_user(id),
  updated_at timestamptz not null default now(),
  primary key (batch_id, amazon_fc)          -- PDF §4.3: "PO file + Amazon FC"
);
```

**`line_decision` is keyed on `po_line_id`** — one row, one decision. No composite string key, so the
`PO|ASIN` collision risk cannot exist (audit **D1**), and market / PO-type scoping is inherited from
the batch rather than needing its own key suffix.

**`fc_decision` is keyed on `(batch_id, amazon_fc)`**, which is what §4.3 actually says. The existing
code keys on the FC string alone inside one global `vd-fcv` blob, so yesterday's Keep/Cut silently
applies to today's upload (audit **D7**). Scoping it to the batch fixes that.

**`send_qty` nullable, meaning "not overridden".** Rule 1 says Send Qty *is* Expected Quantity unless the
operator changes it. Storing a copy of Expected Quantity would make a later re-upload correction
ambiguous; null states the intent directly. Note Q8 — whether `send_qty > expected_qty` is permitted —
is still open, so the column carries no upper-bound constraint yet.

### 3.3 Mapping and box overrides

```sql
create table mapping_batch (
  id bigserial primary key,
  market text not null check (market in ('UK','DE')),
  source_filename text not null, source_sha256 text not null,
  uploaded_by bigint not null references app_user(id),
  uploaded_at timestamptz not null default now(),
  is_current boolean not null default true
);

create table mapping_row (
  id bigserial primary key,
  mapping_batch_id bigint not null references mapping_batch(id) on delete cascade,
  asin text not null, channel text, listings_sku text, correct_sku text,
  ean text, image_url text, fbm_price numeric(12,2), vendor_price text,
  row_ordinal integer not null,
  unique (mapping_batch_id, row_ordinal)
);
create index on mapping_row (mapping_batch_id, asin);

-- operator corrections, layered OVER the uploaded sheet; never destructive
create table mapping_override (
  market      text not null check (market in ('UK','DE')),
  asin        text not null,
  correct_sku text, ean text, image_url text,
  is_added    boolean not null default false,   -- an ASIN absent from the sheet entirely
  updated_by  bigint not null references app_user(id),
  updated_at  timestamptz not null default now(),
  primary key (market, asin)                     -- PDF §4.3: "Market + ASIN"
);

create table box_override (
  market      text not null check (market in ('UK','DE')),
  correct_sku text not null,
  box_size    text not null,
  updated_by  bigint not null references app_user(id),
  updated_at  timestamptz not null default now(),
  primary key (market, correct_sku)              -- PDF §4.3: "Market + Correct SKU"
);
```

Both override tables use exactly the keys §4.3 specifies. Overrides are a **separate layer**, never an
edit of `mapping_row`: re-uploading the mapping sheet must not discard operator corrections, and the
existing dashboard already works this way (`vd-mapedit-*` / `vd-mapadd-*` sit beside `vd-mapping`).

A `mapping_resolved` view — current batch LEFT JOINed to overrides, overrides winning — gives the
application one place to read from.

### 3.4 Settings, users, audit, stock cache

```sql
create table app_user (
  id bigserial primary key,
  email text not null unique,
  display_name text not null,
  role text not null check (role in ('owner','ops','viewer')),
  is_active boolean not null default true
);

create table user_setting (                      -- PDF §4.3 marks these "shared: No"
  user_id bigint primary key references app_user(id) on delete cascade,
  stock_limit integer not null default 50,       -- PDF default
  stock_limit_on boolean not null default true,
  fc_min numeric(12,2) not null default 30.00,   -- PDF default
  fc_auto_cut boolean not null default true,
  theme text not null default 'auto'
);

create table audit_event (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id bigint not null references app_user(id),
  entity text not null, entity_id text not null, action text not null,
  before jsonb, after jsonb
);
create index on audit_event (entity, entity_id, at desc);

create table stock_snapshot (                    -- cache of the read-only ledsone query
  id bigserial primary key,
  market text not null, fetched_at timestamptz not null default now(),
  sku_count integer not null, is_live boolean not null default true
);
create table stock_snapshot_row (
  snapshot_id bigint not null references stock_snapshot(id) on delete cascade,
  sku text not null, w1 integer, w2 integer, w3 integer, w4 integer,  -- market slots, by id order
  primary key (snapshot_id, sku)
);
```

**`user_setting` is per-user by design** — §4.3 is explicit that the stock limit, £ minimum and theme are
the only data *not* shared. Note the consequence nobody has ruled on: two operators with different
`fc_min` values see different Keep/Cut suggestions on the same PO. The *decision* in `fc_decision` is
shared, so what ships is unambiguous; only the suggestion differs. Worth raising when Q9 is discussed.

**`stock_snapshot` carries `fetched_at` and `is_live`.** §9 requires the stock date on screen, and a
cached figure must never be presented as a live one.

**`audit_event` with before/after** is the §4.3 "Audit history" line, and it is what makes "why did
Tuesday's packlist have 94 lines?" answerable.

---

## 4. The row-identity decision (Q1), and why `row_ordinal` wins

PDF §4.3 keys manual quantity and warehouse on **"PO + ASIN"**. The evidence:

| dataset | lines | POs | FCs | PO+ASIN collisions | POs spanning >1 FC |
|---|---|---|---|---|---|
| `INIT` (embedded, UK, GBP) | 517 | 25 | 17 | **0** | **0 of 25** |
| `EditLineItems (56).csv` (DE, EUR) | 13 | 2 | 2 | **0** | **0 of 2** |

PO + ASIN is unique across all 530 available lines — but only because **one PO always covers exactly one
Amazon FC** in this data. 124 ASINs appear on more than one line, always in different POs. A Bulk PO
spanning two FCs would collide immediately, and **no Bulk PO sample exists to test**.

`(batch_id, row_ordinal)` is unique by construction, for any file, forever. (PO, ASIN, FC, window) are
kept as indexed columns so operators and support can still search the way they think.

**This costs nothing and cannot be wrong.** Keying on PO + ASIN risks two lines silently sharing one
manual quantity — discovered after a day of operator work, with no way to tell which line the number was
meant for. Q1 should still be asked, because the answer tells us whether to *warn* on duplicate
(PO, ASIN) pairs; but the schema does not need to wait for it.

---

## 5. Avoiding duplicate sources of truth

The brief asks for this explicitly. Four rules:

1. **`po_line.raw` is the only record of what Amazon sent.** Typed columns are a derived projection.
   Never edited, never re-derived, never reconciled.
2. **Suggested values are never stored.** Suggested warehouse, suggested Keep/Cut, Send Qty when not
   overridden, WH numbers — all **computed** from `po_line` + `line_decision` + `fc_decision` + stock.
   Storing a suggestion creates a second truth that goes stale the moment stock or a setting changes.
   This is why `line_decision.send_qty` is nullable rather than defaulted.
3. **Overrides layer over sources; they never mutate them.** `mapping_override` beside `mapping_row`,
   `box_override` beside the box sheet. Re-upload is non-destructive.
4. **`stock_snapshot` is a cache, labelled as one.** `ledsone` is the truth; the snapshot carries
   `fetched_at` so the UI can say which.

---

## 6. Retention and volume

517 lines per weekly PO, 25 POs, ~52 weeks: `po_line` grows by roughly 27,000 rows a year, plus Bulk.
`mapping_row` is ~5,750 rows per uploaded version. All trivially small — the design can favour keeping
full history over pruning. Keep every `po_batch` and `mapping_batch`; they are the audit trail for what
shipped and why.

---

## 7. Migration from `localStorage`

Phase 5 must not strand operator work. A one-time importer should read and map:

| localStorage key | destination |
|---|---|
| `vd-edit-<MKT>[-Bulk]` | `po_batch` + `po_line` |
| `vd-mapping[-MKT]` | `mapping_batch` + `mapping_row` |
| `vd-mapedit-<MKT>`, `vd-mapfield-<MKT>`, `vd-mapadd-<MKT>` | `mapping_override` |
| `vd-box3[-MKT]`, `vd-boxedit-<MKT>` | box sheet + `box_override` |
| `vd-wh-ovr`, `vd-qty-ovr` | `line_decision` — **requires manual review**: these are keyed `PO\|ASIN` with no market or PO-type scoping, so entries cannot be attributed to a batch automatically |
| `vd-fcv` | `fc_decision` + `user_setting` — **requires manual review**: `ovr` is keyed on the FC alone, with no PO file |
| `vd-lowstk`, `vd-mos2`, `vd-market`, `vd-potype` | `user_setting` |

The two "requires manual review" rows are direct consequences of defects **D1** and **D7**. Budget for
an operator to confirm the mapping rather than importing blind.

---

## Limitations

- **Nothing here has been created.** No DDL was executed anywhere. The only database access in Phase 1
  was read-only `SELECT` against `ledsone` (`evidence/08` §8 lists every statement).
- **Q11 is unanswered**, so the host, the Postgres version and whether the backend may hold direct
  credentials are all open.
- **Q1 fixes `line_decision`'s key.** The proposal in §4 is deliberate and defensible, but the question
  should still be put to the business.
- **Q2, Q6, Q9 affect computation, not storage.** The schema is intentionally neutral on all three:
  thresholds are stored as values, not baked into columns, so any ruling is a configuration change.
- **DE is modelled as one unit** per rule 6. Splitting it later (PDF §11) needs no schema change —
  `stock_snapshot_row` already carries warehouses 5, 7 and 10 in separate slots.
