import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * The opt-in suite that talks to the REAL linked Supabase project.
 *
 * Separate from vitest.config.ts so that `npm test` can never pick it up by
 * accident: a suite needing network and live credentials must be asked for
 * explicitly, or a green run stops meaning anything.
 *
 *   npx supabase projects api-keys --project-ref <ref> -o json > "$SCRATCH/keys.json"
 *   SUPABASE_TEST_KEYS="$SCRATCH/keys.json" npm run test:remote
 */
export default defineConfig({
  resolve: {
    alias: { "@domain": fileURLToPath(new URL("./src/domain", import.meta.url)) },
  },
  test: {
    environment: "node",
    // `forks`, not the default `threads`. Inside a worker THREAD, undici's connect
    // to Supabase times out after 10s (UND_ERR_CONNECT_TIMEOUT) while the identical
    // fetch from a plain node process succeeds immediately. A forked child process
    // has no such problem. Diagnosed by running the same one-line fetch under both
    // pools rather than by guessing at the HTTP client.
    pool: "forks",
    include: ["tests/remote/**/*.test.ts"],
    // A real round trip to ap-northeast-1 is slower than a local assertion.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The suite shares one PO batch across its cases in order, so the file must not
    // run its tests concurrently.
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
