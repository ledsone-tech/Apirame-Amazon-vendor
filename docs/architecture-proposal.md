# Architecture Proposal

| | |
|---|---|
| **Source** | Requirements PDF §9; the audit in `existing-feature-audit.md`; live schema in `evidence/08_live_db_verification.md` |
| **Status** | Proposal for review. **Not approved, not started** |
| **Blocked by** | Q11 (where a backend may run, and what it may connect to) — nothing here can be built until that is answered |
| **Next step** | Review §2 (the migration decision) and §7 (what is deliberately excluded), then approve or amend |

---

## 1. The decision that drives everything

The existing dashboard is a **claude.ai Artifact**, not a web application. Two of its capabilities come
from the claude.ai runtime and exist nowhere else:

| capability | mechanism | call sites |
|---|---|---|
| Live stock | `window.claude.use("mcp")` → `mcp.callTool("Ledsone MCP","execute_sql_ledsone",…)` | 2 |
| File download | `window._dls.save({filename, data})` | 12 |

The code states the consequence itself: *"Live stock works only on the claude.ai page (this copy shows
saved stock)."* A copy opened from disk shows stock snapshots from 21 Oct / 13 Oct 2026 and can download
nothing at all.

That makes three of the PDF's requirements structurally unreachable without a server, not merely unbuilt:

- **§9 shared data** — "stored centrally so every user sees the same state". There is no server to store it on.
- **§9 access** — "behind a login". There is no server to authenticate against.
- **§10 criterion 5** — "visible to another user". Follows from the first.

So a backend is not a preference. It is the requirement.

---

## 2. Migrate incrementally, do not rewrite

**Recommendation: incremental migration. Port the business logic function-by-function; replace only the
shell around it.**

The brief asks explicitly whether the existing HTML can be migrated rather than rewritten. It can, and it
should, for a reason that is specific rather than general: **the file's value is concentrated in a small
amount of dense, correct, hard-won business logic**, and that logic is already isolated in pure functions.

| asset | lines | why it must survive |
|---|---|---|
| `mainComp()` | 3 | Rule 3 exactly |
| `stockInfo()` branch cascade | ~12 | The whole of rule 5 in one expression |
| `isSpecial()` | 1 | Verified against 3,033 real components, 0 misses |
| `bcBits()` + `EL`/`EPAR`/`ER`/`EG` | ~40 | Correct hand-rolled EAN-13, incl. UPC-12 → GTIN-13 promotion |
| `BC{}` geometry | 1 | Measured from the real sample PDF; 60.5 × 27.1 mm to 0.1 mm |
| New Format row-height bands | 1 | Matches the PDF's four bands exactly |
| `whMap()` | ~8 | One numbering source feeding every consumer |
| `fcSummary()` ordering | ~30 | Value checked *after* stock, with `FCCUT` temporarily cleared — subtle and correct |
| ZIP filename pattern | ~6 | Reproduces the PDF's worked example character for character |

Rewriting from the PDF alone would lose all of it and re-earn the same bugs. The PDF does not specify,
for instance, that the value check runs after the stock check with cuts suspended — the code does, and
it is right.

**What makes migration safe:** these functions are pure. `mainComp`, `stockOf`, `isSpecial`, `bcBits`,
`whMap`, `plRows`, `trRows`, `nfRows`, `bcRows`, `boxSumData` take data and return data. They touch the
DOM only through `$("…").value` reads of filter state, which is mechanical to parameterise.

**What must be replaced wholesale:** the `localStorage` layer (13+ keys, audit **D4**), the
`window.claude.*` runtime calls, and the render functions that build HTML by string concatenation.

### Migration order

```
Phase 2  extract the pure logic into a TS package, under test, against the real 517-line PO
         ├─ characterisation tests first: pin today's behaviour before changing anything
         └─ this package is then shared by frontend and backend, one implementation
Phase 3  new React shell around the extracted logic; still localStorage; still no server
         └─ at this point the app is standalone — downloads work via Blob, no claude.ai needed
Phase 5  backend + database; swap the localStorage adapter for an API adapter behind one interface
Phase 6  backend owns the inventory read; the browser never holds DB credentials
```

Each step leaves a working dashboard. There is no flag day.

---

## 3. Proposed stack

Matches the stack suggested in the brief; the notes say why each choice is right *here*.

