-- =============================================================================
-- Phase 5 — Business Intelligence foundation
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE.
-- Applying this needs explicit approval. See docs/phase5/implementation-plan.md.
--
-- ADDITIVE ONLY. No table, column, type or policy from 0001-0004 is altered or
-- dropped. The existing PO workflow must behave identically after this runs.
--
-- Three things this file deliberately REUSES rather than recreates, because each
-- already exists in 0001 and a second copy would diverge:
--   - `market_code` ('UK','DE')      — the market dimension
--   - `app_role` — already ('admin','operator','viewer') after migration 0003, which
--     is exactly the three names brief section 17 asks for. Phase 5 introduces NO new
--     role and needs no mapping.
--   - `stock_snapshot` / `stock_snapshot_row` — stock history. They already carry
--     (market, fetched_at, is_live, sku_count, unmatched_sku_count) and positional
--     per-warehouse slots. A daily row per market turns them into the history
--     Module 6 needs, with no schema change at all.
--
-- WHY A CACHE AT ALL
-- The `ledsone` replica is shared production infrastructure. Every figure on a
-- dashboard screen would otherwise re-scan 80k vendor rows per viewer. These tables
-- hold a normalised copy, refreshed by scheduled jobs, so the source is read once
-- per day rather than once per page view.
-- =============================================================================

-- --- enums -------------------------------------------------------------------

-- How a money figure was arrived at. Carried alongside EVERY derived monetary
-- value so the UI and the exports can say which it is. See
-- docs/phase5/cost-source-investigation.md: per-SKU measured cost does not exist,
-- so most money in Phase 5 is MODELLED_RATE and must never render as if measured.
create type metric_basis as enum ('MEASURED', 'MODELLED_RATE', 'NONE');

-- Deliberately distinct from "no sales". Collapsing these into 0 is the single
-- most misleading thing this project could do, so the distinction is in the type
-- system rather than in a convention.
create type sales_state as enum (
  'SOLD',                  -- confirmed sales in the window
  'CONFIRMED_ZERO',        -- has history, window sum is 0
  'NO_SALES_DATA',         -- ASIN absent from the vendor feed entirely
  'INSUFFICIENT_HISTORY'   -- first period is more recent than the window start
);

create type sync_status      as enum ('running', 'succeeded', 'failed', 'partial');
create type issue_severity   as enum ('info', 'warning', 'error');
create type alert_severity   as enum ('critical', 'high', 'medium', 'low');

-- A RECOMMENDATION, never an applied Amazon listing status. We hold no authorised
-- Vendor Central write access, and brief section 17 forbids changing listings.
-- The prefix on two of these values is "RECOMMEND_" for that reason.
create type availability_state as enum (
  'AVAILABLE',
  'RECOMMEND_UNAVAILABLE',
  'RECOMMEND_REACTIVATE'
);

-- --- sync and data quality ---------------------------------------------------

-- One row per scheduled job run. `rows_read` vs `rows_written` is the cheapest
-- available signal that an upstream feed changed shape: a run that reads its usual
-- volume and writes far less has started dropping rows on validation.
create table sync_run (
  id            bigint generated always as identity primary key,
  source        text        not null,          -- 'ledsone' | 'blos' | 'supabase'
  job           text        not null,          -- 'sync-vendor-sales', ...
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  status        sync_status not null default 'running',
  rows_read     integer     not null default 0 check (rows_read  >= 0),
  rows_written  integer     not null default 0 check (rows_written >= 0),
  -- The source window this run covered, so a gap in coverage is visible as a gap
  -- in these values rather than having to be inferred from timestamps.
  window_start  date,
  window_end    date,
  error         text,
  detail        jsonb       not null default '{}'::jsonb
);

create index sync_run_job_started_idx on sync_run (job, started_at desc);

-- Anything a run noticed but did not stop for. These are the "unmatched SKU",
-- "null timestamp", "duplicate reference" cases the brief requires surfacing
-- instead of silently discarding.
create table data_quality_issue (
  id          bigint         generated always as identity primary key,
  sync_run_id bigint         not null references sync_run(id) on delete cascade,
  severity    issue_severity not null,
  code        text           not null,   -- 'UNMATCHED_SKU', 'CURRENCY_MISMATCH', ...
  entity      text           not null,   -- 'asin' | 'sku' | 'po_line'
  entity_key  text,
  detail      jsonb          not null default '{}'::jsonb,
  created_at  timestamptz    not null default now()
);

