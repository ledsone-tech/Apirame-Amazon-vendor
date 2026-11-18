# Phase 2 — Defect Verification (D1–D10)

| | |
|---|---|
| **Purpose** | Phase 1 read the dashboard statically and never ran it, so all ten defects were static-analysis conclusions. Phase 2 **executes** each one |
| **Status** | Complete. 10 of 10 verified. **9 CONFIRMED** (3 refined), **1 CONFIRMED BUT MITIGATED**. None refuted |
| **Evidence** | `tests/characterisation/defects.test.ts` — 25 passing, 4 NOT RUN |
| **Next step** | D2, D5 and the Q-series need business rulings; D1, D4, D7, D9, D10 are fixed by Phase 3's architecture |

---

## Summary

| # | Defect | Severity | Verdict | Fixed by |
|---|---|---|---|---|
| D1 | Manual-decision key unscoped and not structurally unique | HIGH | **CONFIRMED + REFINED** | Phase 3 schema (`batch + rowOrdinal`) |
| D2 | Pack division not applied to the threshold | HIGH | **CONFIRMED** (PDF self-contradictory) | **business ruling Q2** |
| D3 | Two-digit pack sizes parse to 0 | LOW | **CONFIRMED LATENT** | Q3 (likely a data fix) |
| D4 | All state browser-local | HIGH | **CONFIRMED** | Phase 3 Supabase |
| D5 | Unit 18 fallback skips the combo-parts check | MEDIUM | **CONFIRMED** | **business ruling Q4** |
| D6 | Undocumented months-of-stock auto-cut | HIGH | **CONFIRMED BUT MITIGATED** | **business ruling Q5** |
| D7 | Keep/Cut keyed on the FC alone | MEDIUM | **CONFIRMED** | Phase 3 schema (`batch + FC`) |
| D8 | No currency handling for a GBP threshold | HIGH for DE | **CONFIRMED** | **business ruling Q9** |
| D9 | No memoisation; O(lines × mapping) image search | MEDIUM | **CONFIRMED + QUANTIFIED** | already fixed in the TS port |
| D10 | No authentication | HIGH | **CONFIRMED** | Phase 3 Supabase Auth |

---

## D1 — Manual-decision key is unscoped and not structurally unique · CONFIRMED + REFINED

**Executed evidence**

- Every one of the 517 rows carries `row.key === PO + "|" + ASIN`, with exactly two
  segments. Nothing in the key identifies the market, the PO type or the upload.
- The PO store **is** scoped (`"vd-edit-"+MARKET`), while the decision stores are plain
  global keys (`localStorage.getItem("vd-wh-ovr")`, `…"vd-qty-ovr"`). A source scan
  confirms no market-scoped variant of either exists anywhere.
- An override set under UK/Weekly remains in the single global store after switching
  market and PO type.

**Refinement — why it has not bitten yet**

| Dataset | Lines | POs | FCs | PO+ASIN collisions | POs spanning >1 FC |
|---|---|---|---|---|---|
| UK 517-line | 517 | 25 | 17 | **0** | **0 of 25** |
| DE 13-line | 13 | 2 | 2 | **0** | **0 of 2** |

PO+ASIN is unique across all 530 available lines, but only because **one PO always
covers exactly one Amazon FC**. 124 ASINs appear on more than one line — always in
different POs — so the margin is thin.

A synthetic multi-FC PO (the same PO and ASIN at two FCs, which is what a Bulk PO is for)
**collides under PO|ASIN (2 lines → 1 key)** and does not collide under
`batch + rowOrdinal`. Two *identical* source rows also collide under
`PO+ASIN+FC+window` but not under `batch + rowOrdinal`.

**Resolution:** `LINE_IDENTITY_POLICY.mode = "batch-row-ordinal"`, which is safe under
either answer to Q1. Q1 should still be asked, because the answer decides whether the UI
should *warn* on duplicate (PO, ASIN) pairs.

---

## D2 — Pack division is not applied to the warehouse threshold · CONFIRMED

The PDF says both things:

- **rule 4** — packs "use the single SKU's stock in pieces **divided by the pack size**";
- **rule 5** — the first warehouse where the main product has "at least **50 pieces**".

**Executed evidence.** With base SKU stock of 60 pieces and a 2-pack:

```
stockInfo("TESTBASE2PK").wh === "F2&F3"     // 60 >= 50, pieces reading
                                            // packs reading: floor(60/2)=30 < 50 -> would refuse
stockInfo("TESTBASE3PK") with 60 pieces -> "F2&F3"          (20 packs)
stockInfo("TESTBASE3PK") with 49 pieces -> "Low stock (<50)" (pieces, not packs)
```

