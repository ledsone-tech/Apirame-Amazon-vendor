/**
 * The server-side read-only inventory provider.
 *
 * These are UNIT tests against an injected query function. They prove the provider's
 * logic — SKU validation, the two-pass match, absent-vs-zero, ambiguity, negatives —
 * and they prove the SQL is parameterised. They do NOT prove connectivity to the
 * Ledsone replica, and nothing here should be read as evidence that a deployed
 * function can reach it.
 *
 * What IS separately verified, against the live replica on 2026-11-19 by read-only
 * SELECT, and recorded here so the two are not confused:
 *   - role `dbhub_readonly`: SELECT true; INSERT, UPDATE, DELETE all false;
 *   - all seven approved warehouse ids exist in inventory.warehouse;
 *   - warehouse 33 is named "unit5" in the database and "F2&F3" in the business
 *     mapping — the business mapping is authoritative and the provider reads ids only;
 *   - pass 1 genuinely misses real rows: '3528 BLUE 5M STRIP LIGHT' has no exact
 *     match while '3528 blue 5m Strip light' exists, and pass 2 finds exactly one
 *     candidate for it;
 *   - zero SKUs in inventory.products are ambiguous under upper(btrim(sku)) today.
 */
import { describe, expect, it, vi } from "vitest";
import {
  fetchStock,
  validateSkus,
  MAX_SKUS,
  MAX_SKU_LENGTH,
  type QueryFn,
  type QueryRow,
} from "../../src/server/inventory-provider.js";
import { MARKETS } from "@domain/types.js";
import { resolveStock } from "@domain/inventory/stock.js";

/** Records every call so the tests can assert on the SQL and the bound parameters. */
function recordingQuery(responses: QueryRow[][]): {
  query: QueryFn;
  calls: { sql: string; params: readonly unknown[] }[];
} {
  const calls: { sql: string; params: readonly unknown[] }[] = [];
  let i = 0;
  const query: QueryFn = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: responses[i++] ?? [] };
  };
  return { query, calls };
}

const row = (requested: string, matched: string, s: number[], candidates?: number): QueryRow => ({
  requested,
  matched,
  s1: s[0],
  s2: s[1],
  s3: s[2],
  s4: s[3],
  ...(candidates === undefined ? {} : { candidates }),
});

describe("SKU validation", () => {
  it("trims, de-duplicates case-insensitively and keeps the first spelling", () => {
    const { accepted, rejected } = validateSkus([" ABC ", "abc", "DEF"]);
    expect(accepted).toEqual(["ABC", "DEF"]);
    expect(rejected).toEqual([]);
  });

  it("rejects empty and control-character input with a reason", () => {
    const { accepted, rejected } = validateSkus(["", "  ", "A\u0000B", "OK"]);
    expect(accepted).toEqual(["OK"]);
    expect(rejected.map((r) => r.reason)).toEqual(["empty", "empty", "control characters"]);
  });

  it("rejects an over-long SKU without echoing the whole thing back", () => {
    const long = "X".repeat(MAX_SKU_LENGTH + 1);
    const { accepted, rejected } = validateSkus([long]);
    expect(accepted).toEqual([]);
    expect(rejected[0]!.reason).toContain(String(MAX_SKU_LENGTH));
    expect(rejected[0]!.sku.length).toBeLessThan(40);
  });

  it("caps a runaway request and says so", () => {
    const many = Array.from({ length: MAX_SKUS + 50 }, (_, i) => `SKU${i}`);
    const { accepted, rejected } = validateSkus(many);
    expect(accepted.length).toBe(MAX_SKUS);
    expect(rejected.at(-1)!.reason).toContain("capped");
  });

  it("accepts SKUs containing spaces and lower case", () => {
    // The legacy whitelist /^[A-Z0-9_\-]+$/ rejected these, and real rows in
    // inventory.products look exactly like this (verified: "3528 blue 5m Strip
    // light"). The provider binds parameters, so the whitelist is not needed for
    // safety and would only lose stock.
    const { accepted, rejected } = validateSkus(["3528 blue 5m Strip light"]);
    expect(accepted).toEqual(["3528 blue 5m Strip light"]);
    expect(rejected).toEqual([]);
  });
});

