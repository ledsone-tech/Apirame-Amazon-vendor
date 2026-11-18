# MCP / Inventory Integration Plan

| | |
|---|---|
| **Question** | Can the existing LEDSone MCP be used from Vercel for read-only inventory? |
| **Answer** | **No — not the MCP itself.** It is a claude.ai-hosted connector with no public API for a third-party server. The underlying PostgreSQL replica, however, **is** reachable and already has a read-only role |
| **Status** | Investigated against the live system, read-only. 10 of the brief's 10 questions answered; 3 need the infrastructure owner |
| **Evidence** | `evidence/08_live_db_verification.md`, plus the queries quoted below |
| **Next step** | Confirm I1–I3 with the infrastructure owner before Phase 3 step 8 |

---

## 1. What the dashboard does today

```js
mcp = window.claude?.use ? await window.claude.use("mcp") : null;
if (!mcp) { REFMSG = "Live stock works only on the claude.ai page …"; return; }
const res = await mcp.callTool("Ledsone MCP", "execute_sql_ledsone", { sql });
```

This is the **claude.ai artifact runtime** brokering a call to an MCP server registered in
the user's claude.ai account. There is no HTTP endpoint, no API key and no SDK that a
Vercel function could use. The dashboard says so itself when the runtime is absent.

**Conclusion: the MCP is not an integration surface for Vercel.** It is a human-in-the-loop
tool. Phase 3 must talk to the database directly.

---

## 2. The brief's ten questions, answered

| # | Question | Answer | How established |
|---|---|---|---|
| 1 | Is the MCP accessible from Vercel? | **No.** claude.ai-brokered, no public API | source + runtime behaviour |
| 2 | Authentication mechanism? | The **claude.ai account's** connector auth. The DB role behind it is `dbhub_readonly` | `select current_user` |
| 3 | Private network required? | **No** for the DB: `inet_server_addr()` = `169.58.91.229`, port `5432`, a public IPv4 | `select inet_server_addr(), inet_server_port()` |
| 4 | Persistent connection required? | No. Short-lived queries. Serverless needs **pooling** — see §4 | plan shape |
| 5 | Expected response time? | **21.6–119.9 ms** server-side for the real 328-SKU refresh, depending on query shape | `EXPLAIN (ANALYZE, BUFFERS)` |
| 6 | Batch-query capable? | **Yes.** One query returns all 328 SKUs × 4 warehouses | measured |
| 7 | Secure secret handling? | Vercel environment variables, server-side only; never in the browser bundle | §5 |
| 8 | Rate limits / failure behaviour? | **Unknown at the DB** — needs the infra owner (**I2**). Failure handling in §6 | open |
| 9 | Freshness requirement? | PDF §9: refresh on upload, on market/PO-type change, and on a Refresh button; **show the stock date** | PDF |
| 10 | Serverless constraints? | Node runtime, TCP pooling, cold starts, no local state — §4 | — |

---

## 3. Verified facts about the inventory database

All from read-only `SELECT`s. No DDL, no DML.

| Fact | Value |
|---|---|
| Server | `169.58.91.229:5432`, **PostgreSQL 18.4** (Ubuntu) |
| Role used by the MCP | **`dbhub_readonly`** — not a superuser |
| `has_table_privilege(…,'inventory.physical_product_stock','INSERT')` | **false** |
| `has_table_privilege(…,'inventory.products','UPDATE')` | **false** |
| `has_table_privilege(…,'inventory.physical_product_stock','SELECT')` | **true** |
| `current_setting('transaction_read_only')` | `off` |
| `inventory.products` | 45,998 rows; PK `(id)`, **UNIQUE `(sku)`** |
| `inventory.physical_product_stock` | 79,618 rows; **UNIQUE `(inventory, warehouse)`** |
| Foreign keys on the five tables | **none** |

**Read-only is enforced by GRANTs, not by a read-only transaction.** That is the stronger
guarantee — a write is refused by the database regardless of what the client sends. Worth
stating precisely, because the MCP tool's "[READ-ONLY MODE]" label describes the *tool*,
whereas the privilege check describes the *server*.

No write was attempted. The privilege check is the evidence; attempting an INSERT against
production inventory would breach the Phase 2 safety rules even when expected to fail.

---

## 4. Proposed architecture: a server-side inventory service

```
Browser (React)                 Vercel Function (Node)              ledsone replica
──────────────                  ──────────────────────              ───────────────
GET /api/stock/refresh  ──────> authenticate via Supabase  ──┐
   (no credentials ever              │                        │
    reach the browser)               ├─ read SKU set from ────┘
                                     │  the batch in Supabase
                                     │
                                     ├─ pg query, BOUND params ───> SELECT only,
                                     │                               role dbhub_readonly
                                     │                               (or a new app role)
                                     ├─ write stock_snapshot ──> Supabase
                                     │  with fetched_at
   <────── snapshot + as-at ─────────┘
```

**Rules this design enforces:**

- The browser never holds a database credential. Stock arrives as data from our own API.
- The function uses a **read-only role**. Prefer a *new* role dedicated to this app
  (`vendor_dashboard_ro`) with `SELECT` on exactly the five tables, rather than reusing
  `dbhub_readonly`, so the dashboard's access can be audited and revoked independently (**I1**).
- Supabase is the **application** store. It is **not** a replacement for `ledsone`, which
  remains the authoritative stock source. Snapshots in Supabase are a cache, labelled
  with `fetched_at` and `is_live`.

**Serverless specifics**

