# Phase 3 — Implementation Plan

| | |
|---|---|
| **Status** | Plan. **Phase 3 has not started and must not start until this and the Phase 2 results are reviewed** |
| **Foundation** | The characterisation harness exists and passes (276 tests), and the shared rules are proven equivalent to the original over all 517 lines. That is the safety net every step below relies on |
| **Hard blockers** | **Q2** and **Q9** (business) block step 10. **I3** (infrastructure) blocks steps 8–9 |
| **Principle** | Every step leaves a working dashboard. No flag day, no rewrite |

---

## Critical path

```
 1 Stabilise the domain package         ── ready now
 2 React shell + standalone downloads   ── needs 1
 3 Edit Line Sheet                      ── needs 2
 4 Whole Mapping                        ── needs 2
 5 Stock Check                          ── needs 2
 6 Supabase Auth                        ── needs 2; needs an identity provider decision
 7 Centralised persistence              ── needs 6          <- unblocks criterion 5
 8 Server-side inventory read           ── needs 7; BLOCKED by I3
 9 Server-side reports                  ── needs 8
10 Apply the business rulings           ── BLOCKED by Q2, Q9
11 End-to-end verification + UAT        ── needs all
12 Production deployment (separate approval)
```

Steps 1–5 need no server, so real work proceeds while I3 and the identity provider are settled.

---

## Step 1 — Stabilise and package the domain

**Ready to start.**

| | |
|---|---|
| Tasks | Extract `src/domain/**` into a workspace package `@vendor/rules` with no DOM/React/Supabase imports; **port `decode()`** (character-encoding sniffing), the one piece of ingestion logic Phase 2 left behind; add the XLSX path server-side; publish the public API |
| Deliverables | `@vendor/rules` consumed by both the app and the functions; the 276 tests move with it |
| Dependencies | none |
| Risks | Extraction drift. **Mitigated:** the equivalence suite must keep passing unchanged — it compares against the original dashboard, not against our own snapshot |
| Acceptance | `npm test` 276/276; `npm run typecheck` clean; equivalence suite byte-identical; a Windows-1252 PO parses identically to its UTF-8 twin |
| Testing | Existing suites, plus encoding fixtures |

**Do not** fix D2, D3, D5 or D6 here. They are pinned deliberately and change in step 10.

## Step 2 — React shell, and cut the claude.ai dependency

| | |
|---|---|
| Tasks | Vite + React + TS + Tailwind; header (market, PO type, theme, upload); three tabs with market-carrying labels; virtualised table; AND-composed filters; column show/hide; sort; **downloads via `Blob`**, replacing `window._dls`; the unresolved-decisions banner from `unresolvedDecisionIds()` |
| Deliverables | A **standalone** dashboard that works from any host, with no claude.ai runtime |
| Dependencies | Step 1. **The page-6 Stock Check wireframe must be reviewed by eye** — it is the only picture of the intended layout and was not machine-readable |
| Risks | Losing UI detail that is not in the PDF. Mitigate by screenshotting the original side by side |
| Acceptance | All §6 filters; all §5 summary cards; 517 × 17 filters and switches tabs without noticeable delay; every report downloads without claude.ai |
| Testing | Component tests for filter composition; a render benchmark against the Phase 2 figures |

## Steps 3–5 — Preserve the three tabs

Each tab is a separate step so each can ship and be reviewed alone.

| Step | Tab | Must preserve | Acceptance |
|---|---|---|---|
| 3 | **Edit Line Sheet** | lines exactly as uploaded, stable FC sort, summary cards, FC value-check table with Keep/Cut, Excel/CSV export | 517 lines, same values; the value table matches `summariseFcValues()` |
| 4 | **Whole Mapping** | inline edit (✎, Undo), add-missing-mapping, comma-separated multi-search, four quick filters, box-size edit, image precedence chain | overrides survive a mapping re-upload (already tested in `MappingIndex`) |
| 5 | **Stock Check** | per-line stock, warehouse select, Send Qty, unit sub-nav with line counts, report sub-nav, Out-of-stock and Box Summary views | a unit's button count equals its Packlist count; the Box Summary says it is SKU-grouped |

Shared risk across 3–5: re-deriving behaviour by eye instead of using the proven rules.
Mitigation: these tabs render `ResolvedBatch`; they contain **no** business logic.

## Step 6 — Supabase Auth

**Needs an identity-provider decision.**