Both readings are implemented in `thresholdBasis()` and tested side by side. They
**disagree** on the brief's own example and **agree** when stock is plentiful.

**This is not a bug to fix — it is an ambiguity in the requirements.** Affects 1,028 pack
components in the real mapping (465 `2PK`, 297 `3PK`, 131 `5PK`, 135 `APK`). The policy
defaults to the legacy `"pieces"` reading so extraction changes nothing. **Blocks Phase 7.**

---

## D3 — Two-digit pack sizes parse to zero · CONFIRMED LATENT

`/^(.*?)(\d|A)PK$/` captures one character, so `STCD4845SL10PK` → base `STCD4845SL1`,
size `"0"`, and `pkN("0") === 0` (asserted).

**Why it is latent, verified:** for all four affected strings (`STCD4845SL10PK`,
`STCD4845SL1`, `STRF50IYE10PK`, `STRF50IYE1`) the stock table has no entry and
`stockOf()` returns `null`, so the line shows "No stock record" either way. Phase 1
confirmed the same against the live `inventory.products`.

**The single-character capture is correct for the common case** — `CCBC122PK` is
`CCBC12` × 2, not `CCBC1` × 22 (asserted). Since `APK` already encodes 10, the two
`10PK` entries look like mapping-sheet typos. `parsePackSuffix()` now surfaces
`anomaly: "zero-pack-size"` instead of swallowing it, and `thresholdBasis()` treats
pack size 0 as 1 so the equivalent-packs reading can never divide by zero.

---

## D4 — All state is browser-local · CONFIRMED

- Eight `localStorage` keys asserted present in the source; **no `sessionStorage`, no
  `indexedDB`**, and a real jsdom round-trip confirms per-browser persistence.
- **No `fetch` and no `XMLHttpRequest`** anywhere in the script body — asserted against
  the source text, not the runtime, so a never-taken path cannot hide a call.

Consequence unchanged: PDF acceptance criterion 5 ("visible to another user") cannot pass.

---

## D5 — The Unit 18 fallback skips the combo-parts check · CONFIRMED

```
STK = { LSMAIN: [0,0,0,60], WCOTHER: [0,0,0,0] }
stockInfo("LSMAIN+WCOTHER").wh === "F2&F3"
```

A combo is routed to **F2&F3** although `WCOTHER` has zero stock in every warehouse.
The gap is specific to this branch: with the main product at F2&F3 instead, the same
combo correctly yields `"Low stock (combo parts)"`. A single (non-combo) SKU at Unit 18
routing to F2&F3 is correct per rule 5.

Both behaviours are now selectable via `unit18ComboParts`:

| mode | result for the case above |
|---|---|
| `legacy-skip` (default) | `F2&F3` — ships |
| `check-parts` (proposed fix) | `Low stock (<50)` — **not** routed to F2&F3 |

The Phase 2 brief asserts "the official PDF requires all relevant combo components to be
checked". Rule 5's text is in fact silent about combos on this path, so the correction is
offered as configuration defaulting to legacy, pending **Q4**.

---

## D6 — Undocumented months-of-stock auto-cut · CONFIRMED BUT MITIGATED

**Mitigation, verified:** the default is `{on: false, months: 2}`, and with it off every
line routed to a unit has `Send Qty === Expected Quantity`. Out of the box, rule 1 holds.

**The defect, verified:** enabling it (`{on: true, months: 24}`) reduces total Send Qty
below the baseline and stamps `"Cut (MOS / stock)"` — a status that appears nowhere in
the PDF. It draws from a **shared per-SKU pool** (`p.left -= send * st.n`), so the result
is order-dependent. A manual warehouse choice bypasses it, sending the full PO quantity.

This contradicts PDF §1, rule 1 and acceptance criterion 2 outright.

**Isolation applied:** the feature is **not part of** `resolveBatch()`. It survives only
as `MONTHS_OF_STOCK_POLICY`, with `enabled: false` and `allowInReports: false` hard-wired
to `false`. A test demands 1,000 units against 60 pieces of stock and asserts Send Qty
stays 1,000. **Q5** decides whether it returns as a labelled planning aid or is dropped.

---

## D7 — Keep/Cut keyed on the Amazon FC alone · CONFIRMED

