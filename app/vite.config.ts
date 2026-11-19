import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Strips the sample datasets out of the build output.
 *
 * Vite copies everything in `public/` into `dist/` verbatim, so `public/seed/*.json`
 * — real vendor pricing, PO volumes and warehouse stock levels — becomes an
 * anonymously downloadable static asset. `.gitignore` and `.vercelignore` stop those
 * files reaching a deployment, but a `dist/` built on a developer's machine still
 * contained them, and a `dist/` is exactly the kind of thing that gets copied to a
 * server by hand.
 *
 * So the build refuses to emit them. `VITE_ENABLE_SAMPLE_SEED=true` keeps them for a
 * demonstration build, which must be pointed at synthetic data. `README.md` stays:
 * it documents why the directory is empty and is not company data.
 */
function stripSampleSeed() {
  return {
    name: "ledsone:strip-sample-seed",
    apply: "build" as const,
    closeBundle() {
      if (process.env.VITE_ENABLE_SAMPLE_SEED === "true") {
        console.warn(
          "\n  [ledsone] WARNING: VITE_ENABLE_SAMPLE_SEED=true — sample datasets left " +
            "in dist/seed/. This build must NOT be deployed with real company data.\n"
        );
        return;
      }
      const dir = fileURLToPath(new URL("./dist/seed", import.meta.url));
      if (!existsSync(dir)) return;
      let removed = 0;
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        rmSync(join(dir, name));
        removed++;
      }
      if (removed > 0) {
        console.log(
          `\n  [ledsone] removed ${removed} sample dataset(s) from dist/seed/ — ` +
            `real company data is never deployed as a public asset.`
        );
      }
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwind(), stripSampleSeed()],
  resolve: {
    alias: {
      // The proven domain package. Phase 2 asserts it reproduces the original
      // dashboard exactly, so the UI must never re-implement a rule itself.
      "@domain": fileURLToPath(new URL("../src/domain", import.meta.url)),
    },
  },
  server: { port: 5174, strictPort: false },
  build: { outDir: "dist", sourcemap: true },
});
