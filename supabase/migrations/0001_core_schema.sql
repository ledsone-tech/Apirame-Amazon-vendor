-- =============================================================================
-- LEDSone Amazon Vendor Dashboard — core application schema
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE.
-- Applying this needs explicit approval. See docs/supabase-database-design.md.
--
-- This database holds ONLY application-owned data. Inventory stays in the separate
-- `ledsone` replica and is read-only to this application: verified at the server,
-- where INSERT/UPDATE privileges on inventory.* are false for the role in use.
-- Nothing here reads or writes `ledsone`.
--
-- Two defects from the Phase 1 audit are fixed structurally rather than by
-- convention:
--   D1 — a decision is keyed by (batch, source row ordinal), never by PO+ASIN,
--        which is unique only by accident in the data seen so far.
--   D7 — Keep/Cut is keyed by (batch, Amazon FC), as the requirements state,
--        not by the FC alone.
-- =============================================================================

create extension if not exists pgcrypto;

-- --- enums -------------------------------------------------------------------
create type app_role     as enum ('owner', 'ops', 'warehouse');
create type market_code  as enum ('UK', 'DE');
create type po_type_code as enum ('Weekly', 'Bulk');
create type keep_cut     as enum ('keep', 'cut');

-- --- users -------------------------------------------------------------------
-- Keyed to Supabase Auth. The ROLE LIVES HERE, not in a JWT claim: a claim is set
-- at sign-in and goes stale when a role changes, so every privileged server route
-- re-reads this table.
create table app_user (
  id            uuid        primary key references auth.users(id) on delete restrict,
  email         text        not null unique,
  display_name  text        not null,
  role          app_role    not null default 'ops',
  is_active     boolean     not null default true,
  created_at    timestamptz not null default now()
);

-- The only data the requirements mark as per-user rather than shared.
create table user_setting (
  user_id        uuid          primary key references app_user(id) on delete cascade,
  stock_limit    integer       not null default 50    check (stock_limit > 0),
  stock_limit_on boolean       not null default true,
  fc_min         numeric(12,2) not null default 30.00 check (fc_min >= 0),
  fc_auto_cut    boolean       not null default true,
  theme          text          not null default 'auto'
                 check (theme in ('light', 'dark', 'auto')),
  updated_at     timestamptz   not null default now()
);

-- --- uploaded PO batches -----------------------------------------------------
create table po_batch (
  id              bigint generated always as identity primary key,
  market          market_code  not null,
  po_type         po_type_code not null,
  source_filename text         not null,
  source_sha256   char(64)     not null,
  header          jsonb        not null,            -- column names, in file order
  line_count      integer      not null check (line_count > 0),
  uploaded_by     uuid         not null references app_user(id),
  uploaded_at     timestamptz  not null default now(),
  is_archived     boolean      not null default false,
  -- Idempotent import: the same file cannot land twice for one market + PO type,
  -- so a re-upload can never orphan a day of operator decisions.
  unique (market, po_type, source_sha256)
);

create table po_line (
  id               bigint generated always as identity primary key,
  batch_id         bigint  not null references po_batch(id) on delete cascade,
  row_ordinal      integer not null check (row_ordinal > 0),
  -- The row verbatim, every column, as TEXT. This is the authoritative record of
  -- what Amazon sent; the typed columns below are a derived projection used only
  -- for filtering and arithmetic.
  raw              jsonb   not null,
  po               text    not null,
  asin             text    not null,
  amazon_fc        text    not null,
  fc_code          text    not null,   -- "BHX4": every grouping and filename uses it
  external_id      text    not null,
  external_id_type text,
  model_number     text,
  window_start     date,
  window_end       date,
  qty_requested    integer,
  expected_qty     integer not null check (expected_qty >= 0),
  unit_cost        numeric(12,4) not null check (unit_cost >= 0),
  currency_code    text    not null,
  -- D1: the canonical line identity.
  constraint po_line_identity unique (batch_id, row_ordinal)
);

