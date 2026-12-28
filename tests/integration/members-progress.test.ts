// T-148: admin members + progress aggregate against local Postgres as a non-bypass runtime role.
// Synthetic data only. Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";
import * as schema from "../../apps/web/db/schema";
import { drizzle } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[members-progress] local Postgres unavailable: SKIPPED");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t148_${suffix}`;
const ROLE = `laf_t148_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
const urlFor = (db: string, user?: string, password?: string) => {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
};

let admin: pg.Pool;
let owner: pg.Pool;
let tenantA = "";
let tenantB = "";
let bEmail = "";
// Path: "r-from" covers t1; "r-to" requires t3 which needs t2 which needs t1. Delta = [t2, t3], total 2.
const MEMBERS = 120;

beforeAll(async () => {
  if (!AVAILABLE) return;
  admin = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  admin.on("error", () => undefined);
  await admin.query(`CREATE DATABASE ${DB}`);
  owner = new pg.Pool({ connectionString: urlFor(DB), max: 4 });
  owner.on("error", () => undefined);
  const dir = join(process.cwd(), "apps/web/db/migrations");
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort()) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await owner.query(stmt);
    }
  }
  await admin.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
         CREATE ROLE laf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
       END IF;
     EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
  );
  await admin.query(
    `CREATE ROLE ${ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${ROLE_PW}' IN ROLE laf_runtime`,
  );
  await admin.query(`GRANT CONNECT ON DATABASE ${DB} TO ${ROLE}`);
  for (const stmt of [
    `GRANT USAGE ON SCHEMA public TO ${ROLE}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`,
  ]) {
    await owner.query(stmt);
  }
  const od = drizzle(owner, { schema });
  await od
    .insert(schema.topics)
    .values(["t1", "t2", "t3"].map((id) => ({ id, name: id, area: "x", why: "y", estHours: 1 })));
  await od.insert(schema.roles).values([
    { id: "r-from", name: "From", status: "live" },
    { id: "r-to", name: "To", status: "live" },
  ]);
  await od.insert(schema.roleTopics).values([
    { roleId: "r-from", topicId: "t1", kind: "covers" },
    { roleId: "r-to", topicId: "t3", kind: "requires" },
  ]);
  await od.insert(schema.topicEdges).values([
    { topicId: "t3", prerequisiteId: "t2" },
    { topicId: "t2", prerequisiteId: "t1" },
  ]);
  const [a, b] = await od
    .insert(schema.organisations)
    .values([
      { slug: `alpha-${suffix}`, name: "Alpha" },
      { slug: `bravo-${suffix}`, name: "Bravo" },
    ])
    .returning();
  tenantA = a!.id;
  tenantB = b!.id;
  const names = [
    ...Array.from({ length: MEMBERS }, (_, i) => `a${String(i).padStart(3, "0")}`),
    "b0",
  ];
  const us = await od
    .insert(schema.users)
    .values(names.map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  // returning() order is not guaranteed: index by email.
  const byEmail = new Map(us.map((u) => [u.email, u]));
  const user = (n: string) => byEmail.get(mail(`${n}-${suffix}`))!;
  bEmail = user("b0").email;
  const ms = await od
    .insert(schema.memberships)
    .values([
      ...names.slice(0, MEMBERS).map((n, i) => ({
        tenantId: tenantA,
        userId: user(n).id,
        status: "active" as const,
        role: i === 0 ? ("tenant_admin" as const) : ("learner" as const),
      })),
      { tenantId: tenantB, userId: user("b0").id, status: "active" as const },
    ])
    .returning();
  const mByUser = new Map(ms.map((m) => [m.userId, m]));
  await od.insert(schema.pathAssignments).values({
    tenantId: tenantA,
    fromRole: "r-from",
    toRole: "r-to",
    assignedByMembershipId: mByUser.get(user("a000").id)!.id,
  });
  // Member i: i%3==0 done t2 and t3 (2 of 2); i%3==1 done t2, opened t3 (1 of 2); i%3==2 only t1 (0 of 2).
  // t1 is covered by the source role, so it is not on the path and must not count.
  const rows: (typeof schema.progress.$inferInsert)[] = [];
  names.slice(0, MEMBERS).forEach((n, i) => {
    const m = mByUser.get(user(n).id)!;
    rows.push({ tenantId: tenantA, membershipId: m.id, topicId: "t1", state: "done" });
    if (i % 3 === 0) {
      rows.push({ tenantId: tenantA, membershipId: m.id, topicId: "t2", state: "done" });
      rows.push({ tenantId: tenantA, membershipId: m.id, topicId: "t3", state: "done" });
    } else if (i % 3 === 1) {
      rows.push({ tenantId: tenantA, membershipId: m.id, topicId: "t2", state: "done" });
      rows.push({ tenantId: tenantA, membershipId: m.id, topicId: "t3", state: "opened" });
    }
  });
  rows.push({
    tenantId: tenantB,
    membershipId: mByUser.get(user("b0").id)!.id,
    topicId: "t2",
    state: "done",
  });
  await od.insert(schema.progress).values(rows);
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "8";
  process.env.NODE_ENV = "test";
});

