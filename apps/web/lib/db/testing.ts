// Test-only: wraps a pg pool or client in a drizzle db (tests pin a schema through a client). Keeps driver imports
// inside lib/db (tenant guard G5) and resolves the same drizzle instance as app code.
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import type { FormDb } from "../forms/service";

export { drizzle };
export { eq, sql } from "drizzle-orm";

export const formDbFromPg = (c: Pool | PoolClient): FormDb => drizzle(c);
export const roadmapDbFromPg = (c: Pool | PoolClient) => drizzle(c);
