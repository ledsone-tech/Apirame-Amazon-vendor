# Phase 4 — deployment and integration readiness

**Date:** 2026-11-19
**Branch:** `phase4-supabase-vercel`
**Baseline on entry:** 326 passed / 4 skipped, typecheck clean, build clean — the
Phase 3 report's figure, re-run and confirmed rather than assumed.

Status vocabulary: **DONE** verified by a command whose output is quoted or
reproducible · **CODE ONLY** written and unit-tested, never run against the real
dependency · **BLOCKED** cannot proceed without something outside this repository.

---

## 1. Gate summary

| # | Gate | Status |
|---|---|---|
| 1 | Baseline typecheck / tests / build | **DONE** |
| 2 | Real company data cannot be deployed | **DONE** |
| 3 | Operator control — no automatic quantity cuts | **DONE** |
| 4 | Migration drafts free of known defects | **DONE** (local cluster) |
| 5 | Vercel build settings match the real build | **DONE** |
| 6 | Read-only inventory provider | **CODE ONLY** |
| 7 | Supabase Auth + roles | **CODE ONLY** |
| 8 | Central persistence (ApiAdapter) | **NOT STARTED** |
| 9 | RLS verified on a real project | **BLOCKED** — no Supabase project |
| 10 | Protected preview deployment | **BLOCKED** — held by decision |
| 11 | Vercel → Ledsone connectivity | **BLOCKED** — open infra question |

Production readiness: **NOT READY.** Gates 8–11 are open. Nothing has been applied
to any remote database and nothing has been deployed.

---

## 2. What was found, and what it cost

### 2.1 Real company data was one build away from a public URL

`app/public/seed/*.json` holds live vendor pricing, PO volumes and warehouse stock
levels — 1.3 MB. Vite copies everything under `public/` into the output verbatim, so
`npm run build` produced `app/dist/seed/*.json`, downloadable by anyone with the URL
and no authentication.

`.gitignore` already excluded those files, so a GitHub-driven Vercel build was never
affected. The exposure was the other door: `vercel deploy` from a developer's machine
uploads the working directory, where the files do exist.

Three independent layers now, because each alone is a single point of failure:

| Layer | Stops | If bypassed |
|---|---|---|
| `.gitignore` | the files entering the repo | a GitHub build still has nothing |
| `.vercelignore` | a CLI upload carrying them | the build still strips them |
| `stripSampleSeed()` in `app/vite.config.ts` | `dist/seed/*.json` existing at all | a hand-copied `dist` is still safe |

Plus `loadSeed()` is gated on `import.meta.env.DEV`, a build-time constant, so
production cannot be talked into fetching them at runtime.

Verified: `npm run build` reports `removed 7 sample dataset(s)`, `dist/seed/` contains
only `README.md`, and the 7 source files are untouched.

### 2.2 The dashboard cut lines automatically, by default

Rule 8's per-Amazon-FC £30 minimum shipped with auto-cut **on**, so a below-minimum
FC had every one of its lines removed from all five reports without anyone choosing
to. This directly contradicted the confirmed rule that operators make the final
quantity decisions.

How visible it was: with no stock loaded, nothing is routed to a unit, so every FC's
send value is 0 and **all 17 Amazon FCs in the sample PO were cut the moment the
dashboard opened**. The existing test pinned that as `17 cut of 17` while being named
*"none cut"* — the name already described the intended rule.

`DEFAULT_SETTINGS.fcAutoCut` is now `false`. The £30 value is still calculated and
still flagged (new `BELOW MIN` badge with the shortfall in its tooltip), so the
requirement became warn-not-cut rather than warn-nothing.

**Not changed, deliberately:** the 50-piece threshold (rule 5) is warehouse
*selection* and never reduces a Send Qty; the months-of-stock cap was already off and
already barred from reports. Neither is an automatic quantity cut.

### 2.3 Three defects in the migration drafts

