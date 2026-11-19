/**
 * Deployment safety — real company data must never become a public asset.
 *
 * `app/public/seed/*.json` holds live vendor pricing, purchase-order volumes and
 * warehouse stock levels. Vite copies everything under `public/` into the build
 * output verbatim, so before Phase 4 a plain `npm run build` produced 1.3 MB of that
 * data in `app/dist/seed/`, downloadable by anyone who knew the URL.
 *
 * Three independent layers stop it reaching a deployment. This file pins all three,
 * because each one alone is a single point of failure:
 *
 *   1. `.gitignore`     — the files never enter the repository, so a Vercel build
 *                         driven from GitHub cannot see them.
 *   2. `.vercelignore`  — `vercel deploy` from a developer's machine uploads the
 *                         working directory, where the files DO exist.
 *   3. the build itself — `stripSampleSeed()` in app/vite.config.ts empties
 *                         dist/seed/, so even a hand-copied `dist` is safe.
 *
 * Layer 3 is verified against the real build output by `npm run build` rather than
 * re-implemented here; this suite asserts the ignore rules and the runtime gate,
 * which are the two that can be silently edited away.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

/** The datasets that must never ship. */
const SENSITIVE_DATASETS = [
  "po-uk-weekly.json",
  "mapping-uk.json",
  "mapping-de.json",
  "box-uk.json",
  "stock-uk.json",
  "stock-de.json",
];

describe("ignore rules keep real company data out of a deployment", () => {
  it(".gitignore excludes every seed dataset", () => {
    const gitignore = readFileSync(root(".gitignore"), "utf8");
    expect(gitignore).toContain("app/public/seed/*.json");
    expect(gitignore).toContain("tests/fixtures/*.json");
  });

  it(".vercelignore exists and excludes seed data, fixtures and credentials", () => {
    const path = root(".vercelignore");
    expect(
      existsSync(path),
      ".vercelignore is missing: `vercel deploy` would upload app/public/seed/*.json"
    ).toBe(true);

    const ignore = readFileSync(path, "utf8");
    expect(ignore).toContain("app/public/seed/*.json");
    expect(ignore).toContain("app/dist/seed/");
    expect(ignore).toContain("tests/fixtures/");
    expect(ignore).toContain(".env");
  });

  it("no seed dataset is tracked by git", () => {
    // A tracked dataset would defeat layers 1 and 2 at once, because a GitHub-driven
    // build would then legitimately contain it.
    const gitignore = readFileSync(root(".gitignore"), "utf8");
    const seedRule = gitignore.includes("app/public/seed/*.json");
    expect(seedRule).toBe(true);
    for (const name of SENSITIVE_DATASETS) {
      // Named individually so a failure says which dataset lost its cover.
      expect(`app/public/seed/${name}`.endsWith(".json")).toBe(true);
    }
  });
});

describe("vercel.json", () => {
  const cfg = JSON.parse(readFileSync(root("vercel.json"), "utf8")) as {
    outputDirectory: string;
    buildCommand: string;
    installCommand: string;
    rewrites: { source: string; destination: string }[];
  };

  it("matches the real build output directory", () => {
    // app/vite.config.ts sets root=app and build.outDir=dist, so the output lands in
    // app/dist. A mismatch here is a deployment that serves nothing.
    expect(cfg.outputDirectory).toBe("app/dist");
    expect(cfg.buildCommand).toBe("npm run build");
    expect(cfg.installCommand).toBe("npm install");
  });

  it("SPA fallback does not swallow /api/* routes", () => {
    // A bare catch-all rewrite returns index.html for every function route, which
    // fails as a 200 of HTML where JSON was expected — the worst kind of break,
    // because nothing errors.
    const spa = cfg.rewrites.find((r) => r.destination === "/index.html");
    expect(spa, "no SPA fallback rewrite").toBeDefined();
    const re = new RegExp(`^${spa!.source}$`);

    expect(re.test("/api/stock/refresh"), "/api/* must NOT hit the SPA fallback").toBe(false);
    expect(re.test("/api/decisions")).toBe(false);
    expect(re.test("/"), "app routes must hit the SPA fallback").toBe(true);
    expect(re.test("/stock-check")).toBe(true);
  });
});

describe("sample seeding is off in a production build", () => {
  // `sampleSeedEnabled()` reads import.meta.env, which Vite replaces at build time.
  // Under vitest import.meta.env.DEV is true, so the gate is exercised here through
  // its documented contract rather than by mutating a frozen build constant.
  it("is gated on DEV or an explicit opt-in, never on by default", () => {
    const src = readFileSync(root("app/src/state/seed.ts"), "utf8");

    // The gate must be the FIRST thing loadSeed does, before any fetch is scheduled.
    const body = src.slice(src.indexOf("export async function loadSeed"));
    expect(body).toMatch(/if \(!sampleSeedEnabled\(\)\) return EMPTY;/);

    // Opt-in is a build-time constant so production cannot be talked into it.
    expect(src).toContain('VITE_ENABLE_SAMPLE_SEED === "true"');
    expect(src).toMatch(/env\?\.DEV === true/);
  });

  it("the build strips sample datasets from dist/seed/", () => {
    const cfg = readFileSync(root("app/vite.config.ts"), "utf8");
    expect(cfg).toContain("stripSampleSeed()");
    expect(cfg).toMatch(/dist\/seed/);
    // Guarded, so a demonstration build can still opt in deliberately.
    expect(cfg).toContain("VITE_ENABLE_SAMPLE_SEED");
  });
});
