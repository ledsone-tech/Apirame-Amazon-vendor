-- =============================================================================
-- Phase 5 — Row Level Security for the Business Intelligence tables.
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE.
--
-- This follows 0002 exactly, and the shape is worth restating because it is easy to
-- mistake for an omission:
--
--   READS are broad -- any active staff member may select.
--   THERE ARE NO WRITE POLICIES, on purpose.
--
-- With RLS enabled and no write policy, the `anon` and `authenticated` roles cannot
-- write these tables AT ALL. Every business write goes through a Vercel function
-- holding the service role, which bypasses RLS and re-reads app_user.role itself.
-- So a leaked anon key cannot approve a reference price, enable an alert rule, or
-- mark a product for deactivation. RLS here is defence in depth, not the
-- authorisation model -- see docs/supabase-rls-plan.md.
--
-- The one exception is notification_read, which is per-user state exactly like
-- user_setting: a person marks their OWN notification read, and may not touch
-- anyone else's.
--
-- Roles need no mapping: migration 0003 renamed app_role to ('admin','operator',
-- 'viewer'), which is exactly what brief section 17 asks for. Phase 5 adds none.
--   admin     alert_rule, reference_price approval, sku_cost approval, thresholds
--   operator  po_lifecycle, btr_item, availability_reco review
--   viewer    read-only
-- Those distinctions are enforced in the server functions, which is where the
-- service role makes them the only effective check.
-- =============================================================================

alter table sync_run            enable row level security;
alter table data_quality_issue  enable row level security;
alter table metric_definition   enable row level security;
alter table vendor_sales_period enable row level security;
alter table sku_cost            enable row level security;
alter table sku_stock_threshold enable row level security;
alter table availability_reco   enable row level security;
alter table alert_rule          enable row level security;
alter table alert_event         enable row level security;
alter table notification_read   enable row level security;
alter table btr_item            enable row level security;
alter table po_lifecycle        enable row level security;
alter table reference_price     enable row level security;

-- --- read policies -----------------------------------------------------------
-- Consistent with 0002: the team sees the same state. Hiding one operator's view
-- from another would add a silent-empty-result failure mode without adding security.

create policy read_staff on sync_run            for select to authenticated using (is_active_staff());
create policy read_staff on data_quality_issue  for select to authenticated using (is_active_staff());
create policy read_staff on metric_definition   for select to authenticated using (is_active_staff());
create policy read_staff on vendor_sales_period for select to authenticated using (is_active_staff());
create policy read_staff on sku_cost            for select to authenticated using (is_active_staff());
create policy read_staff on sku_stock_threshold for select to authenticated using (is_active_staff());
create policy read_staff on availability_reco   for select to authenticated using (is_active_staff());
create policy read_staff on alert_rule          for select to authenticated using (is_active_staff());
create policy read_staff on alert_event         for select to authenticated using (is_active_staff());
create policy read_staff on btr_item            for select to authenticated using (is_active_staff());
create policy read_staff on po_lifecycle        for select to authenticated using (is_active_staff());
create policy read_staff on reference_price     for select to authenticated using (is_active_staff());

-- --- notification read state: own rows only ----------------------------------
-- Mirrors own_settings_* in 0002. `with check` on insert prevents a user writing a
-- read-receipt in someone else's name.

create policy own_reads_select on notification_read for select to authenticated
  using (user_id = auth.uid() and is_active_staff());

create policy own_reads_insert on notification_read for insert to authenticated
  with check (user_id = auth.uid() and is_active_staff());

create policy own_reads_delete on notification_read for delete to authenticated
  using (user_id = auth.uid() and is_active_staff());