| Concern | Handling |
|---|---|
| Connection pooling | A serverless function must not open a raw connection per invocation. Use a pooled driver, or route through a pooler. Measure before choosing. |
| Cold starts | The refresh is operator-triggered, so a few hundred ms of cold start is acceptable. Never put it on a page-load path. |
| Timeouts | Budget generously: 120 ms server-side plus network is comfortably inside any function limit, but set an explicit statement timeout so a stalled replica cannot hold the function open. |
| Egress IP | If the replica is firewalled by IP, Vercel functions do **not** have a stable egress IP by default. This is the most likely blocker — **I3**. |
| Runtime | Node, not Edge: the Edge runtime cannot open raw TCP to PostgreSQL. |

---

## 5. The query, corrected for production

The dashboard's query concatenates SKUs into SQL:

```js
"… where upper(p.sku) in (" + skus.map(x => "'" + x + "'").join(",") + ")"
```

The `needSkus()` whitelist `/^[A-Z0-9_\-]+$/` genuinely blocks injection — Phase 2
asserts all 328 real components pass it and that `A'B`, `A;B` and `A B` are rejected — but
the input originates in an operator-uploaded spreadsheet, and a whitelist is the wrong last
line of defence. Phase 3 binds parameters:

```sql
-- fast path: uses inventory_products_sku_unique (21.6 ms measured)
select p.sku, t.u5, t.u3, t.u4, t.u18
from inventory.products p
join unnest($1::text[]) w(sku) on w.sku = p.sku
join lateral (
  select sum(case when s.warehouse = $2 then s.quantity end) u5,
         sum(case when s.warehouse = $3 then s.quantity end) u3,
         sum(case when s.warehouse = $4 then s.quantity end) u4,
         sum(case when s.warehouse = $5 then s.quantity end) u18
  from inventory.physical_product_stock s
  where s.inventory = p.id and s.warehouse = any($6::int[])
) t on true;
```

Then a **second pass** for SKUs that did not match, case-insensitively — because 23
products are not upper-case and 17 carry whitespace padding, so an exact-case match alone
would silently miss up to 40 of 45,998 (0.09%). See `phase2-performance-results.md` §4 for
the three options and why case-folding in the predicate costs 5–18× more.

**Two further corrections carried over from Phase 1:**

- There are **no foreign keys**, so `join … on p.id = s.inventory` can silently drop orphan
  stock rows. The service must **count and surface** what it dropped.
- The 30-day vendor-sales query filters neither `marketplace_id` nor `distributor_view`
  nor `selling_program`. Verified harmless today (the table holds exactly one of each,
  UK only, ≤1 row per ASIN per day) but it would break the moment DE data is added, which
  is PDF open question 1. Pin the marketplace explicitly.

---

## 6. Failure behaviour

| Failure | Behaviour |
|---|---|
| Replica unreachable | Serve the **last good snapshot**, clearly labelled with its `fetched_at`. Never present a cached figure as live |
| Query times out | Same, plus a visible error. Never fall back to an empty stock table, which would read as "No stock" and silently stop lines shipping |
| Partial result | Treated as a failure. A partial stock table produces wrong routing, which is worse than no refresh |
| SKUs unmatched after both passes | Reported as a count, and those lines show "No stock record" — the existing, correct wording |
| Auth failure | 401 from our API; no detail about the database |

The distinction between **"No stock record"** (the SKU is unknown to inventory) and
**"Stock not loaded"** (we have no fresh data) already exists in the original and is
characterised by test. Phase 3 must keep it: they look similar on screen and mean very
different things to an operator.

---

## 7. Open items for the infrastructure owner

| # | Item | Why it matters |
|---|---|---|
| **I1** | May we have a dedicated read-only role (`vendor_dashboard_ro`) with `SELECT` on the five tables, instead of reusing `dbhub_readonly`? | Independent audit and revocation |
| **I2** | Are there connection limits, rate limits or a pooler in front of `169.58.91.229:5432`? | Serverless opens connections unpredictably |
| **I3** | Is `169.58.91.229:5432` reachable from Vercel's egress, or is it IP-allowlisted? If allowlisted, what is the approved connectivity method? | **Most likely blocker.** Vercel has no stable egress IP by default |
| I4 | Would the data owner add `ON inventory.products (upper(btrim(sku)))`? | Removes the two-pass workaround entirely |
| I5 | Confirm `inventory.warehouse` id 33 may stay named `unit5`, or be renamed to `F2&F3` | PDF §11; the dashboard already carries a legacy-name migration |

**Nothing in §4 or §5 may be implemented until I3 is answered**, because it determines
whether a Vercel function can reach the replica at all. If it cannot, the alternative is a
small server-side bridge inside the LEDSone network exposing one authenticated read-only
endpoint — **not** exposing the database or an MCP endpoint publicly.

---

## Limitations

1. **Connectivity from Vercel was not tested**, because nothing has been deployed and
   deployment is out of scope for Phase 2. §3 proves the replica is reachable *from this
   machine* with a public address; it does not prove Vercel can reach it (**I3**).
2. **No MCP endpoint was invented.** Every capability described is one that was exercised
   (`execute_sql_ledsone`) or is a plain PostgreSQL connection.
3. **Timings are server-side only.** Network round-trip from a Vercel region to
   `169.58.91.229` is unmeasured and must be checked before relying on the 21.6 ms figure.
4. **Pooling is proposed, not benchmarked.** The right driver and pooler depend on I2.
5. **No credentials appear anywhere** in this repository or these documents, and none were
   printed during the investigation.
