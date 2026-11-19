-- =============================================================================
-- Probes for three defects suspected by reading migrations 0001 and 0002.
--
-- Each probe is written to FAIL LOUDLY while the defect is present and to pass
-- once it is fixed, so the same file proves the bug and then proves the fix.
-- Run by supabase/verify/run.sh against a throwaway local cluster.
-- =============================================================================
\set ON_ERROR_STOP 0
\timing off

-- app_user.id references auth.users(id), so the auth row comes first. `role` is
-- read from the enum rather than named, so this file works both before and after the
-- role rename that probe C covers.
insert into auth.users (id) values ('22222222-2222-2222-2222-222222222222')
on conflict (id) do nothing;

do $$
declare v_role text;
begin
  select e.enumlabel into v_role
  from pg_enum e join pg_type t on t.oid = e.enumtypid
  where t.typname = 'app_role'
  order by e.enumsortorder
  limit 1;

  execute format(
    'insert into app_user (id, email, display_name, role) values
       (%L, %L, %L, %L::app_role) on conflict (id) do nothing',
    '22222222-2222-2222-2222-222222222222', 'probe@ledsone.test', 'Probe', v_role
  );
end $$;

-- ---------------------------------------------------------------------------
-- PROBE A — can an upload be withdrawn?
--
-- 0001 says of po_line: "Deleting a whole batch still cascades (an upload can be
-- withdrawn); EDITING an imported line cannot." But 0002 puts a BEFORE DELETE
-- trigger on po_line that raises unconditionally, and a cascaded delete performs a
-- real DELETE on the child table, firing that trigger. If so, no batch can ever be
-- deleted and the documented behaviour is impossible.
-- ---------------------------------------------------------------------------
\echo '--- PROBE A: withdraw an upload (delete a po_batch, cascading to po_line) ---'
begin;
insert into po_batch (market, po_type, source_filename, source_sha256, header, line_count, uploaded_by)
values ('UK', 'Weekly', 'probe.csv', repeat('ab', 32), '["PO"]'::jsonb, 1,
        '22222222-2222-2222-2222-222222222222');

insert into po_line (batch_id, row_ordinal, raw, po, asin, amazon_fc, fc_code,
                     external_id, expected_qty, unit_cost, currency_code)
-- A distinctive PO number: these probes share a cluster with 01_constraint_checks,
-- whose seed rows are still present, so the assertion below must count only this
-- probe's own lines.
select id, 1, '{}'::jsonb, 'PROBE-A-PO', 'ASIN1', 'BHX4 - Coventry', 'BHX4', 'E1', 10, 1.00, 'GBP'
from po_batch where source_sha256 = repeat('ab', 32);

-- This is the operation under test.
delete from po_batch where source_sha256 = repeat('ab', 32);

select case when count(*) = 0
            then 'PROBE A PASS: batch withdrawn, lines cascaded away'
            else 'PROBE A FAIL: ' || count(*) || ' po_line row(s) survived' end as result
from po_line where po = 'PROBE-A-PO';
rollback;

-- ---------------------------------------------------------------------------
-- PROBE B — does an operator-added ASIN appear in mapping_resolved?
--
-- mapping_override exists so an operator can supply an ASIN the sheet is missing
-- (`is_added`). mapping_resolved FULL OUTER JOINs the override onto mapping_row but
-- then filters on `mb.is_current`. For an override with no matching sheet row, every
-- mb column is NULL, so `where mb.is_current` is NULL -> not true -> the row is
-- dropped. An operator's addition would be silently invisible.
-- ---------------------------------------------------------------------------
\echo '--- PROBE B: an operator-added ASIN must be visible in mapping_resolved ---'
begin;
insert into mapping_batch (market, source_filename, source_sha256, row_count, uploaded_by)
values ('UK', 'probe-map.csv', repeat('b', 64), 1,
        '22222222-2222-2222-2222-222222222222');

-- One ordinary sheet row, so the sheet is not empty.
insert into mapping_row (mapping_batch_id, row_ordinal, asin, correct_sku)
select id, 1, 'ASIN_IN_SHEET', 'SKU-IN-SHEET'
from mapping_batch where source_sha256 = repeat('b', 64);