Found by reading `0001`/`0002`, then **proved** against a throwaway PostgreSQL 16
cluster before being fixed. None is a typo; each is two correct-looking rules
combining into a wrong outcome.

| Defect | Evidence before the fix | Consequence |
|---|---|---|
| An upload could never be withdrawn | `ERROR: po_line is append-only: DELETE is not permitted` | `0001` documents batch deletion as supported. A cascade performs real DELETEs, so the immutability trigger aborted it. A PO uploaded by mistake was permanent. |
| An operator-added ASIN was invisible | `PROBE B FAIL: the operator's added ASIN is NOT in mapping_resolved` | `FULL OUTER JOIN` with `where mb.is_current` drops override-only rows. The operator makes the correction, sees it accepted, and the ASIN stays unmapped — its line silently excluded from every report. |
| Role names did not match the design | `PROBE C FAIL: app_role is owner,ops,warehouse` | The brief specifies Admin/Operator/Viewer. Server code authorising on the approved names would match no row, failing open or closed depending on how each route happened to be written. |

Fixed in `0003`. The cascade fix uses the one clean discriminator available: a foreign
key's cascade runs *after* the parent row is gone, so an absent parent means a batch
withdrawal (allow) and a present parent means someone is deleting a single imported
line (refuse). `PROBE E` pins that second half so the fix cannot quietly become a
licence to edit history one row at a time.

Running every check file in one cluster is what caught `PROBE A` reusing another
file's source hash — worth keeping, because isolated probes pass too easily.

### 2.4 `api/**` was not typechecked

The root `tsconfig.json` excluded it. Serverless functions were therefore shipped
unchecked, which is the worst place to find a type error: a cold start in front of an
operator. Added to `include`, and it found one immediately.

---

## 3. Verified facts about the inventory replica

Re-checked by read-only `SELECT` on **2026-11-19**, not carried over from the Phase 2
report.

| Fact | Value |
|---|---|
| Role | `dbhub_readonly` |
| `SELECT` on `physical_product_stock` / `products` | **true** |
| `INSERT` / `UPDATE` / `DELETE` | **false** |
| Server | PostgreSQL 18.4, port 5432 |
| Warehouse ids 33, 1, 8, 6, 5, 7, 10 | all exist in `inventory.warehouse` |
| Ambiguous SKUs under `upper(btrim(sku))` | **0** |

Read-only is enforced by **GRANTs**, which is stronger than a read-only transaction:
the server refuses a write whatever the client sends. `src/server/db.ts` also opens
every transaction `READ ONLY`, so the two defences are independent.

### 3.1 Warehouse 33 is labelled differently in the database

| Source | Label |
|---|---|
| Approved business mapping | **F2&F3** |
| `inventory.warehouse.warehouse_name` | `unit5` |

The business mapping is authoritative. The provider reads warehouse **ids** only and
never a name, so this cannot drift. **Do not "correct" either side** — they are
describing the same physical location under two names.

### 3.2 The two-pass SKU match is necessary, not defensive

Pass 1 (exact, uses the unique index, 21.6 ms measured) genuinely misses real rows:

```
requested '3528 BLUE 5M STRIP LIGHT'  ->  pass 1: no match
                                          pass 2: '3528 blue 5m Strip light' (1 candidate)
```

23 products are not upper-case and 17 carry whitespace padding. Pass 2 runs over the
**misses only**, because case-folding as the predicate for everything costs 5–18×
more.

Where a fold is ambiguous the SKU is **reported, not resolved** — attaching a quantity
to the wrong product is worse than reporting a gap. Zero such keys exist today, but
that is a property of the data, not a guarantee.

### 3.3 Absent is not zero

A SKU with no product row is **omitted** from the table, never written as `0`. The
domain reads an absent key as "no stock record" (`resolveStock` returns `null`) and a
`0` as "genuinely out of stock". Conflating them turns *we do not know* into *do not
ship* — a quantity decision the provider has no business making.

### 3.4 The legacy SKU whitelist is not reproduced

