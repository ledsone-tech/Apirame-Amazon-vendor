import { defineConfig } from "vitest/config";

/**
 * Separate config for the performance benchmarks. They are measurements rather than
 * assertions, so they are kept out of the default `npm test` run and executed
 * deliberately with `npm run test:perf`.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/performance/**/*.test.ts"],
    exclude: ["node_modules/**"],
    testTimeout: 180_000,
    hookTimeout: 120_000,
    // Benchmarks must not run in parallel with each other or the timings are noise.
    fileParallelism: false,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
