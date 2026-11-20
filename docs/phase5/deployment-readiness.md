# Phase 5F — Deployment Readiness Report

**Date:** 2026-11-20 · **Branch:** `phase5-vendor-bi` (39 commits) ·
**Deployed:** nothing · **Remote databases touched:** none

---

## 1. Verdict

**READY TO DEPLOY TO A NON-PRODUCTION TARGET. NOT READY FOR PRODUCTION SIGN-OFF.**

Everything that can be verified without a deployment has been. What cannot be verified
without one has not, and that is the entire remaining risk — not a long tail of small
unknowns, but a single step that unblocks the rest.

Per brief §20, **production deployment requires your separate approval** and is not
requested by this document.

| Gate | State |
|---|---|
| Tests | **735 pass**, 4 skipped (A4 print — reference artefacts never supplied) |
| Typecheck | clean, both projects, `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` |
| Build | production bundle builds; sample datasets stripped from `dist/` |
| Migrations | `0001`–`0007` apply to a throwaway cluster; **16 constraint checks pass** |
| Security audit | **50 static checks pass** |
| Performance | measured at 2.2× real volume; heaviest operation 34 ms |
| Business-rule regression | all Phase 2 characterisation tests still green |
| **End-to-end run** | **NOT DONE — no Supabase credentials in this environment** |

---

## 2. What the test suite actually proves

| Suite | Tests | Proves |
|---|---|---|
| `characterisation/` | 63 | the original dashboard's behaviour is unchanged |
| `business-rules/` | 287 | every documented rule, including all Phase 5 domains |
| `integration/` | 36 | the TypeScript reproduces the legacy engine, and **the replica's own figures** |
| `server/` | 96 | adapters bind parameters, page correctly, fail closed |
| `app/` | 144 | screens render the right thing, and **exports carry their caveats** |
| `deployment/` | 80 | signatures, data exposure, **the security audit** |
| `performance/` | separate | no accidental O(n²) at real volume |

The integration figure is the one worth noting: Phase 5 numbers are checked against
**real October 2026 rows from the replica**, not fixtures.

---

## 3. Environment required

Every one is **server-side only** except the two `VITE_` values, which are compiled into
the browser bundle and are safe there by design.

| Variable | Used by | Notes |
|---|---|---|
| `SUPABASE_URL` | all API routes | |
| `SUPABASE_ANON_KEY` | `auth.ts` | verifies the caller's JWT; public by design |
| `SUPABASE_SERVICE_ROLE_KEY` | all API routes | **bypasses RLS** — server only, never in a bundle |
| `VITE_SUPABASE_URL` | browser | |
| `VITE_SUPABASE_ANON_KEY` | browser | |
| `INVENTORY_DATABASE_URL` | `db.ts` | read-only replica DSN |
| `INVENTORY_DB_CA` | `db.ts` | **PEM of the replica's self-signed certificate.** Without it the connection **refuses to open** — it fails closed rather than falling back to an unauthenticated channel |
| `INVENTORY_DB_SERVERNAME` | `db.ts` | the SAN name to verify against, since the DSN names an IP |
| `CRON_SECRET` | `stock/daily`, `vendor/sync` | scheduler authentication |

`INVENTORY_DB_TLS_INSECURE` exists as a local-development escape hatch. **It must not be
set on any deployment** — with it on, the connection cannot distinguish the real server
from an interceptor. The audit asserts it is opt-in and that it warns loudly.

---

## 4. Deployment sequence

Run in this order. Steps 1–3 need approval; 4 onwards are verification.

1. **Apply migrations `0005`, `0006`, `0007`** to the Supabase project.
   `0007` replaces `mapping_resolved` — confirm `CHECK 13` passes afterwards, because
   that view's `security_invoker` setting is the difference between RLS applying and the
   whole mapping sheet being readable with the public anon key.
2. **Set the environment variables** above. Confirm `INVENTORY_DB_CA` is present, since
   its absence is a hard failure rather than a degraded mode.
3. **Deploy the branch to a preview**, not production.
4. **Run the vendor sync once, by hand**, as an operator:
   `GET /api/vendor/sync` with an operator bearer token.
5. **Verify the first ingest** (§5).
6. **Run it a second time** and confirm it is a no-op (§5).
7. Only then consider enabling the 06:00 cron and promoting.

