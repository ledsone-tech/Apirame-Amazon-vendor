/**
 * The scheduled stock refresh — who may run it, and which SKUs it asks for.
 *
 * The endpoint itself needs a database and the inventory replica, so it is
 * exercised end-to-end by the remote suite. What is pinned here is the part that
 * can be got wrong silently:
 *
 *   - the SKU expansion, because a SKU left out of the query makes its line read as
 *     "no stock record", which on screen is indistinguishable from "out of stock";
 *   - the cron schedule, because a wrong cron expression runs at the wrong time and
 *     nothing complains;
 *   - the secret comparison, because a sloppy one leaks the length of the secret.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stockQuerySkus, rejectedStockQuerySkus } from "@domain/inventory/stock.js";

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

describe("the SKU set the daily refresh asks for", () => {
  /** What api/stock/daily.ts computes: accepted PLUS rejected. */
  const needed = (correctSkus: string[]) => [
    ...new Set([...stockQuerySkus(correctSkus), ...rejectedStockQuerySkus(correctSkus)]),
  ];

  it("splits a combo into its components", () => {
    // A combo SKU ships several products; each one's stock has to be known.
    expect(needed(["AAA+BBB"]).sort()).toEqual(["AAA", "BBB"]);
  });

  it("adds the base SKU a pack draws on", () => {
    // `ABC2PK` is picked from ABC's stock, so ABC must be queried too.
    const out = needed(["ABC2PK"]);
    expect(out).toContain("ABC2PK");
    expect(out).toContain("ABC");
  });

  it("includes SKUs the legacy whitelist would have dropped", () => {
    // THE POINT OF ADDING THE REJECTED SET BACK. Real rows in inventory.products
    // contain spaces and lower case ("3528 blue 5m Strip light"); the original
    // dashboard's /^[A-Z0-9_\-]+$/ guard was an injection defence, and the provider
    // binds parameters instead. Dropping such a SKU would silently report its line
    // as having no stock record.
    const awkward = "3528 BLUE 5M STRIP LIGHT";
    expect(stockQuerySkus([awkward])).not.toContain(awkward);
    expect(needed([awkward])).toContain(awkward);
  });

  it("de-duplicates across lines", () => {
    expect(needed(["AAA", "AAA", "aaa"]).filter((s) => s === "AAA").length).toBe(1);
  });

  it("ignores empty and whitespace-only SKUs", () => {
    expect(needed(["", "   ", "AAA"])).toEqual(["AAA"]);
  });
});

describe("the cron schedule", () => {
  const cfg = JSON.parse(readFileSync(root("vercel.json"), "utf8")) as {
    crons?: { path: string; schedule: string }[];
  };

  it("is declared and points at the daily endpoint", () => {
    expect(cfg.crons, "no crons in vercel.json").toBeDefined();
    const job = cfg.crons!.find((c) => c.path === "/api/stock/daily");
    expect(job, "no cron for /api/stock/daily").toBeDefined();
  });

  it("runs once a day, not every minute", () => {
    // A cron of `* * * * *` is valid, deploys happily and would hammer the
    // inventory replica every minute. The minute and hour must both be fixed.
    const job = cfg.crons!.find((c) => c.path === "/api/stock/daily")!;
    const [minute, hour, dom, month, dow] = job.schedule.split(/\s+/);
    expect(minute).toMatch(/^\d+$/);
    expect(hour).toMatch(/^\d+$/);
    expect([dom, month, dow]).toEqual(["*", "*", "*"]);
    expect(Number(hour)).toBeGreaterThanOrEqual(0);
    expect(Number(hour)).toBeLessThan(24);
  });

  it("the SPA rewrite cannot swallow it", () => {
    // /api/* is excluded by a negative lookahead; without it the cron would fetch
    // index.html every day, get a cheerful 200, and never refresh anything.
    const spa = (JSON.parse(readFileSync(root("vercel.json"), "utf8")) as {
      rewrites: { source: string; destination: string }[];
    }).rewrites.find((r) => r.destination === "/index.html")!;
    expect(new RegExp(`^${spa.source}$`).test("/api/stock/daily")).toBe(false);
  });
});

describe("the endpoint's own guards", () => {
  const src = readFileSync(root("api/stock/daily.ts"), "utf8");

  it("has no unauthenticated path", () => {
    // It opens a connection to the inventory replica, so an anonymous caller must
    // never reach the work.
    expect(src).toContain("CRON_SECRET");
    expect(src).toContain("authenticate(");
    expect(src).toContain('requireAtLeast(user, "operator")');
  });

  it("compares the secret without leaking its length early", () => {
    expect(src).toContain("secretMatches");
    // An `===` on the raw strings would be the sloppy version.
    expect(src).toMatch(/diff \|= given\.charCodeAt/);
  });

  it("treats an empty CRON_SECRET as 'no cron access'", () => {
    // Otherwise an unset secret would make every caller with an empty bearer the
    // scheduler.
    expect(src).toMatch(/cronSecret !== ""/);
  });

  it("is a named GET export, which is how Vercel Cron calls it", () => {
    expect(src).toMatch(/export async function GET\(/);
    expect(src).not.toMatch(/export\s+default/);
  });

  it("one market failing does not abandon the other", () => {
    // A UK outage must not also leave DE on yesterday's figures.
    expect(src).toContain("failures.push");
    expect(src).toMatch(/for \(const market of \["UK", "DE"\]/);
  });

  it("stores the snapshot as live, since it came from the database", () => {
    expect(src).toMatch(/isLive: true/);
  });
});
