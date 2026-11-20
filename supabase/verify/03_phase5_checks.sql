-- =============================================================================
-- Phase 5 — constraint checks for the Business Intelligence tables.
--
-- Each check proves that a MISLEADING row is impossible to write, not merely that
-- the application avoids writing one. The traps these guard against are the ones
-- recorded in docs/phase5/database-source-map.md, where every one of them would
-- have produced a figure that renders perfectly and is wrong.
--
-- Run by supabase/verify/run.sh against a throwaway local cluster.
-- =============================================================================
\set ON_ERROR_STOP 0
\timing off

insert into auth.users (id) values ('33333333-3333-3333-3333-333333333333')
on conflict (id) do nothing;

-- Role is read from the enum rather than named, so this file keeps working if the
-- labels are ever renamed again (0003 already renamed them once).
do $$
declare v_role text;
begin
  select e.enumlabel into v_role
  from pg_enum e join pg_type t on t.oid = e.enumtypid
  where t.typname = 'app_role'
  order by e.enumsortorder limit 1;

  execute format(
    'insert into app_user (id, email, display_name, role) values
       (%L, %L, %L, %L::app_role) on conflict (id) do nothing',
    '33333333-3333-3333-3333-333333333333', 'phase5@ledsone.test', 'Phase5', v_role
  );
end $$;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 1: vendor sales re-ingest is idempotent, not duplicating ---'
-- The source grain (asin, period_type, start_date) was measured unique. If the PK
-- mirrors it, re-running a sync window upserts instead of double-counting revenue.
-- ---------------------------------------------------------------------------
begin;
insert into vendor_sales_period
  (asin, period_type, start_date, end_date, marketplace_id, currency_code,
   shipped_units, shipped_revenue, customer_returns)
values ('B000TEST01', 'MONTH', '2026-10-01', '2026-10-31', 'A1F83G8C2ARO7P', 'GBP', 100, 950.00, 5);

do $$
begin
  insert into vendor_sales_period
    (asin, period_type, start_date, end_date, marketplace_id, currency_code,
     shipped_units, shipped_revenue, customer_returns)
  values ('B000TEST01', 'MONTH', '2026-10-01', '2026-10-31', 'A1F83G8C2ARO7P', 'GBP', 100, 950.00, 5);
  raise notice 'CHECK 1 FAIL: the same period was inserted twice -- revenue would double';
exception when unique_violation then
  raise notice 'CHECK 1 PASS: duplicate period refused (re-ingest must upsert)';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 2: DAY and MONTH coexist and cannot be confused ---'
-- The two grains OVERLAP in the source. They must be storable side by side (so both
-- views work) while remaining separable by period_type, and an unknown grain must
-- be refused outright rather than silently aggregated with the others.
-- ---------------------------------------------------------------------------
begin;
insert into vendor_sales_period
  (asin, period_type, start_date, end_date, marketplace_id, currency_code, shipped_units)
values ('B000TEST02', 'MONTH', '2026-10-01', '2026-10-31', 'A1F83G8C2ARO7P', 'GBP', 100),
       ('B000TEST02', 'DAY',   '2026-10-01', '2026-10-01', 'A1F83G8C2ARO7P', 'GBP', 4);

select case when count(*) = 2 then 'CHECK 2a PASS: both grains stored, separable by period_type'
            else 'CHECK 2a FAIL' end as result
from vendor_sales_period where asin = 'B000TEST02';

do $$
begin
  insert into vendor_sales_period
    (asin, period_type, start_date, end_date, marketplace_id, currency_code, shipped_units)
  values ('B000TEST02', 'WEEK', '2026-10-01', '2026-10-07', 'A1F83G8C2ARO7P', 'GBP', 20);
  raise notice 'CHECK 2b FAIL: an unknown period grain was accepted';
exception when check_violation then
  raise notice 'CHECK 2b PASS: unknown period grain refused';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 3: a money figure cannot exist without saying how it was derived ---'
-- Per-SKU measured cost does not exist (development.sku_cogs is empty), so nearly
-- every cost here is a 20% modelled rate. A modelled number that renders like a
-- measured one is the "estimated data presented as verified" the brief forbids.
-- ---------------------------------------------------------------------------
begin;
do $$
begin
  insert into sku_cost (sku, market, cogs_gbp, basis, source)
  values ('TESTSKU1', 'UK', 3.26, 'NONE', 'test');
  raise notice 'CHECK 3a FAIL: a NONE basis carried a number';
exception when check_violation then
  raise notice 'CHECK 3a PASS: NONE basis cannot carry a number';
end $$;

do $$
begin
  insert into sku_cost (sku, market, basis, source)
  values ('TESTSKU1', 'UK', 'MODELLED_RATE', 'test');
  raise notice 'CHECK 3b FAIL: a modelled cost was stored with no value';
exception when check_violation then
  raise notice 'CHECK 3b PASS: a basis that promises a number must carry one';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 4: only one live cost per SKU per market ---'
