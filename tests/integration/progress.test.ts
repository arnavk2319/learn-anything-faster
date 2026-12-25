// T-146: tenant progress API against the local Postgres as a non-bypass laf_runtime member role.
// Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isDbAvailable } from "./harness";
import * as schema from "../../apps/web/db/schema";
import { drizzle } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[progress] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t146_${suffix}`;
const ROLE = `laf_t146_${suffix}`;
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
const A1 = { user: "", membership: "", cookie: "" };
const A2 = { user: "", membership: "", cookie: "" };
const B1 = { user: "", membership: "", cookie: "" };
const TOPICS = ["t-one", "t-two", "t-three", "t-four"];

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
    .values(TOPICS.map((id) => ({ id, name: id, area: "x", why: "y", estHours: 1 })));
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
    .values(["a1", "a2", "b1"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active" },
      { tenantId: tenantA, userId: us[1]!.id, status: "active" },
      { tenantId: tenantB, userId: us[2]!.id, status: "active" },
    ])
    .returning();
  A1.user = us[0]!.id;
  A1.membership = ms[0]!.id;
  A2.user = us[1]!.id;
  A2.membership = ms[1]!.id;
  B1.user = us[2]!.id;
  B1.membership = ms[2]!.id;
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "8";
  process.env.NODE_ENV = "test";
  const { createSession } = await import("../../apps/web/lib/identity/sessions");
  const { runtimeExec } = await import("../../apps/web/lib/db/identity-exec");
  const exec = await runtimeExec();
  for (const [who, tenant, slug] of [
    [A1, tenantA, slugA],
    [A2, tenantA, slugA],
    [B1, tenantB, slugB],
  ] as const) {
    const s = await createSession(exec, {
      tenantId: tenant,
      membershipId: who.membership,
      userId: who.user,
      role: "learner",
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

async function h(enabled = true, knownOverride?: (ids: string[]) => Promise<string[]>) {
  const hd = await import("../../apps/web/lib/progress/handler");
  const { createGuard } = await import("../../apps/web/lib/authz/guard");
  const { createSessionProvider } = await import("../../apps/web/lib/identity/session-provider");
  const reports: unknown[][] = [];
  const deps: import("../../apps/web/lib/progress/handler").ProgressDeps = {
    now: () => new Date(),
    knownTopics:
      knownOverride ??
      (async (ids: string[]) =>
        (await owner.query("select id from topics where id = any($1)", [ids])).rows.map(
          (r: { id: string }) => r.id,
        )),
    limit: async () => true,
    report: (...a: unknown[]) => void reports.push(a),
  };
  const guard = createGuard({
    sessions: createSessionProvider({ dev: true }),
    appOrigin: () => ORIGIN,
    enabled: () => enabled,
  });
  // Same wrapper shapes as the three route files.
  const GET = guard.withAuthz("progress.read", hd.ownProgress, async (c) => hd.progressGet(c));
  const PUT = guard.withAuthz("progress.update", hd.ownProgress, async (c) =>
    hd.progressPut(c, deps),
  );
  const POST = guard.withAuthz("progress.update", hd.ownProgress, async (c) =>
    hd.progressImport(c, deps),
  );
  const get = (slug: string, cookie?: string, q = "") =>
    GET(
      new Request(`${ORIGIN}/t/${slug}/api/progress${q}`, {
        headers: cookie ? { cookie } : {},
      }),
      { params: Promise.resolve({ slug }) },
    );
  const req = (method: string, path: string, body: unknown, cookie?: string) =>
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const put = (slug: string, topic: string, body: unknown, cookie?: string, q = "") =>
    PUT(req("PUT", `/t/${slug}/api/progress/${topic}${q}`, body, cookie), {
      params: Promise.resolve({ slug, topicId: topic }),
    });
  const imp = (slug: string, body: unknown, cookie?: string) =>
    POST(req("POST", `/t/${slug}/api/progress/import`, body, cookie), {
      params: Promise.resolve({ slug }),
    });
  return { get, put, imp, reports, PUT };
}

const dbIt = AVAILABLE ? it : it.skip;

describe("progress API (T-146)", () => {
  dbIt(
    "a member writes and reads own progress; repeat PUT leaves updated_at unchanged",
    async () => {
      const x = await h();
      const r1 = await x.put(slugA, "t-one", { state: "done" }, A1.cookie);
      expect(r1.status).toBe(200);
      const body1 = (await r1.json()) as Record<string, unknown>;
      expect(Object.keys(body1).sort()).toEqual(["state", "topicId", "updatedAt"]);
      const r2 = await x.put(slugA, "t-one", { state: "done" }, A1.cookie);
      expect(((await r2.json()) as { updatedAt: string }).updatedAt).toBe(body1.updatedAt);
      const g = await x.get(slugA, A1.cookie);
      expect(g.headers.get("cache-control")).toBe("private, no-store");
      const gb = (await g.json()) as {
        topics: Record<string, unknown>[];
        importAvailable: boolean;
      };
      expect(gb.topics).toHaveLength(1);
      expect(Object.keys(gb.topics[0]!).sort()).toEqual(["state", "topicId", "updatedAt"]);
      expect(gb.importAvailable).toBe(true);
    },
  );

  dbIt("two concurrent PUTs for one pair give one row and no error", async () => {
    const x = await h();
    const rs = await Promise.all([
      x.put(slugA, "t-two", { state: "opened" }, A1.cookie),
      x.put(slugA, "t-two", { state: "done" }, A1.cookie),
    ]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    const n = await owner.query(
      "select count(*)::int c from progress where membership_id=$1 and topic_id='t-two'",
      [A1.membership],
    );
    expect(n.rows[0].c).toBe(1);
  });

  dbIt("a second member of the same company sees none of it and writes independently", async () => {
    const x = await h();
    const before = await owner.query(
      "select state, updated_at from progress where membership_id=$1 and topic_id='t-one'",
      [A1.membership],
    );
    const g = (await (await x.get(slugA, A2.cookie)).json()) as { topics: unknown[] };
    expect(g.topics).toEqual([]);
    expect((await x.put(slugA, "t-one", { state: "opened" }, A2.cookie)).status).toBe(200);
    const after = await owner.query(
      "select state, updated_at from progress where membership_id=$1 and topic_id='t-one'",
      [A1.membership],
    );
    expect(after.rows).toEqual(before.rows);
    expect(
      (await owner.query("select 1 from progress where membership_id=$1", [A2.membership]))
        .rowCount,
    ).toBe(1);
  });

  dbIt("a forged membership or tenant id in body or query is ignored", async () => {
    const x = await h();
    const r = await x.put(
      slugA,
      "t-three",
      { state: "done", membershipId: A1.membership, tenantId: tenantB },
      A2.cookie,
      `?membershipId=${A1.membership}`,
    );
    expect(r.status).toBe(200);
    const rows = await owner.query(
      "select membership_id, tenant_id from progress where topic_id='t-three'",
    );
    expect(rows.rows).toEqual([{ membership_id: A2.membership, tenant_id: tenantA }]);
    const g = (await (await x.get(slugA, A2.cookie, `?membershipId=${A1.membership}`)).json()) as {
      topics: { topicId: string }[];
    };
    expect(g.topics.map((t) => t.topicId).sort()).toEqual(["t-one", "t-three"]);
  });

  dbIt("cross-tenant: a tenant A session on tenant B is refused; B sees no A rows", async () => {
    const x = await h();
    const wrong = await x.get(slugB, `laf-${slugB}=${A1.cookie.split("=")[1]}`);
    expect([401, 403]).toContain(wrong.status);
    expect(await wrong.text()).toBe("");
    const g = (await (await x.get(slugB, B1.cookie)).json()) as { topics: unknown[] };
    expect(g.topics).toEqual([]);
    expect((await x.get(slugA)).status).toBe(401);
  });

  dbIt("unknown topic: PUT 404; import ignores unknown ids and echoes none", async () => {
    const x = await h();
    expect((await x.put(slugA, "nope", { state: "done" }, A1.cookie)).status).toBe(404);
    expect((await x.put(slugA, "t-one", { state: "bogus" }, A1.cookie)).status).toBe(400);
    const i = await x.imp(
      slugB,
      {
        topics: {
          "t-one": "done",
          "t-two": "opened",
          "t-three": "opened",
          ghost1: "done",
          ghost2: "done",
        },
      },
      B1.cookie,
    );
    const body = await i.text();
    expect(JSON.parse(body)).toEqual({ imported: 3, alreadyImported: false });
    expect(body).not.toContain("ghost");
  });

  dbIt("import is once-only, never overwrites, and the empty import sets the marker", async () => {
    const x = await h();
    await x.put(slugA, "t-four", { state: "done" }, A1.cookie);
    const first = await x.imp(
      slugA,
      { topics: { "t-four": "opened", "t-one": "opened" } },
      A1.cookie,
    );
    expect(await first.json()).toEqual({ imported: 0, alreadyImported: false });
    const second = await x.imp(slugA, { topics: { "t-three": "done" } }, A1.cookie);
    expect(await second.json()).toEqual({ imported: 0, alreadyImported: true });
    const rows = await owner.query(
      "select topic_id, state from progress where membership_id=$1 order by topic_id",
      [A1.membership],
    );
    expect(rows.rows.find((r) => r.topic_id === "t-four").state).toBe("done");
    expect(rows.rows.find((r) => r.topic_id === "t-three")).toBeUndefined();
    const g = (await (await x.get(slugA, A1.cookie)).json()) as { importAvailable: boolean };
    expect(g.importAvailable).toBe(false);
    const empty = await x.imp(slugA, { topics: {} }, A2.cookie);
    expect(await empty.json()).toEqual({ imported: 0, alreadyImported: false });
    expect(await (await x.imp(slugA, { topics: { "t-two": "done" } }, A2.cookie)).json()).toEqual({
      imported: 0,
      alreadyImported: true,
    });
  });

  dbIt("concurrent double import: one winner; a failed import rolls back the marker", async () => {
    const x = await h();
    await owner.query("update memberships set progress_imported_at = null where id=$1", [
      B1.membership,
    ]);
    const rs = await Promise.all([
      x.imp(slugB, { topics: { "t-four": "done" } }, B1.cookie),
      x.imp(slugB, { topics: { "t-four": "done" } }, B1.cookie),
    ]);
    const bodies = (await Promise.all(rs.map((r) => r.json()))) as { alreadyImported: boolean }[];
    expect(bodies.filter((b) => !b.alreadyImported)).toHaveLength(1);

    await owner.query("update memberships set progress_imported_at = null where id=$1", [
      B1.membership,
    ]);
    await owner.query("truncate progress");
    // A catalog stub that lies makes the insert violate the topics FK after the marker update.
    const bad = await h(true, async (ids) => ids);
    const failed = await bad.imp(slugB, { topics: { ghost: "done" } }, B1.cookie);
    expect(failed.status).toBe(500);
    const m = await owner.query("select progress_imported_at from memberships where id=$1", [
      B1.membership,
    ]);
    expect(m.rows[0].progress_imported_at).toBeNull();
    const retry = await x.imp(slugB, { topics: { "t-one": "done" } }, B1.cookie);
    expect(await retry.json()).toEqual({ imported: 1, alreadyImported: false });
  });

  dbIt("deactivated membership gets 401 on all three routes", async () => {
    const x = await h();
    const { deactivateMembership } = await import("../../apps/web/lib/identity/memberships");
    expect(await deactivateMembership(tenantA, A2.membership)).toBe(true);
    expect((await x.get(slugA, A2.cookie)).status).toBe(401);
    expect((await x.put(slugA, "t-one", { state: "done" }, A2.cookie)).status).toBe(401);
    expect((await x.imp(slugA, { topics: {} }, A2.cookie)).status).toBe(401);
  });

  dbIt("flag off: all three routes 404 for a valid session", async () => {
    const x = await h(false);
    for (const r of [
      await x.get(slugA, A1.cookie),
      await x.put(slugA, "t-one", { state: "done" }, A1.cookie),
      await x.imp(slugA, { topics: {} }, A1.cookie),
    ]) {
      expect(r.status).toBe(404);
      expect(await r.text()).toBe("");
    }
  });

  dbIt("writes need same-origin and JSON; nothing is logged", async () => {
    const x = await h();
    const spy = vi.spyOn(console, "log");
    const noOrigin = new Request(`${ORIGIN}/t/${slugA}/api/progress/t-one`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: A1.cookie },
      body: "{}",
    });
    expect(
      (await x.PUT(noOrigin, { params: Promise.resolve({ slug: slugA, topicId: "t-one" }) }))
        .status,
    ).toBe(403);
    const text = new Request(`${ORIGIN}/t/${slugA}/api/progress/t-one`, {
      method: "PUT",
      headers: { origin: ORIGIN, "content-type": "text/plain", cookie: A1.cookie },
      body: "x",
    });
    expect(
      (await x.PUT(text, { params: Promise.resolve({ slug: slugA, topicId: "t-one" }) })).status,
    ).toBe(415);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
