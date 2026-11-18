# Phase 2 — Business Decisions Required

| | |
|---|---|
| **Purpose** | Each decision below changes what the software *decides*, not how it is built. All are isolated in `src/domain/policy/policies.ts` with every option executable |
| **Status** | 6 unresolved: **Q1, Q2, Q5, Q6, Q8, Q9**. Two of them (Q2, Q9) block Phase 7 |
| **How to decide** | Every option is implemented and tested, so each can be demonstrated against the real 517-line PO before anyone commits |
| **Owner needed** | Vendor operations lead (@Rosanthan Francis) |
| **Next step** | One short session on Q2 and Q9; the rest can follow during Phase 3–4 |

`unresolvedDecisionIds()` returns the live list, so the UI can show a banner rather than
implying the rules are settled.

---

## How a decision gets finalised

```ts
// src/domain/policy/policies.ts
export const PACK_THRESHOLD_POLICY: PackThresholdPolicy = {
  status: "UNRESOLVED",        // -> "APPROVED"
  mode: "pieces",              // -> the agreed reading
  legacyMode: "pieces",        // never changes: what the old dashboard did
  question: "...",
};
```

Two fields exist on purpose. `mode` is what the software does; `legacyMode` records what
the old dashboard did, so "what does it do today?" and "what should it do?" can never be
conflated. **No policy may be flipped to `APPROVED` without written sign-off.**

---

## BLOCKING

### Q2 — Is the 50-unit threshold measured in pieces or in equivalent packs?

**The PDF says both.** Rule 4: packs "use the single SKU's stock in pieces **divided by
the pack size**". Rule 5: the first warehouse where the main product has "at least
**50 pieces**". The dashboard implements rule 5.

**Demonstrated on the brief's own example** — SKU `ABC2PK`, base stock 60 pieces, limit 50:

| Reading | Computation | Routing |
|---|---|---|
| `pieces` (current) | 60 ≥ 50 | **ships from F2&F3** |
| `equivalent-packs` | ⌊60/2⌋ = 30; 30 < 50 | **Low stock (<50)** — does not ship |

They agree when stock is plentiful (120 pieces of a 2-pack = 60 packs) and diverge near
the limit. Under the packs reading a partial pack is floored, so 101 pieces of a 2-pack
is 50 packs (ships) and 99 pieces is 49 (does not).

**Measured impact on the real 517-line PO** (pipeline run twice, assignments diffed):

| Measure | `pieces` (current) | `equivalent-packs` |
|---|---|---|
| Lines whose routing changes | — | **17 of 517 (3.3%)** |
| Approved lines | 414 | **406** (−8) |
| Total Send Qty | 1,366 | **1,348** (−18 units) |

Where those 17 lines move:

| Change | Lines |
|---|---|
| `Unit 3` → `Low stock (<50)` — stops shipping | 6 |
| `F2&F3` → `Low stock (<50)` — stops shipping | 2 |
| `F2&F3` → `Unit 3` — ships from a different unit | 4 |
| `Unit 3` → `Unit 4` | 3 |
| `Unit 3` → `F2&F3` | 2 |

So the packs reading would stop **8 lines (18 units) shipping** on this PO and move
another 9 between units. Not catastrophic, but not cosmetic either — and it would recur
every week. For context, 1,028 of the mapping's components are packs (465 `2PK`,
297 `3PK`, 131 `5PK`, 135 `APK`); under the packs reading a `5PK` needs 250 pieces to
clear 50 packs.

**Recommendation: `pieces`, i.e. keep current behaviour** — but only because it is what
operators have been working with and what rule 5 states in plain words. If the intent was
really "50 sellable packs", say so and the one-line change is ready. **Do not let this be
settled by default.**

> Decide: `pieces` ☐  ·  `equivalent-packs` ☐  ·  does `APK` (=10) differ? ☐

### Q9 — How does the £30.00 per-FC minimum apply to a EUR purchase order?

Rule 8 sets **£30.00**. The dashboard compares a bare number and never reads
`Currency code`. **The PO supplied with this phase is 100% EUR**, shipping to Polish FCs.

| Option | Behaviour | Needs |
|---|---|---|
| `native-currency-threshold` **(current)** | compares EUR values against the number 30 | nothing — but it is not a verified rule, and the UI says "£" |
| `per-currency-threshold` **(recommended)** | a separate, approved EUR figure | **the EUR figure from the business** |
| `convert-to-gbp` | £30 converted into the PO's currency | a **sourced** rate, a refresh policy and a rounding rule |

Implemented safeguards: the default returns `isUnverifiedForCurrency: true` with an
explanation containing "NOT a verified business rule";`per-currency-threshold` **throws**
for an unconfigured currency; `convert-to-gbp` **throws rather than invent a rate**; and a
single Amazon FC carrying lines in two currencies is **refused outright** rather than
compared to either threshold.

On the supplied PO both FCs (EUR 243.18 and 268.98) clear 30 under any reading, so this
sample does not expose it — but €30 is roughly £26 and the rule is undefined.