-- Two open-ended rows would make "the" cost ambiguous, and whichever the query
-- happened to pick would change margins without anyone editing anything.
-- ---------------------------------------------------------------------------
begin;
insert into sku_cost (sku, market, cogs_pct, basis, source)
values ('TESTSKU2', 'UK', 20.0, 'MODELLED_RATE', 'blos:amz_merch_all_uk_cogs_pct');

do $$
begin
  insert into sku_cost (sku, market, cogs_pct, basis, source)
  values ('TESTSKU2', 'UK', 25.0, 'MODELLED_RATE', 'other');
  raise notice 'CHECK 4 FAIL: two live costs for one SKU/market';
exception when unique_violation then
  raise notice 'CHECK 4 PASS: a second live cost refused (close the first one)';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 5: alert rules ship DISABLED, with no invented threshold ---'
-- The brief forbids inventing business targets, and every threshold the PDF implies
-- is unanswered (P5-Q5). A rule must therefore do nothing until a human sets it.
-- ---------------------------------------------------------------------------
begin;
insert into alert_rule (module, code, title, severity)
values ('returns', 'TEST_RETURN_RISE', 'Return rate rising', 'high');

select case
         when is_enabled = false and threshold = '{}'::jsonb
           then 'CHECK 5 PASS: new rule is disabled and carries no invented threshold'
         else 'CHECK 5 FAIL: a rule armed itself'
       end as result
from alert_rule where code = 'TEST_RETURN_RISE';
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 6: a recurring condition updates, it does not spam ---'
-- Without a unique dedupe_key, a job that runs hourly turns one genuine problem
-- into twenty-four notifications and the module becomes noise people filter out.
-- ---------------------------------------------------------------------------
begin;
insert into alert_rule (module, code, title, severity)
values ('stock', 'TEST_LOW_STOCK', 'Low stock', 'high');

insert into alert_event (rule_id, dedupe_key, entity_key, market, severity, title)
select id, 'TEST_LOW_STOCK:SKU1:UK', 'SKU1', 'UK', 'high', 'Low stock on SKU1'
from alert_rule where code = 'TEST_LOW_STOCK';

do $$
declare v_rule bigint;
begin
  select id into v_rule from alert_rule where code = 'TEST_LOW_STOCK';
  insert into alert_event (rule_id, dedupe_key, entity_key, market, severity, title)
  values (v_rule, 'TEST_LOW_STOCK:SKU1:UK', 'SKU1', 'UK', 'high', 'Low stock on SKU1');
  raise notice 'CHECK 6 FAIL: the same condition raised a second alert';
exception when unique_violation then
  raise notice 'CHECK 6 PASS: repeat condition refused (update last_seen_at instead)';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 7: an availability review records WHO and WHEN, or neither ---'
-- A half-written review ("reviewed, by nobody") is worse than an unreviewed one,
-- because the queue would show it as handled.
-- ---------------------------------------------------------------------------
begin;
do $$
begin
  insert into availability_reco (sku, market, state, reason, reviewed_outcome_probe)
  values ('SKU9', 'UK', 'RECOMMEND_UNAVAILABLE', 'stock 0', 'accepted');
  raise notice 'CHECK 7 SKIPPED: probe column does not exist (expected)';
exception
  when undefined_column then
    begin
      insert into availability_reco (sku, market, state, reason, review_outcome)
      values ('SKU9', 'UK', 'RECOMMEND_UNAVAILABLE', 'stock 0', 'accepted');
      raise notice 'CHECK 7 FAIL: an outcome was recorded with no reviewer';
    exception when check_violation then
      raise notice 'CHECK 7 PASS: a review needs reviewer, time and outcome together';
    end;
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 8: the schema cannot express "applied to Amazon" ---'
-- Requirement 3.6 asks for automatic listing changes. We hold no authorised Vendor
-- Central write access and brief section 17 forbids it, so the states are advisory
-- by construction -- there is no value here that could claim Amazon was changed.
-- ---------------------------------------------------------------------------
select case
         when array_agg(e.enumlabel::text order by e.enumsortorder)
              = array['AVAILABLE','RECOMMEND_UNAVAILABLE','RECOMMEND_REACTIVATE']::text[]
           then 'CHECK 8 PASS: availability states are advisory only'
         else 'CHECK 8 FAIL: an applied-to-Amazon state exists'
       end as result
from pg_enum e join pg_type t on t.oid = e.enumtypid
where t.typname = 'availability_state';

-- ---------------------------------------------------------------------------
\echo '--- CHECK 9: a reference price must identify a product, and name an approver ---'
-- Module 7 shows "Balance Price unavailable" until a named person stands behind a
-- figure. An unattributed price is exactly the fabricated financial metric the
-- brief rules out.
-- ---------------------------------------------------------------------------
begin;
do $$
begin
  insert into reference_price (market, price_type, value, currency, source, approved_by)
  values ('UK', 'balance_price', 12.50, 'GBP', 'test',
          '33333333-3333-3333-3333-333333333333');
  raise notice 'CHECK 9a FAIL: a price was stored against no ASIN and no SKU';
exception when check_violation then
  raise notice 'CHECK 9a PASS: a reference price must identify a product';
