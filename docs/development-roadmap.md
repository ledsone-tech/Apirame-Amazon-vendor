# Development Roadmap

| | |
|---|---|
| **Source** | The ten phases named in the Phase 1 brief, scoped against the audit findings and the requirements PDF |
| **Status** | Proposal for review. **Phase 1 complete; Phase 2 not started and must not start until the blocking questions are answered** |
| **Blocked by** | Q1 and Q2 block Phase 2. Q9 blocks Phase 7. Q11 blocks Phases 5 and 6 |
| **Next step** | The single recommended next task is at the end of this document |

Phase 1 is complete. Everything below is a plan, not work in progress.

---

## Critical path

```
Phase 1  Discovery                      ████ DONE
Phase 2  Parser + rules extraction      ──── blocked by Q1, Q2
Phase 3  Dashboard UI                   ──── needs Phase 2; needs the page-6 wireframe
Phase 4  Mapping + SKU logic            ──── folded into Phase 2's shared package
Phase 5  Backend + persistence          ──── blocked by Q11       <-- unblocks criterion 5
Phase 6  Live inventory                 ──── needs Phase 5
Phase 7  Warehouse rules + controls     ──── blocked by Q9
Phase 8  Reports                        ──── needs Phase 7
Phase 9  Auth + multi-user              ──── blocked by Q11
Phase 10 Integration + production       ──── needs all
```

Phases 2–4 are deliberately **server-free**, so real work proceeds while Q11 is settled.

---

## Phase 1 — Discovery and requirements verification · **COMPLETE**

**Delivered:** this document set, plus 8 evidence files. The PDF's 11 business rules mapped to code with
line references; 10 defects identified with evidence; the live `ledsone` schema verified read-only rather
than assumed from the spreadsheet; both PO samples analysed; 11 open questions raised.