**Recommendation: `per-currency-threshold`.** It keeps an FX service out of the critical
path of a cut decision and keeps a past decision reproducible after the fact — which
matters, because a cut decides what does not ship.

> Decide: mode ☐  ·  EUR minimum = ______  ·  if converting, rate source = ______

---

## NON-BLOCKING

### Q1 — What uniquely identifies a PO line?

PDF §4.3 keys manual quantity and warehouse on "PO + ASIN". Verified: unique across all
530 available lines, but **only because no PO spans more than one Amazon FC** (0 of 27).
A synthetic multi-FC PO collides immediately; `batch + rowOrdinal` does not.

**Already resolved in code** — `mode: "batch-row-ordinal"` is safe under either answer, so
this does not block Phase 3. The question still matters for one reason: **should the UI
warn when one PO contains the same ASIN twice?** If that cannot happen, no warning is
needed; if it can, operators should see it.

> Decide: can one PO contain the same ASIN twice? yes ☐ no ☐ unknown ☐

### Q5 — Keep or remove the months-of-stock auto-cut?

An undocumented feature that automatically reduces Send Qty to
`min(Expected, ⌊(total stock − months × 30-day sales) / pack size⌋)` and stamps
`"Cut (MOS / stock)"`. It contradicts rule 1, §1 and acceptance criterion 2. It defaults
to **off**, is bypassed by a manual warehouse choice, and draws from a shared pool, so its
output is **order-dependent** — two operators could get different cuts from the same PO.

Currently **excluded** from the pipeline entirely; `allowInReports` is hard-wired `false`.

> Decide: remove ☐  ·  keep as a labelled, off-by-default planning aid that can never
> change an approved report ☐  ·  something else ☐

### Q6 — Is available stock `quantity`, or `quantity − reserved_quantity`?

The PDF names only "quantity" and the dashboard uses only `quantity`. Verified immaterial:
reserved is **301 of 3,192,225** UK units (0.009%), on 73 of 28,496 rows. Low stakes, but
it should be a stated rule rather than an accident.

> Decide: `quantity` ☐  ·  `quantity − reserved_quantity` ☐

### Q8 — May an operator send **more** than Expected Quantity?

The dashboard clamps upward (`min(Expected, entered)`); rule 1 only forbids automatic cuts
*downward*. The PDF's worked example (Expected 51, operator keeps 51) does not test it.
Both behaviours are implemented and tested.

> Decide: clamp to Expected ☐  ·  allow above Expected ☐

### Q3 — `10PK`: real pack size, or a mapping typo?

`STCD4845SL10PK` and `STRF50IYE10PK` parse to pack size **0**. Verified latent: neither
the parsed base nor the full SKU exists in `inventory.products`, so nothing is
mis-reported today. Since `APK` already means 10, these look like typos.

> Decide: correct the sheet to `APK` ☐  ·  support two-digit pack sizes in the parser ☐

### Q4 — Must the Unit 18 fallback check combo parts?

Rule 5 says "If only Unit 18 qualifies, ship from F2&F3" and is silent about combos. The
dashboard checks only the main product there, so a combo can reach F2&F3 with a component
that has **no stock anywhere**. Both modes are implemented (`legacy-skip`, `check-parts`).

The Phase 2 brief asserts the PDF requires all components to be checked; the PDF's text
does not actually say so on this path, so it is offered as a correction rather than
applied silently.

> Decide: check parts at Unit 18 ☐  ·  check at F2&F3 ☐  ·  keep current behaviour ☐

---

## Wording questions (no operational effect)

1. **Zeroing the only line in an FC.** Rule 1 says Send Qty 0 → `"Cut (manual)"`; rule 8
   cuts the now-zero-value FC. The original yields `"Cut (low value)"`. The line is
   excluded and ships nothing either way — only the operator-facing reason differs.
2. **Transfer column 6** is labelled `"Quantity Requested"` but carries **Send Qty**.
   §8's preamble ("All reports use Send Qty") says the value is right and the label is
   misleading. Preserved verbatim; renaming it is a one-line change once confirmed.
3. **Packlist address split** happens at the *first* comma, so
   `"MAN1 - Altrincham, Manchester, Manchester"` gives line2 `"Manchester, Manchester"`.
4. **Bulk SKU grouping direction** is **descending**; rule 10 says "grouped by SKU"
   without specifying.
5. **"Other Packlist"** is a seventh report that appears nowhere in the PDF. Confirm
   whether it is in use before Phase 3 ports or drops it.

---

## Limitations

- Every option here is executable, but **no option has been chosen**. The defaults
  reproduce the existing dashboard so that extraction changed nothing; a default is not
  an endorsement.
- Q2 and Q9 cannot be answered from the documents or the data — they need the business.
- The Q2 impact figures are measured on **one** PO (517 lines, 21 Oct 2026 stock
  snapshot). A different week's stock would shift the count; the shape of the effect
  — a few percent of lines, mostly losing F2&F3/Unit 3 eligibility — should hold.
