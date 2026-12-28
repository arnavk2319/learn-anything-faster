// T-157: cross-tenant leakage suite for the learner surface. A tenant B session is thrown at every learner page
// guard and at the progress GET and PUT of tenant A's slug; no tenant A name, path or progress may appear in any
// outcome. Real Postgres (scratch database per run, non-bypass login role, generated password) and the real guard
// and loaders; the Next page modules themselves are covered in e2e/learner.spec.ts.
// Also proves the explicit tenant filters in the loaders on their own (an owner connection bypasses RLS), so the
// filters cannot silently rely on row level security.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../apps/web/db/schema";
import { drizzle } from "../../apps/web/lib/db/testing";
import type { TenantId, TenantTx } from "../../apps/web/lib/db";
import type { AuthedSession } from "../../apps/web/lib/tenant/session-port";

// vitest.security.config has no @laf/graph alias (the integration config does); map it to the workspace source here.
vi.mock("@laf/graph", () => import("../../packages/graph/src/index"));

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";

async function reachable(): Promise<boolean> {
  const c = new pg.Client({ connectionString: OWNER_URL, connectionTimeoutMillis: 2_000 });
  try {
    await c.connect();
    await c.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => undefined);
  }
}
const AVAILABLE = await reachable();
if (!AVAILABLE) {
  if (process.env.CI) throw new Error("learner leakage suite: local Postgres unreachable in CI");
  console.warn("[learner-leakage] local Postgres unavailable: SKIPPED (pnpm db:test:up)");
}
const dbIt = AVAILABLE ? it : it.skip;