**Key outcomes that change the plan:** the existing dashboard is a claude.ai Artifact with no backend
(so §9's shared data and login are structurally unreachable, not merely unbuilt); PO + ASIN is unique in
all available data but only because one PO covers one FC; the pack-threshold rule is self-contradictory
in the PDF; the £30 rule has no currency handling and the supplied PO is EUR.

---

## Phase 2 — PO parser and original data preservation

**Blocked by Q1** (row identity) and **Q2** (pack threshold).

| | |
|---|---|
| **Tasks** | Characterisation tests that pin today's behaviour against the 517-line PO **before touching anything**; extract `mainComp`, `stockOf`, `isSpecial`, `stockInfo`, `whMap`, `fcSummary`, `plRows`, `trRows`, `nfRows`, `bcRows`, `bcBits`, `boxSumData` into a shared TypeScript package; parameterise their DOM reads; CSV + XLSX parser preserving every value as text; batch + row-ordinal identity |
| **Deliverables** | `lib/vendor-rules` under test; parser with a line-count assertion; a fixture set from the real PO |
| **Dependencies** | Q1, Q2 answered |
| **Risks** | Extraction silently changes behaviour — this is *the* risk of the whole project. Mitigated by writing the characterisation tests first and requiring byte-identical report output |
| **Acceptance** | 517 lines in → 517 lines out, every value identical. Every extracted function produces output identical to the current file for the full fixture. `node --check`-clean, typed, zero DOM references |
| **Testing** | Golden-file tests: run the current dashboard's logic over the fixture, snapshot the output, assert the extracted package reproduces it exactly |

**Note:** do not "fix" **D2** (pack division) or **D3** (`10PK`) here. Pin the current behaviour, then
change it in Phase 7 once Q2 and Q3 are answered. Mixing extraction with behaviour change makes a
regression impossible to attribute.

---

## Phase 3 — Dashboard UI

| | |
|---|---|
| **Tasks** | React + TS + Vite + Tailwind shell; header (market, PO type, theme, upload); three tabs with market-carrying labels; virtualised tables; AND-composed filters; column show/hide; sort; Excel/CSV export; light/dark/auto |
| **Deliverables** | A standalone dashboard — **no claude.ai dependency**; downloads via Blob, replacing `window._dls` |
| **Dependencies** | Phase 2. **The page-6 wireframe must be reviewed by eye** — it is the only picture of the intended Stock Check layout and was not machine-readable |
| **Risks** | Losing UI detail that is not in the PDF. Mitigate by screenshotting the current dashboard side by side |
| **Acceptance** | Three tabs, all §6 filters, all §5 summary cards; 517 × 17 filters and switches tabs without noticeable delay; works offline from disk |
| **Testing** | Component tests for filter composition; a performance budget test at 517 lines × 5,750 mapping rows (see **D9** — fix the `imgCands` O(n×m) walk here) |

---

## Phase 4 — Mapping and SKU logic

Largely delivered by Phase 2's shared package; this phase is the UI and edge cases around it.

| | |
|---|---|
| **Tasks** | Mapping table with inline edit (✎, Undo); add-mapping for PO ASINs not in mapping; comma-separated multi-search; four quick filters; box-size editing; the image precedence chain (mapping → box details → `ledsone`) |
| **Deliverables** | Whole Mapping tab; override layer kept separate from the uploaded sheet |
| **Dependencies** | Phase 2 |
| **Risks** | Re-uploading a mapping sheet discards operator corrections. Mitigate with the separate override layer (`database-design-proposal.md` §3.3) |
| **Acceptance** | Combos split on `+`; main = LS → WC → first; packs parsed; WCB/CL/CNP treated as own SKUs; unmapped ASINs listed; corrections survive a mapping re-upload |
| **Testing** | Unit tests per edge case in `testing-strategy.md` §3 — including the two `10PK` SKUs and the `" R"` / `" O"` / `" D"` suffixes seen on real `Listings SKU` values |

---

## Phase 5 — Backend and centralized persistence · **unblocks acceptance criterion 5**

**Blocked by Q11.** This is the phase that closes the PDF's own acknowledged gap.

| | |
|---|---|
| **Tasks** | FastAPI service; the schema in `database-design-proposal.md`; Alembic migrations; endpoints for batches, lines, decisions, mappings, boxes, settings; audit events; the `localStorage` importer |
| **Deliverables** | Shared state across users; the audit trail; one-time migration of existing operator decisions |
| **Dependencies** | Q11; Phase 2 (the shared package becomes the server-side authority) |
| **Risks** | Stranding operator work at cutover — `vd-wh-ovr` / `vd-qty-ovr` / `vd-fcv` cannot be attributed to a batch automatically (defects **D1**, **D7**), so budget operator review time, do not import blind |
| **Acceptance** | Criterion 5 passes: a manual warehouse or quantity survives a reload **and is visible to another user**. Keep/Cut is scoped to the PO file. Every decision has an author and a timestamp |
| **Testing** | Integration tests for concurrent edits by two users; a migration test over a real `localStorage` dump; an assertion that no code path can write to `ledsone` |

---

## Phase 6 — Live inventory integration

| | |
|---|---|
| **Tasks** | Read-only `ledsone` connection with a `SELECT`-only role on exactly five tables; port the stock query with **bound parameters** (`= any(:skus)`); refresh on upload / market change / Refresh button; `fetched_at` stamped and displayed; cache last-good with its as-at date; count and surface rows dropped by the un-FK'd join |
| **Deliverables** | Live stock server-side; the browser never holds a DB credential |
| **Dependencies** | Phase 5; Q11 (direct Postgres vs MCP) |
| **Risks** | Replica lag or outage silently presented as live data. Mitigate by never substituting a cached figure without labelling it |
| **Acceptance** | Stock matches a direct query for a sampled SKU set; the stock date is on screen; **a write attempt against `ledsone` fails at the database**; Q6 (`reserved_quantity`) implemented as ruled |
| **Testing** | A privilege test asserting `INSERT`/`UPDATE` on `ledsone` is refused; the `upper(sku)` collision check from `evidence/08` §5 as a recurring data check |

---

## Phase 7 — Warehouse selection and operator controls

**Blocked by Q9** (currency). Also where Q2, Q3, Q4, Q5, Q6, Q8 land.

| | |
|---|---|
| **Tasks** | Rules 5–9 as the server-side authority; per-line warehouse select and Send Qty; Auto restore; Keep/Cut per FC scoped to the batch; configurable stock limit and £ minimum; WH numbering; **per-currency thresholds**; implement the Q2 ruling; fix **D5** (Unit 18 parts check) per Q4; decide **D6** (MOS auto-cut) per Q5 |
| **Deliverables** | Allocation engine; operator controls; one definition of an "approved line" |
| **Dependencies** | Q2, Q3, Q4, Q5, Q6, Q8, Q9 |
| **Risks** | Implementing an ambiguous rule one way and discovering the business meant the other. Mitigate by not starting until Q2 and Q9 are answered in writing |
| **Acceptance** | Criterion 4 passes. **The PDF's worked example passes verbatim:** PO 5SXTWU4K, `WCB1BM+RPR44WH`, Expected 51, F2&F3 holds 39, operator keeps F2&F3, **Send Qty stays 51**. £30.00 exactly is kept. Cut FCs are excluded everywhere and skip WH numbers |
| **Testing** | A rule-by-rule table test; the £30 boundary pinned at 29.99 / 30.00 / 30.01; a test asserting nothing reduces Send Qty without operator action |

---

## Phase 8 — Report generation

| | |
|---|---|
| **Tasks** | Server-side Packlist CSV, Transfer CSV, Barcode PDF (3×9, 60.5×27.1 mm, EAN-13, one label per unit, "1 / 25"), New Format A4 (MM/DD/YYYY, row-height bands, red separators, 120 px Box No), Box Summary, ZIP with `WH01_BHX4` folders; the PDF's filename patterns; all reports from the one approved dataset |
| **Deliverables** | Six outputs, reproducible from recorded state |
| **Dependencies** | Phase 7. **The §8 reference files must be obtained** — New Format Unit 3/Unit 5 PDFs, Barcode.pdf, Box Summary screenshot, Packlist CSV sample. Layout fidelity cannot be asserted without them |
| **Risks** | Barcode geometry drift on a different PDF library. Mitigate by porting `BC{}` verbatim and diffing against the sample |
| **Acceptance** | Criteria 3, 6 and 8 pass. Unit count = Packlist = Transfer = New Format; Barcode labels = Σ Send Qty; Box Summary is SKU-grouped **and the UI says so**; filenames match §8 exactly; A4 prints correctly from Chrome |
| **Testing** | Count-equality assertions across all four chain reports for every unit and both PO types; a byte-diff of the Packlist against the sample; a visual diff of the Barcode PDF; a manual Chrome print test |

---

## Phase 9 — Authentication and multi-user support

**Blocked by Q11** (identity provider).

| | |
|---|---|
| **Tasks** | OIDC/SSO login; session cookies; the three roles from §2 (owner / ops / warehouse-viewer); per-user settings; surface the author of each decision; SRI on the CDN libraries (**S5**); widen `esc()` to cover `'` (**S6**) |
| **Deliverables** | Internal-only access; attributable decisions |
| **Dependencies** | Phase 5; Q11 |
| **Risks** | Over-building authorization. §2 implies three roles; do not invent more |
| **Acceptance** | No unauthenticated access to any route or report. A warehouse viewer cannot change quantities. Every decision shows who made it and when |
| **Testing** | Route-level authorization tests per role; a session expiry test |

---

## Phase 10 — Integration testing and production readiness

| | |
|---|---|
| **Tasks** | End-to-end runs for UK Weekly, UK Bulk, DE Weekly, DE Bulk; the §10 acceptance criteria as an automated suite; performance validation; print validation; operator UAT with a real PO; runbook; backup and restore; monitoring |
| **Deliverables** | A signed-off production system |
| **Dependencies** | All phases. **A real Bulk PO file is required** — none exists in any supplied material, so every Bulk rule is currently unexercised |
| **Risks** | Bulk PO behaviour has never been tested against real data, including the **D1** collision risk, which a multi-FC Bulk PO would expose immediately |
| **Acceptance** | All eight §10 criteria pass automatically; 500-line PO with 6,000-row mapping performs; New Format and Barcode print correctly on A4; operator sign-off |
| **Testing** | Full regression; a two-operator concurrency test; a deliberate multi-FC-per-PO fixture to prove the row-identity fix |

---

## Cross-cutting risks

| risk | severity | mitigation |
|---|---|---|
| Ambiguous rules implemented by guesswork | **HIGH** | Q1, Q2, Q9 answered in writing before the phases that depend on them. This is the main reason Phase 1 stops here |
| Losing correct behaviour during extraction | **HIGH** | Characterisation tests first; byte-identical report output required |
| No Bulk PO sample | **HIGH** | Request one now; it gates meaningful Phase 10 sign-off and is the only way to test **D1** |
| No §8 reference artefacts | MEDIUM | Request them; Phase 8 fidelity is unverifiable without them |
| Q11 unanswered stalls Phases 5, 6, 9 | MEDIUM | Phases 2–4 are server-free by design |
| `ledsone` replica lag | MEDIUM | Cache last-good with an as-at label; never present stale as live |
| Scope creep into analytics | LOW | `architecture-proposal.md` §7 lists exclusions explicitly |

---

## Single recommended next development task

**Obtain written answers to Q1, Q2, Q9 and Q11 — then, as the first code written, build the Phase 2
characterisation test harness over the embedded 517-line PO.**

Why this and nothing else:

- **Q2 and Q9 change what the software decides**, not how it is built. Q2 (pack threshold: pieces or
  packs) alters warehouse routing for a large share of lines — the mapping holds 465 `2PK`, 297 `3PK`,
  131 `5PK` and 135 `APK` components. Q9 (currency) determines whether a EUR PO is cut at €30 or at a
  £30 equivalent. Writing allocation code before these are settled means writing it twice.
- **Q1 fixes a primary key.** Changing it later means migrating live operator decisions that, by
  construction, cannot be attributed to a batch.
- **Q11 decides whether a backend can exist at all**, and three requirements depend on it.
- **The characterisation harness is the safety net for everything after it.** The real asset in
  `vendor_dashboard (37).html` is logic that is correct in ways the PDF never states — the value check
  running after the stock check with cuts suspended, the label geometry measured from a real sample, the
  UPC-12 → GTIN-13 promotion. A golden-file harness over the 517-line PO is what makes it safe to move
  that logic without silently losing it.

Everything needed for the harness is in hand: the PO fixture, the mapping, the box details, two stock
snapshots, and a validated re-indent of the source at `evidence/06_vendor_dashboard37_code_only.js`.

**Do not begin Phase 2 implementation until this analysis has been reviewed and approved.**