`stockQuerySkus()` filters with `/^[A-Z0-9_\-]+$/`, the original injection guard. The
provider binds parameters instead, so the whitelist is unnecessary for safety — and it
is wrong as a filter, because real products contain spaces and lower case.

Phase 1 verified that all 328 components of the sample PO pass it, so this is a
**latent gap, not a live defect**. The app still calls `stockQuerySkus()`, so changing
that caller is a separate, deliberate step.

---

## 4. Vercel settings, confirmed against the real build

| Setting | Value | How it was confirmed |
|---|---|---|
| Root Directory | `./` | root `package.json` holds the scripts |
| Install Command | `npm install` | — |
| Build Command | `npm run build` | `vite build --config app/vite.config.ts` |
| Output Directory | `app/dist` | `app/vite.config.ts` sets `root: app`, `outDir: dist`; build writes `app/dist/index.html` |
| SPA fallback | `/((?!api/).*)` → `/index.html` | asserted by test |
| Functions | `api/stock/refresh.ts`, Node runtime | — |

The negative lookahead is not decoration. A bare catch-all returns `index.html` for
every function route, which fails as a **200 of HTML where JSON was expected** — the
worst kind of break, because nothing errors.

Vercel checks the filesystem before applying rewrites, so `/assets/*` still serves as
real files.

---

## 5. Blockers

### B1 — No Supabase project *(blocks gates 8, 9, 10)*

The Supabase connector refuses this session's sign-in. Without it: no dev project can
be created, migrations `0001`–`0003` cannot be applied, the three roles cannot be
seeded, and RLS cannot be tested against anything real.

**Needs:** the operator to run `/mcp` → "claude.ai Supabase" and authorise. Then
provisioning and verification can proceed as agreed.

### B2 — Vercel → Ledsone connectivity is unproven *(blocks gate 11)*

The DSN names a public DNS host on port 5432, so a function *may* reach it with no
change to exposure. That is unproven and must not be assumed.

What must **not** happen: opening the production port to the internet to make Vercel
work. If the host is not already reachable, the supported options are a connection
proxy, an allowlisted static egress IP, or keeping the existing import workflow.

Until then `tools/import-stock.mjs` remains the working route, and a refresh failure
leaves the imported snapshot usable rather than emptying the table.

### B3 — `xlsx` has a high-severity advisory with no upstream fix

Pre-existing, not introduced here. `npm audit --omit=dev` is otherwise clean.
`xlsx` is load-bearing for the Box Summary report, so removing it is a product
decision rather than a dependency bump.

---

## 6. Open questions still unresolved

Q1, Q2, Q5, Q6, Q8 and Q9 in `src/domain/policy/policies.ts` remain `UNRESOLVED` and
each still defaults to the original dashboard's behaviour. Phase 4 changed none of
them. The one most likely to surprise someone is **Q9**: the sample PO is 100% EUR,
and EUR 30 is compared against the bare number `30` with no conversion, which is the
legacy behaviour and not a verified business rule.

---

## 7. Commands

```bash
# Verification
npm run typecheck          # root, now including api/**
npm run typecheck:app      # the Vite app
npm test                   # 394 passed, 4 skipped
npm run build              # -> app/dist, strips dist/seed/*.json
npm run test:perf          # measurements, excluded from the default run

# Migrations against a THROWAWAY local cluster — never a remote database
bash supabase/verify/run.sh

# Local development
cp .env.example .env.local # then fill in; never commit a real value
npm run dev                # http://localhost:5174

# Refresh the stock snapshot (the working route until B2 is resolved)
node tools/import-stock.mjs <file> --market UK --at "19 Nov 2026 10:00"
```

---

## 8. Next task

Unblock **B1**. Everything in gates 8–10 follows from it, and gate 8 (central
persistence through `ApiAdapter`) is the largest remaining piece of work: until it
lands, operator decisions still live in each browser's `localStorage`, which means two
staff members do not see each other's work. That is the central promise of Phase 4 and
it is not yet met.
