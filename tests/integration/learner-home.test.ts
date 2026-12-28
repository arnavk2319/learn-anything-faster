// T-154: learner home data against local Postgres as a non-bypass runtime role.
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
if (!AVAILABLE) console.warn("[learner-home] local Postgres unavailable: SKIPPED");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t154_${suffix}`;
const ROLE = `laf_t154_${suffix}`;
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
let memberA = ""; // membership id of the learner
let memberOther = ""; // another member of tenant A
let od: ReturnType<typeof drizzle<typeof schema>>;

// r-from covers t1. Targets r-to-N require t3 <- t2 <- t1, so delta = [t2, t3] (total 2). r-soon is coming_soon.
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
  od = drizzle(owner, { schema });
  await od
    .insert(schema.topics)
    .values(["t1", "t2", "t3"].map((id) => ({ id, name: id, area: "x", why: "y", estHours: 1 })));
  await od.insert(schema.roles).values([
    { id: "r-from", name: "From", status: "live" },
    { id: "r-to-0", name: "To 0", status: "live" },
    { id: "r-soon", name: "Soon", status: "coming_soon" },
  ]);
  await od.insert(schema.roleTopics).values([
    { roleId: "r-from", topicId: "t1", kind: "covers" },
    { roleId: "r-to-0", topicId: "t3", kind: "requires" },
    { roleId: "r-soon", topicId: "t3", kind: "requires" },
  ]);
  await od.insert(schema.topicEdges).values([
    { topicId: "t3", prerequisiteId: "t2" },
    { topicId: "t2", prerequisiteId: "t1" },
  ]);
  const orgs = await od
    .insert(schema.organisations)
    .values([
      { slug: `alpha-${suffix}`, name: "Alpha" },
      { slug: `bravo-${suffix}`, name: "Bravo" },
    ])
    .returning();
  tenantA = orgs.find((o) => o.name === "Alpha")!.id;
  tenantB = orgs.find((o) => o.name === "Bravo")!.id;
  const us = await od
    .insert(schema.users)
    .values(["a-l", "a-o", "b-l"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const user = (n: string) => us.find((u) => u.email === mail(`${n}-${suffix}`))!;
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: user("a-l").id, status: "active" as const },
      { tenantId: tenantA, userId: user("a-o").id, status: "active" as const },
      { tenantId: tenantB, userId: user("b-l").id, status: "active" as const },
    ])
    .returning();
  memberA = ms.find((m) => m.userId === user("a-l").id)!.id;
  memberOther = ms.find((m) => m.userId === user("a-o").id)!.id;
  await od.insert(schema.pathAssignments).values([
    {
      tenantId: tenantA,
      fromRole: "r-from",
      toRole: "r-to-0",
      assignedByMembershipId: memberOther,
    },
    {
      tenantId: tenantA,
      fromRole: "r-from",
      toRole: "r-soon",
      assignedByMembershipId: memberOther,
    },
  ]);
  await od.insert(schema.progress).values([
    { tenantId: tenantA, membershipId: memberA, topicId: "t1", state: "done" }, // covered: not on the path
    { tenantId: tenantA, membershipId: memberA, topicId: "t2", state: "done" },
    { tenantId: tenantA, membershipId: memberA, topicId: "t3", state: "opened" },
    // The other member finished everything: must never leak into memberA's counts.
    { tenantId: tenantA, membershipId: memberOther, topicId: "t2", state: "done" },
    { tenantId: tenantA, membershipId: memberOther, topicId: "t3", state: "done" },
  ]);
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

async function run(tenant: string, membership: string) {
  const { withTenant } = await import("../../apps/web/lib/db");
  const { loadLearnerPaths } = await import("../../apps/web/lib/learner/home");
  let statements = 0;
  let counted = 0;
  const paths = await withTenant(tenant as never, async (tx) => {
    const raw = tx.raw;
    const orig = raw.execute.bind(raw);
    (raw as { execute: unknown }).execute = (...a: Parameters<typeof orig>) => {
      statements++;
      return orig(...a);
    };
    const res = await loadLearnerPaths(tx, membership);
    counted = statements;
    return res;
  });
  return { paths, statements: counted };
}

describe("T-154 learner home data", () => {
  dbIt("sees only available assigned paths with own done and total counts", async () => {
    const { paths } = await run(tenantA, memberA);
    expect(paths).toHaveLength(1); // the coming_soon pair is hidden
    expect(paths[0]).toMatchObject({ fromName: "From", toName: "To 0", total: 2, done: 1 });
  });

  dbIt("another member's progress never counts", async () => {
    const other = await run(tenantA, memberOther);
    expect(other.paths[0]).toMatchObject({ total: 2, done: 2 });
    const mine = await run(tenantA, memberA);
    expect(mine.paths[0]!.done).toBe(1);
  });

  dbIt("statement count is constant (at most 4) for 1 and for 10 paths", async () => {
    const one = await run(tenantA, memberA);
    expect(one.statements).toBeLessThanOrEqual(4);
    const extra = Array.from({ length: 9 }, (_, i) => `r-to-${i + 1}`);
    await od
      .insert(schema.roles)
      .values(extra.map((id) => ({ id, name: id, status: "live" as const })));
    await od
      .insert(schema.roleTopics)
      .values(extra.map((id) => ({ roleId: id, topicId: "t3", kind: "requires" as const })));
    await od.insert(schema.pathAssignments).values(
      extra.map((id) => ({
        tenantId: tenantA,
        fromRole: "r-from",
        toRole: id,
        assignedByMembershipId: memberOther,
      })),
    );
    const ten = await run(tenantA, memberA);
    expect(ten.paths).toHaveLength(10);
    expect(ten.statements).toBe(one.statements);
  });

  dbIt("tenant B sees nothing of tenant A", async () => {
    const { paths } = await run(tenantB, memberA); // A's membership id inside B's transaction
    expect(paths).toEqual([]);
  });
});
