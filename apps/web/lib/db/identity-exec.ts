// Identity-class SQL runs on any executor with `execute`: the runtime db, or `tx.raw` inside withTenant.
import type { SQL } from "drizzle-orm";
import { getRuntimeHandle } from "./pool";

export type IdentityExec = { execute: (q: SQL) => PromiseLike<unknown> };

export const rowsOf = (res: unknown): Record<string, unknown>[] => {
  const r = res as { rows?: Record<string, unknown>[] } | Record<string, unknown>[] | null;
  return Array.isArray(r) ? r : (r?.rows ?? []);
};

export async function runtimeExec(): Promise<IdentityExec> {
  return (await getRuntimeHandle()).db as unknown as IdentityExec;
}
