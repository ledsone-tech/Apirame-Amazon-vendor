import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@domain": fileURLToPath(new URL("./src/domain", import.meta.url)),
    },
  },
  test: {
    // Node by default. Two kinds of test opt out per file with a
    // `@vitest-environment jsdom` docblock: the React app tests, and nothing else.
    // The legacy baseline harness creates its OWN jsdom instance explicitly
    // (src/legacy/legacy-harness.mjs) so the original dashboard script runs against
    // the real HTML document rather than a synthetic stub.
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // Performance tests are excluded from the default run: they are measurements,
    // not assertions, and their timings are machine-dependent.
    // `tests/remote/**` talks to the real Supabase project and needs live keys, so
    // it is opt-in via `npm run test:remote`. Including it here would make a green
    // `npm test` depend on network and credentials, and go quietly green by
    // skipping when they are absent - which is the same as lying.
    exclude: ["node_modules/**", "tests/performance/**", "tests/remote/**"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ["default"],
    coverage: {
      provider: "v8",
      include: ["src/domain/**/*.ts"],
      // The legacy harness is deliberately excluded: it is the reference
      // implementation under characterisation, not code we own or ship.
      exclude: ["src/legacy/**"],
      reporter: ["text", "json-summary"],
    },
  },
});