```
FCV = { min: 30, auto: true, ovr: { "EMA1 - Derby, England": "cut" } }
-> EMA1 is cut although its value (4,075.10) is far above the minimum
-> Object.keys(FCV.ovr) === ["EMA1 - Derby, England"]
```

Nothing in the key identifies which uploaded PO file the decision belongs to, so
yesterday's Keep/Cut silently applies to today's upload. PDF §4.3 specifies
"**PO file** + Amazon FC". Fixed by the Phase 3 schema's `fc_decision (batch_id, amazon_fc)`.

---

## D8 — No currency handling for a GBP threshold · CONFIRMED

- The supplied PO is **100% EUR**, shipping to `POZ1 - Sady` and
  `WRO5 - Okmiany, Dolnoslaskie voivodeship` (Poland, DE network) — both asserted.
- `fcSummary()`'s row shape is exactly `{fc, lines, units, send, val, low, cut}` — there
  is **no `currency` field at all**, and `low` is purely `val < FCV.min` for every row,
  whatever the currency.

Isolated behind `MINIMUM_VALUE_POLICY` with three modes. The default reproduces current
behaviour but returns `isUnverifiedForCurrency: true` and an explanation containing
"NOT a verified business rule". `per-currency-threshold` **throws** for an unconfigured
currency and `convert-to-gbp` **throws** rather than invent a rate. A mixed-currency
Amazon FC is also refused outright. **Blocks Phase 7 for DE.**

---

## D9 — No memoisation; O(lines × mapping) image search · CONFIRMED + QUANTIFIED

- `imgCands()` was proxied to count element reads: **one call reads > 5,000 mapping rows**.
- `srows()` returns a fresh array and fresh row objects on each call — nothing is memoised.

Measured at the PDF's target load (517 lines × 5,750 mapping rows):

| Scenario | legacy | TypeScript | speed-up |
|---|---|---|---|
| Image search (extrapolated to 517 lines) | **1,763 ms** | 2.07 ms | **852×** |
| New Format build, 202 rows incl. images | **675 ms** | 0.61 ms | **1,106×** |
| Packlist + barcode row prep | 19.0 ms | 0.08 ms | 238× |
| 517 ASIN → Correct SKU lookups | 1.43 ms | 0.08 ms | 17.9× |

Already fixed in the port: `MappingIndex` builds every lookup once and answers in O(1).
Full figures and the one honest regression in `phase2-performance-results.md`.

---

## D10 — No authentication · CONFIRMED

A source scan finds no match for `login`, `password`, `bearer` or `signin` anywhere in
the script body. Combined with D4 (no network calls at all), access control today is
"whoever can open the artifact". PDF §9 requires a login.

---

## 4 NOT RUN

| Test | Why |
|---|---|
| A4 print fidelity, New Format + Barcode from Chrome | needs a real browser print |
| Barcode PDF visual diff vs `Barcode.pdf` | reference artefact not supplied |
| Packlist byte-diff vs the sample Packlist CSV | reference artefact not supplied |
| Bulk PO rule 10 end-to-end | no Bulk PO sample exists |

Marked `it.skip`, so they report as skipped and can never be mistaken for passes.

---

## One addition to the Phase 1 list

**An undocumented rule interaction (new in Phase 2).** When an operator sets Send Qty 0
on the **only** line in an Amazon FC, rule 1 says the status becomes `"Cut (manual)"`
while rule 8 cuts the now-zero-value FC. The PDF does not say which wins. The original
yields `"Cut (low value)"`, because the FC status is stamped first and the line then never
reaches the manual-quantity branch; the TypeScript reproduces this.

Operationally nothing differs — the line is excluded and ships nothing either way — only
the reason shown to the operator. Recorded in `phase2-business-decisions.md` as a wording
question rather than silently "corrected".

---

## Limitations

1. **Verified against the stock snapshot, not live stock.** The 21 Oct 2026 snapshot is
   what the dashboard ships with; live `STKLIVE` behaviour differs only in the
   "No stock record" vs "Stock not loaded" wording, which is separately tested.
2. **D2, D5 and D6 are reproduced, not fixed.** That is deliberate: Phase 2's job was to
   pin behaviour, and changing it needs the business rulings in Q2, Q4 and Q5.
3. **No write was attempted against `ledsone`** to prove read-only. The evidence is
   `has_table_privilege('inventory.physical_product_stock','INSERT') = false` for the
   MCP role — a privilege check, not a failed write, because attempting a write against
   production inventory would breach the Phase 2 safety rules even if expected to fail.
