# Vercel + Supabase Architecture

| | |
|---|---|
| **Status** | Design. **Nothing deployed. No Vercel project created. No billable resource provisioned** |
| **Supersedes** | `architecture-proposal.md` (Phase 1), written before hosting was decided. Q11 is now answered |
| **Confirmed by Phase 2** | The shared TypeScript rules reproduce the original exactly over all 517 lines, so the migration path below is validated, not hoped for |
| **Blocked by** | **I3** — whether a Vercel function can reach `169.58.91.229:5432` (see `mcp-integration-plan.md`) |
| **Next step** | `docs/phase3-implementation-plan.md` |

---

## 1. Shape

```
                 ┌──────────────────────────────────────────────────────┐
                 │  Vercel — React + TypeScript + Vite                  │
   Operator ───> │  Supabase anon key + user JWT                        │
                 │  Imports @vendor/rules for INSTANT PREVIEW only      │
                 └───────────────┬──────────────────────────────────────┘
                                 │ fetch, JWT in the header
                 ┌───────────────▼──────────────────────────────────────┐
                 │  Vercel Functions (Node runtime) — THE AUTHORITY     │
                 │  verify JWT -> load app_user.role -> re-run the      │
                 │  SAME @vendor/rules over stored facts -> write       │
                 │  service-role key and the ledsone DSN live here only │
                 └──────┬──────────────────────────────┬────────────────┘
                        │                              │
         ┌──────────────▼───────────┐     ┌────────────▼──────────────────┐
         │ Supabase (app-owned)     │     │ ledsone replica (READ ONLY)   │
         │ Postgres + Auth + RLS    │     │ 169.58.91.229:5432, PG 18.4   │
         │ batches, lines, decisions│     │ INSERT/UPDATE privileges FALSE│
         └──────────────────────────┘     └───────────────────────────────┘
```

## 2. The one non-negotiable invariant

**The frontend previews; the server decides.**

`@vendor/rules` (today `src/domain/**`) is framework-free TypeScript with no DOM, React,
Supabase or MCP imports. Both sides import the identical module:

- the **browser** runs it so a changed Send Qty updates the screen with no round trip;
- the **server** runs it again over stored facts, and that result is what reports use.

A client may propose *"Send Qty 7 on line X"*. It may never assert *"line X is approved"*,
*"this FC is cut"* or *"this line ships from Unit 3"* — the server derives those. This is
the "without trusting client-submitted decisions" requirement, and it is the reason
`resolveBatch()` takes plain data in and returns plain data out.

`isApprovedLine()` is the single definition of an approved line, and all five reports
derive from it. Phase 2 asserts count equality holds **by construction** for every unit —
the property that PDF rule 11 needs.

## 3. Why incremental migration, now validated

Phase 1 recommended porting rather than rewriting. Phase 2 tested it: the extracted
TypeScript produces **byte-identical** Packlist and Transfer rows, identical New Format
rows and totals, identical barcode labels, identical EAN-13 bit strings for all 297
External IDs, and identical warehouse assignments for all 517 lines.

It also caught three real bugs in the *new* code — the `×` separator, a blanked Stock SKU
column, and a status overwritten before the quantity was zeroed. A rewrite from the PDF
would have shipped all three and lost the subtleties the PDF never states: that the value
check runs *after* the stock check with cuts suspended; that label geometry was measured
from a real sample; that a 12-digit UPC must be promoted to GTIN-13.

```
Phase 2  DONE   extract + prove equivalence             <- the safety net now exists
Phase 3  React shell around the proven rules; still localStorage
                -> the app becomes standalone; downloads via Blob, no claude.ai runtime
Phase 4  Supabase Auth + persistence; swap the storage adapter behind one interface
Phase 5  server-side inventory read; the browser never holds a DB credential
Phase 6  server-side report generation from the approved dataset
```

Each step leaves a working dashboard. There is no flag day.

## 4. Frontend

```
app/
  routes/              shell, market + PO-type context, theme (light/dark/auto)
  features/
    upload/            PO / mapping / box uploads, parse preview, line-count assertion
    edit-line-sheet/   summary cards, raw-line table, FC value check + Keep/Cut
    whole-mapping/     mapping table, inline edits, add-missing, four quick filters
    stock-check/       per-line stock, warehouse select, Send Qty, unit + report sub-navs
    reports/           preview, per-unit downloads, ZIP
  lib/
    rules/             -> @vendor/rules (the proven domain package)
    api/               typed client
    table/             virtualised table, AND-composed filters, column show/hide, sort
```

Three things Phase 2 makes concrete:

- **Virtualisation is required.** 517 rows × 17 columns with live filtering.
- **The mapping index is built once per load** (6.09 ms) and answers in O(1). Never
  rebuild per render — that is what cost the original 1,763 ms per New Format.
- **An unresolved-decisions banner.** `unresolvedDecisionIds()` returns `["Q1","Q2","Q5",
  "Q6","Q8","Q9"]` today. While any remain, the UI must say so rather than imply the
  rules are settled.

