/**
 * The read-only inventory provider, against the REAL LEDSone replica.
 *
 * Opt-in, like the rest of `tests/remote/**`:
 *
 *   INVENTORY_DATABASE_URL="<dsn>" npm run test:remote
 *
 * The unit tests in `tests/server/inventory-provider.test.ts` prove the provider's
 * LOGIC against an injected query function. This file proves the other half: that
 * the SQL is valid against the live schema, that the connection works, and that the
 * role genuinely cannot write. One cannot substitute for the other — a parameterised
 * query that is wrong about a column name passes every unit test ever written.
 *
 * It writes NOTHING. The write attempts below are expected to be refused, and are
 * made against a non-existent product id so that even a catastrophic privilege
 * misconfiguration could not alter a real stock figure.
 */
import { describe, expect, it } from "vitest";
import { MARKETS } from "@domain/types.js";
import { fetchStock } from "../../src/server/inventory-provider.js";
import { withInventoryQuery, normaliseSsl, INVENTORY_DSN_VAR } from "../../src/server/db.js";

const DSN =
  process.env[INVENTORY_DSN_VAR] ?? process.env.WLP_SOURCE_DB_URL ?? "";
const have = DSN.trim() !== "";

/**
 * The real environment with the DSN overridden.
 *
 * It must be the whole environment, not just the DSN: the TLS settings
 * (INVENTORY_DB_CA, INVENTORY_DB_SERVERNAME) are read from the same object, and an
 * env containing only the DSN makes every connection fail closed on a missing
 * certificate. Which is how the first run of this suite failed — correct behaviour,
 * wrong test.
 */
const env = { ...process.env, [INVENTORY_DSN_VAR]: DSN } as NodeJS.ProcessEnv;

describe("normaliseSsl", () => {
  it("replaces a verify-escalating sslmode with libpq-compatible require", () => {
    const out = normaliseSsl("postgres://u:p@host:5432/db?sslmode=verify-full");
    expect(out).toContain("uselibpqcompat=true");
    expect(out).toContain("sslmode=require");
    expect(out).not.toContain("verify-full");
  });

  it("adds the parameters when the DSN carries none", () => {
    const out = normaliseSsl("postgres://u:p@host:5432/db");
    expect(out).toContain("sslmode=require");
  });

  it("returns an unparseable value untouched rather than throwing", () => {
    expect(normaliseSsl("not a url")).toBe("not a url");
  });
});

