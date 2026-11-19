-- =============================================================================
-- Phase 4 — three defects in the 0001/0002 drafts, found by reading them and then
-- proved against a throwaway local cluster (supabase/verify/02_defect_probes.sql).
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE. Applying needs explicit approval.
--
-- All three would have shipped as working code. None is a typo; each is a case where
-- two correct-looking rules combine into a wrong outcome.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- FIX 1 — an upload could never be withdrawn.
--
-- 0001 states of po_line: "Deleting a whole batch still cascades (an upload can be
-- withdrawn); EDITING an imported line cannot." 0002 then puts a BEFORE DELETE
-- trigger on po_line that raises unconditionally. A cascaded delete performs a real
-- DELETE on the child, so the trigger fires and the whole transaction aborts:
--
--   PROBE A, before this migration:
--     ERROR: po_line is append-only: DELETE is not permitted
--
-- So `delete from po_batch` was impossible, and a PO uploaded by mistake was
-- permanent. The two guarantees are not actually in conflict — they just needed
-- telling apart.
--
-- The discriminator: a foreign key's ON DELETE CASCADE action runs AFTER the parent
-- row is deleted, so a cascading child trigger looks up its parent and finds it
-- gone. A direct `delete from po_line where ...` still has its parent present.
--   parent absent -> the batch is being withdrawn  -> allow
--   parent present -> someone is deleting one line -> refuse
-- ---------------------------------------------------------------------------
create or replace function forbid_change_allow_cascade() returns trigger
language plpgsql as $$
declare
  v_parent_table text := TG_ARGV[0];
  v_parent_col   text := TG_ARGV[1];
  v_child_col    text := TG_ARGV[2];
  v_parent_id    bigint;
  v_exists       boolean;
begin
  -- An edit is never permitted, whatever the context. This is the guarantee that
  -- keeps po_line the authoritative record of what Amazon sent.
  if TG_OP = 'UPDATE' then
    raise exception '% is append-only: UPDATE is not permitted', TG_TABLE_NAME;
  end if;

  execute format('select ($1).%I::bigint', v_child_col) into v_parent_id using old;

  execute format('select exists (select 1 from %I where %I = $1)', v_parent_table, v_parent_col)
    into v_exists using v_parent_id;

  if v_exists then
    raise exception
      '% row % cannot be deleted on its own: delete the whole % to withdraw an upload',
      TG_TABLE_NAME, v_parent_id, v_parent_table;
  end if;

  -- Parent already gone: this is the cascade. Let it through.
  return old;
end;
$$;

drop trigger if exists po_line_immutable        on po_line;
drop trigger if exists mapping_row_immutable    on mapping_row;
drop trigger if exists box_sheet_row_immutable  on box_sheet_row;

create trigger po_line_immutable before update or delete on po_line
  for each row execute function forbid_change_allow_cascade('po_batch', 'id', 'batch_id');
create trigger mapping_row_immutable before update or delete on mapping_row
  for each row execute function forbid_change_allow_cascade('mapping_batch', 'id', 'mapping_batch_id');
create trigger box_sheet_row_immutable before update or delete on box_sheet_row
  for each row execute function forbid_change_allow_cascade('box_sheet', 'id', 'box_sheet_id');

-- audit_event keeps the unconditional trigger: it has no parent to cascade from and
-- nothing may ever remove an audit row.

-- ---------------------------------------------------------------------------
-- FIX 2 — an operator-added ASIN was invisible.
--
-- mapping_override exists precisely so an operator can supply an ASIN the sheet is
-- missing (`is_added`). The view FULL OUTER JOINed the override onto mapping_row and
-- then filtered `where mb.is_current`. For an override with no matching sheet row,
-- every mb column is NULL, so the predicate is NULL — not true — and the row was
-- dropped:
--
--   PROBE B, before this migration:
--     PROBE B FAIL: the operator's added ASIN is NOT in mapping_resolved
--
-- The operator would have made the correction, seen it accepted, and then watched the
-- ASIN stay unmapped — with the line silently excluded from every report, because an
-- unmapped line is not an approved line.
--
-- The fix: filter to the current sheet FIRST, then outer-join the overrides onto
-- that. The predicate no longer sits on the nullable side of the join.
-- ---------------------------------------------------------------------------
create or replace view mapping_resolved as
with current_sheet as (
  select
    mb.market,
    mr.asin,
    mr.channel,
    mr.listings_sku,
    mr.correct_sku,
    mr.ean,
    mr.image_url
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
  coalesce(mo.is_added, false)                                as is_added
from current_sheet cs
full outer join mapping_override mo
  on mo.market = cs.market and mo.asin = cs.asin;

comment on view mapping_resolved is
  'Current mapping sheet with operator corrections layered over it, INCLUDING '
  'corrections for ASINs the sheet does not contain (is_added). Mirrors the '
  'MappingIndex class in src/domain/mapping/mapping-index.ts, which is the '
  'implementation the UI and the server both use.';

-- ---------------------------------------------------------------------------
-- FIX 3 — role names now match the approved design.
--
-- The brief states the roles as Admin / Operator / Viewer; the draft defined
-- owner / ops / warehouse. Server-side authorisation written against the approved
-- names would have matched no row at all, and whether that failed open or closed
-- would have depended entirely on how each route happened to be written.
--
-- RENAME rather than a new type: existing stored defaults and policy expressions
-- reference an enum value by OID, so they follow the rename instead of breaking.
--   owner     -> admin     manages settings and approved users
--   ops       -> operator  processes POs and changes manual decisions
--   warehouse -> viewer    views approved data and permitted reports
-- ---------------------------------------------------------------------------
alter type app_role rename value 'owner'     to 'admin';
alter type app_role rename value 'ops'       to 'operator';
alter type app_role rename value 'warehouse' to 'viewer';

-- Restated explicitly so the policy reads in the approved vocabulary rather than
-- relying on a rename having silently rewritten it.
drop policy if exists audit_owner_read on audit_event;
create policy audit_admin_read on audit_event for select to authenticated
  using (has_role(array['admin']::app_role[]));

comment on type app_role is
  'admin: manages settings and approved users. operator: processes POs and changes '
  'manual decisions. viewer: views approved data and permitted reports.';
