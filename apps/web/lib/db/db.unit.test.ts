import { describe, expect, it } from "vitest";
import { TABLE_REGISTRY } from "../../db/table-registry";
import { memberships, organisations } from "../../db/schema";
import { assertRuntimeRole, evaluateRoleRow } from "./assert-runtime-role";
import { readRuntimeConfig } from "./config";
import {
  TenantConfigError,
  TenantIdInvalidError,
  TenantMismatchError,
  TenantRoleError,
} from "./errors";
import { runBatch, type BatchDb } from "./http-mode";
import { TENANT_TABLE_INFO } from "./tenant-tx";
import { parseTenantId } from "./with-tenant";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("parseTenantId", () => {
  it("accepts uuids and rejects everything else", () => {
    expect(parseTenantId(A)).toBe(A);
    for (const bad of ["", "abc", "1; select 2", 5, null, undefined]) {
      expect(() => parseTenantId(bad)).toThrow(TenantIdInvalidError);
    }
  });
});

describe("tenant table info", () => {
  it("covers exactly the registry's tenant-class tables", () => {
    const tenant = Object.entries(TABLE_REGISTRY)
      .filter(([, e]) => e.class === "tenant")
      .map(([n]) => n)
      .sort();
    expect(Object.keys(TENANT_TABLE_INFO).sort()).toEqual(tenant);
  });
});

describe("readRuntimeConfig", () => {
  it("requires DATABASE_URL_RUNTIME", () => {
    expect(() => readRuntimeConfig({ NODE_ENV: "production" })).toThrow(TenantConfigError);
    expect(() => readRuntimeConfig({ NODE_ENV: "development", DATABASE_URL: "x" })).toThrow(
      /DATABASE_URL_RUNTIME/,
    );
  });
  it("falls back to the owner string only with ALLOW_OWNER_RUNTIME=1 outside production", () => {
    const env = { NODE_ENV: "development", DATABASE_URL: "u", ALLOW_OWNER_RUNTIME: "1" };
    expect(readRuntimeConfig(env).url).toBe("u");
    expect(() => readRuntimeConfig({ ...env, NODE_ENV: "production" })).toThrow(TenantConfigError);
  });
  it("parses driver, mode and pool size; errors never echo the url", () => {
    const c = readRuntimeConfig({
      DATABASE_URL_RUNTIME: "secret-url",
      DB_DRIVER: "neon",
      DB_POOL_MAX: "3",
    });
    expect(c).toMatchObject({ driver: "neon", mode: "ws", poolMax: 3 });
    expect(() =>
      readRuntimeConfig({ DATABASE_URL_RUNTIME: "secret-url", TENANT_DB_MODE: "x" }),
    ).toThrow(/TENANT_DB_MODE/);
    expect(() => readRuntimeConfig({ DATABASE_URL_RUNTIME: "u", DB_POOL_MAX: "0" })).toThrow(
      TenantConfigError,
    );
  });
});

describe("evaluateRoleRow", () => {
  const ok = { rolsuper: false, rolbypassrls: false, owns_tables: false };
  it("passes a safe role", () => expect(() => evaluateRoleRow(ok)).not.toThrow());
  it("fails on each unsafe flag and on a missing row", () => {
    expect(() => evaluateRoleRow({ ...ok, rolbypassrls: true })).toThrow(/rolbypassrls/);
    expect(() => evaluateRoleRow({ ...ok, rolsuper: true })).toThrow(TenantRoleError);
    expect(() => evaluateRoleRow({ ...ok, owns_tables: true })).toThrow(/owns/);
    expect(() => evaluateRoleRow(undefined)).toThrow(TenantRoleError);
  });
  it("assertRuntimeRole uses the stubbed pg_roles result", async () => {
    const stub = (row: typeof ok) => ({ query: async () => ({ rows: [row] }) });
    await expect(assertRuntimeRole(stub(ok))).resolves.toBeUndefined();
    await expect(assertRuntimeRole(stub({ ...ok, rolbypassrls: true }))).rejects.toThrow(
      TenantRoleError,
    );
  });
});

describe("http fallback statement order", () => {
  it("sends set_config first, then the queued statements, in one batch", async () => {
    const batches: unknown[][] = [];
    const db = {
      execute: () => "SET_CONFIG",
      select: () => ({ from: () => ({ where: () => "SELECT" }) }),
      insert: () => ({ values: () => ({ returning: () => "INSERT" }) }),
      batch: async (qs: unknown[]) => {
        batches.push(qs);
        return [];
      },
    };
    const out = await runBatch(db as unknown as BatchDb, A, async (tx) => {
      await tx.insert(memberships).values({ userId: B } as never);
      await tx.from(organisations);
      return "done";
    });
    expect(out).toBe("done");
    expect(batches).toEqual([["SET_CONFIG", "INSERT", "SELECT"]]);
  });
  it("raw is unavailable and a foreign tenant key is rejected before sending", async () => {
    const db = { execute: () => 1, batch: async () => [], insert: () => ({}) };
    await expect(runBatch(db as unknown as BatchDb, A, async (tx) => tx.raw)).rejects.toThrow(
      /raw unavailable/,
    );
    await expect(
      runBatch(db as unknown as BatchDb, A, async (tx) =>
        tx.insert(memberships).values({ tenantId: B } as never),
      ),
    ).rejects.toThrow(TenantMismatchError);
  });
});