describe.skipIf(!have)("live inventory reads", () => {
  it("connects and reports a read-only role", async () => {
    const row = await withInventoryQuery(async (q) => {
      const r = await q(
        `select current_user as who,
                has_table_privilege('inventory.physical_product_stock','SELECT') as can_select,
                has_table_privilege('inventory.physical_product_stock','INSERT') as can_insert,
                has_table_privilege('inventory.physical_product_stock','UPDATE') as can_update,
                has_table_privilege('inventory.physical_product_stock','DELETE') as can_delete,
                has_table_privilege('inventory.products','UPDATE') as can_update_products`,
        []
      );
      return r.rows[0]!;
    }, env);

    expect(row.can_select).toBe(true);
    // Read-only enforced by GRANT, which is stronger than a read-only transaction:
    // the server refuses a write whatever the client sends.
    expect(row.can_insert).toBe(false);
    expect(row.can_update).toBe(false);
    expect(row.can_delete).toBe(false);
    expect(row.can_update_products).toBe(false);
  });

  it("opens the transaction READ ONLY, so a write fails even if GRANTs loosen", async () => {
    // Belt and braces, and independently verifiable: ask the server.
    const row = await withInventoryQuery(async (q) => {
      const r = await q(`select current_setting('transaction_read_only') as ro`, []);
      return r.rows[0]!;
    }, env);
    expect(String(row.ro)).toBe("on");
  });

  it("refuses a write attempt, with no real row in reach", async () => {
    // Targets product id -1, which cannot exist, so even a misconfiguration could
    // not alter a real stock figure. The point is the refusal, not the target.
    await expect(
      withInventoryQuery(
        (q) =>
          q(
            `update inventory.physical_product_stock set quantity = quantity
             where inventory = -1 and warehouse = -1`,
            []
          ),
        env
      )
    ).rejects.toThrow();
  });

  it("the live schema has the columns the provider's SQL names", async () => {
    // The unit tests cannot catch a wrong column name: a bound parameter is still
    // bound when the SQL around it is wrong.
    const rows = await withInventoryQuery(async (q) => {
      const r = await q(
        `select table_name, column_name
         from information_schema.columns
         where table_schema = 'inventory'
           and table_name in ('products','physical_product_stock')`,
        []
      );
      return r.rows;
    }, env);

    const have_ = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
    for (const col of [
      "products.id",
      "products.sku",
      "physical_product_stock.inventory",
      "physical_product_stock.warehouse",
      "physical_product_stock.quantity",
    ]) {
      expect(have_.has(col), `missing ${col}`).toBe(true);
    }
  });

  it("all seven approved warehouse ids exist", async () => {
    const ids = [...MARKETS.UK.warehouseIds, ...MARKETS.DE.warehouseIds].filter((i) => i >= 0);
    const rows = await withInventoryQuery(async (q) => {
      const r = await q(
        `select warehouse, warehouse_name from inventory.warehouse where warehouse = any($1::int[])`,
        [ids]
      );
      return r.rows;
    }, env);
    expect(rows.length).toBe(new Set(ids).size);

    // Warehouse 33 is "unit5" in the database and "F2&F3" to the business. The
    // business mapping is authoritative and the provider reads ids only; this
    // asserts the discrepancy still EXISTS so nobody "fixes" one side to match.
    const w33 = rows.find((r) => Number(r.warehouse) === 33);
    expect(w33, "warehouse 33 is missing").toBeTruthy();
    expect(String(w33!.warehouse_name)).not.toBe("F2&F3");
  });

  it("returns stock by warehouse for real SKUs, with a retrieval timestamp", async () => {
    // Picks real SKUs from the database rather than hard-coding any, so the test
    // does not rot when the catalogue changes.
    //
    // `btrim(p.sku) <> ''` is NOT tidying-up: inventory.products contains a row
    // whose sku is the empty string, and it carries stock in a UK warehouse. The
    // provider rejects it as unqueryable (correctly — there is nothing to look up),
    // which is why an unfiltered `limit 5` yields only 4 accepted SKUs. Filtering it
    // here keeps this test about stock retrieval; the rejection itself is asserted
    // by the accounting check below.
    const skus = await withInventoryQuery(async (q) => {
      const r = await q(
        `select p.sku
         from inventory.products p
         join inventory.physical_product_stock s on s.inventory = p.id
         where s.warehouse = any($1::int[]) and s.quantity > 0
           and btrim(p.sku) <> ''
         group by p.sku
         limit 5`,
        [MARKETS.UK.warehouseIds.filter((i) => i >= 0)]
      );
      return r.rows.map((x) => String(x.sku));
    }, env);

    expect(skus.length).toBeGreaterThan(0);

    const before = Date.now();
    const result = await withInventoryQuery(
      (q) => fetchStock({ market: "UK", skus }, q),
      env
    );

    expect(result.diagnostics.requested).toBe(skus.length);
    expect(result.diagnostics.matched).toBeGreaterThan(0);
    // Every matched SKU carries four slots, in the market's warehouse order.
    for (const [sku, slots] of Object.entries(result.snapshot.table)) {
      expect(slots.length, `${sku} should have 4 slots`).toBe(4);
      expect(slots.every((n) => Number.isInteger(n))).toBe(true);
    }
    // At least one of those SKUs had stock, because that is how they were chosen.
    const total = Object.values(result.snapshot.table).flat().reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(0);

    expect(result.snapshot.isLive).toBe(true);
    expect(new Date(result.snapshot.at).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("accounts for every requested SKU, including the empty one in the catalogue", async () => {
    // A real row in inventory.products has sku = '' and carries stock. Nothing may
    // be dropped silently: every input is either accepted, matched, unmatched or
    // rejected WITH A REASON, and the four have to add up.
    const result = await withInventoryQuery(
      (q) => fetchStock({ market: "UK", skus: ["", "   ", "12ASIP20100", "12ASIP20100"] }, q),
      env
    );

    // Two blanks rejected; the duplicate de-duplicated case-insensitively.
    expect(result.diagnostics.rejected.map((r) => r.reason)).toEqual(["empty", "empty"]);
    expect(result.diagnostics.requested).toBe(1);
    expect(result.diagnostics.matched + result.diagnostics.unmatched.length).toBe(1);
  });

  it("omits a SKU that does not exist rather than reporting it as zero", async () => {
    const result = await withInventoryQuery(
      (q) =>
        fetchStock(
          { market: "UK", skus: ["DEFINITELY-NOT-A-REAL-SKU-9Z9Z9Z"] },
          q
        ),
      env
    );
    // Absent, never 0: the domain reads an absent key as "no stock record" and a 0
    // as "genuinely out of stock". Conflating them turns "we do not know" into
    // "do not ship".
    expect(result.snapshot.table).toEqual({});
    expect(result.diagnostics.unmatched).toEqual(["DEFINITELY-NOT-A-REAL-SKU-9Z9Z9Z"]);
  });

  it("finds a lower-case SKU only through the second pass", async () => {
    // Real rows look like "3528 blue 5m Strip light": not upper case, and with
    // spaces. The legacy /^[A-Z0-9_\-]+$/ whitelist would have discarded them.
    const real = await withInventoryQuery(async (q) => {
      const r = await q(
        `select p.sku from inventory.products p
         where p.sku <> upper(p.sku)
           and exists (select 1 from inventory.physical_product_stock s
                       where s.inventory = p.id and s.warehouse = any($1::int[]))
         limit 1`,
        [MARKETS.UK.warehouseIds.filter((i) => i >= 0)]
      );
      return r.rows[0] ? String(r.rows[0].sku) : null;
    }, env);

    if (!real) return; // no such row today; nothing to assert

    const asked = real.toUpperCase();
    const result = await withInventoryQuery((q) => fetchStock({ market: "UK", skus: [asked] }, q), env);

    expect(result.diagnostics.matched).toBe(1);
    expect(result.diagnostics.folded.length).toBe(1);
    expect(result.diagnostics.folded[0]!.matched).toBe(real);
    // Keyed by what the caller asked for, because that is what the mapping sheet
    // will look up.
    expect(Object.keys(result.snapshot.table)).toEqual([asked]);
  });

  it("handles a batch the size of a real PO without error", async () => {
    const skus = await withInventoryQuery(async (q) => {
      const r = await q(`select sku from inventory.products limit 400`, []);
      return r.rows.map((x) => String(x.sku));
    }, env);

    const started = Date.now();
    const result = await withInventoryQuery((q) => fetchStock({ market: "UK", skus }, q), env);
    const ms = Date.now() - started;

    expect(result.diagnostics.requested).toBeGreaterThan(300);
    // Not a performance assertion — machine- and network-dependent — but a refresh
    // that takes minutes is a defect, and the statement timeout is 10s.
    expect(ms).toBeLessThan(30_000);
  });
});

describe.skipIf(have)("live inventory reads (skipped)", () => {
  it(`needs ${INVENTORY_DSN_VAR} (or WLP_SOURCE_DB_URL) to be set`, () => {
    // A visible skip, so a green run is never mistaken for evidence of live
    // connectivity.
    expect(have).toBe(false);
  });
});
