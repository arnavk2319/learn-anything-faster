// One lazy module-level pool per process (never per request). Drivers are imported only here.
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { RoleRow } from "./assert-runtime-role";
import { readRuntimeConfig, type RuntimeDbConfig } from "./config";
import * as schema from "../../db/schema";

export type RuntimeDb = NodePgDatabase<typeof schema>;

export interface RuntimeHandle {
  config: RuntimeDbConfig;
  db: RuntimeDb;
  query(sql: string): Promise<{ rows: RoleRow[] }>;
  end(): Promise<void>;
}

// An idle client dying (server restart, failover) must not surface as an unhandled event; the next query reconnects.
function onIdleError(): void {}

let handle: Promise<RuntimeHandle> | undefined;

async function create(): Promise<RuntimeHandle> {
  const config = readRuntimeConfig();
  if (config.driver === "neon") {
    const [{ drizzle }, neon, { default: ws }] = await Promise.all([
      import("drizzle-orm/neon-serverless"),
      import("@neondatabase/serverless"),
      import("ws"),
    ]);
    neon.neonConfig.webSocketConstructor = ws;
    const pool = new neon.Pool({ connectionString: config.url, max: config.poolMax });
    pool.on("error", onIdleError);
    return {
      config,
      // The neon and node-postgres drizzle types differ only in the driver generic; the query API is identical.
      db: drizzle(pool, { schema }) as unknown as RuntimeDb,
      query: (sql) => pool.query(sql) as unknown as Promise<{ rows: RoleRow[] }>,
      end: () => pool.end(),
    };
  }
  const [{ drizzle }, { default: pg }] = await Promise.all([
    import("drizzle-orm/node-postgres"),
    import("pg"),
  ]);
  const pool = new pg.Pool({ connectionString: config.url, max: config.poolMax });
  pool.on("error", onIdleError);
  return {
    config,
    db: drizzle(pool, { schema }),
    query: (sql) => pool.query(sql) as unknown as Promise<{ rows: RoleRow[] }>,
    end: () => pool.end(),
  };
}

export function getRuntimeHandle(): Promise<RuntimeHandle> {
  handle ??= create().catch((e: unknown) => {
    handle = undefined; // allow retry after a config fix
    throw e;
  });
  return handle;
}

/** Tests and graceful shutdown. */
export async function closeRuntimePool(): Promise<void> {
  const h = await handle?.catch(() => undefined);
  handle = undefined;
  await h?.end();
}
