// Test-only re-exports so root-level integration tests resolve the same drizzle instance as app code.
export { drizzle } from "drizzle-orm/node-postgres";
export { eq, sql } from "drizzle-orm";
