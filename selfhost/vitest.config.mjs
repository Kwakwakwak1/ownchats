import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const bindings = fileURLToPath(new URL("./test-env.mjs", import.meta.url));
export default defineConfig({
  resolve: { alias: { "cloudflare:test": bindings, "cloudflare:workers": bindings } },
  test: {
    include: ["test/**/*.test.ts", "selfhost/*.spec.mjs"],
    // D1's billed row counts aren't available through SQLite.
    exclude: ["test/reads.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
