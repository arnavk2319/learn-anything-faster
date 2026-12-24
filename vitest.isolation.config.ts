import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/isolation/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 40_000,
    globalSetup: ["tests/isolation/global-setup.ts"],
  },
});
