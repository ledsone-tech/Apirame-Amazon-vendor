# Open Questions — blockers and clarifications

| | |
|---|---|
| **Source** | Requirements PDF §11 (4 questions carried forward) + contradictions found during the Phase 1 audit |
| **Status** | Open. Q1, Q2, Q9 and Q11 **block** Phase 2; the rest can be answered during Phase 2–4 |
| **Owner needed** | Vendor operations lead (@Rosanthan Francis) for Q1–Q9; data/infra owner for Q10–Q11 |
| **Limitation** | Every question below is a case where the documented rules are silent or conflict. None is answered by guessing here |
| **Next step** | Walk Q1, Q2, Q9, Q11 in one short session before Phase 2 starts |

---

## Blocking

### Q1 — What uniquely identifies a PO line? · blocks Phase 2 and Phase 5

PDF §4.3 keys manual Send Qty and manual warehouse on **"PO + ASIN"**. The brief for this phase says
not to assume PO + ASIN is unique. Both are defensible, and the data does not settle it:

| dataset | lines | POs | Amazon FCs | PO+ASIN collisions | POs spanning >1 FC |
|---|---|---|---|---|---|
| `INIT` (embedded, UK, GBP) | 517 | 25 | 17 | 0 | **0 of 25** |
| `EditLineItems (56).csv` (DE, EUR) | 13 | 2 | 2 | 0 | **0 of 2** |

PO + ASIN is unique in all 530 lines available — but only because one PO always covers exactly one FC.
124 ASINs appear on multiple lines, always in different POs. No Bulk PO sample exists.

**Ask:** can a single PO ever contain the same ASIN twice — two FCs, two delivery windows, or two
line items at different unit costs? If yes (or if nobody can rule it out), persistence must key on
batch id + source row ordinal, with (PO, ASIN, FC, window) kept alongside as readable context.

**Recommendation:** adopt batch id + row ordinal regardless. It is strictly safer, costs nothing, and
survives a "no" answer. The expensive mistake is discovering a collision after operators have entered
a day of decisions.

### Q2 — For a pack SKU, is the 50 threshold in pieces or in packs? · blocks Phase 4 and Phase 7

The PDF says both:

- **Rule 4:** packs "use the single SKU's stock **in pieces divided by the pack size**".
- **Rule 5:** take the first warehouse where "the main product has at least **50 pieces**".

The existing code implements rule 5 — it compares raw pieces and never divides (audit **D2**).

Worked example, `X2PK`, base `X` with 60 pieces at F2&F3, threshold 50:

| reading | computation | routing |
|---|---|---|
| pieces (current behaviour) | 60 ≥ 50 | ships from F2&F3 |
| packs (rule 4) | 60 / 2 = 30 packs; 30 < 50 | **skips** F2&F3 |

This changes routing for a large share of lines — the mapping holds 465 `2PK`, 297 `3PK`, 131 `5PK`
and 135 `APK` components. There is no safe default.

**Ask:** confirm which reading is correct, and whether the answer differs for `APK` (= 10).

### Q9 — What is the £30 minimum for a EUR purchase order? · blocks Phase 7

Rule 8 sets a **£30.00** minimum per Amazon FC. The existing code compares `Σ(Send Qty × Unit Cost)`
against a plain number and **ignores `Currency code` entirely** (audit **D8**).

The PO file supplied with this brief is **100% EUR**, shipping to Polish FCs (`POZ1 - Sady`,
`WRO5 - Okmiany`). Both FCs clear 30 under either currency here — 243.18 and 268.98 — so the sample
does not expose it, but the rule is undefined. €30 is roughly £26.

| candidate reading | effect |
|---|---|
| Threshold is a bare number in the PO's own currency | DE cuts at €30; the "£" label in the UI is wrong |
| Separate per-currency thresholds (£30 / €X) | needs the EUR figure from the business |
| Convert to GBP at a rate | needs a rate source, a refresh policy, and a rounding rule |

**Ask:** which one? If conversion, where does the rate come from and how often does it refresh?

**Recommendation:** per-currency thresholds, configurable. It avoids a rate dependency and an FX
service in the critical path of a cut decision, and it keeps the decision reproducible after the fact.

### Q11 — Where may a backend run, and what may it connect to? · blocks Phase 5 and Phase 6

The current dashboard has no backend. Live stock and every file download come from claude.ai runtime
capabilities (`window.claude.use("mcp")`, `window._dls`), so both stop working the moment the file is
opened anywhere else (audit §1). Central shared storage — the PDF's largest single gap — is impossible
without a server.

**Ask:**

1. Where does the backend run — an existing LEDSone host, a VM, or a managed platform?
2. Which database holds the dashboard's own tables? A new schema in `ledsone` is **not** appropriate:
   that is a read-only replica and the dashboard must never write to it.
3. How does a backend reach inventory — direct read-only Postgres credentials against `ledsone`,
   or does it have to go through MCP?
4. Which identity provider backs the login required by §9?

---

## Non-blocking

### Q3 — `10PK`: real pack size or a data error?

Two components in the mapping end in `10PK`: `STCD4845SL10PK` and `STRF50IYE10PK`. The pack regex
captures one character, so both parse to pack size **0** (audit **D3**). Verified not currently firing —
neither the parsed base nor the full SKU exists in `inventory.products`. Since `APK` is the established
encoding for 10, these look like mapping-sheet typos.