| layer | choice | rationale for this project |
|---|---|---|
| Frontend | **React + TypeScript + Vite + Tailwind** | 517 rows × 17 columns with live filtering needs virtualised tables; TS types are what prevent the `PO\|ASIN` class of key bug recurring |
| Shared logic | **one TypeScript package**, no framework deps | The warehouse rules must not exist twice. Frontend previews, backend validates, both import the same module |
| Backend | **Python FastAPI** | Matches existing LEDSone tooling; Pydantic gives request/response validation for free |
| Database | **PostgreSQL**, its own database — **never** `ledsone` | `ledsone` is a read-only replica. Writing dashboard state there would violate §9 |
| Inventory read | **read-only connection to `ledsone`**, bound parameters | Replaces the browser's MCP call; see §5 |
| Reports | CSV (`csv`), XLSX (`openpyxl`), PDF (`reportlab`), ZIP (`zipfile`) — **server-side** | Reproducible, auditable, identical for every user; removes the `window._dls` dependency |
| Auth | internal SSO / OIDC, session cookie | §9. Provider is Q11 |

**Why reports move to the server.** Today a report is whatever the operator's browser produced from
whatever was in their `localStorage` — unreproducible, and the PDF's acceptance criteria are about
counts matching. Generating from the approved server-side dataset makes a report a function of recorded
state, so "why did Tuesday's packlist have 94 lines?" is answerable.

---

## 4. Modules

### Frontend

```
src/
  app/            shell, routing, market + PO-type context, theme (light/dark/auto)
  features/
    upload/       PO / mapping / box-details upload, parse preview, line-count assertion
    editLineSheet/  summary cards, raw-line table, warehouse value check + Keep/Cut
    wholeMapping/   mapping table, inline edits, add-missing-mapping, quick filters
    stockCheck/     per-line stock, warehouse select, Send Qty, unit + report sub-navs
    reports/        report preview, per-unit downloads, ZIP
  lib/
    vendor-rules/   <- the shared package: mapping, combo, pack, warehouse, £min, WH numbering
    api/            typed client
    table/          virtualised table, filter composition (AND), column show/hide, sort
```

### Backend

```
app/
  api/        /batches /lines /decisions /mappings /boxes /stock /reports /settings
  services/
    ingest        parse CSV/XLSX, persist every line verbatim with its ordinal
    mapping       ASIN -> Correct SKU with overrides layered on
    inventory     read-only ledsone queries, bound params, cached per refresh
    allocation    the shared rules, applied server-side as the authority
    reports       Packlist, Transfer, Barcode, New Format, Box Summary, ZIP
  db/         SQLAlchemy models + Alembic migrations
  auth/       OIDC, session, role checks
```

---

## 5. Inventory access — replacing the MCP call

The browser's current query, reformatted:

```sql
select string_agg(upper(p.sku)||':'||coalesce(u5,0)||':'||coalesce(u3,0)||':'
                  ||coalesce(u4,0)||':'||coalesce(u18,0), ',') as d
from (select s.inventory,
             sum(case when s.warehouse=33 then s.quantity end) u5,
             sum(case when s.warehouse=1  then s.quantity end) u3,
             sum(case when s.warehouse=8  then s.quantity end) u4,
             sum(case when s.warehouse=6  then s.quantity end) u18
      from inventory.physical_product_stock s group by 1) t
join inventory.products p on p.id = t.inventory
where upper(p.sku) in ('SKU1','SKU2',…)        -- string-concatenated
```

It is correct and read-only. Three changes on the way to the backend:

1. **Bind the SKU list.** Today it is concatenated. The `needSkus()` whitelist `/^[A-Z0-9_\-]+$/`
   genuinely blocks injection — all 328 real components pass it, quotes and semicolons cannot — but the
   input originates in an operator-uploaded spreadsheet, and a whitelist is the wrong last line of defence.
   Use `= any(:skus)`.
2. **Grouping is safe as-is.** `(inventory, warehouse)` is UNIQUE (`evidence/08` §2), so the
   `sum(case when …)` pivot cannot double-count. Keep it; the uniqueness is now documented.
3. **No foreign keys exist** on these tables. The `join … on p.id = t.inventory` can silently drop
   orphan stock rows. The backend should count what it dropped and surface it rather than lose it quietly.

