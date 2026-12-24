// Fallback (TENANT_DB_MODE=http): neon-http cannot hold a transaction, so statements are recorded while `fn` runs
// and sent as one db.batch([set_config, ...queries]). `fn` must therefore be a pure description (it cannot branch
// on a result mid-transaction). Unit-tested for statement order only; not exercised against Neon.
import { sql } from "drizzle-orm";
import { makeTenantTx, type Exec, type TenantRawTx, type TenantTx } from "./tenant-tx";

/** The slice of a neon-http drizzle db that the batch path needs. */
export interface BatchDb {
  execute(q: ReturnType<typeof sql>): PromiseLike<unknown>;
  batch(qs: [PromiseLike<unknown>, ...PromiseLike<unknown>[]]): PromiseLike<unknown[]>;
}

export async function runBatch<T>(
  db: BatchDb,
  tenantId: string,
  fn: (tx: TenantTx) => PromiseLike<T>,
): Promise<T> {
  const queued: PromiseLike<unknown>[] = [];
  const exec: Exec = (q) => {
    queued.push(q);
    return Promise.resolve([]);
  };
  // The neon-http db builds the same statements as a transaction handle.
  const tx = makeTenantTx(db as unknown as TenantRawTx, tenantId, exec, false);
  const result = await fn(tx);
  const first = db.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
  await db.batch([first, ...queued]);
  return result;
}

export async function createHttpDb(url: string): Promise<BatchDb> {
  const [{ neon }, { drizzle }] = await Promise.all([
    import("@neondatabase/serverless"),
    import("drizzle-orm/neon-http"),
  ]);
  return drizzle(neon(url)) as unknown as BatchDb;
}