describe("the query is parameterised, never interpolated", () => {
  it("binds the SKU array and the warehouse ids", async () => {
    const { query, calls } = recordingQuery([[row("ABC", "ABC", [1, 2, 3, 4])]]);
    await fetchStock({ market: "UK", skus: ["ABC"] }, query);

    const { sql, params } = calls[0]!;
    expect(params[0]).toEqual(["ABC"]);
    // UK slot order: 33 F2&F3, 1 Unit 3, 8 Unit 4, 6 Unit 18.
    expect([params[1], params[2], params[3], params[4]]).toEqual([33, 1, 8, 6]);
    expect(params[5]).toEqual([33, 1, 8, 6]);
    // No SKU value may appear in the SQL text itself.
    expect(sql).not.toContain("ABC");
    expect(sql).toContain("$1::text[]");
  });

  it("would not interpolate a SQL-injection attempt", async () => {
    const nasty = "A'; drop table inventory.products; --";
    const { query, calls } = recordingQuery([[], []]);
    await fetchStock({ market: "UK", skus: [nasty] }, query);
    for (const c of calls) {
      expect(c.sql).not.toContain("drop table");
      expect(c.sql.toLowerCase()).not.toContain("--");
    }
    // It travels as a bound value, and simply matches nothing.
    expect(calls[0]!.params[0]).toEqual([nasty]);
  });

  it("uses the DE warehouse ids and leaves the unused fourth slot out of the scan", async () => {
    const { query, calls } = recordingQuery([[row("X", "X", [5, 6, 7, 0])]]);
    await fetchStock({ market: "DE", skus: ["X"] }, query);
    expect([calls[0]!.params[1], calls[0]!.params[2], calls[0]!.params[3]]).toEqual([5, 7, 10]);
    // -1 marks "unused"; it must not be sent as a warehouse to scan for.
    expect(calls[0]!.params[4]).toBe(-1);
    expect(calls[0]!.params[5]).toEqual([5, 7, 10]);
  });

  it("issues no query at all when nothing valid was requested", async () => {
    const { query, calls } = recordingQuery([]);
    const out = await fetchStock({ market: "UK", skus: ["", "  "] }, query);
    expect(calls).toEqual([]);
    expect(out.snapshot.table).toEqual({});
    expect(out.diagnostics.rejected.length).toBe(2);
  });
});

describe("two-pass matching", () => {
  it("skips pass 2 entirely when pass 1 matched everything", async () => {
    const { query, calls } = recordingQuery([[row("ABC", "ABC", [10, 0, 0, 0])]]);
    const out = await fetchStock({ market: "UK", skus: ["ABC"] }, query);
    expect(calls.length).toBe(1);
    expect(out.diagnostics.folded).toEqual([]);
    expect(out.snapshot.table.ABC).toEqual([10, 0, 0, 0]);
  });

  it("falls back to a folded match and reports it", async () => {
    // Pass 1 misses; pass 2 finds the one real product whose case differs.
    const { query, calls } = recordingQuery([
      [],
      [row("3528 BLUE 5M STRIP LIGHT", "3528 blue 5m Strip light", [4, 1, 0, 0], 1)],
    ]);
    const out = await fetchStock(
      { market: "UK", skus: ["3528 BLUE 5M STRIP LIGHT"] },
      query
    );

    expect(calls.length).toBe(2);
    // Pass 2 is asked only about the misses.
    expect(calls[1]!.params[0]).toEqual(["3528 BLUE 5M STRIP LIGHT"]);
    // Keyed by what the caller ASKED for, upper-cased, because that is what the
    // mapping sheet will look up.
    expect(out.snapshot.table["3528 BLUE 5M STRIP LIGHT"]).toEqual([4, 1, 0, 0]);
    expect(out.diagnostics.folded).toEqual([
      { requested: "3528 BLUE 5M STRIP LIGHT", matched: "3528 blue 5m Strip light" },
    ]);
    expect(out.diagnostics.unmatched).toEqual([]);
  });

  it("refuses to pick between ambiguous folded matches", async () => {
    // Two products folding to the same key. Choosing either would attach a quantity
    // to the wrong product, so the SKU is reported and left out of the table.
    const { query } = recordingQuery([
      [],
      [
        row("DUP", "dup", [1, 0, 0, 0], 2),
        row("DUP", "Dup", [9, 0, 0, 0], 2),
      ],
    ]);
    const out = await fetchStock({ market: "UK", skus: ["DUP"] }, query);

    expect(out.snapshot.table).toEqual({});
    expect(out.diagnostics.ambiguous).toEqual([{ requested: "DUP", candidates: 2 }]);
    expect(out.diagnostics.unmatched).toEqual(["DUP"]);
  });
});