create index po_line_batch_po_idx   on po_line (batch_id, po);
create index po_line_batch_asin_idx on po_line (batch_id, asin);
create index po_line_batch_fc_idx   on po_line (batch_id, fc_code);

-- --- operator decisions ------------------------------------------------------
create table line_decision (
  po_line_id       bigint      primary key references po_line(id) on delete cascade,
  -- NULL means "follow the rule": Send Qty = Expected Quantity. A stored copy of
  -- Expected Quantity would make a later correction ambiguous.
  send_qty         integer     check (send_qty is null or send_qty >= 0),
  -- NULL means "Auto". The valid set depends on the market, so it is enforced by
  -- the shared rules rather than by an enum here.
  warehouse_manual text,
  note             text,
  updated_by       uuid        not null references app_user(id),
  updated_at       timestamptz not null default now(),
  -- Optimistic concurrency: two operators on one PO cannot clobber each other
  -- silently. Last-write-wins becomes explicit rather than accidental.
  version          integer     not null default 1
);
-- NOTE: deliberately NO `check (send_qty <= expected_qty)`. Whether an operator may
-- exceed Expected Quantity is open question Q8; adding it would hard-code an
-- unapproved answer. The rule lives in MANUAL_QUANTITY_POLICY until it is decided.

create table fc_decision (
  batch_id   bigint      not null references po_batch(id) on delete cascade,
  fc_code    text        not null,
  decision   keep_cut    not null,
  updated_by uuid        not null references app_user(id),
  updated_at timestamptz not null default now(),
  version    integer     not null default 1,
  -- D7: scoped to the PO file, as the requirements specify.
  primary key (batch_id, fc_code)
);

-- --- mapping and box sheets --------------------------------------------------
create table mapping_batch (
  id              bigint generated always as identity primary key,
  market          market_code not null,
  source_filename text        not null,
  source_sha256   char(64)    not null,
  row_count       integer     not null check (row_count >= 0),
  uploaded_by     uuid        not null references app_user(id),
  uploaded_at     timestamptz not null default now(),
  is_current      boolean     not null default true,
  unique (market, source_sha256)
);
-- Exactly one current mapping per market.
create unique index mapping_batch_one_current
  on mapping_batch (market) where is_current;

create table mapping_row (
  id               bigint generated always as identity primary key,
  mapping_batch_id bigint  not null references mapping_batch(id) on delete cascade,
  row_ordinal      integer not null,
  asin             text    not null,
  channel          text,
  listings_sku     text,
  correct_sku      text,
  ean              text,
  image_url        text,
  fbm_price        text,
  vendor_price     text,
  unique (mapping_batch_id, row_ordinal)
);
create index mapping_row_asin_idx on mapping_row (mapping_batch_id, asin);

-- Operator corrections, layered OVER the sheet. Never an edit of mapping_row, so
-- re-uploading the sheet cannot discard an operator's work.
create table mapping_override (
  market      market_code not null,
  asin        text        not null,
  correct_sku text,
  ean         text,
  image_url   text,
  is_added    boolean     not null default false,  -- ASIN absent from the sheet
  updated_by  uuid        not null references app_user(id),
  updated_at  timestamptz not null default now(),
  primary key (market, asin)
);

create table box_sheet (
  id              bigint generated always as identity primary key,
  market          market_code not null,
  source_filename text        not null,
  source_sha256   char(64)    not null,
  uploaded_by     uuid        not null references app_user(id),
  uploaded_at     timestamptz not null default now(),
  is_current      boolean     not null default true,
  unique (market, source_sha256)
);
create unique index box_sheet_one_current on box_sheet (market) where is_current;

create table box_sheet_row (
  id           bigint generated always as identity primary key,
  box_sheet_id bigint  not null references box_sheet(id) on delete cascade,
  row_ordinal  integer not null,
  correct_sku  text,
  box_size     text,
  unique (box_sheet_id, row_ordinal)
);
create index box_sheet_row_sku_idx on box_sheet_row (box_sheet_id, upper(correct_sku));