afterAll(async () => {
  if (!AVAILABLE) return;
  const { closeRuntimePool } = await import("../../apps/web/lib/db/pool");
  await closeRuntimePool();
  await owner.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} `);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
});

const dbIt = AVAILABLE ? it : it.skip;

type Q = Parameters<
  typeof import("../../apps/web/lib/members/progress-list").listMemberProgress
>[1];

async function run(tenant: string, q: Q) {
  const { withTenant } = await import("../../apps/web/lib/db");
  const { listMemberProgress } = await import("../../apps/web/lib/members/progress-list");
  let statements = 0;
  let listed = 0;
  const page = await withTenant(tenant as never, async (tx) => {
    const raw = tx.raw;
    const orig = raw.execute.bind(raw);
    // Count the statements the listing issues on the guard's transaction.
    (raw as { execute: unknown }).execute = (...a: Parameters<typeof orig>) => {
      statements++;
      return orig(...a);
    };
    const res = await listMemberProgress(tx, q);
    listed = statements; // the transaction's own commit runs after the callback and is not the listing's
    return res;
  });
  return { page, statements: listed };
}

describe("T-148 admin members progress", () => {
  dbIt("page 1 has 50 rows, correct per-path counts, at most 3 statements", async () => {
    const { page, statements } = await run(tenantA, { sort: "name", dir: "asc", page: 1 });
    expect(page.total).toBe(MEMBERS);
    expect(page.rows).toHaveLength(50);
    expect(page.pageCount).toBe(3);
    expect(page.paths).toHaveLength(1);
    expect(page.paths[0]!.total).toBe(2);
    expect(statements).toBeLessThanOrEqual(3);
    page.rows.forEach((r, i) => {
      expect(r.done).toEqual([i % 3 === 0 ? 2 : i % 3 === 1 ? 1 : 0]);
    });
    expect(page.rows[0]!.role).toBe("tenant_admin");
  });

  dbIt("query count stays constant on the last page", async () => {
    const p3 = await run(tenantA, { page: 3 });
    expect(p3.page.rows).toHaveLength(20);
    expect(p3.statements).toBeLessThanOrEqual(3);
  });

  dbIt("sorts by last active and by name descending", async () => {
    const { page } = await run(tenantA, { sort: "last_active", dir: "desc", page: 1 });
    // Every member has progress rows, so all have a last-active value, newest first.
    const stamps = page.rows.map((r) => r.lastActive?.getTime() ?? 0);
    expect(stamps).toEqual([...stamps].sort((x, y) => y - x));
    const byName = (await run(tenantA, { sort: "name", dir: "desc", page: 1 })).page;
    expect(byName.rows[0]!.email.startsWith("a119")).toBe(true);
  });

  dbIt("tenant B admin never sees tenant A members or progress", async () => {
    const { page } = await run(tenantB, { page: 1 });
    expect(page.total).toBe(1);
    expect(page.rows.map((r) => r.email)).toEqual([bEmail]);
    expect(page.paths).toEqual([]);
    expect(page.rows[0]!.done).toEqual([]);
    expect(JSON.stringify(page)).not.toContain("a000");
  });
});
