// T-135: authz guard (real transaction, role re-read per request) against the local T-127 Postgres, as a non-bypass laf_runtime role.
// Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";
import * as schema from "../../apps/web/db/schema";
import { drizzle } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[authz-guard] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t135_${suffix}`;
// Own login role, member of laf_runtime so its RLS policies apply; avoids fighting over laf_runtime's password.
const ROLE = `laf_t135_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const ORIGIN = "http://localhost:3000";
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
const slugA = `alpha-${suffix}`;
const slugB = `bravo-${suffix}`;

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
let adminA = "";
let learnerA = "";
let memberB = "";

async function applyMigrations(pool: pg.Pool): Promise<void> {
  const dir = join(process.cwd(), "apps/web/db/migrations");
  const ups = readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
  for (const f of ups) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await pool.query(stmt);
    }
  }
}

beforeAll(async () => {
  if (!AVAILABLE) return;
  admin = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  admin.on("error", () => undefined);
  await admin.query(`CREATE DATABASE ${DB}`);
  owner = new pg.Pool({ connectionString: urlFor(DB), max: 4 });
  owner.on("error", () => undefined);
  await applyMigrations(owner);
  // laf_runtime may be created concurrently by the withTenant test file; never alter its password here.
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
  const [a, b] = await od
    .insert(schema.organisations)
    .values([
      { slug: slugA, name: "Alpha" },
      { slug: slugB, name: "Bravo" },
    ])
    .returning();
  tenantA = a!.id;
  tenantB = b!.id;
  await od.insert(schema.tenantSlugs).values([
    { slug: slugA, tenantId: tenantA },
    { slug: slugB, tenantId: tenantB },
  ]);
  const us = await od
    .insert(schema.users)
    .values(["adm", "lrn", "adb"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active", role: "tenant_admin" },
      { tenantId: tenantA, userId: us[1]!.id, status: "active" },
      { tenantId: tenantB, userId: us[2]!.id, status: "active", role: "tenant_admin" },
    ])
    .returning();
  adminA = ms[0]!.id;
  learnerA = ms[1]!.id;
  memberB = ms[2]!.id;
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "5";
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

async function setup(sessionRole: "learner" | "tenant_admin", membershipId: string, stale = false) {
  const [guardMod, dbMod] = await Promise.all([
    import("../../apps/web/lib/authz/guard"),
    import("../../apps/web/lib/db"),
  ]);
  const { eq } = await import("../../apps/web/lib/db/testing");
  // Provider reads membership from the DB on every request (never cached), like the T-133 provider.
  const sessions = {
    get: async () => {
      const m = await dbMod.withTenant(dbMod.parseTenantId(tenantA), async (tx) =>
        (await tx.from(schema.memberships).where(eq(schema.memberships.id, membershipId))).at(0),
      );
      if (!m || m.status !== "active") return null;
      return {
        userId: m.userId,
        tenantIds: [tenantA as never],
        sessionTenantId: tenantA as never,
        membershipId,
        // stale: the provider "read" the old role before the demotion landed.
        role: stale ? sessionRole : m.role,
      };
    },
  };
  const guard = guardMod.createGuard({ sessions, appOrigin: () => ORIGIN });
  const target =
    (id: string): Resolver =>
    async ({ tx }) => {
      const m = (await tx.from(schema.memberships).where(eq(schema.memberships.id, id))).at(0);
      return m ? { tenantId: m.tenantId as never, ownerMembershipId: m.id } : null;
    };
  const del = (action: "members.read" | "members.change_role") =>
    guard.withAuthz(
      action,
      async (c: Parameters<Resolver>[0]) => target(c.params.id)(c),
      async ({ tx, params }) => {
        if (action === "members.change_role")
          await tx
            .update(schema.memberships)
            .set({ role: "tenant_admin" })
            .where(eq(schema.memberships.id, params.id));
        return Response.json({ ok: true });
      },
    );
  const call = (action: "members.read" | "members.change_role", id: string, slug = slugA) =>
    del(action)(
      new Request(`${ORIGIN}/t/${slug}/m/${id}`, {
        method: action === "members.read" ? "GET" : "POST",
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ id }) },
    );
  return { call };
}
type Resolver = (c: {
  tx: import("../../apps/web/lib/db").TenantTx;
  req: Request;
  params: { id: string };
  tenantId: import("../../apps/web/lib/db").TenantId;
}) => Promise<{
  tenantId: import("../../apps/web/lib/db").TenantId;
  ownerMembershipId?: string;
} | null>;

const roleOf = async (id: string) =>
  (await owner.query("select role, status from memberships where id = $1", [id])).rows[0];

describe.skipIf(!AVAILABLE)("authz guard against a real database", () => {
  it("an admin reads a member; demoting the admin in the DB denies the very next request", async () => {
    const h = await setup("tenant_admin", adminA);
    expect((await h.call("members.read", learnerA)).status).toBe(200);
    await owner.query("update memberships set role = 'learner' where id = $1", [adminA]);
    expect((await h.call("members.read", learnerA)).status).toBe(403);
    await owner.query("update memberships set role = 'tenant_admin' where id = $1", [adminA]);
    expect((await h.call("members.read", learnerA)).status).toBe(200);
  });

  it("deactivating a member makes the next request 401", async () => {
    const h = await setup("tenant_admin", adminA);
    expect((await h.call("members.read", learnerA)).status).toBe(200);
    await owner.query(
      "update memberships set status = 'deactivated', deactivated_at = now() where id = $1",
      [adminA],
    );
    expect((await h.call("members.read", learnerA)).status).toBe(401);
    await owner.query(
      "update memberships set status = 'active', deactivated_at = null where id = $1",
      [adminA],
    );
  });

  it("a demotion between the provider read and the write yields 401 and no write", async () => {
    const h = await setup("tenant_admin", adminA, true); // provider still reports tenant_admin
    await owner.query("update memberships set role = 'learner' where id = $1", [adminA]);
    const r = await h.call("members.change_role", learnerA);
    expect(r.status).toBe(401);
    expect((await roleOf(learnerA)).role).toBe("learner");
    await owner.query("update memberships set role = 'tenant_admin' where id = $1", [adminA]);
  });

  it("an admin of tenant A cannot reach tenant B's member id (404, same as a missing id)", async () => {
    const h = await setup("tenant_admin", adminA);
    const cross = await h.call("members.read", memberB);
    const missing = await h.call("members.read", "00000000-0000-4000-8000-000000000000");
    expect(cross.status).toBe(404);
    expect(await cross.text()).toBe(await missing.text());
    expect(missing.status).toBe(404);
  });
});