const suffix = randomBytes(5).toString("hex");
const DB = `laf_t157_${suffix}`;
const ROLE = `laf_t157_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const ORIGIN = "http://localhost:3000";
const slugA = `alpha-${suffix}`;
const slugB = `bravo-${suffix}`;
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
// Strings that exist only in tenant A's world. None may appear in anything tenant B receives.
const A_ORG = "Zebrafield Alpha Holdings";
const A_ROLE_NAME = "Zebrafield Target Role";

const urlFor = (db: string, user?: string, password?: string) => {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
};

let admin: pg.Pool;
let owner: pg.Pool;
let od: ReturnType<typeof drizzle<typeof schema>>;
let tenantA = "";
let tenantB = "";
let memberA = "";
let memberB = "";
let userB = "";
let assignmentA = "";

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
    .sort())
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint"))
      if (stmt.trim()) await owner.query(stmt);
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
  ])
    await owner.query(stmt);
  od = drizzle(owner, { schema });

  // Catalog: from covers t1; each target requires t3 <- t2 <- t1, so every path is [t2, t3].
  await od
    .insert(schema.topics)
    .values(["t1", "t2", "t3"].map((id) => ({ id, name: id, area: "x", why: "y", estHours: 1 })));
  await od.insert(schema.roles).values([
    { id: "r-from", name: "Shared Start Role", status: "live" },
    { id: "r-to-a", name: A_ROLE_NAME, status: "live" },
    { id: "r-to-b", name: "Bravo Target Role", status: "live" },
  ]);
  await od.insert(schema.roleTopics).values([
    { roleId: "r-from", topicId: "t1", kind: "covers" },
    { roleId: "r-to-a", topicId: "t3", kind: "requires" },
    { roleId: "r-to-b", topicId: "t3", kind: "requires" },
  ]);
  await od.insert(schema.topicEdges).values([
    { topicId: "t3", prerequisiteId: "t2" },
    { topicId: "t2", prerequisiteId: "t1" },
  ]);

  const orgs = await od
    .insert(schema.organisations)
    .values([
      { slug: slugA, name: A_ORG },
      { slug: slugB, name: "Bravo Labs" },
    ])
    .returning();
  tenantA = orgs.find((o) => o.slug === slugA)!.id;
  tenantB = orgs.find((o) => o.slug === slugB)!.id;
  await od.insert(schema.tenantSlugs).values([
    { slug: slugA, tenantId: tenantA },
    { slug: slugB, tenantId: tenantB },
  ]);
  const us = await od
    .insert(schema.users)
    .values(["a-l", "b-l"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active" as const },
      { tenantId: tenantB, userId: us[1]!.id, status: "active" as const },
    ])
    .returning();
  memberA = ms[0]!.id;
  memberB = ms[1]!.id;
  userB = us[1]!.id;
  const asg = await od
    .insert(schema.pathAssignments)
    .values([
      { tenantId: tenantA, fromRole: "r-from", toRole: "r-to-a", assignedByMembershipId: memberA },
      { tenantId: tenantB, fromRole: "r-from", toRole: "r-to-b", assignedByMembershipId: memberB },
    ])
    .returning();
  assignmentA = asg.find((a) => a.tenantId === tenantA)!.id;
  await od.insert(schema.progress).values([
    // Tenant A has finished everything on its path.
    { tenantId: tenantA, membershipId: memberA, topicId: "t2", state: "done" },
    { tenantId: tenantA, membershipId: memberA, topicId: "t3", state: "done" },
    // Tenant B has only opened t1.
    { tenantId: tenantB, membershipId: memberB, topicId: "t1", state: "opened" },
  ]);
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "6";
  process.env.NODE_ENV = "test";
});

afterAll(async () => {
  if (!AVAILABLE) return;
  const { closeRuntimePool } = await import("../../apps/web/lib/db/pool");
  await closeRuntimePool();
  await owner.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
});

class Missing extends Error {}
class Redirected extends Error {}

const sessionB = (): AuthedSession => ({
  userId: userB,
  tenantIds: [tenantB as TenantId],
  sessionTenantId: tenantB as TenantId,
  membershipId: memberB,
  role: "learner",
});

async function guardFor(s: AuthedSession | null) {
  const { createGuard } = await import("../../apps/web/lib/authz/guard");
  return createGuard({
    sessions: { get: async () => s },
    appOrigin: () => ORIGIN,
    enabled: () => true,
    next: {
      cookieHeader: async () => "",
      notFound: () => {
        throw new Missing();
      },
      redirect: (url: string): never => {
        throw new Redirected(url);
      },
    },
  });
}

/** Every string that identifies tenant A's world. */
const leaks = (body: string) =>
  [A_ORG, A_ROLE_NAME, "r-to-a", assignmentA, tenantA, memberA, slugA].filter((s) =>
    body.includes(s),
  );

async function homePage(s: AuthedSession | null, slug: string) {
  const { loadLearnerPaths } = await import("../../apps/web/lib/learner/home");
  const { tenantResource } = await import("../../apps/web/lib/authz/guard");
  const g = await guardFor(s);
  let ran = false;
  const Page = g.withAuthzPage("paths.read_assigned", tenantResource, async ({ tx, session }) => {
    ran = true;
    return JSON.stringify(await loadLearnerPaths(tx, session.membershipId));
  });
  const out = await Page({ params: Promise.resolve({ slug }) }).catch((e: unknown) => e);
  return { out, ran: () => ran };
}

async function detailPage(s: AuthedSession | null, slug: string, from: string, to: string) {
  const { assignedPairResource, loadPathDetail } =
    await import("../../apps/web/lib/learner/path-detail");
  const g = await guardFor(s);
  let ran = false;
  const Page = g.withAuthzPage("paths.read_assigned", assignedPairResource, async (c) => {
    ran = true;
    const d = await loadPathDetail(c.tx, c.session.membershipId, c.params.from, c.params.to);
    if (!d) throw new Missing();
    return JSON.stringify(d);
  });
  const out = await Page({ params: Promise.resolve({ slug, from, to }) }).catch((e: unknown) => e);
  return { out, ran: () => ran };
}

async function progressCall(
  s: AuthedSession | null,
  slug: string,
  method: "GET" | "PUT",
  topicId?: string,
  state: "opened" | "done" = "done",
) {
  const { ownProgress, progressGet, progressPut } =
    await import("../../apps/web/lib/progress/handler");
  const g = await guardFor(s);
  const deps = {
    now: () => new Date(),
    knownTopics: async (ids: string[]) => ids.filter((i) => ["t1", "t2", "t3"].includes(i)),
    limit: async () => true,
    report: () => undefined,
  };
  const url = `${ORIGIN}/t/${slug}/api/progress${topicId ? `/${topicId}` : ""}`;
  if (method === "GET") {
    return g.withAuthz("progress.read", ownProgress, async (c) => progressGet(c))(
      new Request(url, { method, headers: { origin: ORIGIN } }),
      { params: Promise.resolve({}) },
    );
  }
  return g.withAuthz("progress.update", ownProgress, async (c) => progressPut(c, deps))(
    new Request(url, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ state }),
    }),
    { params: Promise.resolve({ topicId }) },
  );
}

const rowState = async (membership: string, topic: string) =>
  (
    await owner.query("select state from progress where membership_id = $1 and topic_id = $2", [
      membership,
      topic,
    ])
  ).rows[0]?.state as string | undefined;

describe("learner pages: tenant B session against tenant A", () => {
  dbIt("home on A's slug is a 404, the handler never runs, nothing of A is returned", async () => {
    const r = await homePage(sessionB(), slugA);
    expect(r.out).toBeInstanceOf(Missing);
    expect(r.ran()).toBe(false);
  });

  dbIt("path detail on A's slug and A's pair is a 404 and the handler never runs", async () => {
    const r = await detailPage(sessionB(), slugA, "r-from", "r-to-a");
    expect(r.out).toBeInstanceOf(Missing);
    expect(r.ran()).toBe(false);
  });

  dbIt("path detail on B's own slug for A's assigned pair is a 404 with no A data", async () => {
    const r = await detailPage(sessionB(), slugB, "r-from", "r-to-a");
    expect(r.out).toBeInstanceOf(Missing);
    expect(r.ran()).toBe(false);
  });

  dbIt("an unassigned or malformed pair on B's slug is a 404", async () => {
    for (const [f, t] of [
      ["r-to-a", "r-from"],
      ["r-from", "nope"],
      ["r-from", "r-to-b;drop"],
      ["..", "r-to-b"],
    ]) {
      const r = await detailPage(sessionB(), slugB, f!, t!);
      expect(r.out, `${f}/${t}`).toBeInstanceOf(Missing);
    }
  });

  dbIt("no session on either learner page redirects to that tenant's login", async () => {
    const h = await homePage(null, slugA);
    expect(h.out).toBeInstanceOf(Redirected);
    expect((h.out as Error).message).toBe(`/t/${slugA}/login`);
    const d = await detailPage(null, slugA, "r-from", "r-to-a");
    expect(d.out).toBeInstanceOf(Redirected);
    expect(d.ran()).toBe(false);
  });

  dbIt("B's own home shows only B's path and B's own progress", async () => {
    const r = await homePage(sessionB(), slugB);
    expect(typeof r.out).toBe("string");
    const body = r.out as string;
    expect(leaks(body)).toEqual([]);
    const paths = JSON.parse(body) as { toName: string; done: number; total: number }[];
    expect(paths.map((p) => p.toName)).toEqual(["Bravo Target Role"]);
    expect(paths[0]).toMatchObject({ total: 2, done: 0 }); // A's two done rows never count for B
  });

  dbIt("B's own detail for B's pair carries no A name or progress", async () => {
    const r = await detailPage(sessionB(), slugB, "r-from", "r-to-b");
    const body = r.out as string;
    expect(leaks(body)).toEqual([]);
    expect(JSON.parse(body).done).toBe(0);
  });
});

describe("progress API: tenant B session against tenant A's slug", () => {
  dbIt("GET on A's slug is 403 or 404 with no A data", async () => {
    const res = await progressCall(sessionB(), slugA, "GET");
    expect([403, 404]).toContain(res.status);
    expect(leaks(await res.text())).toEqual([]);
  });

  dbIt("PUT on A's slug for A's topic ids is 403 or 404 and writes nothing", async () => {
    const before = await owner.query("select count(*)::int as n from progress");
    for (const topic of ["t2", "t3"]) {
      const res = await progressCall(sessionB(), slugA, "PUT", topic, "done");
      expect([403, 404]).toContain(res.status);
      expect(leaks(await res.text())).toEqual([]);
    }
    expect((await owner.query("select count(*)::int as n from progress")).rows[0].n).toBe(
      before.rows[0].n,
    );
    expect(await rowState(memberA, "t2")).toBe("done");
    expect(await rowState(memberB, "t2")).toBeUndefined();
  });

  dbIt("without a session the progress routes answer 401", async () => {
    expect((await progressCall(null, slugA, "GET")).status).toBe(401);
    expect((await progressCall(null, slugA, "PUT", "t2")).status).toBe(401);
  });

  dbIt("GET on B's own slug lists only B's rows", async () => {
    const res = await progressCall(sessionB(), slugB, "GET");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(leaks(body)).toEqual([]);
    const topics = (JSON.parse(body) as { topics: { topicId: string }[] }).topics;
    expect(topics.map((t) => t.topicId)).toEqual(["t1"]); // A's done rows for t2 and t3 are absent
  });

  dbIt(
    "PUT of A's topic id on B's slug writes B's own row only and leaves A untouched",
    async () => {
      const res = await progressCall(sessionB(), slugB, "PUT", "t2", "done");
      expect(res.status).toBe(200);
      expect(await rowState(memberB, "t2")).toBe("done");
      expect(await rowState(memberA, "t2")).toBe("done"); // unchanged
      expect(
        (
          await owner.query("select tenant_id from progress where membership_id = $1", [memberB])
        ).rows
          .map((r) => r.tenant_id as string)
          .every((t) => t === tenantB),
      ).toBe(true);
      await owner.query("delete from progress where membership_id = $1 and topic_id = 't2'", [
        memberB,
      ]);
    },
  );
});

// Row level security would hide a missing explicit filter, so the loaders are also run on an owner connection
// (the table owner bypasses RLS). Only the tenant_id and membership filters inside the SQL remain.
describe("explicit tenant filters hold without row level security", () => {
  const ownerTx = (tenant: string) =>
    ({ raw: drizzle(owner, { schema }), tenantId: tenant }) as unknown as TenantTx;

  dbIt("home query for tenant B returns only B's assignment and B's progress", async () => {
    const { loadLearnerPaths } = await import("../../apps/web/lib/learner/home");
    const paths = await loadLearnerPaths(ownerTx(tenantB), memberB);
    expect(paths.map((p) => p.toRole)).toEqual(["r-to-b"]);
    expect(leaks(JSON.stringify(paths))).toEqual([]);
    expect(paths[0]!.done).toBe(0);
  });

  dbIt(
    "home query counts progress by tenant and membership, never by membership alone",
    async () => {
      const { loadLearnerPaths } = await import("../../apps/web/lib/learner/home");
      // Tenant B's transaction asked about tenant A's membership id: A's done rows carry A's tenant id.
      const paths = await loadLearnerPaths(ownerTx(tenantB), memberA);
      expect(paths.map((p) => p.toRole)).toEqual(["r-to-b"]);
      expect(paths[0]!.done).toBe(0);
    },
  );

  dbIt("path detail resolver for tenant B never resolves A's pair", async () => {
    const { assignedPairResource, loadPathDetail } =
      await import("../../apps/web/lib/learner/path-detail");
    const tx = ownerTx(tenantB);
    const ctx = { tx, tenantId: tenantB, params: { slug: slugB, from: "r-from", to: "r-to-a" } };
    expect(await assignedPairResource(ctx as never)).toBeNull();
    expect(await loadPathDetail(tx, memberB, "r-from", "r-to-a")).toBeNull();
    // Own pair resolves, and A's membership id inside B's transaction sees none of A's done rows.
    const own = await loadPathDetail(tx, memberA, "r-from", "r-to-b");
    expect(own?.done).toBe(0);
  });
});