-- The operator adds an ASIN that the sheet does not contain at all.
insert into mapping_override (market, asin, correct_sku, is_added, updated_by)
values ('UK', 'ASIN_ADDED_BY_OPERATOR', 'SKU-ADDED', true,
        '22222222-2222-2222-2222-222222222222');

select case when count(*) = 1
            then 'PROBE B PASS: the added ASIN is visible'
            else 'PROBE B FAIL: the operator''s added ASIN is NOT in mapping_resolved' end as result
from mapping_resolved
where market = 'UK' and asin = 'ASIN_ADDED_BY_OPERATOR';

-- A sheet row with an override applied must still resolve exactly once (no fan-out).
insert into mapping_override (market, asin, correct_sku, updated_by)
values ('UK', 'ASIN_IN_SHEET', 'SKU-CORRECTED',
        '22222222-2222-2222-2222-222222222222');

select case when count(*) = 1 and min(correct_sku) = 'SKU-CORRECTED'
            then 'PROBE B2 PASS: an override wins and does not duplicate the row'
            else 'PROBE B2 FAIL: ' || count(*) || ' row(s), correct_sku=' || coalesce(min(correct_sku), 'NULL') end as result
from mapping_resolved
where market = 'UK' and asin = 'ASIN_IN_SHEET';
rollback;

-- ---------------------------------------------------------------------------
-- PROBE C — the role names the brief specifies.
--
-- Task 3 states the initial role design as Admin / Operator / Viewer. 0001 defines
-- owner / ops / warehouse. Server code authorising on the brief's names would match
-- nothing, which fails open or closed depending on how it is written.
-- ---------------------------------------------------------------------------
\echo '--- PROBE C: app_role carries admin/operator/viewer ---'
select case when array_agg(e.enumlabel::text order by e.enumsortorder) = array['admin','operator','viewer']
            then 'PROBE C PASS: ' || string_agg(e.enumlabel::text, ',' order by e.enumsortorder)
            else 'PROBE C FAIL: app_role is ' || string_agg(e.enumlabel::text, ',' order by e.enumsortorder) end as result
from pg_enum e join pg_type t on t.oid = e.enumtypid
where t.typname = 'app_role';

-- ---------------------------------------------------------------------------
-- PROBE D — immutability must still hold for an EDIT of an imported line.
-- Fixing probe A must not weaken this: Amazon's data stays the record of truth.
-- ---------------------------------------------------------------------------
\echo '--- PROBE D: an imported po_line still cannot be edited ---'
begin;
insert into po_batch (market, po_type, source_filename, source_sha256, header, line_count, uploaded_by)
values ('UK', 'Weekly', 'probe2.csv', repeat('d', 64), '["PO"]'::jsonb, 1,
        '22222222-2222-2222-2222-222222222222');
insert into po_line (batch_id, row_ordinal, raw, po, asin, amazon_fc, fc_code,
                     external_id, expected_qty, unit_cost, currency_code)
select id, 1, '{}'::jsonb, 'PROBE-D-PO', 'ASIN1', 'BHX4 - Coventry', 'BHX4', 'E1', 10, 1.00, 'GBP'
from po_batch where source_sha256 = repeat('d', 64);

do $$
begin
  update po_line set expected_qty = 999 where po = 'PROBE-D-PO';
  raise warning 'PROBE D FAIL: an imported po_line was edited';
exception when others then
  raise notice 'PROBE D PASS: edit refused (%)', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- PROBE E — deleting ONE line must still be refused.
--
-- Fix 1 allows a cascaded delete so a batch can be withdrawn. That must not become
-- a licence to delete individual imported lines: removing one line from a PO while
-- keeping the rest would quietly change what Amazon asked for, which is exactly the
-- history the immutability rule exists to protect.
-- ---------------------------------------------------------------------------
\echo '--- PROBE E: a single imported po_line still cannot be deleted ---'
do $$
begin
  delete from po_line where po = 'PROBE-D-PO';
  raise warning 'PROBE E FAIL: one imported po_line was deleted on its own';
exception when others then
  raise notice 'PROBE E PASS: single-row delete refused (%)', sqlerrm;
end $$;
rollback;
