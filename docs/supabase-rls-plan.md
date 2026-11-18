# Supabase Row Level Security Plan

| | |
|---|---|
| **Status** | Design only. **No policies were created. No remote Supabase project was touched** |
| **Premise** | The brief is explicit: "Do not assume that RLS alone protects privileged server operations." This plan treats RLS as **defence in depth**, not as the authorisation model |
| **Scope** | All LEDSone staff are internal (PDF §2), so this is about *integrity and attribution*, not multi-tenant isolation |
| **Next step** | Review alongside `supabase-database-design.md`, then draft policies locally in Phase 3 step 6 |

---

## 1. Where authorisation actually lives

```
                     ┌─ Browser (anon key, user JWT) ──────────────────┐
                     │  RLS applies. Can READ app data.                │
                     │  Can write ONLY its own user_setting.           │
                     └──────────────────┬──────────────────────────────┘
                                        │ every business write goes here
                     ┌──────────────────▼──────────────────────────────┐
                     │  Vercel Function (service role, server-only)    │
                     │  THE authorisation boundary:                    │
                     │   - verifies the Supabase JWT                   │
                     │   - re-reads app_user.role from the database    │
                     │   - re-runs the shared rules server-side        │
                     │   - writes, and writes audit_event             │
                     └─────────────────────────────────────────────────┘
```

**Two rules that follow from the brief:**

1. **The service role bypasses RLS.** Any Vercel function holding it must therefore do its
   own authorisation — RLS will not save it. Every such function: verify the JWT, load the
   role from `app_user`, check it, then act.
2. **Never trust a client-submitted decision.** The browser may propose "Send Qty 7 on line
   X"; it may not propose "line X is approved" or "this FC is cut". The server re-runs the
   shared TypeScript rules over stored facts and derives those itself. This is why
   `resolveBatch()` is in a framework-free package importable by both sides.

**Roles never come from JWT claims alone.** A claim is set at sign-in and goes stale when a
role changes; the database row is current. Read `app_user.role` server-side.

---

## 2. Policy matrix

`owner` = vendor operations lead · `ops` = operations staff · `warehouse` = warehouse teams

| Table | Browser read | Browser write | Server write | Notes |
|---|---|---|---|---|
| `app_user` | own row + names of others | **never** | owner only | role changes are owner-only and audited |
| `user_setting` | own row | **own row only** | — | the one table a client may write directly (PDF §4.3: per-user) |
| `po_batch` | active staff | never | ops, owner | upload is a server action (hashing, count assertion) |
| `po_line` | active staff | **never** | server only, once, at import | immutable after import — PDF criterion 1 |
| `line_decision` | active staff | never | ops, owner | `warehouse` role is read-only |
| `fc_decision` | active staff | never | ops, owner | |
| `mapping_batch` / `mapping_row` | active staff | never | ops, owner | |
| `mapping_override` / `box_override` | active staff | never | ops, owner | |
| `stock_snapshot(_row)` | active staff | **never** | server only | written only by the inventory service |
| `report_run` | active staff | never | server only | |
| `audit_event` | owner only | **never** | triggers only | append-only; see §4 |

Reads are deliberately broad: PDF §2 has warehouse teams receiving the files and §9
requires every user to see the same state. There is no reason to hide one operator's PO
from another, and narrow read policies here would add risk (of a silent empty result)
without adding security.

---

## 3. Policies

```sql
-- Enable on every application table. A table with RLS enabled and no policy
-- denies everything to non-service roles, which is the safe default.
alter table app_user          enable row level security;
alter table user_setting      enable row level security;
alter table po_batch          enable row level security;
alter table po_line           enable row level security;
alter table line_decision     enable row level security;
alter table fc_decision       enable row level security;
alter table mapping_batch     enable row level security;
alter table mapping_row       enable row level security;
alter table mapping_override  enable row level security;
alter table box_override      enable row level security;
alter table stock_snapshot    enable row level security;
alter table stock_snapshot_row enable row level security;
alter table report_run        enable row level security;
alter table audit_event       enable row level security;
```

```sql
-- Helper: is the caller an active member of staff?
-- SECURITY DEFINER + a pinned search_path, so it cannot be shadowed.
create or replace function is_active_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from app_user u
    where u.id = auth.uid() and u.is_active
  );
$$;

create or replace function has_role(wanted app_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from app_user u
    where u.id = auth.uid() and u.is_active and u.role = any(wanted)
  );
$$;
```

