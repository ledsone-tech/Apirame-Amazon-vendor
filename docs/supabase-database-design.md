# Supabase Database Design

| | |
|---|---|
| **Status** | Design only. **No remote Supabase project was created or modified. No SQL was applied anywhere** |
| **Supersedes** | `database-design-proposal.md` (Phase 1), which was written before hosting was decided. Q11 is now answered: Vercel + Supabase |
| **Informed by** | The verified live schema (`evidence/08`) and the Phase 2 defect verification — notably D1 and D7, which this schema fixes by construction |
| **Next step** | Review, then draft migrations locally (Phase 3 step 7). Applying them needs explicit approval |

---

## 1. Two databases, one direction of travel

```
  ledsone  (existing, PostgreSQL 18.4, 169.58.91.229)      Supabase (new, app-owned)
  ─────────────────────────────────────────────────        ─────────────────────────
  inventory.physical_product_stock                         app_user / user_setting
  inventory.products                    ── READ ONLY ──>   po_batch / po_line
  inventory.product_images                                 line_decision / fc_decision
  inventory.warehouse                                      mapping_batch / mapping_row
  order_management.amazon_vendor_sales                     mapping_override / box_override
                                                           stock_snapshot(_row)
                                                           report_run
                                                           audit_event
```

**The dashboard never writes to `ledsone`.** Verified: the role behind the MCP has
`INSERT` and `UPDATE` privileges **false** on the inventory tables. Phase 3 will use a
read-only role too (ideally a dedicated one — see `mcp-integration-plan.md` I1).

Supabase is the **application** store. It is **not** a replacement for `ledsone`, which
stays the authoritative stock source; what Supabase holds is a labelled cache.

---

## 2. Design rules

