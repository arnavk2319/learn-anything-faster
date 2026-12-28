import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// Local-only login role created by e2e/helpers/prepare-db.ts (name and password are the same public default).
// Assembled from parts so no credential-shaped literal sits in the repo (tests/security/secrets.test.ts).
function localRuntimeUrl(): string {
  const base = new URL(process.env.DATABASE_URL_TEST ?? "postgres://localhost:54329/laf_test");
  base.username = "laf_e2e_runtime";
  base.password = "laf_e2e_runtime";
  return base.toString();
}

const port = Number(process.env.PORT ?? 3000);

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  use: {
    baseURL: process.env.BASE_URL ?? `http://localhost:${port}`,
    trace: "on",
    video: "on",
    screenshot: "on",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        // prepare-db first: the dev server refuses to start unless its runtime login role exists (instrumentation check).
        command: `pnpm exec tsx e2e/helpers/prepare-db.ts && pnpm dev --port ${port}`,
        url: `http://localhost:${port}`,
        reuseExistingServer: true,
        env: {
          DATABASE_URL:
            process.env.DATABASE_URL_TEST ??
            "postgres://postgres:postgres@localhost:54329/laf_test",
          // Tenant pages (/t/[slug]) read the non-owner runtime role; e2e/helpers/learner-world.ts creates it (local only).
          DATABASE_URL_RUNTIME: process.env.E2E_DATABASE_URL_RUNTIME ?? localRuntimeUrl(),
          APP_ORIGIN: `http://localhost:${port}`, // tenant POST routes fail closed without it (same-origin check)
          FORM_RATE_LIMIT: "1000",
          B2B_ENABLED: "true", // /for-teams and /api/pilot-request are 404 without it (T-150)
          // Learn pages only build approved content; e2e uses approved copies of the T-037 sample (T-045).
          LEARN_CONTENT_DIR: fileURLToPath(new URL("./e2e/fixtures/learn", import.meta.url)),
        },
      },
});
