# LEDSone Amazon Vendor PO Dashboard

A working React + TypeScript dashboard that turns an Amazon Vendor Central
"Edit Line Items" purchase order into the files the warehouse needs: Packlist,
Warehouse Transfer, Barcode labels, New Format picking sheet, Box Summary and a ZIP.

**Status: the system runs.** 323 tests pass, both TypeScript projects typecheck clean,
the production bundle builds, and the Supabase migrations are validated against a real
PostgreSQL cluster. Nothing is deployed and no remote database has been touched.

```bash
npm install
npm run seed         # sample data, so the dashboard opens with 517 PO lines
npm run fixtures     # test fixtures from the source dashboard (read-only)
node tools/record-baseline.mjs
npm run dev          # http://localhost:5174
```

---

## What works today

| Capability | State |
|---|---|
| Upload a PO (CSV or XLSX), shown exactly as received | ✅ incl. encoding detection and multi-sheet warnings |
| Edit Line Sheet — summary cards, raw lines, filters, column show/hide, sort, export | ✅ |
| Warehouse value check with Keep/Cut per Amazon FC | ✅ |
| Whole Mapping — inline edit, add missing mapping, multi-search, 4 quick filters | ✅ corrections are a non-destructive override layer |
| Stock Check — per-line stock, warehouse override, Send Qty, unit + report sub-navs | ✅ |
| Combo, pack and WCB/CL/CNP SKU rules; UK 4-warehouse priority; DE single unit | ✅ provably identical to the original dashboard |
| All six reports + ZIP, downloaded from the browser | ✅ no claude.ai runtime needed |
| Light / dark / auto theme | ✅ |
| Live stock from the Ledsone database | ⏳ UI ready; calls `/api/stock/refresh`. **Blocked on infrastructure item I3** |
| Central shared state, login, audit trail | ⏳ schema written and validated; not deployed |

**Sample data:** on first run the app loads the same datasets the original dashboard
had embedded (517 PO lines, 5,750 mapping rows, 1,401 box details, 341 stock SKUs), so
it opens with something on screen. Your own uploads replace it permanently. Seeding is
best-effort and never blocks the UI.

**Interim stock path:** until the server function exists, Stock Check imports a stock
extract from a file or a paste. A snapshot is never presented as live — the as-at label
and `isLive` flag are carried through and displayed.

**Design:** ported from `vendor_dashboard (37).html` — teal `#0F5C63` primary, amber
`#B9790C` for manual/edited values, red `#B3261E` for out-of-stock and cut, Barlow
fonts, pill sub-tabs, and the unit colours (F2&F3 teal, Unit 3 blue, Unit 4 amber).
Tabs are deep-linkable: `#edit`, `#map`, `#stock`.

---

## Layout

```
src/domain/          the shared business rules — no DOM, React, Supabase or MCP
  po/ mapping/ inventory/ warehouse/ decisions/ reports/ policy/
src/legacy/          jsdom harness that runs the ORIGINAL dashboard, for comparison
app/                 the React application (Vite)
  src/state/         store, file ingestion, downloads
  src/components/    the three tabs + virtualised table + stock loader
  src/reports/       the six report generators
supabase/
  migrations/        schema + RLS (DRAFT — not applied anywhere)
  verify/run.sh      applies them to a throwaway local cluster and checks them
tests/
  characterisation/  pins the ORIGINAL dashboard's behaviour
  integration/       proves the TypeScript reproduces it exactly
  business-rules/    asserts what the requirements PDF requires
  app/               mounts the real React app and the real report files
  performance/       benchmarks (separate config)
docs/                analysis, architecture, open questions, roadmap
evidence/            raw outputs behind every claim in docs/
```

`src/domain` is the asset. Both the browser (for instant preview) and, later, the
server (as the authority) import the same module, so a rule cannot drift between them.

---

## Commands

| Command | Does |
|---|---|
| `npm run dev` | dev server on :5174 |
| `npm run build` | production bundle (354 kB initial, 110 kB gzipped) |
| `npm test` | 323 tests, 4 marked NOT RUN |
| `npm run coverage` | suite + domain coverage (99.4% statements) |
| `npm run test:perf` | benchmarks, legacy vs extracted |
| `npm run typecheck` / `typecheck:app` | strict, `noUncheckedIndexedAccess` |
| `npm run seed` | regenerate the app's sample data from the source HTML |
| `npm run fixtures` | regenerate test fixtures from the source HTML |
| `bash supabase/verify/run.sh` | validate the migrations locally |

---

## Why it can be trusted

The original `vendor_dashboard (37).html` holds business logic that is correct in ways
the requirements PDF never states. Rather than rewrite it, Phase 2 built a harness that
**executes the original in jsdom** and recorded what it does; the TypeScript is then
asserted to reproduce it:

