-- =============================================================================
-- Row Level Security, immutability and audit triggers.
--
-- DRAFT. NOT APPLIED TO ANY REMOTE DATABASE.
--
-- RLS here is DEFENCE IN DEPTH, not the authorisation model. The service role
-- bypasses RLS, so every Vercel function holding it must verify the JWT and re-read
-- app_user.role itself. See docs/supabase-rls-plan.md.
--
-- The shape: the browser may READ application data and may write ONLY its own
-- user_setting row. Every business write goes through a server function. With RLS
-- enabled and no write policy, the anon/authenticated roles cannot write those
-- tables at all — so even a leaked anon key cannot change a shipping decision.
-- =============================================================================

alter table app_user           enable row level security;
alter table user_setting       enable row level security;
alter table po_batch           enable row level security;
alter table po_line            enable row level security;
alter table line_decision      enable row level security;
alter table fc_decision        enable row level security;
alter table mapping_batch      enable row level security;
alter table mapping_row        enable row level security;
alter table mapping_override   enable row level security;
alter table box_sheet          enable row level security;
alter table box_sheet_row      enable row level security;
alter table box_override       enable row level security;
alter table stock_snapshot     enable row level security;
alter table stock_snapshot_row enable row level security;
alter table report_run         enable row level security;
alter table audit_event        enable row level security;

-- --- helpers -----------------------------------------------------------------
-- SECURITY DEFINER with a pinned search_path, so the function cannot be shadowed
-- by an object in a caller-controlled schema.
create or replace function is_active_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from app_user u where u.id = auth.uid() and u.is_active
  );
$$;

create or replace function has_role(wanted app_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from app_user u
    where u.id = auth.uid() and u.is_active and u.role = any(wanted)
  );
$$;

revoke execute on function is_active_staff() from public;
revoke execute on function has_role(app_role[]) from public;
grant execute on function is_active_staff() to authenticated;
grant execute on function has_role(app_role[]) to authenticated;

-- --- read policies -----------------------------------------------------------
-- Reads are deliberately broad. The requirements have warehouse teams receiving the
-- files and every user seeing the same state, so hiding one operator's PO from
-- another would add risk (a silent empty result) without adding security.
create policy read_staff on po_batch           for select to authenticated using (is_active_staff());
create policy read_staff on po_line            for select to authenticated using (is_active_staff());
create policy read_staff on line_decision      for select to authenticated using (is_active_staff());
create policy read_staff on fc_decision        for select to authenticated using (is_active_staff());
create policy read_staff on mapping_batch      for select to authenticated using (is_active_staff());
create policy read_staff on mapping_row        for select to authenticated using (is_active_staff());
create policy read_staff on mapping_override   for select to authenticated using (is_active_staff());
create policy read_staff on box_sheet          for select to authenticated using (is_active_staff());
create policy read_staff on box_sheet_row      for select to authenticated using (is_active_staff());
create policy read_staff on box_override       for select to authenticated using (is_active_staff());
create policy read_staff on stock_snapshot     for select to authenticated using (is_active_staff());
create policy read_staff on stock_snapshot_row for select to authenticated using (is_active_staff());
create policy read_staff on report_run         for select to authenticated using (is_active_staff());

-- Profiles: names are shown next to decisions, so staff may read them; nobody
-- writes them through the API.
create policy read_profiles on app_user for select to authenticated using (is_active_staff());

-- The ONE direct client write: a user's own settings.
create policy own_settings_select on user_setting for select to authenticated
  using (user_id = auth.uid());
create policy own_settings_insert on user_setting for insert to authenticated
  with check (user_id = auth.uid());
create policy own_settings_update on user_setting for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Audit: the owner may read it; NOBODY writes it through the API (triggers only).
create policy audit_owner_read on audit_event for select to authenticated
  using (has_role(array['owner']::app_role[]));

-- NOTE on what is absent: there is no insert/update/delete policy on po_line,
-- line_decision, fc_decision, the mapping/box tables, stock_snapshot*, report_run
-- or audit_event. That is intentional — those writes arrive only via the service
-- role, through a function that has already authorised the caller.

-- --- immutability ------------------------------------------------------------
create or replace function forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP;
end;
$$;

-- po_line is the record of what Amazon sent. Enforced in the database so that
-- neither a bug nor the service role can rewrite history. Deleting a whole batch
-- still cascades (an upload can be withdrawn); EDITING an imported line cannot.
create trigger po_line_immutable before update or delete on po_line
  for each row execute function forbid_change();
create trigger mapping_row_immutable before update or delete on mapping_row
  for each row execute function forbid_change();
create trigger box_sheet_row_immutable before update or delete on box_sheet_row
  for each row execute function forbid_change();
create trigger audit_event_immutable before update or delete on audit_event
  for each row execute function forbid_change();

-- --- audit triggers ----------------------------------------------------------
-- Written by the database, so a client that forgets cannot skip an audit row.
create or replace function write_audit() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
  v_id    text;
  v_rec   jsonb;
begin
  v_rec := case when TG_OP = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;

  -- The actor column is `updated_by` on the decision tables and `uploaded_by` on
  -- the batch tables. Cast to uuid BEFORE coalescing with auth.uid(): coalesce
  -- cannot match text against uuid.
  v_actor := coalesce(
    nullif(coalesce(v_rec ->> 'updated_by', v_rec ->> 'uploaded_by'), '')::uuid,
    auth.uid()
  );

  if v_actor is null then
    raise exception
      'audit: cannot determine the actor for % on % — every change must be attributable',
      TG_OP, TG_TABLE_NAME;
  end if;

  v_id := case TG_TABLE_NAME
    when 'line_decision'    then v_rec ->> 'po_line_id'
    when 'fc_decision'      then (v_rec ->> 'batch_id') || ':' || (v_rec ->> 'fc_code')
    when 'mapping_override' then (v_rec ->> 'market')   || ':' || (v_rec ->> 'asin')
    when 'box_override'     then (v_rec ->> 'market')   || ':' || (v_rec ->> 'correct_sku')
    else v_rec ->> 'id'
  end;

  insert into audit_event (actor_id, entity, entity_id, action, before, after)
  values (
    v_actor,
    TG_TABLE_NAME,
    coalesce(v_id, '?'),
    TG_OP,
    case when TG_OP = 'INSERT' then null else to_jsonb(old) end,
    case when TG_OP = 'DELETE' then null else to_jsonb(new) end
  );

  return case when TG_OP = 'DELETE' then old else new end;
end;
$$;

create trigger audit_line_decision after insert or update or delete on line_decision
  for each row execute function write_audit();
create trigger audit_fc_decision after insert or update or delete on fc_decision
  for each row execute function write_audit();
create trigger audit_mapping_override after insert or update or delete on mapping_override
  for each row execute function write_audit();
create trigger audit_box_override after insert or update or delete on box_override
  for each row execute function write_audit();
create trigger audit_po_batch after insert or delete on po_batch
  for each row execute function write_audit();

-- --- optimistic concurrency --------------------------------------------------
-- Bumps `version` on every update so a stale write can be detected by the caller
-- comparing the version it read.
create or replace function bump_version() returns trigger
language plpgsql as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger line_decision_version before update on line_decision
  for each row execute function bump_version();
create trigger fc_decision_version before update on fc_decision
  for each row execute function bump_version();