create index dq_issue_run_idx  on data_quality_issue (sync_run_id);
create index dq_issue_code_idx on data_quality_issue (code, severity);

-- Every number on screen resolves to one of these rows, which is how brief
-- section 15 ("every metric should have a source, coverage, definition") is met
-- without each component inventing its own caption.
create table metric_definition (
  code         text        primary key,
  title        text        not null,
  description  text        not null,
  source_table text        not null,   -- 'order_management.amazon_vendor_sales'
  grain        text        not null,   -- 'asin x month'
  channel      text        not null,   -- 'Vendor 1P' | 'Seller FBM' | 'Seller FBA'
  marketplace  text,                   -- 'UK'; null when not market-specific
  currency     text,                   -- 'GBP'; null when not monetary
  -- The caveat shown next to the figure. NOT optional for modelled metrics.
  caveat       text,
  updated_at   timestamptz not null default now()
);

-- --- vendor sales cache ------------------------------------------------------

-- A normalised copy of order_management.amazon_vendor_sales (ledsone), which is the
-- ONLY Amazon Vendor 1P source in the estate.
--
-- THE PRIMARY KEY IS THE SOURCE'S VERIFIED GRAIN.
-- (report_period, asin, start_date) was measured unique on 2026-11-20: 0 duplicate
-- keys, max 1 row per key, across all 79,929 rows. Mirroring it here makes
-- ingestion idempotent BY CONSTRUCTION -- re-running a window upserts and cannot
-- double-count. That is the brief's "scheduled job idempotency" requirement met
-- structurally rather than by a careful loop.
--
-- TWO TRAPS ARE REMOVED AT THIS BOUNDARY, ONCE, RATHER THAN GUARDED EVERYWHERE:
--   1. Source rows with is_period_total = true are report totals sharing one
--      sentinel ASIN (93 DAY + 38 MONTH rows). They are DROPPED on ingest. Had they
--      been kept, every revenue total roughly doubles and a phantom best-seller
--      appears at the top of each table.
--   2. period_type is part of the key because DAY and MONTH OVERLAP in the source.
--      Summing across both double-counts. Every query must pin one value; the
--      check constraint below makes a row that mixes them impossible to write.
--
-- COVERAGE, as at 2026-11-20 -- worth knowing before trusting a long trend:
--   MONTH  2023-09-01 .. 2026-10-31   19,125 rows   1,115 ASINs
--   DAY    2026-08-16 .. 2026-11-16   60,673 rows     935 ASINs
-- DAY's short history is why any "last 3 months" rule MUST use MONTH. Computed on
-- DAY it would sit on the edge of its own history and report every older product
-- as a non-seller.
create table vendor_sales_period (
  asin             text        not null,
  period_type      text        not null check (period_type in ('DAY', 'MONTH')),
  start_date       date        not null,
  end_date         date        not null,

  -- Single-valued in the source today (A1F83G8C2ARO7P / GBP). Stored rather than
  -- assumed, so the day a second marketplace appears it is visible in the data
  -- instead of silently mixed into a UK total.
  marketplace_id   text        not null,
  currency_code    text        not null,

  ordered_units    integer,
  ordered_revenue  numeric(14,2),
  shipped_units    integer,
  -- WHAT AMAZON PAID LEDSONE. This is NOT our product cost -- the two are different
  -- numbers that are both called "COGS". Named `vendor_receipts` everywhere in the
  -- application layer so they cannot be transposed. See cost-source-investigation.md.
  shipped_cogs     numeric(14,2),
  shipped_revenue  numeric(14,2),
  -- Vendor 1P returned units. 0 nulls in the source. Its denominator
  -- (shipped_units) sits on this same row, so the return rate is immune to join
  -- inflation -- unlike anything built from customer_service.amazon_returns, which
  -- is fbm/fba only and must NEVER be used for Vendor.
  customer_returns integer,

  last_updated_date date,
  synced_at        timestamptz not null default now(),

  primary key (asin, period_type, start_date),
  constraint vendor_sales_period_window_ok check (end_date >= start_date)
);

create index vendor_sales_period_window_idx on vendor_sales_period (period_type, start_date desc);
create index vendor_sales_period_asin_idx   on vendor_sales_period (asin, period_type, start_date desc);

-- --- cost ---------------------------------------------------------------------