1. **`po_line.raw` is the only record of what Amazon sent** (PDF §10 criterion 1: "every
   line exactly as in the file"). Typed columns are a derived projection for filtering.
   Never edited, never re-derived.
2. **Identity is `(batch_id, row_ordinal)`** — this is the D1 fix. Not `PO|ASIN`.
3. **Suggested values are never stored.** Suggested warehouse, Keep/Cut, Send Qty when not
   overridden, and WH numbers are all *computed* from stored facts by the shared
   TypeScript rules. Storing a suggestion creates a second truth that goes stale the
   moment stock or a setting changes — hence `line_decision.send_qty` is nullable rather
   than defaulted to Expected Quantity.
4. **Overrides layer over sources; they never mutate them.** Re-uploading a mapping sheet
   must not discard operator corrections.
5. **Imports are idempotent** on `(market, po_type, source_sha256)`, so re-uploading the
   same file cannot create a second batch and orphan a day of decisions.

---

## 3. Schema

PostgreSQL / Supabase dialect. `auth.users` is Supabase's own table.

### 3.1 Users

```sql
create type app_role as enum ('owner', 'ops', 'warehouse');

-- Profile keyed to Supabase Auth. Roles are NOT stored in JWT claims alone:
-- a server-side read of this table is the authority (see supabase-rls-plan.md).
create table app_user (
  id          uuid primary key references auth.users(id) on delete restrict,
  email       text not null unique,
  display_name text not null,
  role        app_role not null default 'ops',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

-- PDF S4.3 marks these the ONLY data that is per-user, not shared.
create table user_setting (
  user_id         uuid primary key references app_user(id) on delete cascade,
  stock_limit     integer       not null default 50   check (stock_limit > 0),
  stock_limit_on  boolean       not null default true,
  fc_min          numeric(12,2) not null default 30.00 check (fc_min >= 0),
  fc_auto_cut     boolean       not null default true,
  theme           text          not null default 'auto' check (theme in ('light','dark','auto')),
  updated_at      timestamptz   not null default now()
);
```

Note the consequence nobody has ruled on: two operators with different `fc_min` see
different Keep/Cut *suggestions* for the same PO. The *decision* in `fc_decision` is
shared, so what ships is unambiguous — only the suggestion differs. Raise with Q9.

### 3.2 Uploaded PO batches and lines

```sql
create type market_code  as enum ('UK', 'DE');
create type po_type_code as enum ('Weekly', 'Bulk');

create table po_batch (
  id              bigint generated always as identity primary key,
  market          market_code  not null,
  po_type         po_type_code not null,
  source_filename text         not null,
  source_sha256   char(64)     not null,
  header          jsonb        not null,          -- the 17 column names, in file order
  line_count      integer      not null check (line_count > 0),
  uploaded_by     uuid         not null references app_user(id),
  uploaded_at     timestamptz  not null default now(),
  is_archived     boolean      not null default false,
  -- idempotent import: the same file cannot land twice for one market + PO type
  unique (market, po_type, source_sha256)
);

create table po_line (
  id            bigint generated always as identity primary key,
  batch_id      bigint  not null references po_batch(id) on delete cascade,
  row_ordinal   integer not null check (row_ordinal > 0),
  raw           jsonb   not null,                 -- the row verbatim, every column, as text
  -- projection for filtering and arithmetic; `raw` stays authoritative
  po              text    not null,
  asin            text    not null,
  amazon_fc       text    not null,
  fc_code         text    not null,               -- "BHX4", for grouping and WH numbers
  external_id     text    not null,
  external_id_type text,
  model_number    text,
  window_start    date,
  window_end      date,
  qty_requested   integer,
  expected_qty    integer not null check (expected_qty >= 0),
  unit_cost       numeric(12,4) not null check (unit_cost >= 0),
  currency_code   text    not null,
  constraint po_line_identity unique (batch_id, row_ordinal)   -- <= the D1 fix
);

create index on po_line (batch_id, po);
create index on po_line (batch_id, asin);
create index on po_line (batch_id, fc_code);
```

`line_count` is **asserted** inside the import transaction against the number of rows
actually inserted; a mismatch aborts the import. PDF criterion 1 then holds by
construction rather than by hope.

`fc_code` is stored rather than derived at query time because every grouping, WH number
and filename uses it, and the derivation (`split(' - ')[0]`) must not drift between
frontend and backend.

### 3.3 Operator decisions — the data PDF §4.3 marks "shared: Yes"

```sql
create table line_decision (
  po_line_id       bigint primary key references po_line(id) on delete cascade,
  send_qty         integer,          -- NULL = follow rule 1 (Send Qty = Expected Quantity)
  warehouse_manual text,             -- NULL = "Auto"; else a unit valid for the market
  note             text,
  updated_by       uuid        not null references app_user(id),
  updated_at       timestamptz not null default now(),
  -- optimistic concurrency: two operators editing one line cannot clobber silently
  version          integer     not null default 1,
  check (send_qty is null or send_qty >= 0)
);

create table fc_decision (
  batch_id   bigint      not null references po_batch(id) on delete cascade,
  fc_code    text        not null,
  keep_cut   text        not null check (keep_cut in ('keep','cut')),
  updated_by uuid        not null references app_user(id),
  updated_at timestamptz not null default now(),
  version    integer     not null default 1,
  primary key (batch_id, fc_code)      -- <= the D7 fix: PDF S4.3's "PO file + Amazon FC"
);
```

**`line_decision` is keyed on `po_line_id`** — one row, one decision. No composite string
key, so the D1 collision cannot exist, and market / PO-type scoping is inherited from the
batch instead of needing its own suffix.

**No upper bound on `send_qty`** yet, because Q8 (may an operator exceed Expected
Quantity?) is unresolved. Adding `check (send_qty <= expected_qty)` would hard-code an
unapproved answer; the rule lives in `MANUAL_QUANTITY_POLICY` until it is decided.

`warehouse_manual` is deliberately `text`, not an enum: the valid set depends on the
market (UK three units, DE one) and is enforced by the shared rules, which already reject
an invalid value (tested).

### 3.4 Mapping and box overrides

```sql
create table mapping_batch (
  id bigint generated always as identity primary key,
  market market_code not null,
  source_filename text not null,
  source_sha256 char(64) not null,
  row_count integer not null,
  uploaded_by uuid not null references app_user(id),
  uploaded_at timestamptz not null default now(),
  is_current boolean not null default true,
  unique (market, source_sha256)
);
-- exactly one current mapping per market
create unique index mapping_batch_one_current
  on mapping_batch (market) where is_current;

create table mapping_row (
  id bigint generated always as identity primary key,
  mapping_batch_id bigint not null references mapping_batch(id) on delete cascade,
  row_ordinal integer not null,
  asin text not null, channel text, listings_sku text, correct_sku text,
  ean text, image_url text, fbm_price text, vendor_price text,
  unique (mapping_batch_id, row_ordinal)
);
create index on mapping_row (mapping_batch_id, asin);

-- operator corrections, layered OVER the sheet; never destructive
create table mapping_override (
  market market_code not null,
  asin text not null,
  correct_sku text, ean text, image_url text,
  is_added boolean not null default false,   -- an ASIN absent from the sheet entirely
  updated_by uuid not null references app_user(id),
  updated_at timestamptz not null default now(),
  primary key (market, asin)                  -- PDF S4.3: "Market + ASIN"
);

create table box_override (
  market market_code not null,
  correct_sku text not null,
  box_size text not null,
  updated_by uuid not null references app_user(id),
  updated_at timestamptz not null default now(),
  primary key (market, correct_sku)           -- PDF S4.3: "Market + Correct SKU"
);
```

Both override tables use exactly the keys §4.3 specifies. A `mapping_resolved` view
(current batch LEFT JOIN overrides, overrides winning) gives the application one place to
read — mirroring `MappingIndex`, which is already tested to layer overrides without
mutating the sheet.

### 3.5 Stock snapshots and report runs

```sql
create table stock_snapshot (
  id bigint generated always as identity primary key,
  market market_code not null,
  fetched_at timestamptz not null default now(),
  is_live boolean not null default true,
  sku_count integer not null,
  -- rows the un-FK'd join dropped, surfaced rather than lost (evidence/08 S2)
  unmatched_sku_count integer not null default 0,
  source_note text,
  requested_by uuid references app_user(id)
);

create table stock_snapshot_row (
  snapshot_id bigint not null references stock_snapshot(id) on delete cascade,
  sku text not null,
  slot_1 integer, slot_2 integer, slot_3 integer, slot_4 integer,
  primary key (snapshot_id, sku)
);
```

Slots are positional, in the market's warehouse-id order — UK `[33, 1, 8, 6]`, DE
`[5, 7, 10, null]` — matching `MARKETS[market].warehouseIds` exactly, which is the order
the rules already index. This also means splitting DE into three units later (PDF §11)
needs **no schema change**.

`fetched_at` and `is_live` exist because PDF §9 requires the stock date on screen, and a
cached figure must never be presented as live.

```sql
create table report_run (
  id bigint generated always as identity primary key,
  batch_id bigint not null references po_batch(id) on delete cascade,
  unit text not null,
  report text not null,            -- Packlist | Transfer | Barcode | NewFormat | BoxSummary | Zip
  filename text not null,
  line_count integer not null,
  unit_count integer not null,     -- SUM(Send Qty); Barcode label count must equal this
  wh_numbers jsonb not null,
  policy_snapshot jsonb not null,  -- the Q1/Q2/Q9 modes in force at generation time
  generated_by uuid not null references app_user(id),
  generated_at timestamptz not null default now()
);
```

`policy_snapshot` is the detail that makes a past report explainable. Because Q2 and Q9
are unresolved and will change, "why did last Tuesday's packlist have 94 lines?" is only
answerable if the policy in force at the time was recorded alongside the counts.

### 3.6 Audit

```sql
create table audit_event (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid not null references app_user(id),
  entity text not null, entity_id text not null, action text not null,
  before jsonb, after jsonb
);
create index on audit_event (entity, entity_id, at desc);
create index on audit_event (actor_id, at desc);
```

Written by database triggers on `line_decision`, `fc_decision`, `mapping_override` and
`box_override`, so an audit row cannot be skipped by a client that forgets. This is PDF
§4.3's "Audit history" line and the thing that makes a decision attributable.

---

## 4. Concurrent editing

PDF acceptance criterion 5 requires that a decision is "visible to another user", which
implies two operators on one PO. Three mechanisms:

1. **`version` columns** on `line_decision` and `fc_decision` for optimistic concurrency.
   An update carries the version it read; a mismatch returns a conflict rather than
   overwriting. Last-write-wins becomes explicit rather than accidental.
2. **Per-line granularity.** Decisions are one row per line, so two operators working
   different lines never contend.
3. **`audit_event`** records every change with an author, so a lost update is at least
   reconstructible.

Deliberately **not** proposed: row locking or presence/"who is editing" indicators. The
PDF asks for shared visibility, not collaborative editing, and inventing a locking model
would be scope creep.

---

## 5. Migration from `localStorage`

Phase 3 must not strand operator work.

| localStorage key | Destination | Automatic? |
|---|---|---|
| `vd-edit-<MKT>[-Bulk]` | `po_batch` + `po_line` | yes |
| `vd-mapping[-MKT]` | `mapping_batch` + `mapping_row` | yes |
| `vd-mapedit-*`, `vd-mapfield-*`, `vd-mapadd-*` | `mapping_override` | yes (market is in the key) |
| `vd-box3[-MKT]`, `vd-boxedit-<MKT>` | box sheet + `box_override` | yes |
| `vd-lowstk`, `vd-mos2`, `vd-market`, `vd-potype` | `user_setting` | yes |
| **`vd-wh-ovr`**, **`vd-qty-ovr`** | `line_decision` | **NO — operator review required** |
| **`vd-fcv.ovr`** | `fc_decision` | **NO — operator review required** |

The last two rows are the direct consequence of **D1** and **D7**: those entries are keyed
`PO|ASIN` and by bare FC string, with nothing identifying the market, PO type or upload, so
they **cannot be attributed to a batch automatically**. Budget operator time to confirm the
mapping; do not import them blind. (In practice PO+ASIN is unique within a single batch, so
a best-effort match plus a confirmation screen is workable — it is the cross-batch
ambiguity that is unresolvable.)

---

## 6. Volume

517 lines per weekly PO × ~25 POs × 52 weeks ≈ 27,000 `po_line` rows a year, plus Bulk.
`mapping_row` is ~5,750 per uploaded version. All trivially small for Postgres, so the
design favours keeping full history over pruning: every `po_batch` and `mapping_batch` is
the audit trail for what shipped and why.

---

## Limitations

1. **Nothing has been created.** No Supabase project was touched; no SQL was executed
   against any remote database. The only database access in Phase 2 was read-only
   `SELECT` against `ledsone`.
2. **Q8 leaves `send_qty` unconstrained** at the database level on purpose. The rule is in
   the shared TypeScript policy until the business decides.
3. **Q2, Q6 and Q9 affect computation, not storage.** Thresholds are stored as values, so
   any ruling is a configuration change, not a migration. `report_run.policy_snapshot`
   records which ruling was in force.
4. **DE is modelled as one unit** per rule 6. Splitting it later needs no schema change.
5. **No Bulk PO sample exists**, so `po_batch.po_type = 'Bulk'` is designed from the PDF's
   rule 10 and not validated against real data. The multi-FC-per-PO case that D1 warns
   about is exactly the untested one.
