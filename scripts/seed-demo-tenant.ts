// Demo tenant seed (T-139). SYNTHETIC ONLY; never run against production. Local databases only.
// Run: pnpm exec tsx scripts/seed-demo-tenant.ts [--reset]   (reads DATABASE_URL_RUNTIME only)
import { assertRuntimeRole } from "../apps/web/lib/db/assert-runtime-role";
import { closeRuntimePool, getRuntimeHandle } from "../apps/web/lib/db/pool";
import { runDemoSeed } from "../apps/web/lib/tenant/demo-seed";

const code = await runDemoSeed(
  process.argv.slice(2),
  { out: (s) => console.log(s), err: (s) => console.error(s) },
  {
    env: process.env,
    now: () => new Date(),
    assertRole: async () => assertRuntimeRole(await getRuntimeHandle()),
  },
);
await closeRuntimePool();
process.exit(code);
