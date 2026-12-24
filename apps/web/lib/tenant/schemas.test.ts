import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { TABLE_REGISTRY } from "../../db/table-registry";
import { RESERVED_SLUGS } from "./reserved-slugs";
import { membershipSchema, organisationSchema, tenantSlug, userSchema } from "./schemas";

const id = "11111111-1111-4111-8111-111111111111";
const now = new Date();
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
const membership = {
  id,
  tenantId: id,
  userId: id,
  role: "learner",
  status: "active",
  deactivatedAt: null,
  createdAt: now,
} as const;

describe("tenant Zod schemas", () => {
  it("round-trips valid rows", () => {
    const org = {
      id,
      slug: "acme-co",
      name: "Acme",
      status: "active",
      createdAt: now,
      deletedAt: null,
    };
    expect(organisationSchema.parse(org)).toEqual(org);
    const user = { id, email: mail("a"), createdAt: now };
    expect(userSchema.parse(user)).toEqual(user);
    expect(membershipSchema.parse(membership)).toEqual(membership);
  });
  it("rejects an invalid role and platform_admin", () => {
    expect(membershipSchema.safeParse({ ...membership, role: "manager" }).success).toBe(false);
    expect(membershipSchema.safeParse({ ...membership, role: "platform_admin" }).success).toBe(
      false,
    );
  });
  it("enforces deactivated_at consistency", () => {
    expect(membershipSchema.safeParse({ ...membership, status: "deactivated" }).success).toBe(
      false,
    );
    expect(
      membershipSchema.safeParse({ ...membership, status: "deactivated", deactivatedAt: now })
        .success,
    ).toBe(true);
  });
  it("rejects bad slugs and uppercase emails", () => {
    for (const s of ["admin", "ab", "a--b", "-ab", "Acme", "t"])
      expect(tenantSlug.safeParse(s).success).toBe(false);
    expect(userSchema.safeParse({ id, email: mail("A"), createdAt: now }).success).toBe(false);
  });
  it("reserved list equals the migration SQL list", () => {
    const dir = join(process.cwd(), "apps/web/db/migrations");
    const f = readdirSync(dir).find((n) => n.startsWith("0004_") && !n.endsWith(".down.sql"))!;
    const sql = readFileSync(join(dir, f), "utf8");
    const m = /organisations_slug_not_reserved" CHECK \(slug NOT IN \(([^)]*)\)/.exec(sql)!;
    const listed = [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(new Set(listed)).toEqual(new Set(RESERVED_SLUGS));
  });
});

describe("table registry", () => {
  it("classifies every Drizzle table and nothing else", () => {
    const exported: unknown[] = Object.values(schema);
    const names = exported
      .filter((v): v is PgTable => is(v, PgTable))
      .map((t) => getTableName(t))
      .sort();
    expect(Object.keys(TABLE_REGISTRY).sort()).toEqual(names);
  });
  it("classifies the new tables", () => {
    expect(TABLE_REGISTRY.organisations).toMatchObject({ class: "tenant", tenantKey: "id" });
    expect(TABLE_REGISTRY.memberships).toMatchObject({ class: "tenant", tenantKey: "tenant_id" });
    expect(TABLE_REGISTRY.users?.class).toBe("identity");
    expect(TABLE_REGISTRY.tenant_slugs?.class).toBe("identity");
    expect(TABLE_REGISTRY.roles?.class).toBe("global");
  });
});
