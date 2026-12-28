// Runs before the dev server (playwright.config.ts webServer.command): migrations, the e2e catalog and the local
// non-owner runtime role that tenant pages connect as. Local test database only.
import { closeWorld, ensureSchemaAndRole } from "./learner-world.ts";

await ensureSchemaAndRole();
await closeWorld();