```sql
-- Read: any active member of staff. Applied uniformly to the shared tables.
create policy read_staff on po_batch          for select using (is_active_staff());
create policy read_staff on po_line           for select using (is_active_staff());
create policy read_staff on line_decision     for select using (is_active_staff());
create policy read_staff on fc_decision       for select using (is_active_staff());
create policy read_staff on mapping_batch     for select using (is_active_staff());
create policy read_staff on mapping_row       for select using (is_active_staff());
create policy read_staff on mapping_override  for select using (is_active_staff());
create policy read_staff on box_override      for select using (is_active_staff());
create policy read_staff on stock_snapshot    for select using (is_active_staff());
create policy read_staff on stock_snapshot_row for select using (is_active_staff());
create policy read_staff on report_run        for select using (is_active_staff());

-- The ONLY direct client write: a user's own settings.
create policy own_settings_select on user_setting for select
  using (user_id = auth.uid());
create policy own_settings_upsert on user_setting for insert
  with check (user_id = auth.uid());
create policy own_settings_update on user_setting for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Profiles: read all (names are shown next to decisions), write none.
create policy read_profiles on app_user for select using (is_active_staff());

-- Audit: owner may read; NOBODY may write through the API.
create policy audit_owner_read on audit_event for select using (has_role(array['owner']::app_role[]));
```

Note what is **absent**: no `insert`/`update`/`delete` policy on `po_line`,
`line_decision`, `fc_decision`, the mapping tables, `stock_snapshot*`, `report_run` or
`audit_event`. With RLS enabled and no write policy, the anon/authenticated roles cannot
write them at all — writes arrive only via the service role, through a function that has
already authorised the caller. That is the defence in depth: even a leaked anon key
cannot change a shipping decision.

---

## 4. Immutability

```sql
-- po_line is the record of what Amazon sent (PDF S10 criterion 1).
-- Enforced in the database so neither a bug nor the service role can rewrite history.
create or replace function forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP;
end;
$$;

create trigger po_line_immutable       before update or delete on po_line
  for each row execute function forbid_change();
create trigger audit_event_immutable   before update or delete on audit_event
  for each row execute function forbid_change();
create trigger mapping_row_immutable   before update or delete on mapping_row
  for each row execute function forbid_change();
```

Deleting a whole `po_batch` still cascades (an upload can be withdrawn); what is forbidden
is *editing* an imported line, which is the behaviour PDF criterion 1 depends on. Operator
intent lives in `line_decision`, never in `po_line`.

---

## 5. Secret handling

| Secret | Where | Never |
|---|---|---|
| Supabase **anon** key | browser bundle (by design) | — |
| Supabase **service role** key | Vercel env var, server only | **never** in client code, `NEXT_PUBLIC_*`, or a repo |
| `ledsone` read-only DSN | Vercel env var, server only | **never** reaches the browser |

Rules: no secret in this repository (`.gitignore` covers `node_modules`, `coverage` and
generated fixtures; no `.env` is committed); no secret echoed in logs or error messages;
database errors are not forwarded verbatim to the client. Nothing in Phase 2 printed or
stored a credential.

---

## 6. What RLS does **not** cover

Stated plainly, because the brief asks for it:

1. **Service-role functions bypass RLS entirely.** Their authorisation is application code.
   This must be tested per route and per role (Phase 3 step 6).
2. **RLS cannot validate business rules.** It cannot know that Send Qty must not exceed
   Expected Quantity, or that a cut FC excludes its lines. Those are the shared TypeScript
   rules, run server-side.
3. **RLS cannot protect `ledsone`.** That protection is the read-only GRANT on the other
   database — verified: `INSERT`/`UPDATE` privileges are `false`.
4. **RLS is not an audit trail.** `audit_event` plus triggers is.
5. **A stolen JWT is a valid JWT.** Session lifetime and sign-out are Supabase Auth
   configuration, not RLS.

---

## Limitations

1. **No policy has been created or tested.** Every statement here is a draft. RLS is
   notoriously easy to get subtly wrong, so Phase 3 must include tests that assert, per
   role: reads succeed, direct writes **fail**, and server routes enforce the role.
2. **Roles are proposed from PDF §2**, which names three user groups. If LEDSone wants a
   different split, the matrix in §2 changes.
3. **Supabase Auth configuration is out of scope here** — provider choice (email, SSO),
   session lifetime and MFA are deployment decisions needing the infrastructure owner.
4. **`is_active_staff()` assumes `app_user` is populated.** A staff member who signs in
   without a profile row reads nothing — which is the safe failure, but it needs a
   provisioning step (owner-only invite) so it does not look like a bug.