create table box_override (
  market      market_code not null,
  correct_sku text        not null,
  box_size    text        not null,
  updated_by  uuid        not null references app_user(id),
  updated_at  timestamptz not null default now(),
  primary key (market, correct_sku)
);

-- --- inventory snapshots (a CACHE of the read-only ledsone query) ------------
create table stock_snapshot (
  id                  bigint generated always as identity primary key,
  market              market_code not null,
  fetched_at          timestamptz not null default now(),
  -- A cached figure must never be presented as live.
  is_live             boolean     not null default true,
  sku_count           integer     not null check (sku_count >= 0),
  -- There are NO foreign keys on the inventory tables, so a join can silently drop
  -- orphan stock rows. Count them instead of losing them.
  unmatched_sku_count integer     not null default 0,
  source_note         text,
  requested_by        uuid        references app_user(id)
);

create table stock_snapshot_row (
  snapshot_id bigint not null references stock_snapshot(id) on delete cascade,
  sku         text   not null,
  -- Positional, in the market's warehouse-id order:
  --   UK [33 F2&F3, 1 Unit 3, 8 Unit 4, 6 Unit 18]
  --   DE [5 Duisburg, 7 Trossingen S, 10 Trossingen K, unused]
  -- Splitting DE into three units later therefore needs no schema change.
  slot_1 integer,
  slot_2 integer,
  slot_3 integer,
  slot_4 integer,
  primary key (snapshot_id, sku)
);

-- --- generated reports -------------------------------------------------------
create table report_run (
  id              bigint generated always as identity primary key,
  batch_id        bigint      not null references po_batch(id) on delete cascade,
  unit            text        not null,
  report          text        not null,
  filename        text        not null,
  line_count      integer     not null,
  unit_count      integer     not null,   -- SUM(Send Qty); barcode labels equal this
  wh_numbers      jsonb       not null,
  -- The Q1/Q2/Q9 policy modes in force at generation time. Without this, "why did
  -- last Tuesday's packlist have 94 lines?" is unanswerable once a ruling changes.
  policy_snapshot jsonb       not null,
  generated_by    uuid        not null references app_user(id),
  generated_at    timestamptz not null default now()
);
create index report_run_batch_idx on report_run (batch_id, generated_at desc);

-- --- audit -------------------------------------------------------------------
create table audit_event (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  actor_id  uuid        not null references app_user(id),
  entity    text        not null,
  entity_id text        not null,
  action    text        not null,
  before    jsonb,
  after     jsonb
);
create index audit_event_entity_idx on audit_event (entity, entity_id, at desc);
create index audit_event_actor_idx  on audit_event (actor_id, at desc);

-- --- resolved mapping view ---------------------------------------------------
-- One place for the application to read: the current sheet with overrides winning.
create view mapping_resolved as
select
  mb.market,
  coalesce(mo.asin, mr.asin)                           as asin,
  mr.channel,
  mr.listings_sku,
  coalesce(nullif(btrim(mo.correct_sku), ''), mr.correct_sku) as correct_sku,
  coalesce(nullif(btrim(mo.ean),         ''), mr.ean)         as ean,
  coalesce(nullif(btrim(mo.image_url),   ''), mr.image_url)   as image_url,
  (mo.asin is not null)                                as is_overridden,
  coalesce(mo.is_added, false)                         as is_added
from mapping_batch mb
join mapping_row mr on mr.mapping_batch_id = mb.id
full outer join mapping_override mo
  on mo.market = mb.market and mo.asin = mr.asin
where mb.is_current;

comment on view mapping_resolved is
  'Current mapping sheet with operator corrections layered over it. Mirrors the '
  'MappingIndex class in src/domain/mapping/mapping-index.ts, which is the '
  'implementation the UI and the server both use.';