**Connection:** a dedicated read-only role on `ledsone`, `SELECT` on exactly the five tables, nothing
else. Enforce it at the database, not in application code. The dashboard must never hold a credential
that *can* write inventory.

**Caching:** refresh on upload, on market/PO-type change, and on the Refresh button — the PDF's three
triggers, no more. Store the fetch timestamp with the data and render it; the PDF requires the stock date
on screen, and `evidence/08` §5 shows why an as-at date matters (vendor sales is ~14 days stale).

---

## 6. Data flow

```
Operator uploads PO (CSV/XLSX)
        │
        ▼
POST /batches ──> ingest: parse, persist EVERY line verbatim + ordinal  ──> po_batch, po_line
        │                  (never normalise, never dedupe, never reorder)
        ▼
GET /batches/{id}/lines ──> mapping: ASIN -> Correct SKU + overrides
        │                   inventory: read-only ledsone, cached, as-at stamped
        │                   allocation: rules 3,4,5,6 -> suggested warehouse
        │                               rule 1       -> Send Qty = Expected Quantity
        │                               rule 8       -> per-FC value, cut suggestion
        │                               rule 9       -> WH numbers over non-cut FCs
        ▼
Operator decides ──> PUT /decisions  (manual qty, manual warehouse, Keep/Cut)
        │            persisted centrally, visible to every user  [§10 criterion 5]
        ▼
GET /reports/{unit}?format=… ──> one approved dataset -> 5 reports + ZIP
                                 single "approved line" predicate, reused by all of them
```

**The one invariant that protects the acceptance criteria:** there is exactly one definition of an
approved line —

> has a Correct SKU **and** resolves to the selected unit **and** Send Qty > 0 **and** its Amazon FC is
> not cut

— and all five reports derive from it. The existing code already achieves this through a single
`unitLines()` call, which is why rule 11 holds there by construction rather than by luck. That property
must be carried over deliberately, not rediscovered.

---

## 7. What this proposal deliberately excludes

Stated so that scope creep is visible rather than silent:

- **No write path to `ledsone`.** Ever. The warehouse-33 rename (PDF §11) goes to the data owner, not
  through this dashboard.
- **No change to the warehouse rules.** Phase 2 pins current behaviour with characterisation tests
  *before* anything moves. The ambiguities (Q2, Q4, Q9) are resolved by the business, then implemented —
  not fixed on the way past.
- **No months-of-stock auto-cut** unless Q5 says keep it. It contradicts rule 1 and §10.
- **No "Other Packlist"** unless someone confirms it is in use (audit §3.7). It is not in the PDF.
- **No DE unit split.** Rule 6 says one Germany unit. PDF §11 asks whether to split it later; until
  answered, one unit.
- **No new reports, no new analytics, no dashboards.** The six outputs in §8 are the deliverable.

---

## 8. Risks this architecture carries

| risk | mitigation |
|---|---|
| Rewriting instead of porting loses the subtle correct behaviour | Characterisation tests in Phase 2 *before* extraction; the 517-line PO is the fixture |
| Rules drift between frontend preview and backend authority | One shared TS package. The backend is authoritative; the frontend only previews |
| Backend has no approved home (Q11) | Phases 2–4 are deliberately server-free, so work proceeds while Q11 is settled |
| `ledsone` replica lag or outage | Cache last-good stock with its as-at stamp; never silently substitute a stale figure for a live one |
| Operators lose today's localStorage decisions at cutover | Phase 5 ships a one-time import of existing `localStorage` keys; do not strand a day of manual work |
| No bill-of-materials in `ledsone` (`evidence/08` §7) | `Correct SKU` string-splitting stays the method; Q7 asks whether an authoritative BoM exists elsewhere |

---

## Limitations

- **Q11 is unanswered**, so hosting, the identity provider, and whether the backend may hold direct
  Postgres credentials or must go through MCP are all open. §3 and §5 assume direct read-only Postgres;
  if MCP is mandatory, the `inventory` service changes and nothing else does.
- **No Bulk PO sample exists**, so the Bulk-specific flows in §6 are designed from the PDF's prose
  (rule 10) and not validated against real data.
- **The §8 reference files were not supplied**, so report layout fidelity cannot be asserted — only
  that the code matches the PDF's description.
- This document proposes; it does not implement. No code has been written and no system changed.