| | |
|---|---|
| Tasks | Supabase Auth; `app_user` provisioning (owner-only invite); three roles from PDF §2; server-side role checks on every route; session handling |
| Deliverables | Internal-only access; decisions attributable to a person |
| Risks | Over-building authorization. §2 implies three roles — do not invent more |
| Acceptance | No unauthenticated access to any route or report; a `warehouse` user cannot change quantities; a staff member with no profile row reads nothing and sees a clear message, not a blank screen |
| Testing | Per-route, per-role authorization tests; RLS tests asserting direct client writes **fail** |

## Step 7 — Centralised persistence · unblocks acceptance criterion 5

| | |
|---|---|
| Tasks | Apply the `supabase-database-design.md` schema; migrations; the API routes; `audit_event` triggers; optimistic concurrency via `version`; the `localStorage` importer |
| Deliverables | Shared state across users; a full audit trail |
| Risks | **Stranding operator work.** `vd-wh-ovr`, `vd-qty-ovr` and `vd-fcv.ovr` cannot be attributed to a batch automatically (defects D1, D7) — budget operator review, do **not** import blind |
| Acceptance | **Criterion 5 passes**: a manual warehouse or quantity survives a reload *and* is visible to another user. Keep/Cut is scoped to the PO file. Every decision has an author and a timestamp. Re-uploading the same file does not create a second batch |
| Testing | Two-session concurrency test; a migration test over a real `localStorage` dump; **a test asserting no code path can write to `ledsone`** |

## Step 8 — Server-side inventory read

**BLOCKED by I3** (can a Vercel function reach `169.58.91.229:5432`?).

| | |
|---|---|
| Tasks | Dedicated read-only role (I1); the **bound-parameter** query; the **two-pass** SKU match (exact-case fast path, then case-insensitive for the 23 non-upper-case and 17 padded products); connection pooling (I2); refresh on upload / market change / Refresh button; `fetched_at` stamped and displayed; count and surface rows dropped by the un-FK'd join |
| Deliverables | Live stock server-side; the browser never holds a DB credential |
| Risks | Replica lag or outage presented as live. Mitigate: serve the last good snapshot, labelled; **never** substitute an empty stock table, which would read as "No stock" and silently stop lines shipping |
| Acceptance | Stock matches a direct query for a sampled SKU set; the stock date is on screen; a write attempt against `ledsone` is **refused by the database**; "No stock record" and "Stock not loaded" stay distinct |
| Testing | A privilege test; the `upper(sku)` collision check as a recurring data check; a two-pass test proving the 40 odd-cased products resolve |

## Step 9 — Server-side report generation

| | |
|---|---|
| Tasks | Packlist CSV, Transfer CSV, Barcode PDF (3×9, 60.5 × 27.1 mm, EAN-13, one label per unit, "1 / 25"), New Format A4 (MM/DD/YYYY, row-height bands, red separators, 120 px Box No), Box Summary, ZIP with `WH01_BHX4` folders; PDF §8 filenames; `report_run` with `policy_snapshot` |
| Deliverables | Six outputs, reproducible from recorded state |
| Dependencies | Step 8. **The §8 reference artefacts must be obtained** — New Format Unit 3/Unit 5 PDFs, `Barcode.pdf`, the Box Summary screenshot, the Packlist CSV sample. Visual fidelity is unverifiable without them |
| Risks | Barcode geometry drifting on a different PDF library. Mitigate: `BARCODE_LAYOUT` is ported verbatim and asserted in mm; diff against the sample once supplied |
| Acceptance | Criteria 3, 6, 8 pass. Row counts equal across Packlist/Transfer/New Format; labels = Σ Send Qty; filenames match §8 exactly; A4 prints correctly from Chrome |
| Testing | Count-equality per unit and PO type; byte-diff against the samples; a **real Chrome print** — the four Phase 2 NOT RUN tests become runnable here |

## Step 10 — Apply the business rulings

**BLOCKED by Q2 and Q9.**