## 5. Functions

| Route | Method | Role | Does |
|---|---|---|---|
| `/api/batches` | POST | ops, owner | parse, hash, assert line count, persist every line verbatim |
| `/api/batches/:id/resolve` | GET | staff | run `resolveBatch()` server-side; return lines, FC values, WH numbers |
| `/api/decisions` | PUT | ops, owner | upsert `line_decision` / `fc_decision` with `version` check |
| `/api/mappings` | POST/PUT | ops, owner | mapping batch upload; overrides |
| `/api/stock/refresh` | POST | staff | read-only `ledsone` query, store a stamped snapshot |
| `/api/reports/:unit` | GET | staff | generate from the approved dataset; record `report_run` |
| `/api/settings` | PUT | self | per-user settings |

**Node runtime, not Edge** — Edge cannot open raw TCP to PostgreSQL.

Reports generate **server-side**, which removes the `window._dls` dependency entirely and
makes a report a function of recorded state. Phase 2's `report_run.policy_snapshot` is
what later answers "why did last Tuesday's packlist have 94 lines?" — necessary precisely
because Q2 and Q9 are still open and will change.

## 6. Packages

| Layer | Choice | Why, given what Phase 2 found |
|---|---|---|
| Shared rules | **plain TypeScript**, zero deps | must run in both browser and function; already proven |
| Frontend | React + TS + Vite + Tailwind | virtualised tables; strict TS is what caught the `MERGED_UNITS` and index-access errors |
| Server | Vercel Functions (Node) | TCP to Postgres; co-located with the frontend |
| App DB | Supabase Postgres + Auth + RLS | answers §9's shared-state and login gaps |
| Inventory | **direct read-only Postgres**, bound params | the MCP is not reachable from Vercel — see `mcp-integration-plan.md` |
| CSV | `papaparse` **5.4.1** | pinned to the dashboard's CDN version, so parsing fidelity is exact |
| XLSX | SheetJS, **server-side** | the original's client-side path was never executed; keep it off the client |
| PDF | server-side renderer, geometry ported verbatim | `BARCODE_LAYOUT` is asserted at 60.5 × 27.1 mm |
| ZIP | server-side | replaces the claude.ai download capability |

**Dependency hygiene:** `npm audit` currently reports 11 advisories, all in vitest
transitives (`tinypool`, `picomatch`, `minimatch`, `glob`, `@vitest/mocker`) — dev-only,
nothing in a shipped path. To be cleared when Phase 3 sets up CI, where a forced major
bump of the test runner is safe to validate.

## 7. Security posture

| Phase 1 finding | Resolution |
|---|---|
| **S1 / D10** no auth | Supabase Auth; every route checks `app_user.role` server-side |
| **S2** SQL by string concatenation | bound parameters (`= any($1)`); the `/^[A-Z0-9_\-]+$/` guard stays as defence in depth |
| **S3** business data embedded in a shared 1.5 MB file | data lives in Supabase behind auth; **the generated fixtures are `.gitignore`d** |
| **S4** no audit trail | `audit_event` written by triggers |
| **S5** six CDN scripts, no SRI | bundled dependencies, no runtime CDN |
| **S6** `esc()` covers only `& < > "` | React escapes by default; no `document.write` |
| **S7** browser-local state as the record | Supabase is the record |

Secrets: the service-role key and the `ledsone` DSN exist **only** as server-side Vercel
environment variables. Never `NEXT_PUBLIC_*`, never in client code, never in this
repository. Nothing in Phase 2 printed or committed a credential.

## 8. Deliberately excluded

- **No write path to `ledsone`.** Ever. The warehouse-33 rename goes to the data owner.
- **No rule changes.** Q2, Q4, Q5, Q6, Q8, Q9 are decided by the business, then
  implemented. The policies default to legacy behaviour so nothing changed in Phase 2.
- **No months-of-stock auto-cut** unless Q5 says keep it; `allowInReports` is `false`.
- **No "Other Packlist"** until someone confirms it is used.
- **No DE unit split** — rule 6 says one Germany unit.
- **No realtime, no collaborative editing, no new analytics.** PDF §9 asks for shared
  visibility, not a collaborative editor.
- **No deployment.** Out of scope until explicitly approved.

## Limitations

1. **Nothing was deployed and no Vercel or Supabase resource was created.** This document
   is a design; every path in §5 is unimplemented.
2. **I3 is unanswered** — whether Vercel's egress can reach `169.58.91.229:5432`. If it
   cannot, §5's `/api/stock/refresh` needs a bridge inside the LEDSone network instead,
   and **nothing else in this design changes**.
3. **Network latency to the replica is unmeasured.** The 21.6–119.9 ms figures are
   server-side execution only.
4. **Pooling is proposed, not benchmarked** — depends on I2 (connection limits).
5. **Browser rendering performance is unmeasured.** Phase 2 ran in jsdom, not Chrome.
6. **Bulk PO is designed from the PDF's prose**, with no sample to validate against.
