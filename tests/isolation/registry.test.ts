// T-131: the table registry must describe the live catalog exactly (ADR-0021 s7).
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_REGISTRY, type TableEntry } from "../../apps/web/db/table-registry";
import { closeAll, findRegistryProblems, fmt, isoAvailable, makePool, ownerUrl } from "./helpers";

const AVAILABLE = isoAvailable();

function registryProblems(reg: Record<string, TableEntry>): string[] {
  return Object.entries(reg).flatMap(([name, e]) => [
    ...(typeof e.reason !== "string" || e.reason.trim() === "" ? [`${name}: reason is blank`] : []),
    ...(!Array.isArray(e.runtime) ? [`${name}: runtime grant list is missing`] : []),
  ]);
}
let owner: pg.Pool;

beforeAll(() => {
  if (AVAILABLE) owner = makePool(ownerUrl());
});
afterAll(closeAll);

describe.skipIf(!AVAILABLE)("table registry vs pg_class", () => {
  it("every table is registered and every tenant table is fully protected", async () => {
    expect(fmt(await findRegistryProblems(owner))).toEqual([]);
  });

  it("registry entries are well formed", () => {
    for (const [name, e] of Object.entries(TABLE_REGISTRY)) {
      expect(["global", "tenant", "identity"], name).toContain(e.class);
      if (e.class === "tenant") expect(["tenant_id", "id"], name).toContain(e.tenantKey);
    }
  });

  it("every entry has a non-blank reason and a runtime grant list", () => {
    expect(registryProblems(TABLE_REGISTRY)).toEqual([]);
  });

  it("a missing reason or runtime list is reported by name", () => {
    const bad = {
      blank: { class: "global", reason: "  ", runtime: ["select"] },
      nolist: { class: "global", reason: "why", runtime: undefined },
      fine: { class: "global", reason: "why", runtime: ["select"] },
    } as unknown as Record<string, TableEntry>;
    expect(registryProblems(bad)).toEqual([
      "blank: reason is blank",
      "nolist: runtime grant list is missing",
    ]);
  });
});

describe.skipIf(!AVAILABLE)("the registry check catches regressions (negative proofs)", () => {
  const schema = `iso_neg_${randomBytes(4).toString("hex")}`;
  const base = { reason: "fixture", runtime: ["select"] } as const;
  const registry: Record<string, TableEntry> = {
    ok_tenant: { ...base, class: "tenant", tenantKey: "tenant_id" },
    no_force: { ...base, class: "tenant", tenantKey: "tenant_id" },
    no_check: { ...base, class: "tenant", tenantKey: "tenant_id" },
    nullable_key: { ...base, class: "tenant", tenantKey: "tenant_id" },
    ghost: { ...base, class: "global" },
  };
  const policy = (t: string, withCheck = true) =>
    `create policy p on ${schema}.${t} using (tenant_id = current_setting('app.tenant_id')::uuid)` +
    (withCheck ? " with check (tenant_id = current_setting('app.tenant_id')::uuid)" : "");

  it("names an unregistered table, a missing FORCE, a missing WITH CHECK, a nullable key", async () => {
    await owner.query(`create schema ${schema}`);
    try {
      for (const t of ["ok_tenant", "no_force", "no_check", "nullable_key", "surprise"]) {
        await owner.query(
          `create table ${schema}.${t} (id uuid primary key, tenant_id uuid ${t === "nullable_key" ? "" : "not null"})`,
        );
        await owner.query(`alter table ${schema}.${t} enable row level security`);
      }
      await owner.query(`alter table ${schema}.ok_tenant force row level security`);
      await owner.query(`alter table ${schema}.no_check force row level security`);
      await owner.query(`alter table ${schema}.nullable_key force row level security`);
      await owner.query(policy("ok_tenant"));
      await owner.query(policy("no_force"));
      await owner.query(policy("no_check", false));
      await owner.query(policy("nullable_key"));
      const msgs = fmt(await findRegistryProblems(owner, registry, schema));
      const has = (needle: string) => msgs.some((m) => m.includes(needle));
      expect(has("surprise: is not in")).toBe(true);
      expect(has("no_force: tenant table lacks FORCE")).toBe(true);
      expect(has("no_check: tenant table has no policy")).toBe(true);
      expect(has("nullable_key: tenant_id is not NOT NULL")).toBe(true);
      expect(has("ghost: is registered but does not exist")).toBe(true);
      expect(msgs.some((m) => m.startsWith("ok_tenant:"))).toBe(false);
    } finally {
      await owner.query(`drop schema ${schema} cascade`);
    }
  });
});
