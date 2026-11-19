-- =============================================================================
-- Phase 4 — close an RLS bypass that only exists once the schema is on Supabase.
--
-- Found while reviewing 0001-0003 against the real platform before applying them.
-- This defect is invisible on a plain PostgreSQL cluster, which is why the local
-- verify harness passed it: it needs PostgREST and Supabase's default grants to
-- become reachable.
--
-- THE PROBLEM
-- `mapping_resolved` is a view owned by `postgres`. A PostgreSQL view executes
-- against its OWNER's privileges unless it is declared `security_invoker`, so
-- the view reads mapping_batch, mapping_row and mapping_override as `postgres`
-- — for whom row level security simply does not apply.
--
-- 0002 enables RLS on all 16 tables and gives the client no write policy and a
-- staff-only read policy. That is correct, and the view walked straight around
-- the read half of it: Supabase grants SELECT on new objects in `public` to
-- `anon` and `authenticated` by default, and PostgREST exposes every view in
-- `public` as an endpoint. So `/rest/v1/mapping_resolved` would have returned
-- the whole current mapping sheet — ASINs, SKUs, EANs, image URLs — to anyone
-- holding the anon key, which is a public value by design.
--
-- The tables themselves were never exposed. Only the view was, and only because
-- a view's default is the one that ignores the caller.
--
-- THE FIX
--   1. `security_invoker = true` (PostgreSQL 15+; the project runs 17.12) makes
--      the view read as the CALLER, so the policies on the three underlying
--      tables apply to it exactly as they do to a direct query.
--   2. Revoke from `anon` explicitly. Defence in depth: with security_invoker
--      an anon caller now matches no policy and gets zero rows anyway, but the
--      grant is what made the endpoint reachable at all, and a future
--      `create or replace view` that forgot the setting would re-open it.
-- =============================================================================

alter view mapping_resolved set (security_invoker = true);

-- PostgREST reaches whatever `anon` may select. Nothing in this application is
-- for an unauthenticated caller.
revoke all on mapping_resolved from anon;

-- Staff read it through the policies on the base tables, which is now what
-- happens rather than what was intended.
grant select on mapping_resolved to authenticated;

comment on view mapping_resolved is
  'Current mapping sheet with operator corrections layered over it, INCLUDING '
  'corrections for ASINs the sheet does not contain (is_added). '
  'security_invoker=true: this view MUST read as the caller, or it bypasses the '
  'row level security on mapping_batch, mapping_row and mapping_override. Any '
  'future CREATE OR REPLACE of this view has to set it again. Mirrors the '
  'MappingIndex class in src/domain/mapping/mapping-index.ts.';