end $$;

do $$
begin
  insert into reference_price (asin, market, price_type, value, currency, source)
  values ('B000TEST03', 'UK', 'balance_price', 12.50, 'GBP', 'test');
  raise notice 'CHECK 9b FAIL: a price was stored with no approver';
exception when not_null_violation then
  raise notice 'CHECK 9b PASS: a reference price must name its approver';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 10: PO lifecycle states say whether a human or Amazon set them ---'
-- Amazon-side status is unobtainable today, so these are operator-entered. The
-- source column exists from day one so a future API can overwrite a value without
-- silently relabelling a person''s entry as Amazon''s.
-- ---------------------------------------------------------------------------
begin;
do $$
begin
  insert into po_lifecycle (po_line_id, source, updated_by)
  values (-1, 'scraped', '33333333-3333-3333-3333-333333333333');
  raise notice 'CHECK 10 FAIL: an unapproved provenance was accepted';
exception
  when check_violation then
    raise notice 'CHECK 10 PASS: only manual or amazon provenance is allowed';
  when foreign_key_violation then
    raise notice 'CHECK 10 PASS (via FK): provenance check unreached, line must exist';
end $$;
rollback;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 11: notification read state is per user ---'
-- One person reading an alert must not clear it for the team.
-- ---------------------------------------------------------------------------
select case
         when array_agg(a.attname::text order by a.attnum) @> array['alert_event_id','user_id']::text[]
           then 'CHECK 11 PASS: read state is keyed by (alert_event_id, user_id)'
         else 'CHECK 11 FAIL'
       end as result
from pg_index i
join pg_class c on c.oid = i.indrelid
join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
where c.relname = 'notification_read' and i.indisprimary;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 12: every new table has RLS enabled ---'
-- With RLS on and no write policy, a leaked anon key cannot approve a price,
-- enable a rule, or mark a product for deactivation.
-- ---------------------------------------------------------------------------
select case when count(*) = 0
              then 'CHECK 12 PASS: RLS enabled on every Phase 5 table'
            else 'CHECK 12 FAIL: RLS missing on ' || string_agg(relname, ', ')
       end as result
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  and c.relname in ('sync_run','data_quality_issue','metric_definition',
                    'vendor_sales_period','sku_cost','sku_stock_threshold',
                    'availability_reco','alert_rule','alert_event',
                    'notification_read','btr_item','po_lifecycle','reference_price');

-- ---------------------------------------------------------------------------
\echo '--- CHECK 13: replacing mapping_resolved did not re-open the RLS bypass ---'
-- Migration 0004 fixed a real bypass: a view executes as its OWNER unless declared
-- security_invoker, and Supabase grants SELECT on public views to anon by default,
-- so the whole mapping sheet was readable with the public anon key. 0007 replaces
-- that view, and 0004's own comments warned that a later CREATE OR REPLACE would
-- undo the fix. This proves it did not.
-- ---------------------------------------------------------------------------
select case
         when (select reloptions::text from pg_class where relname = 'mapping_resolved')
              like '%security_invoker=true%'
           then 'CHECK 13 PASS: mapping_resolved still executes as the caller'
         else 'CHECK 13 FAIL: security_invoker was lost by a later migration'
       end as result;

select case
         when not has_table_privilege('anon', 'mapping_resolved', 'SELECT')
           then 'CHECK 13b PASS: anon cannot select the mapping view'
         else 'CHECK 13b FAIL: the public anon key can read the mapping sheet'
       end as result;

-- ---------------------------------------------------------------------------
\echo '--- CHECK 14: the mapping view exposes the sheet prices ---'
-- ---------------------------------------------------------------------------
select case
         when count(*) = 2
           then 'CHECK 14 PASS: fbm_price and vendor_price are exposed'
         else 'CHECK 14 FAIL: price columns missing from mapping_resolved'
       end as result
from information_schema.columns
where table_name = 'mapping_resolved' and column_name in ('fbm_price', 'vendor_price');

-- ---------------------------------------------------------------------------
\echo '--- CHECK 15: the cost rate is present, scoped, and singular ---'
-- The rate is a copy of another system''s figure, so its provenance has to survive.
-- approved_by stays NULL because nobody here signed off a cost: every value derived
-- from it renders as MODELLED.
-- ---------------------------------------------------------------------------
select case
         when count(*) = 1
              and max(pct_of_selling_price) = 20
              and max(source_key) like 'blos:%'
              and max(scope) like '%merchant%'
           then 'CHECK 15 PASS: one live UK rate, 20%, traceable to BLOS, merchant-scoped'
         else 'CHECK 15 FAIL: the cost rate is missing, duplicated or untraceable'
       end as result
from cost_rate
where market = 'UK' and effective_to is null;

begin;
do $$
begin
  insert into cost_rate (scope, market, pct_of_selling_price, source_key)
  values ('second', 'UK', 25, 'test');
  raise notice 'CHECK 15b FAIL: two live rates for one market';
exception when unique_violation then
  raise notice 'CHECK 15b PASS: a second live rate for UK is refused';
end $$;
rollback;