| Compared over the real 517-line PO | Result |
|---|---|
| Warehouse assignment, all 517 lines | identical |
| Send Qty, stock columns, tooltips, Stock SKU labels | identical |
| Packlist and Transfer rows, 3 units | **byte-identical** |
| New Format rows and totals | identical incl. separators |
| Barcode labels — 1,366 of them | identical count, order and content |
| EAN-13 bit strings, all 297 External IDs | identical |
| Per-FC values and Keep/Cut, all 17 FCs | identical |

That suite caught three real bugs in the new code, including a `×` (U+00D7) pack
separator the port had turned into an ASCII `x` — a silent change to an
operator-facing column.

Rule 11 is enforced by construction: all five reports derive from one
`isApprovedLine()` predicate, and tests assert
`unit lines = Packlist = Transfer = New Format` and `labels = Σ Send Qty` for every unit.

---

## Unconfirmed business rules

Six questions in the requirements are unanswered or self-contradictory. Every option is
implemented and tested; **none has been chosen**, and the defaults reproduce the
existing dashboard so nothing changed silently. The app shows a banner while any remain.

| | Question | Impact |
|---|---|---|
| **Q2** | Is the 50-unit threshold in **pieces** or **equivalent packs**? The PDF says both | **measured: 17 of 517 lines reroute; 8 lines / 18 units stop shipping** |
| **Q9** | How does the **£30** minimum apply to a **EUR** PO? The supplied PO is 100% EUR | undefined; conversion refuses to invent a rate |
| Q1 | Can one PO contain the same ASIN twice? | already handled safely by `batch + rowOrdinal` |
| Q5 | Keep or drop the undocumented months-of-stock auto-cut? | excluded from the pipeline; cannot reach a report |
| Q6 | Is available stock `quantity` or `quantity − reserved`? | 0.009% of UK stock |
| Q8 | May Send Qty exceed Expected Quantity? | currently clamped |

Details and the decision sheet: [`docs/phase2-business-decisions.md`](docs/phase2-business-decisions.md).

---

## Documentation

**Start here:** [`docs/phase2-business-decisions.md`](docs/phase2-business-decisions.md) ·
[`docs/phase3-implementation-plan.md`](docs/phase3-implementation-plan.md)

| Analysis | Architecture |
|---|---|
| [requirements-analysis](docs/requirements-analysis.md) | [vercel-supabase-architecture](docs/vercel-supabase-architecture.md) |
| [existing-feature-audit](docs/existing-feature-audit.md) | [supabase-database-design](docs/supabase-database-design.md) |
| [phase2-function-inventory](docs/phase2-function-inventory.md) | [supabase-rls-plan](docs/supabase-rls-plan.md) |
| [phase2-characterisation-results](docs/phase2-characterisation-results.md) | [mcp-integration-plan](docs/mcp-integration-plan.md) |
| [phase2-defect-verification](docs/phase2-defect-verification.md) | [development-roadmap](docs/development-roadmap.md) |
| [phase2-performance-results](docs/phase2-performance-results.md) | [open-questions](docs/open-questions.md) |

Nine evidence files in `evidence/` hold the raw output behind every claim, including
the live read-only database verification and the schema constraint checks.

---

## Known limits

1. **Live stock is not wired to the database.** The MCP route the original used is not
   reachable from a hosted app; the replacement is a server function blocked on
   **I3** (can Vercel reach `169.58.91.229:5432`?). The UI already calls it.
2. **Nothing is deployed**, no Supabase project exists, and the migrations are drafts —
   validated locally, never applied remotely.
3. **No login yet.** Schema and RLS are written; Supabase Auth is Phase 3 step 6.
4. **A4 print fidelity is unverified** — it needs a real Chrome print, and the
   reference artefacts named in the PDF (`Barcode.pdf`, the New Format samples, the
   Packlist sample) were never supplied. 4 tests are marked NOT RUN for this reason.
5. **No Bulk PO sample exists** anywhere in the supplied material, so rule 10, the
   merged units and per-warehouse splitting are covered by synthetic tests only.
6. **DE is rule-tested, not run end to end** — the DE mapping (487 rows) and stock
   snapshot (314 SKUs) exist, but no DE PO is available beyond the 13-line EUR sample.
7. **Dev-dependency advisories:** `npm audit` reports issues in vitest transitives.
   Dev-only, nothing in a shipped path; to be cleared when CI is set up.

Inventory access is strictly read-only and the dashboard never writes stock — verified
at the database: `INSERT`/`UPDATE` privileges on `inventory.*` are `false` for the role
in use.