-- Deliberately shaped like `development.sku_cogs` in the BLOS estate, which is the
-- house design for per-SKU cost -- correctly designed and completely EMPTY (0 rows,
-- verified 2026-11-20). Matching its shape means a populated export later drops
-- straight in rather than needing a migration.
--
-- `basis` is not decoration. Today almost every row will be MODELLED_RATE, derived
-- from the one figure BLOS actually holds: amz_merch_all_uk_cogs_pct = 20% of
-- selling price, scoped fulfillment='merchant' -- there is no Vendor-specific rate.
-- A modelled figure that renders like a measured one is exactly the "estimated data
-- presented as verified" the brief forbids.
create table sku_cost (
  id             bigint      generated always as identity primary key,
  sku            text        not null,
  market         market_code not null,
  cogs_gbp       numeric(12,4) check (cogs_gbp >= 0),
  cogs_pct       numeric(6,3)  check (cogs_pct >= 0),
  basis          metric_basis not null,
  -- 'blos:amz_merch_all_uk_cogs_pct' | 'import:<filename>' | 'manual'
  source         text        not null,
  effective_from date        not null default current_date,
  effective_to   date,
  -- Required for a MEASURED or imported value: a money figure that will drive
  -- business decisions carries a named person who stood behind it.
  approved_by    uuid        references app_user(id),
  approved_at    timestamptz,
  created_by     uuid        references app_user(id),
  created_at     timestamptz not null default now(),

  constraint sku_cost_window_ok check (effective_to is null or effective_to >= effective_from),
  -- A NONE basis carries no number, and a number cannot be stored without a basis.
  constraint sku_cost_basis_ok check (
    (basis = 'NONE' and cogs_gbp is null and cogs_pct is null)
    or (basis <> 'NONE' and (cogs_gbp is not null or cogs_pct is not null))
  )
);

-- One live cost per SKU per market at a time.
create unique index sku_cost_current_idx
  on sku_cost (sku, market)
  where effective_to is null;

-- --- stock thresholds and availability ---------------------------------------

