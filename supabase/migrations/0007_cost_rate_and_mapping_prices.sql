-- =============================================================================
-- Phase 5D — the cost rate, and exposing the mapping sheet's prices.
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE.
--
-- Two additive changes:
--   1. `cost_rate` — the portfolio percentage used to MODEL a product cost.
--   2. `mapping_resolved` gains the sheet's two price columns, which the view
--      already had access to and simply did not select.
--
-- WHY A RATE TABLE AND NOT A CONSTANT
-- Per-SKU measured cost does not exist (see docs/phase5/cost-source-investigation.md:
-- development.sku_cogs is an empty shell). The one usable figure is a portfolio rate
-- that lives in BLOS and is owned by another team. Hardcoding 20 in TypeScript would
-- mean a change there silently failing to reach here, and would also hide the thing
-- that most needs stating: the rate's scope is MERCHANT, not Vendor.
-- =============================================================================

create table cost_rate (
  id                    bigint        generated always as identity primary key,
  -- What the rate applies to, e.g. 'amazon / merchant / uk'. Stored because the
  -- scope is the caveat: there is no Vendor-specific rate, so every figure derived
  -- from this is an assumption and the UI must be able to say which one.
  scope                 text          not null,
  market                market_code   not null,
  pct_of_selling_price  numeric(6,3)  not null check (pct_of_selling_price > 0 and pct_of_selling_price < 100),
  -- Where the number came from, verbatim, so it can be traced back and re-checked.
  source_key            text          not null,
  effective_from        date          not null default current_date,
  effective_to          date,
  approved_by           uuid          references app_user(id),
  approved_at           timestamptz,
  note                  text,
  created_at            timestamptz   not null default now(),
  constraint cost_rate_window_ok check (effective_to is null or effective_to >= effective_from)
);

-- One live rate per market at a time, so "the" modelled cost is never ambiguous.
create unique index cost_rate_current_idx on cost_rate (market) where effective_to is null;

alter table cost_rate enable row level security;
create policy read_staff on cost_rate for select to authenticated using (is_active_staff());

-- The authorised BLOS rate, copied with its provenance rather than invented.
-- Verified active in public.thresholds (order_management_copy) on 2026-11-20:
--   amz_merch_all_uk_cogs_pct = 20, value_type percentage, fulfillment merchant,
--   channel amazon, site uk, status active, effective_from 2026-05-30.
-- approved_by is deliberately NULL: this is a copy of another system's figure, not
-- somebody here signing off a cost. Every value derived from it renders as MODELLED.
insert into cost_rate (scope, market, pct_of_selling_price, source_key, note)
values (
  'amazon / merchant / uk',
  'UK',
  20.000,
  'blos:public.thresholds:amz_merch_all_uk_cogs_pct',
  'Portfolio rate, not a measured per-SKU cost. Its scope is MERCHANT; there is no '
  'Vendor-specific rate in BLOS, so applying it to Vendor economics is an assumption. '
  'Figures derived from it must be labelled modelled, including in exports.'
);

-- --- mapping_resolved: expose the sheet's prices --------------------------------
--
-- `mapping_row` already carries fbm_price and vendor_price; the view simply did not
-- select them. fbm_price is the only selling price this application holds, so it is
-- what the cost rate applies to.
--
-- COVERAGE, measured on the 5,750-row UK sheet:
--   fbm_price     5,321 rows (92.5%)
--   vendor_price    405 rows (7.0%), free text such as "£62.64"
-- vendor_price is exposed for completeness and is NOT treated as a Balance Price:
-- 7% coverage with undocumented semantics cannot carry a pricing decision (P5-Q2).
--
-- Both are text in the sheet and stay text here. Parsing a currency-prefixed string
-- is the application's job, where a failure can be reported as a data-quality issue
-- rather than silently becoming NULL in a view.
--
-- New columns are appended, which is the only shape `create or replace view` allows.
create or replace view mapping_resolved as
with current_sheet as (
  select
    mb.market,
    mr.asin,
    mr.channel,
    mr.listings_sku,
    mr.correct_sku,
    mr.ean,
    mr.image_url,
    mr.fbm_price,
    mr.vendor_price
  from mapping_batch mb
  join mapping_row mr on mr.mapping_batch_id = mb.id
  where mb.is_current
)
select
  coalesce(cs.market, mo.market)                              as market,
  coalesce(cs.asin, mo.asin)                                  as asin,
  cs.channel,
  cs.listings_sku,
  coalesce(nullif(btrim(mo.correct_sku), ''), cs.correct_sku) as correct_sku,
  coalesce(nullif(btrim(mo.ean),         ''), cs.ean)         as ean,
  coalesce(nullif(btrim(mo.image_url),   ''), cs.image_url)   as image_url,
  (mo.asin is not null)                                       as is_overridden,
  coalesce(mo.is_added, false)                                as is_added,
  cs.fbm_price                                                as fbm_price,
  cs.vendor_price                                             as vendor_price
from current_sheet cs
full outer join mapping_override mo
  on mo.market = cs.market and mo.asin = cs.asin;

-- RE-ASSERTED, NOT ASSUMED.
-- Migration 0004 fixed an RLS bypass here and warned in its own comments that "a
-- future create or replace view that forgot the setting would re-open it". This is
-- that future migration. Without these two lines the view would again execute as its
-- owner and be reachable by anyone holding the public anon key.
alter view mapping_resolved set (security_invoker = true);
revoke all on mapping_resolved from anon;

comment on view mapping_resolved is
  'Current mapping sheet with operator corrections layered over it, INCLUDING '
  'corrections for ASINs the sheet does not contain (is_added). Mirrors the '
  'MappingIndex class in src/domain/mapping/mapping-index.ts. fbm_price and '
  'vendor_price are the sheet''s own text values; vendor_price is NOT a Balance '
  'Price (7% populated, undocumented semantics).';
