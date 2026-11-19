/**
 * The id a decision is keyed on must be the STORE'S id, not the UI's placeholder.
 *
 * THE BUG THIS PINS
 * `loadPoRows` invented a local id before uploading —
 * `${market}-${poType}-${Date.now().toString(36)}`, e.g. `UK-Weekly-mwnhddcp` —
 * and `putBatch` returned `void`, so the id the database assigned was discarded.
 * Every decision made in that session was then keyed `UK-Weekly-mwnhddcp#1`, and
 * the server rejected it:
 *
 *     invalid input syntax for type bigint: "UK-Weekly-mwnhddcp"
 *
 * On screen that looked like a dropdown that would not stick. It worked after a
 * page reload, because `getBatch` returns the real id — which made it look
 * intermittent rather than systematic.
 *
 * The contract is now: `putBatch` RETURNS the id to use, and the caller adopts it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { lineIdentity } from "@domain/policy/policies.js";

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

describe("putBatch returns the authoritative id", () => {
  it("the interface declares a string return, not void", () => {
    const src = readFileSync(root("app/src/storage/adapter.ts"), "utf8");
    expect(src).toMatch(/putBatch\(batch: StoredBatch\): Promise<string>/);
    expect(
      /putBatch\(batch: StoredBatch\): Promise<void>/.test(src),
      "a void return discards the database id and breaks every decision key"
    ).toBe(false);
  });

  it("the API adapter returns the server's batchId and refuses a missing one", () => {
    const src = readFileSync(root("app/src/storage/api-adapter.ts"), "utf8");
    expect(src).toContain("res.batchId");
    // Returning the placeholder on a malformed reply would reintroduce the bug
    // quietly, so a missing id is an error.
    expect(src).toMatch(/did not say under which id/);
  });

  it("the store adopts the returned id rather than its placeholder", () => {
    const src = readFileSync(root("app/src/state/store.tsx"), "utf8");
    expect(src).toMatch(/const id = await adapter\.putBatch\(draft\)/);
    expect(src).toMatch(/const stored: StoredBatch = \{ \.\.\.draft, id \}/);
    // The placeholder must not be what gets dispatched or used for decisions.
    expect(src).not.toMatch(/dispatch\(\{ type: "batch", batch: draft \}\)/);
    expect(src).not.toMatch(/reloadDecisions\(placeholder\)/);
  });

  it("the seeded batch adopts its id too", () => {
    const src = readFileSync(root("app/src/state/store.tsx"), "utf8");
    expect(src).toMatch(/const seededId = await adapter\.putBatch\(seed\.batch\)/);
    expect(src).toMatch(/getLineDecisions\(seededId\)/);
  });
});

describe("a decision identity is only usable if the batch id is the real one", () => {
  it("is built as <batchId>#<rowOrdinal>", () => {
    const id = lineIdentity({
      batchId: "13",
      rowOrdinal: 7,
      po: "PO1",
      asin: "B0TEST",
      amazonFc: "BHX4 - Coventry",
      windowStart: "2026-11-19",
    });
    expect(id).toBe("13#7");
  });

  it("a placeholder id produces a key the database cannot parse", () => {
    // `po_line.batch_id` is a bigint. This is the exact value that failed.
    const id = lineIdentity({
      batchId: "UK-Weekly-mwnhddcp",
      rowOrdinal: 1,
      po: "PO1",
      asin: "B0TEST",
      amazonFc: "BHX4 - Coventry",
      windowStart: "2026-11-19",
    });
    expect(id).toBe("UK-Weekly-mwnhddcp#1");
    const batchPart = id.split("#")[0]!;
    expect(/^[0-9]+$/.test(batchPart), "a bigint id is digits only").toBe(false);
  });

  it("a real id splits back to digits", () => {
    const batchPart = "13#7".split("#")[0]!;
    expect(/^[0-9]+$/.test(batchPart)).toBe(true);
  });
});

describe("a new upload replaces the previous PO", () => {
  const src = readFileSync(root("app/src/state/store.tsx"), "utf8");

  it("stores the new batch BEFORE removing the old one", () => {
    // The other order loses the existing PO if the upload then fails, which is the
    // one outcome an operator cannot recover from.
    const put = src.indexOf("const id = await adapter.putBatch(draft)");
    const clear = src.indexOf("adapter.clearBatch(state.market, state.poType, id)");
    expect(put).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(-1);
    expect(clear, "clearBatch must come after putBatch").toBeGreaterThan(put);
  });

  it("keeps the batch just stored", () => {
    // Without `exceptId` the replace would delete the new upload as well.
    expect(src).toMatch(/clearBatch\(state\.market, state\.poType, id\)/);
  });

  it("the server refuses an exceptId that is not a batch id", () => {
    const server = readFileSync(root("src/server/store-actions.ts"), "utf8");
    expect(server).toMatch(/exceptId must be a batch id/);
    expect(server).toMatch(/\^\[0-9\]\+\$/);
  });
});
