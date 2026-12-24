// withTenant: the only way request code reaches tenant tables (ADR-0021 s2, T-130 design s1).
// One transaction; first statement sets app.tenant_id via a bind parameter (transaction-local, is_local = true).
import { sql } from "drizzle-orm";
import { z } from "zod";
import { TenantIdInvalidError } from "./errors";
import { readRuntimeConfig } from "./config";
import { createHttpDb, runBatch } from "./http-mode";
import { getRuntimeHandle } from "./pool";
import { makeTenantTx, type TenantTx } from "./tenant-tx";

export type TenantId = string & { readonly __brand: "TenantId" };

const uuid = z.uuid();

export function parseTenantId(v: unknown): TenantId {
  const r = uuid.safeParse(v);
  if (!r.success) throw new TenantIdInvalidError();
  return r.data as TenantId;
}

export async function withTenant<T>(
  tenantId: TenantId,
  fn: (tx: TenantTx) => PromiseLike<T>,
): Promise<T> {
  const id = parseTenantId(tenantId);
  const config = readRuntimeConfig();
  if (config.mode === "http") return runBatch(await createHttpDb(config.url), id, fn);
  const { db } = await getRuntimeHandle();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${id}, true)`);
    // The callback's own throw rolls the transaction back and propagates unchanged.
    return await fn(makeTenantTx(tx, id, (q) => q as PromiseLike<unknown[]>));
  });
}
