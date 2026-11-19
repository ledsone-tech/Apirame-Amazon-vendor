-- =============================================================================
-- Ready-to-run queries for the Amazon Vendor Dashboard project.
--
-- Paste any ONE of these into the Supabase SQL Editor
--   https://supabase.com/dashboard/project/zwkayaywrbcuyqeudtoa/sql
--
-- Everything here is a SELECT. The handful of statements that CHANGE anything are
-- at the bottom under "WRITES", commented out, so nothing destructive can run by
-- accident from a copy-paste of the whole file.
--
-- NOTE ON WHAT YOU WILL SEE: the SQL Editor runs as a privileged role, which
-- BYPASSES row level security. So these show every row regardless of policy. That
-- is useful for checking data and useless for testing RLS — for that, use
-- supabase/verify/remote/authz-probe.mjs, which asks over HTTPS as a real user.
-- =============================================================================


-- --- 1. What is in the project right now ------------------------------------
select 'PO batches'          as item, count(*)::text as value from po_batch
union all select 'PO lines',           count(*)::text from po_line
union all select 'mapping rows',       count(*)::text from mapping_row
union all select 'box rows',           count(*)::text from box_sheet_row
union all select 'stock snapshots',    count(*)::text from stock_snapshot
union all select 'operator decisions', count(*)::text from line_decision
union all select 'Keep/Cut decisions', count(*)::text from fc_decision
union all select 'mapping corrections',count(*)::text from mapping_override
union all select 'staff accounts',     count(*)::text from app_user
union all select 'audit rows',         count(*)::text from audit_event
order by item;


-- --- 2. Uploaded POs, newest first ------------------------------------------
-- Market and PO type are SEPARATE SLOTS: the same file can exist as both Weekly
-- and Bulk, because the uniqueness rule is (market, po_type, source_sha256). If a
-- PO looks duplicated, compare the `hash` column before assuming a bug.
select b.id,
       b.market,
       b.po_type,
       b.source_filename,
       left(b.source_sha256, 12)        as hash,
       b.uploaded_at,
       u.display_name                   as uploaded_by,
       count(l.id)                      as lines,
       count(distinct l.fc_code)        as amazon_fcs,
       sum(l.expected_qty)              as units
from po_batch b
left join po_line l on l.batch_id = b.id
left join app_user u on u.id = b.uploaded_by
group by b.id, b.market, b.po_type, b.source_filename, b.source_sha256,
         b.uploaded_at, u.display_name
order by b.uploaded_at desc;


-- --- 3. Is the imported PO sound? -------------------------------------------
-- A zero quantity, zero cost or blank FC on EVERY line is the signature of a
-- column-name mismatch on import: the right number of rows, none of the data.
select count(*)                                             as lines,
       count(*) filter (where expected_qty = 0)             as zero_quantity,
       count(*) filter (where unit_cost = 0)                as zero_cost,
       count(*) filter (where fc_code = '')                 as blank_fc,
       count(distinct fc_code)                              as distinct_fcs,
       sum(expected_qty)                                    as total_units
from po_line;


-- --- 4. Stock snapshots, and how fresh they are ------------------------------
-- `is_live` false means the figures were IMPORTED from an extract, not read from
-- the database in that request. A cached figure must never be read as live.
select s.id,
       s.market,
       s.fetched_at,
       age(now(), s.fetched_at)        as age,
       s.is_live,
       s.sku_count,
       s.unmatched_sku_count,
       s.source_note
from stock_snapshot s
order by s.fetched_at desc;


-- --- 5. Negative stock in the newest snapshot --------------------------------
-- These are REAL in LEDSone (≈1,025 rows across 980 products in the UK
-- warehouses, as low as -5,750), not an artefact of the import. The dashboard
-- clamps them to 0 at the point of use, so a negative can never inflate a
-- warehouse's apparent stock — but they are worth chasing upstream.
select r.sku, r.slot_1 as f2f3, r.slot_2 as unit3, r.slot_3 as unit4, r.slot_4 as unit18
from stock_snapshot_row r
where r.snapshot_id = (select id from stock_snapshot order by fetched_at desc limit 1)
  and least(coalesce(r.slot_1, 0), coalesce(r.slot_2, 0),
            coalesce(r.slot_3, 0), coalesce(r.slot_4, 0)) < 0
order by least(coalesce(r.slot_1, 0), coalesce(r.slot_2, 0),
               coalesce(r.slot_3, 0), coalesce(r.slot_4, 0));


-- --- 6. PO ASINs with no Correct SKU -----------------------------------------
-- An unmapped line is excluded from EVERY report, so this is the list that
-- silently shrinks a packlist. Reads mapping_resolved, which is the sheet with
-- operator corrections layered over it.
select distinct l.asin, l.po, l.amazon_fc, l.expected_qty
from po_line l
where not exists (
  select 1 from mapping_resolved m
  where m.market = (select market from po_batch where id = l.batch_id)
    and m.asin = l.asin
    and coalesce(nullif(btrim(m.correct_sku), ''), null) is not null
)
order by l.asin;


