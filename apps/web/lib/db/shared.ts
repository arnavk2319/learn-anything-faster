// Handle for GLOBAL-class tables only (catalog, anonymous forms, rate limits; see db/table-registry.ts).
// Same runtime-role pool as withTenant, but no tenant context is set: never use it for tenant tables (RLS would
// return nothing or fail closed). Least privilege is enforced by the grants in migration 0005, not by this wrapper.
import { getRuntimeHandle, type RuntimeDb } from "./pool";

export type SharedDb = RuntimeDb;

export async function sharedDb(): Promise<SharedDb> {
  return (await getRuntimeHandle()).db;
}