**Ask:** should they be `APK`? If two-digit pack sizes are legitimate, the parser must change and
`APK` vs `10PK` both need to mean 10.

### Q4 — For a combo routed via the Unit 18 fallback, must the other parts be checked?

Rule 5 says "If only Unit 18 qualifies, ship from F2&F3" and says nothing about combos. The code's
Unit 18 branch tests only the main product's Unit 18 stock, skipping the combo-parts check that the
other three branches apply (audit **D5**). So a combo can be sent to F2&F3 with no check that its
other components exist at Unit 18 *or* at F2&F3.

**Ask:** should the parts check apply on this path, and should it be evaluated at Unit 18 or at F2&F3?

### Q5 — Keep, or remove, the months-of-stock auto-cut?

The file contains an undocumented months-of-stock cap that automatically reduces Send Qty to
`min(Expected, floor((total stock − months × 30-day sales) / pack size))` and marks the line
`"Cut (MOS / stock)"` (audit **D6**). It contradicts rule 1 and §10 outright. It defaults to **off**,
it is bypassed by a manual warehouse choice, and it draws from a shared per-SKU pool, which makes its
output order-dependent.

**Ask:** was this requested by anyone? Keep it as an explicitly labelled, off-by-default planning aid,
or remove it? If it stays, it must never be able to change an approved report.

### Q6 — Should available stock subtract `reserved_quantity`?

`inventory.physical_product_stock` has both `quantity` and `reserved_quantity`. The PDF names only
"quantity" and the code uses only `quantity`. Verified immaterial today: across UK warehouses
33/1/8/6, reserved is 301 units of 3,192,225 — 0.009%, on 73 of 28,496 rows (`evidence/08` §4).

**Ask:** is "available" `quantity`, or `quantity − reserved_quantity`? Low stakes now, but it should
be a stated rule rather than an accident.

### Q7 — Is there an authoritative combo bill-of-materials we should be using?

The schema catalogue says combo stock is "calculated from component stock **via GetInvStock**". That
routine does **not** exist in the `ledsone` replica, and there is no bill-of-materials table there
either — only `order_management.order_combo`, which records components as sold on past orders, not
product definitions (`evidence/08` §7).

So splitting `Correct SKU` on `+` is currently the only available method, which makes rule 3 operative.
But if an authoritative BoM exists elsewhere (`GetInvStock` in the OMS, or an `inv_product_combo`-style
table in another database), the dashboard's string-splitting could diverge from it silently.

**Ask:** does an authoritative combo definition exist, and should the dashboard reconcile against it or
continue to treat the vendor mapping sheet's `Correct SKU` as the source of truth for vendor POs?

### Q8 — May an operator send **more** than Expected Quantity?

The manual quantity path clamps upward: `Math.min(qty, +QOVR[qk]||0)`, so Send Qty can never exceed
Expected Quantity. The PDF neither permits nor forbids it. Rule 1 only guarantees the system will not
cut *downward* on its own.

**Ask:** is the upward clamp intended? The PDF's own worked example (PO 5SXTWU4K, Expected 51, operator
keeps 51) does not test it.

### Q10 — Vendor sales: UK-only filter, and a stale feed

`order_management.amazon_vendor_sales` currently holds exactly one marketplace
(`A1F83G8C2ARO7P`, amazon.co.uk), one `distributor_view` (`MANUFACTURING`), one `selling_program`
(`RETAIL`), and at most one row per ASIN per day. The dashboard's query filters on none of these, which
is harmless today and would **immediately double-count or mix markets** if DE data were added — which is
PDF open question 1 (`evidence/08` §5).

Separately, `max(end_date)` for `report_period='DAY'` is **2026-11-04**, about 14 days stale as at
2026-11-18. The field is "optional, for info", so it does not block the workflow.

**Ask:** confirm the query should pin `marketplace_id` to the selected market, and that showing an
as-at date next to the figure is sufficient treatment for the lag.

---

## Carried forward from PDF §11, with findings

| PDF question | Phase 1 finding |
|---|---|
| "Add DE vendor sales and a product category column to the database?" | **Confirmed absent.** The table holds only `A1F83G8C2ARO7P` (UK). No category column exists on `inventory.products`. See Q10 |
| "Name warehouse 33 as F2&F3 in `inventory.warehouse`" | **Still open.** Warehouse 33 is named `unit5`. The dashboard already carries a legacy migration `if(OVR[k]==="Unit 5") OVR[k]="F2&F3"`. Renaming is a one-row update in a database the dashboard must not write to — route it to the data owner |
| "Should DE be split across Duisburg / Trossingen S / Trossingen K with a priority?" | **Still open.** Today all three are summed into one "Germany" unit per rule 6, and the DE sub-tabs do not exist. If a split is wanted later, warehouse IDs 5, 7 and 10 are all confirmed present and the code's `wh:[5,7,10,-1]` array already carries them separately |
| "Store vendor PO lines and the vendor mapping in the database instead of uploads?" | **Recommended yes**, and it is a precondition for the shared-state requirement in §9. See `database-design-proposal.md`. Keep upload as the ingestion route; persist every uploaded line verbatim |