| | |
|---|---|
| Tasks | Set `PACK_THRESHOLD_POLICY` (Q2); set `MINIMUM_VALUE_POLICY` + the EUR figure or rate source (Q9); decide `unit18ComboParts` (Q4); decide the MOS feature (Q5); `reserved_quantity` (Q6); the manual-quantity clamp (Q8); flip each `status` to `APPROVED` |
| Deliverables | Policies approved and recorded; the banner cleared |
| Risks | Implementing an ambiguous rule one way and discovering the business meant the other. **Mitigated:** both readings are already implemented and tested, and the Q2 impact is measured — 17 of 517 lines (3.3%), 8 lines / 18 units stop shipping under the packs reading |
| Acceptance | Each policy `APPROVED` with a written decision recorded; the equivalence suite is **expected to change** for any flipped policy, and the diff is reviewed line by line |
| Testing | Re-run the Q2 impact diff and have the business confirm the 17 changed lines are correct |

## Step 11 — End-to-end verification and UAT

| | |
|---|---|
| Tasks | UK Weekly, UK Bulk, DE Weekly, DE Bulk end to end; the eight §10 criteria as an automated suite; performance validation; print validation; operator UAT on a real PO; runbook; backup/restore; monitoring |
| Dependencies | All steps. **A real Bulk PO file is required** — none exists anywhere in the supplied material, so every rule-10 behaviour and the D1 multi-FC collision risk are currently untested against reality |
| Acceptance | All eight §10 criteria pass automatically; 500 lines × 6,000 mapping rows performs; New Format and Barcode print correctly on A4; operator sign-off |
| Testing | Full regression; a deliberate multi-FC-per-PO fixture proving the identity fix; the PDF's worked example (already a passing test) re-run end to end |

## Step 12 — Production deployment

**Requires separate, explicit approval.** Not part of Phase 3's scope.

Pre-conditions: steps 1–11 complete; I1–I3 resolved; all six policies `APPROVED`; the
dev-dependency advisories cleared in CI; a rollback plan; the `localStorage` migration
rehearsed with an operator.

---

## Risk register

| Risk | Severity | Mitigation |
|---|---|---|
| **No Bulk PO sample** | **HIGH** | Request one now. It gates step 11 and is the only way to test D1's collision case |
| I3 unanswered | HIGH | Steps 1–7 need no `ledsone` access; if Vercel cannot reach the replica, a bridge inside the LEDSone network is the fallback and nothing else changes |
| Q2 / Q9 unanswered | HIGH | Both readings implemented; impact measured. Do not start step 10 without written answers |
| No §8 reference artefacts | MEDIUM | Request them; step 9 fidelity is otherwise unverifiable |
| Stranding operator decisions at cutover | MEDIUM | Step 7's importer plus operator review |
| Rules drifting between client and server | MEDIUM | One package, imported by both; the server is authoritative |
| Replica lag presented as live | MEDIUM | `fetched_at` + `is_live`, always displayed |
| Scope creep | LOW | `vercel-supabase-architecture.md` §8 lists exclusions explicitly |

---

## Single recommended next implementation task

**Step 1: extract `src/domain/**` into the `@vendor/rules` workspace package, and port
`decode()` — the character-encoding sniffing — as the one piece of ingestion logic Phase 2
did not carry over.**

Why this and nothing else:

- **It is unblocked.** Everything else waits on a business ruling (Q2, Q9), an
  infrastructure answer (I3), an identity-provider decision, or a missing file.
- **It is the dependency for steps 2–9.** Nothing can import the rules until they are a
  package rather than a folder.
- **It is verifiable the moment it is done.** The equivalence suite compares against the
  *original dashboard*, not against our own snapshot, so a packaging mistake fails loudly.
- **`decode()` is a real gap, not busywork.** The original sniffs character encoding
  before parsing; the TypeScript parser assumes UTF-8. A Windows-1252 vendor export would
  mangle non-ASCII titles and FC names today — and `"MAN1 - Altrincham, Manchester"`-style
  address text goes straight onto the Packlist.

Everything step 1 needs is in hand: the fixtures, the golden baseline, 276 passing tests
and a validated re-indent of the original source.

**In parallel, and costing no engineering time, request:** a real Bulk PO file; the §8
reference artefacts; written answers to Q2 and Q9; and answers to I1–I3.

---

## Limitations

1. **This is a plan.** No Phase 3 code exists.
2. Steps 8–9 assume a direct read-only Postgres connection from Vercel. If I3 says no,
   those steps gain a bridge component; the rest is unaffected.
3. **Bulk PO and DE end-to-end are designed from the PDF's prose**, not validated against
   real data. Both are called out in step 11 rather than assumed to work.
4. Step 10 will **deliberately change behaviour**. The equivalence suite is expected to
   fail for any flipped policy, and that diff is the review artefact — not a regression.