describe("absent is not zero", () => {
  it("omits an unmatched SKU from the table instead of writing zeros", async () => {
    const { query } = recordingQuery([[row("REAL", "REAL", [7, 0, 0, 0])], []]);
    const out = await fetchStock({ market: "UK", skus: ["REAL", "GHOST"] }, query);

    expect(out.snapshot.table).toEqual({ REAL: [7, 0, 0, 0] });
    expect("GHOST" in out.snapshot.table).toBe(false);
    expect(out.diagnostics.unmatched).toEqual(["GHOST"]);
  });

  it("the domain reads the two cases differently, which is the point", async () => {
    const { query } = recordingQuery([[row("ZERO", "ZERO", [0, 0, 0, 0])], []]);
    const out = await fetchStock({ market: "UK", skus: ["ZERO", "GHOST"] }, query);

    // A product that exists with no stock: a real, known zero.
    const zero = resolveStock("ZERO", out.snapshot.table);
    expect(zero).not.toBeNull();
    expect(zero!.pieces).toEqual([0, 0, 0, 0]);

    // A product with no record at all: unknown, NOT "out of stock". If the provider
    // zero-filled these, the dashboard could not tell them apart, and "we do not
    // know" would silently become "do not ship".
    expect(resolveStock("GHOST", out.snapshot.table)).toBeNull();
  });
});

describe("source-data anomalies are surfaced, not hidden", () => {
  it("reports a negative quantity while passing the value through", async () => {
    const { query } = recordingQuery([[row("NEG", "NEG", [-5, 3, 0, 0])], []]);
    const out = await fetchStock({ market: "UK", skus: ["NEG"] }, query);

    expect(out.diagnostics.negative).toEqual(["NEG"]);
    // Passed through rather than rewritten: the domain clamps at the point of use
    // (`piecesInSlot`), so the raw figure stays visible as the anomaly it is.
    expect(out.snapshot.table.NEG).toEqual([-5, 3, 0, 0]);
  });

  it("treats a NULL slot as a real zero", async () => {
    // The SQL coalesces to 0, but the driver may still hand back a string or null.
    const { query } = recordingQuery([
      [{ requested: "A", matched: "A", s1: "12", s2: null, s3: undefined, s4: 0 }],
      [],
    ]);
    const out = await fetchStock({ market: "UK", skus: ["A"] }, query);
    expect(out.snapshot.table.A).toEqual([12, 0, 0, 0]);
  });

  it("counts bigint-as-string quantities correctly", async () => {
    // pg returns bigint and numeric as strings to avoid precision loss.
    const { query } = recordingQuery([[row("B", "B", ["40", "0", "7", "0"] as never)], []]);
    const out = await fetchStock({ market: "UK", skus: ["B"] }, query);
    expect(out.snapshot.table.B).toEqual([40, 0, 7, 0]);
  });
});

describe("the snapshot is honest about what it is", () => {
  it("stamps a retrieval timestamp and marks the result live", async () => {
    const at = new Date("2026-11-19T09:30:00.000Z");
    const { query } = recordingQuery([[row("A", "A", [1, 0, 0, 0])]]);
    const out = await fetchStock({ market: "UK", skus: ["A"] }, query, () => at);

    expect(out.snapshot.at).toBe("2026-11-19T09:30:00.000Z");
    // Live ONLY because this came from the database in this request. The import path
    // sets false, and a cached figure must never claim otherwise.
    expect(out.snapshot.isLive).toBe(true);
  });

  it("propagates a query failure rather than returning a half-empty table", async () => {
    // A partial table that looked successful would read as "these SKUs are out of
    // stock", which is exactly the misreading that must not happen.
    const failing: QueryFn = () => Promise.reject(new Error("statement timeout"));
    await expect(fetchStock({ market: "UK", skus: ["A"] }, failing)).rejects.toThrow(
      /statement timeout/
    );
  });

  it("surfaces a pass-2 failure too", async () => {
    const query = vi
      .fn<QueryFn>()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("connection terminated"));
    await expect(
      fetchStock({ market: "UK", skus: ["A"] }, query as unknown as QueryFn)
    ).rejects.toThrow(/connection terminated/);
  });
});

describe("the approved warehouse mapping is the authority", () => {
  it("UK slot order matches the business mapping, not the database labels", () => {
    // The database calls warehouse 33 "unit5"; the business calls it "F2&F3".
    // Verified against inventory.warehouse on 2026-11-19. The provider must keep
    // using ids in this order, so a relabel upstream cannot reorder the columns.
    expect(MARKETS.UK.warehouseIds).toEqual([33, 1, 8, 6]);
    expect(MARKETS.UK.columns).toEqual(["F2&F3", "Unit 3", "Unit 4"]);
  });

  it("DE has three warehouses and one unused slot", () => {
    expect(MARKETS.DE.warehouseIds).toEqual([5, 7, 10, -1]);
  });
});
