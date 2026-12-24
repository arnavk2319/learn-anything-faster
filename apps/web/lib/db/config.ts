// The only reader of the runtime DB variables (ADR-0021 s2, T-130 design s2).
import { TenantConfigError } from "./errors";

export type TenantDbMode = "ws" | "http";
export interface RuntimeDbConfig {
  url: string;
  driver: "neon" | "pg";
  mode: TenantDbMode;
  poolMax: number;
}

type Env = Record<string, string | undefined>;

/**
 * Runtime reads DATABASE_URL_RUNTIME only (the laf_runtime role). The owner string is used solely when
 * ALLOW_OWNER_RUNTIME=1 outside production, so the owner role is never picked up silently.
 */
export function readRuntimeConfig(env: Env = process.env): RuntimeDbConfig {
  const prod = env.NODE_ENV === "production";
  let url = env.DATABASE_URL_RUNTIME;
  if (!url) {
    if (!prod && env.ALLOW_OWNER_RUNTIME === "1") url = env.DATABASE_URL;
    if (!url) throw new TenantConfigError("DATABASE_URL_RUNTIME is not set");
  }
  const mode = env.TENANT_DB_MODE ?? "ws";
  if (mode !== "ws" && mode !== "http") {
    throw new TenantConfigError('TENANT_DB_MODE must be "ws" or "http"');
  }
  const rawMax = env.DB_POOL_MAX;
  const poolMax = rawMax === undefined ? 10 : Number(rawMax);
  if (!Number.isInteger(poolMax) || poolMax < 1) {
    throw new TenantConfigError("DB_POOL_MAX must be a positive integer");
  }
  return { url, driver: env.DB_DRIVER === "neon" ? "neon" : "pg", mode, poolMax };
}