---

## 5. First-run verification — what to actually check

The sync returns a JSON body per grain. These are the checks that would catch a real
problem, with the figures measured on the replica on 2026-11-20 so a mismatch is visible:

| Check | Expected |
|---|---|
| `results[].read` for MONTH | ~19,125 on a first run (full history from 2023-09-01) |
| `results[].read` for DAY | ~60,673 on a first run (2026-08-16 onward) |
| `excludedPeriodTotals` | **38 for MONTH, 93 for DAY** — non-zero is the point; zero means the sentinel rows were not recognised |
| `rejected` | 0 expected; anything else appears in `data_quality_issue` with a reason |
| `status` | `succeeded`, or `partial` if rows were rejected |
| `window.mode` | `backfill` on the first run, `incremental` after |

**Then reconcile one month against the replica directly.** For October 2026, MONTH grain:

```sql
select sum(shipped_units), round(sum(shipped_revenue), 2), sum(customer_returns)
from order_management.amazon_vendor_sales
where report_period = 'MONTH' and start_date = '2026-10-01' and is_period_total = false;
-- 8271 | 83703.87 | 428
```

The Sales Analytics screen for that month must show the same three figures. **If it shows
16,542 units and £167,407.72, the `is_period_total` rows were ingested** — the totals row
restates the whole month, so the error doubles everything exactly and looks plausible.

**Idempotency:** run the sync a second time. `rows_written` will be similar (it upserts),
but the October figures must not change. The primary key is the source's verified-unique
grain, so a repeat cannot double-count — this confirms it in the real database.

---

## 6. Rollback

| Scenario | Action |
|---|---|
| Sync writes wrong figures | Disable the cron. The BI screens read `vendor_sales_period` only; the PO workflow is untouched and keeps working. |
| A migration misbehaves | `0005`–`0007` are **additive**. Dropping the new tables restores the Phase 4 schema exactly. The one non-additive change is `mapping_resolved`, whose previous definition is in `0003` — re-applying it plus `0004` restores the earlier view. |
| Replica load becomes a problem | Disable `/api/vendor/sync` and `/api/vendor/fbm-opportunities`; these are the only Phase 5 routes that touch LEDSone. |
| Anything worse | Redeploy `main`. Phase 5 adds no column to an existing table and changes no existing business rule. |

---

## 7. Risks at deployment

| Risk | Likelihood | Mitigation |
|---|---|---|
| `INVENTORY_DB_CA` missing or wrong | medium | Fails closed with a clear message; stock and FBM screens degrade, nothing silently wrong |
| First backfill exceeds the function timeout | low | `maxDuration: 300`; MONTH is ~19k rows and pages at 5,000. If hit, narrow the window and re-run — it upserts |
| Replica load from the FBM endpoint | medium | Heaviest query in Phase 5; capped at 20,000 rows with a statement timeout. Consider caching it like vendor sales if used often |
| No mapping sheet or stock snapshot loaded | medium | No Sales and Stock Availability say so explicitly rather than rendering zeros |
| Cron fires before the first manual run | low | Harmless — the job is idempotent and backfills from coverage |

---

## 8. What cannot be verified before deploying

Stated plainly, because it is the whole of §1's reservation:

1. That the deployed function can **reach the replica** at `169.58.91.229:5432` from
   Vercel's network. This has never been proven — it was Phase 4's open item **I3**.
2. That the first real sync writes what the reconciliation above expects.
3. That RLS behaves as intended for a real `anon` key against the real project.
   `tests/remote/` has the pattern; it needs credentials.
4. A4 print fidelity (4 skipped tests) — needs reference artefacts that were never
   supplied.
5. Browser checks against live data.

**Nothing in this list is a known defect.** They are unproven assertions, which is a
different thing, and each is cheap to settle once a preview exists.

---

## 9. Recommendation

Deploy to a **preview** with the environment above, run §4 and §5, and bring back the
sync's JSON body plus the October reconciliation. That single run converts most of §8
into evidence, and it is the only remaining blocker to a production decision.

Two business answers would turn built-but-silent features on at the same time:
**P5-Q5** (alert thresholds — Modules 3 and 6 raise nothing until one exists) and
**P5-Q2** (Balance Price — Module 7 has a schema and an approval path, and no screen).
