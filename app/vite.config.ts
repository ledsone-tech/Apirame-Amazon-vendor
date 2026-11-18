import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwind()],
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