-- Per-SKU minimum stock (requirement 3.6, "allow users to configure minimum stock
-- levels for individual SKUs"). The GLOBAL default already exists as
-- user_setting.stock_limit (default 50) and is not duplicated here: a row in this
-- table is an OVERRIDE, and its absence means "use the global".
create table sku_stock_threshold (
  sku        text        not null,
  market     market_code not null,
  min_qty    integer     not null check (min_qty >= 0),
  is_active  boolean     not null default true,
  note       text,
  updated_by uuid        not null references app_user(id),
  updated_at timestamptz not null default now(),
  primary key (sku, market)
);

-- An INTERNAL recommendation. Requirement 3.6 asks for products to be set
-- Temporarily Unavailable and reactivated automatically; that is a write to a live
-- Amazon listing, we hold no authorised Vendor Central API, and brief section 17
-- forbids it outright. So the system computes and stores advice, an operator
-- reviews it, and NOTHING is sent to Amazon. There is deliberately no column here
-- that could hold an "applied to Amazon" state -- the schema cannot express the
-- thing we must not do.
create table availability_reco (
  id            bigint             generated always as identity primary key,
  sku           text               not null,
  market        market_code        not null,
  state         availability_state not null,
  reason        text               not null,
  observed_qty  integer,
  threshold_qty integer,
  computed_at   timestamptz        not null default now(),
  reviewed_by   uuid               references app_user(id),
  reviewed_at   timestamptz,
  -- 'accepted' | 'rejected' | 'deferred' -- what the human decided, not what Amazon did.
  review_outcome text,
  constraint availability_reviewed_together check (
    (reviewed_by is null and reviewed_at is null and review_outcome is null)
    or (reviewed_by is not null and reviewed_at is not null and review_outcome is not null)
  )
);

create index availability_reco_open_idx
  on availability_reco (market, state, computed_at desc)
  where reviewed_at is null;

-- --- alerts and notifications ------------------------------------------------

-- is_enabled DEFAULTS TO FALSE, and threshold has no default value.
-- The brief forbids inventing business targets, and every threshold the PDF implies
-- (what counts as an "increasing" return rate, what price variance is material) is
-- unanswered -- see P5-Q5. A rule therefore does nothing until a human configures and
-- enables it. An alert system that ships with invented numbers trains people to
-- ignore it.
create table alert_rule (
  id         bigint         generated always as identity primary key,
  module     text           not null,   -- 'returns' | 'stock' | 'price' | ...
  code       text           not null unique,
  title      text           not null,
  severity   alert_severity not null,
  is_enabled boolean        not null default false,
  threshold  jsonb          not null default '{}'::jsonb,
  updated_by uuid           references app_user(id),
  updated_at timestamptz    not null default now()
);

-- dedupe_key is UNIQUE, which is what makes re-evaluation safe: a condition that is
-- still true on the next run UPDATES last_seen_at instead of inserting a duplicate.
-- Without it, an hourly job turns one genuine problem into twenty-four notifications
-- and the module becomes noise.
create table alert_event (
  id            bigint         generated always as identity primary key,
  rule_id       bigint         not null references alert_rule(id) on delete cascade,
  dedupe_key    text           not null unique,
  entity_key    text           not null,   -- asin or sku
  market        market_code,
  severity      alert_severity not null,
  title         text           not null,
  detail        jsonb          not null default '{}'::jsonb,
  first_seen_at timestamptz    not null default now(),
  last_seen_at  timestamptz    not null default now(),
  resolved_at   timestamptz
);

create index alert_event_open_idx
  on alert_event (severity, last_seen_at desc)
  where resolved_at is null;

-- Read state is PER USER, so one person reading an alert does not clear it for the
-- team. Absence of a row means unread.
create table notification_read (
  alert_event_id bigint      not null references alert_event(id) on delete cascade,
  user_id        uuid        not null references app_user(id) on delete cascade,
  read_at        timestamptz not null default now(),
  primary key (alert_event_id, user_id)
);

-- --- operator-maintained reference data --------------------------------------

-- BTR membership cannot be derived: a search of every column in every schema for
-- '%btr%' returns ZERO hits, and the brief forbids assuming every transfer to Amazon
-- is a BTR event. So the registry is staff-managed. Once a dispatch date exists here,
-- everything downstream IS sourced -- post-dispatch sales, velocity and the
-- before/after comparison all come from vendor_sales_period around this date.
create table btr_item (
  id            bigint      generated always as identity primary key,
  asin          text        not null,
  sku           text,
  market        market_code not null,
  dispatch_date date        not null,
  dispatch_qty  integer     not null check (dispatch_qty > 0),
  note          text,
  registered_by uuid        not null references app_user(id),
  registered_at timestamptz not null default now(),
  -- The same ASIN can be sent more than once; each dispatch is its own event.
  unique (asin, market, dispatch_date)
);

-- PO lifecycle. Amazon-side acceptance/dispatch/delivery/receiving status appears in
-- NO source we hold, so these are operator-maintained. `source` exists from day one
-- so that an authorised Vendor Central API can later overwrite a manual value and the
-- UI can show which is which -- without a migration, and without ever silently
-- relabelling a human's entry as Amazon's.
create table po_lifecycle (
  po_line_id   bigint      primary key references po_line(id) on delete cascade,
  accepted_at  timestamptz,
  dispatched_at timestamptz,
  delivered_at timestamptz,
  received_at  timestamptz,
  source       text        not null default 'manual' check (source in ('manual', 'amazon')),
  note         text,
  updated_by   uuid        not null references app_user(id),
  updated_at   timestamptz not null default now()
);

-- The Balance Price path. No balance_price column exists anywhere in the estate, and
-- the nearest candidate (the Whole Mapping `vendor_price` column) is populated on
-- only 405 of 5,750 rows and is free text. So a reference price enters the comparison
-- ONLY when a named person approves it; until then Module 7 shows
-- "Balance Price unavailable" rather than a number nobody vouched for.
create table reference_price (
  id             bigint        generated always as identity primary key,
  asin           text,
  sku            text,
  market         market_code   not null,
  price_type     text          not null,   -- 'balance_price' | 'min_profitable' | ...
  value          numeric(12,4) not null check (value >= 0),
  -- Stored, never inferred. A GBP vendor price compared against a EUR PO line without
  -- a stated rate is meaningless, and the application refuses it rather than converting.
  currency       text          not null,
  effective_from date          not null default current_date,
  effective_to   date,
  source         text          not null,
  approved_by    uuid          not null references app_user(id),
  approved_at    timestamptz   not null default now(),
  constraint reference_price_identified check (asin is not null or sku is not null),
  constraint reference_price_window_ok check (effective_to is null or effective_to >= effective_from)
);

create index reference_price_lookup_idx
  on reference_price (market, price_type, asin, sku)
  where effective_to is null;
