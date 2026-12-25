// T-147: company path assignment API against the local Postgres as a non-bypass laf_runtime member role.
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
if (!AVAILABLE)
  console.warn("[path-assignments] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t147_${suffix}`;
const ROLE = `laf_t147_${suffix}`;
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
const mk = () => ({ user: "", membership: "", cookie: "" });
const A1 = mk(); // admin
const A2 = mk(); // learner
const A3 = mk(); // admin, deactivated later
const B1 = mk(); // admin
const ROLES = Array.from({ length: 8 }, (_, i) => `r-${i}`);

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
    .values([{ id: "t-one", name: "t", area: "x", why: "y", estHours: 1 }]);
  await od
    .insert(schema.roles)
    .values([
      ...ROLES.map((id) => ({ id, name: `Role ${id}`, status: "live" as const })),
      { id: "r-soon", name: "Soon", status: "coming_soon" as const },
      { id: "r-empty", name: "Empty", status: "live" as const },
    ]);
  await od
    .insert(schema.roleTopics)
    .values(ROLES.map((roleId) => ({ roleId, topicId: "t-one", kind: "requires" as const })));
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
    .values(["a1", "a2", "a3", "b1"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active", role: "tenant_admin" },
      { tenantId: tenantA, userId: us[1]!.id, status: "active", role: "learner" },
      { tenantId: tenantA, userId: us[2]!.id, status: "active", role: "tenant_admin" },
      { tenantId: tenantB, userId: us[3]!.id, status: "active", role: "tenant_admin" },
    ])
    .returning();
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "8";
  process.env.NODE_ENV = "test";
  const { createSession } = await import("../../apps/web/lib/identity/sessions");
  const { runtimeExec } = await import("../../apps/web/lib/db/identity-exec");
  const exec = await runtimeExec();
  const people = [
    [A1, 0, tenantA, slugA, "tenant_admin"],
    [A2, 1, tenantA, slugA, "learner"],
    [A3, 2, tenantA, slugA, "tenant_admin"],
    [B1, 3, tenantB, slugB, "tenant_admin"],
  ] as const;
  for (const [who, i, tenant, slug, role] of people) {
    who.user = us[i]!.id;
    who.membership = ms[i]!.id;
    const s = await createSession(exec, {
      tenantId: tenant,
      membershipId: who.membership,
      userId: who.user,
      role,
      now: new Date(),
    });
    who.cookie = `laf-${slug}=${s.token}`;
  }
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

async function h(enabled = true, allowChange = true) {
  const hd = await import("../../apps/web/lib/paths/handler");
  const { createGuard, tenantResource } = await import("../../apps/web/lib/authz/guard");
  const { createSessionProvider } = await import("../../apps/web/lib/identity/session-provider");
  const reports: string[] = [];
  const deps: import("../../apps/web/lib/paths/handler").PathDeps = {
    roles: async (ids) => {
      const r = await owner.query(
        `select r.id, r.name, r.status,
           (select count(*)::int from role_topics t where t.role_id = r.id and t.kind = 'requires') as c
         from roles r where r.id = any($1)`,
        [ids],
      );
      return new Map(
        r.rows.map((x: { id: string; name: string; status: string; c: number }) => [
          x.id,
          { id: x.id, name: x.name, status: x.status, requiresCount: x.c },
        ]),
      );
    },
    limit: async () => allowChange,
    report: (t) => void reports.push(t),
  };
  const guard = createGuard({
    sessions: createSessionProvider({ dev: true }),
    appOrigin: () => ORIGIN,
    enabled: () => enabled,
  });
  // Same wrapper shapes as the route files.
  const POST = guard.withAuthz("paths.assign", tenantResource, async (c) => hd.assignPath(c, deps));
  const GET = guard.withAuthz("paths.read_assigned", tenantResource, async (c) =>
    hd.listAssigned(c, deps),
  );
  const UNASSIGN = guard.withAuthz("paths.assign", tenantResource, async (c) =>
    hd.unassignPath(c as never, deps),
  );
  const post = (slug: string, body: unknown, cookie?: string, q = "", ct = "application/json") =>
    POST(
      new Request(`${ORIGIN}/t/${slug}/api/paths${q}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": ct, ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ slug }) },
    );
  const get = (slug: string, cookie?: string) =>
    GET(new Request(`${ORIGIN}/t/${slug}/api/paths`, { headers: cookie ? { cookie } : {} }), {
      params: Promise.resolve({ slug }),
    });
  const unassign = (slug: string, id: string, cookie?: string) =>
    UNASSIGN(
      new Request(`${ORIGIN}/t/${slug}/api/paths/${id}`, {
        method: "DELETE",
        headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      }),
      { params: Promise.resolve({ slug, id }) },
    );
  return { post, get, unassign, reports };
}

const dbIt = AVAILABLE ? it : it.skip;
const rows = async (sql: string, args: unknown[] = []) =>
  (await owner.query(sql, args)).rows as Record<string, unknown>[];

describe("path assignment API (T-147)", () => {
  dbIt("admin assigns two paths, lists both, unassigns one", async () => {
    const x = await h();
    const r1 = await x.post(slugA, { from: "r-0", to: "r-1" }, A1.cookie);
    expect(r1.status).toBe(201);
    expect(r1.headers.get("cache-control")).toContain("no-store");
    const created = (await r1.json()) as Record<string, unknown>;
    expect(Object.keys(created).sort()).toEqual(["assignedAt", "available", "from", "id", "to"]);
    expect((await x.post(slugA, { from: "r-1", to: "r-2" }, A1.cookie)).status).toBe(201);
    const list = (await (await x.get(slugA, A1.cookie)).json()) as { paths: { id: string }[] };
    expect(list.paths).toHaveLength(2);
    expect((await x.unassign(slugA, created.id as string, A1.cookie)).status).toBe(204);
    const after = (await (await x.get(slugA, A1.cookie)).json()) as { paths: unknown[] };
    expect(after.paths).toHaveLength(1);
    expect(x.reports).toEqual(["path_assigned", "path_assigned", "path_unassigned"]);
  });

  dbIt("duplicate gives 409, uncurated gives 422, bad body 400, wrong type 415", async () => {
    const x = await h();
    expect((await x.post(slugA, { from: "r-1", to: "r-2" }, A1.cookie)).status).toBe(409);
    for (const pair of [
      { from: "r-0", to: "r-soon" },
      { from: "r-0", to: "r-empty" },
      { from: "r-0", to: "nope" },
    ]) {
      const r = await x.post(slugA, pair, A1.cookie);
      expect(r.status).toBe(422);
      expect(await r.json()).toEqual({ error: "not_curated" });
    }
    expect((await x.post(slugA, { from: "r-0", to: "r-0" }, A1.cookie)).status).toBe(400);
    const wrongType = await x.post(slugA, { from: "r-0", to: "r-3" }, A1.cookie, "", "text/plain");
    expect(wrongType.status).toBe(415);
  });

  dbIt("learner lists but cannot assign or unassign; no cookie is 401", async () => {
    const x = await h();
    expect((await x.get(slugA, A2.cookie)).status).toBe(200);
    const denied = await x.post(slugA, { from: "r-0", to: "r-3" }, A2.cookie);
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe("");
    const [row] = await rows("select id from path_assignments where tenant_id = $1", [tenantA]);
    expect((await x.unassign(slugA, row!.id as string, A2.cookie)).status).toBe(403);
    expect((await x.post(slugA, { from: "r-0", to: "r-3" })).status).toBe(401);
    expect((await x.get(slugA)).status).toBe(401);
  });

  dbIt(
    "tenant B sees none of A, cannot remove A's row, forged keys write B's own row",
    async () => {
      const x = await h();
      const b = (await (await x.get(slugB, B1.cookie)).json()) as { paths: unknown[] };
      expect(b.paths).toHaveLength(0);
      const [row] = await rows("select id from path_assignments where tenant_id = $1", [tenantA]);
      expect((await x.unassign(slugB, row!.id as string, B1.cookie)).status).toBe(404);
      expect(await rows("select 1 from path_assignments where id = $1", [row!.id])).toHaveLength(1);
      const forged = await x.post(
        slugB,
        { from: "r-0", to: "r-1", tenantId: tenantA, assignedByMembershipId: A1.membership },
        B1.cookie,
        `?tenantId=${tenantA}`,
      );
      expect(forged.status).toBe(201);
      const mine = await rows(
        "select tenant_id, assigned_by_membership_id from path_assignments where tenant_id = $1",
        [tenantB],
      );
      expect(mine).toEqual([{ tenant_id: tenantB, assigned_by_membership_id: B1.membership }]);
      // A's admin on B's path is the same empty 403 as any cross-tenant call.
      const crossCookie = A1.cookie.replace(`laf-${slugA}=`, `laf-${slugB}=`);
      const cross = await x.get(slugB, crossCookie);
      expect(cross.status).toBe(403);
      expect(await cross.text()).toBe("");
    },
  );

  dbIt("unknown and non-uuid ids: 404 and 400", async () => {
    const x = await h();
    const unknown = await x.unassign(slugA, "00000000-0000-4000-8000-000000000000", A1.cookie);
    expect(unknown.status).toBe(404);
    expect((await x.unassign(slugA, "not-a-uuid", A1.cookie)).status).toBe(400);
  });

  dbIt("over the per-admin limit gives 429", async () => {
    const x = await h(true, false);
    expect((await x.post(slugA, { from: "r-0", to: "r-4" }, A1.cookie)).status).toBe(429);
  });

  dbIt("concurrent identical POSTs give one 201 and one 409", async () => {
    const x = await h();
    const rs = await Promise.all([
      x.post(slugA, { from: "r-5", to: "r-6" }, A1.cookie),
      x.post(slugA, { from: "r-5", to: "r-6" }, A1.cookie),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  dbIt("the 51st assignment gives 409 limit_reached", async () => {
    const x = await h();
    // Fill tenant A to 50 through the owner connection (8 live roles give 56 ordered pairs).
    const have = await rows(
      "select from_role, to_role from path_assignments where tenant_id = $1",
      [tenantA],
    );
    const taken = new Set(have.map((r) => `${r.from_role}|${r.to_role}`));
    const free: [string, string][] = [];
    for (const f of ROLES)
      for (const t of ROLES) if (f !== t && !taken.has(`${f}|${t}`)) free.push([f, t]);
    const need = 50 - have.length;
    for (const [f, t] of free.slice(0, need))
      await owner.query(
        "insert into path_assignments (tenant_id, from_role, to_role, assigned_by_membership_id) values ($1,$2,$3,$4)",
        [tenantA, f, t, A1.membership],
      );
    const [f, t] = free[need]!;
    const r = await x.post(slugA, { from: f, to: t }, A1.cookie);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "limit_reached" });
  });

  dbIt("deactivated admin gets 401; flag off gives empty 404", async () => {
    const x = await h();
    const { deactivateMembership } = await import("../../apps/web/lib/identity/memberships");
    expect(await deactivateMembership(tenantA, A3.membership)).toBe(true);
    expect((await x.get(slugA, A3.cookie)).status).toBe(401);
    expect((await x.post(slugA, { from: "r-0", to: "r-3" }, A3.cookie)).status).toBe(401);
    const off = await h(false);
    const r = await off.get(slugA, A1.cookie);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("");
  });
});
