import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@laf/graph": fileURLToPath(new URL("packages/graph/src/index.ts", import.meta.url)) },
  },
  test: {
    // Each file opens several pg pools against one local Postgres (max_connections 100); in parallel
    // they exhaust it ("too many clients"), which surfaced as 500s. Two workers stay well under.
    maxWorkers: 2,
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 40_000,
    globalSetup: ["tests/integration/global-setup.ts"],
  },
});