-- --- 7. Operator decisions, with who made them -------------------------------
-- send_qty NULL means "follow rule 1" (send the Expected Quantity). 0 means an
-- operator CUT the line. They are different things and must not be conflated.
select l.po,
       l.asin,
       l.fc_code,
       l.expected_qty,
       d.send_qty,
       case when d.send_qty is null then 'follow rule 1'
            when d.send_qty = 0     then 'OPERATOR CUT'
            else 'manual quantity' end as meaning,
       d.warehouse_manual,
       d.version,
       u.display_name as changed_by,
       d.updated_at
from line_decision d
join po_line l on l.id = d.po_line_id
left join app_user u on u.id = d.updated_by
order by d.updated_at desc;


-- --- 8. The audit trail ------------------------------------------------------
-- Written by database triggers, not by the application, so a client that forgets
-- cannot skip one.
select a.at, u.display_name as actor, a.entity, a.action, a.entity_id
from audit_event a
left join app_user u on u.id = a.actor_id
order by a.at desc
limit 100;


-- --- 9. Staff accounts and roles ---------------------------------------------
-- The qa+*@ledsone-dev.invalid accounts are TEST accounts. Remove them before
-- this project holds anything real.
select id, email, display_name, role, is_active, created_at
from app_user
order by role, email;


-- --- 10. Security posture ----------------------------------------------------
-- RLS must be on for every table, and mapping_resolved must be security_invoker —
-- a view without it reads its base tables as the view's OWNER, for whom RLS does
-- not apply.
select 'tables'              as item, count(*)::text as value from pg_tables where schemaname = 'public'
union all select 'with RLS enabled', count(*)::text from pg_tables where schemaname = 'public' and rowsecurity
union all select 'policies',         count(*)::text from pg_policies where schemaname = 'public'
union all select 'mapping_resolved security_invoker',
  coalesce((select option_value from pg_class c
            join pg_namespace n on n.oid = c.relnamespace,
            pg_options_to_table(c.reloptions)
            where n.nspname = 'public' and c.relname = 'mapping_resolved'
              and option_name = 'security_invoker'), 'NOT SET');


-- --- 11. Has anyone changed anything recently? -------------------------------
-- Audit rows are written by DATABASE TRIGGERS, not by the application, so a
-- client that forgets cannot skip one. That is what makes this trustworthy.
--
-- READ `actor` WITH CARE while the only accounts are the QA ones: scripted work
-- and a person clicking in the UI both sign in as the same account, so the column
-- cannot tell them apart. It becomes a real audit trail once staff have their own
-- logins.
select a.at at time zone 'Asia/Colombo' as at_colombo,
       age(now(), a.at)                 as ago,
       coalesce(u.display_name, '?')    as actor,
       a.entity,
       a.action,
       a.entity_id
from audit_event a
left join app_user u on u.id = a.actor_id
order by a.at desc
limit 50;


-- --- 11a. Only the last 24 hours ---------------------------------------------
-- select a.at at time zone 'Asia/Colombo' as at_colombo,
--        coalesce(u.display_name, '?') as actor, a.entity, a.action, a.entity_id
-- from audit_event a
-- left join app_user u on u.id = a.actor_id
-- where a.at > now() - interval '24 hours'
-- order by a.at desc;


-- --- 11b. Only what was ADDED (not changed or removed) -----------------------
-- select a.at at time zone 'Asia/Colombo' as at_colombo,
--        coalesce(u.display_name, '?') as actor, a.entity, a.entity_id
-- from audit_event a
-- left join app_user u on u.id = a.actor_id
-- where a.action = 'INSERT'
-- order by a.at desc;


-- --- 11c. Summary: who did how much of what ----------------------------------
-- select coalesce(u.display_name, '?') as actor, a.entity, a.action, count(*) n,
--        max(a.at) at time zone 'Asia/Colombo' as last_change
-- from audit_event a
-- left join app_user u on u.id = a.actor_id
-- group by 1, 2, 3
-- order by max(a.at) desc;


-- =============================================================================
-- WRITES — commented out deliberately. Uncomment ONE, read it, then run it.
-- =============================================================================

-- Remove a PO batch (its lines and decisions cascade; the audit rows survive).
-- Check query 2 for the id first.
-- delete from po_batch where id = <id>;

-- Remove the duplicate Bulk copy of a file imported under both PO types.
-- delete from po_batch where po_type = 'Bulk' and source_filename = '<filename>';

-- Promote a staff member. Roles: 'admin' | 'operator' | 'viewer'.
-- update app_user set role = 'operator' where email = '<email>';

-- Deactivate someone. They keep their history; they simply see nothing.
-- update app_user set is_active = false where email = '<email>';

-- Delete the QA test accounts (do this before the project holds real data).
-- Their auth.users rows also need removing, from Authentication > Users.
-- delete from app_user where email like 'qa+%@ledsone-dev.invalid';
