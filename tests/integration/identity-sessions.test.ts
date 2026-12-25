// T-133: sessions and the emailed sign-in link against the local T-127 Postgres, as a non-bypass laf_runtime role.
// Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isDbAvailable } from "./harness";
import * as schema from "../../apps/web/db/schema";
import { drizzle, eq } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE)
  console.warn("[identity-sessions] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t133_${suffix}`;
// Own login role, member of laf_runtime so its RLS policies apply; avoids fighting over laf_runtime's password.
const ROLE = `laf_t133_${suffix}`;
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
let learnerA = { user: "", membership: "", email: "" }; // active in A and B
let learnerAInB = "";
let invitedA = { user: "", membership: "", email: "" };
let adminA = { user: "", membership: "", email: "" };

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
    .values(["pat", "inv", "adm"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active" },
      { tenantId: tenantB, userId: us[0]!.id, status: "active" },
      { tenantId: tenantA, userId: us[1]!.id, status: "invited" },
      { tenantId: tenantA, userId: us[2]!.id, status: "active", role: "tenant_admin" },
    ])
    .returning();
  learnerA = { user: us[0]!.id, membership: ms[0]!.id, email: us[0]!.email };
  learnerAInB = ms[1]!.id;
  invitedA = { user: us[1]!.id, membership: ms[2]!.id, email: us[1]!.email };
  adminA = { user: us[2]!.id, membership: ms[3]!.id, email: us[2]!.email };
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

// ---- helpers (dynamic imports: app code reads DATABASE_URL_RUNTIME lazily) ----
async function mods() {
  const [link, provider, tenant, sessions, memberships, db, tokens] = await Promise.all([
    import("../../apps/web/lib/identity/login-link"),
    import("../../apps/web/lib/identity/session-provider"),
    import("../../apps/web/lib/tenant/resolve"),
    import("../../apps/web/lib/identity/sessions"),
    import("../../apps/web/lib/identity/memberships"),
    import("../../apps/web/lib/db"),
    import("../../apps/web/lib/identity/tokens"),
  ]);
  return { link, provider, tenant, sessions, memberships, db, tokens };
}

const post = (path: string, body: unknown, cookie?: string) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });

type Sent = { to: string[]; subject: string; text: string };

async function harness(now: () => Date = () => new Date()) {
  const m = await mods();
  const sent: Sent[] = [];
  const pending: (() => Promise<void>)[] = [];
  const reports: unknown[][] = [];
  const base = {
    now,
    appOrigin: ORIGIN,
    clientIp: () => "9.9.9.9",
    report: (...a: unknown[]) => void reports.push(a),
    dev: true,
  };
  const reqDeps = {
    ...base,
    limitEmail: () => true,
    limitIp: () => true,
    store: m.link.dbLinkStore,
    mailer: { send: async (x: Sent) => void sent.push(x) },
    after: (fn: () => Promise<void>) => void pending.push(fn),
  };
  const verifyDeps = { ...base, limitIp: () => true, ...m.link.dbVerifyOps };
  const resolve = async (slug: string) => {
    const r = await m.tenant.resolveTenant(slug);
    if (!r.ok) throw new Error("tenant");
    return { tenantId: r.tenantId as string, slug };
  };
  async function requestLink(slug: string, email: string) {
    const res = await m.link.handleRequestLink(
      post(`/t/${slug}/auth/request`, { email }),
      await resolve(slug),
      reqDeps,
    );
    await Promise.all(pending.splice(0).map((f) => f()));
    return res;
  }
  const tokenFrom = (s: Sent) => /#t=(\S+)/.exec(s.text)![1]!;
  async function verify(slug: string, token: string, cookie?: string) {
    return m.link.handleVerify(
      post(`/t/${slug}/auth/verify`, { token }, cookie),
      await resolve(slug),
      verifyDeps,
    );
  }
  const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
  async function signIn(slug: string, email: string) {
    await requestLink(slug, email);
    const res = await verify(slug, tokenFrom(sent.at(-1)!));
    expect(res.status).toBe(200);
    return cookieOf(res);
  }
  return { m, sent, reports, requestLink, verify, tokenFrom, cookieOf, signIn, base };
}

const count = async (table: "sessions" | "login_tokens", where = "true", args: unknown[] = []) =>
  Number(
    (await owner.query(`select count(*)::int as n from ${table} where ${where}`, args)).rows[0].n,
  );

describe.skipIf(!AVAILABLE)("sessions and emailed sign-in link", () => {
  it("full flow: request, mail, verify, cookie works; hash only in the DB", async () => {
    const h = await harness();
    const res = await h.requestLink(slugA, learnerA.email);
    expect(res.status).toBe(202);
    expect(h.sent).toHaveLength(1);
    const token = h.tokenFrom(h.sent[0]!);
    expect(h.sent[0]!.text).toContain(`${ORIGIN}/t/${slugA}/login/verify#t=`);
    const v = await h.verify(slugA, token);
    expect(v.status).toBe(200);
    const cookie = h.cookieOf(v);
    expect(cookie.startsWith(`laf-${slugA}=`)).toBe(true);
    const rows = (
      await owner.query("select * from sessions where membership_id = $1", [learnerA.membership])
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const provider = h.m.provider.createSessionProvider({ dev: true });
    const s = await provider.get(new Request(`${ORIGIN}/t/${slugA}`, { headers: { cookie } }));
    expect(s?.userId).toBe(learnerA.user);
    expect(s?.tenantIds).toEqual([tenantA]);
    const got = await h.m.tenant.requireTenant(
      new Request(`${ORIGIN}/t/${slugA}/x`, { headers: { cookie } }),
      provider,
    );
    expect(got).toEqual({ tenantId: tenantA });
  });

  it("a link redeems once: a concurrent double POST has exactly one winner", async () => {
    const h = await harness();
    await h.requestLink(slugA, adminA.email);
    const token = h.tokenFrom(h.sent.at(-1)!);
    const [r1, r2] = await Promise.all([h.verify(slugA, token), h.verify(slugA, token)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    expect((await h.verify(slugA, token)).status).toBe(400);
  });

  it("an expired link is rejected; a link for tenant A is rejected on tenant B", async () => {
    const past = await harness(() => new Date(Date.now() - 20 * 60_000));
    await past.requestLink(slugA, learnerA.email);
    const old = past.tokenFrom(past.sent.at(-1)!);
    const now = await harness();
    expect((await now.verify(slugA, old)).status).toBe(400);

    await now.requestLink(slugA, learnerA.email);
    const forA = now.tokenFrom(now.sent.at(-1)!);
    expect((await now.verify(slugB, forA)).status).toBe(400);
    expect((await now.verify(slugA, forA)).status).toBe(200); // still valid on its own tenant
  });

  it("a session for A under B's cookie name or path is 403 with an empty body", async () => {
    const h = await harness();
    const cookieA = await h.signIn(slugA, learnerA.email);
    const token = cookieA.split("=")[1]!;
    const provider = h.m.provider.createSessionProvider({ dev: true });
    const renamed = `laf-${slugB}=${token}`;
    const r = (await h.m.tenant.requireTenant(
      new Request(`${ORIGIN}/t/${slugB}/x`, { headers: { cookie: renamed } }),
      provider,
    )) as Response;
    expect(r.status).toBe(403);
    expect(await r.text()).toBe("");
    // A's own cookie on B's path: no cookie of B's name, so no session at all.
    const own = (await h.m.tenant.requireTenant(
      new Request(`${ORIGIN}/t/${slugB}/x`, { headers: { cookie: cookieA } }),
      provider,
    )) as Response;
    expect(own.status).toBe(401);
  });

  it("deactivating a membership: next request 401, sessions and unused links gone", async () => {
    const h = await harness();
    const cookie = await h.signIn(slugA, adminA.email);
    await h.requestLink(slugA, adminA.email); // an unused link
    expect(
      await count("login_tokens", "membership_id = $1 and used_at is null", [adminA.membership]),
    ).toBe(1);
    const provider = h.m.provider.createSessionProvider({ dev: true });
    const req = () => new Request(`${ORIGIN}/t/${slugA}/x`, { headers: { cookie } });
    expect(await h.m.tenant.requireTenant(req(), provider)).toEqual({ tenantId: tenantA });
    expect(await h.m.memberships.deactivateMembership(tenantA, adminA.membership)).toBe(true);
    const r = (await h.m.tenant.requireTenant(req(), provider)) as Response;
    expect(r.status).toBe(401);
    expect(await count("sessions", "membership_id = $1", [adminA.membership])).toBe(0);
    expect(
      await count("login_tokens", "membership_id = $1 and used_at is null", [adminA.membership]),
    ).toBe(0);
    // Deactivated: a new link request sends nothing and verify with a hand-planted token fails generically.
    const before = h.sent.length;
    const again = await h.requestLink(slugA, adminA.email);
    expect(again.status).toBe(202);
    expect(h.sent.length).toBe(before);
    const t = h.m.tokens.generateToken();
    await owner.query(
      `insert into login_tokens (token_hash, tenant_id, membership_id, user_id, expires_at)
       values ($1, $2, $3, $4, now() + interval '10 minutes')`,
      [t.hash, tenantA, adminA.membership, adminA.user],
    );
    const v = await h.verify(slugA, t.token);
    expect(v.status).toBe(400);
    expect(await v.json()).toEqual({ error: "invalid_or_expired" });
    expect(await count("sessions", "membership_id = $1", [adminA.membership])).toBe(0);
  });

  it("an invited (not active) member gets no link and no session", async () => {
    const h = await harness();
    await h.requestLink(slugA, invitedA.email);
    expect(h.sent).toHaveLength(0);
    expect(await count("login_tokens", "membership_id = $1", [invitedA.membership])).toBe(0);
  });

  it("deactivation rolls back as one unit when a later step fails", async () => {
    const h = await harness();
    await h.signIn(slugB, learnerA.email);
    const { memberships } = schema;
    await expect(
      h.m.db.withTenant(h.m.db.parseTenantId(tenantB), async (tx) => {
        await tx
          .update(memberships)
          .set({ status: "deactivated", deactivatedAt: new Date() })
          .where(eq(memberships.id, learnerAInB));
        // tenant-raw: test of the revoke half of the transaction
        await h.m.sessions.revokeAllForMembership(tx.raw, learnerAInB);
        throw new Error("forced");
      }),
    ).rejects.toThrow("forced");
    const st = await owner.query("select status from memberships where id = $1", [learnerAInB]);
    expect(st.rows[0].status).toBe("active");
    expect(await count("sessions", "membership_id = $1", [learnerAInB])).toBeGreaterThan(0);
  });

  it("logout deletes the row; logout-all deletes sessions across two tenants", async () => {
    const h = await harness();
    const cookieA = await h.signIn(slugA, learnerA.email);
    const cookieB = await h.signIn(slugB, learnerA.email);
    const deps = { ...h.base, ...h.m.link.dbVerifyOps };
    const out = await h.m.link.handleLogout(
      post(`/t/${slugA}/auth/logout`, {}, cookieA),
      slugA,
      deps,
    );
    expect(out.status).toBe(204);
    const hashA = h.m.tokens.hashToken(cookieA.split("=")[1]!);
    expect(await count("sessions", "token_hash = $1", [hashA])).toBe(0);
    await h.signIn(slugA, learnerA.email);
    expect(await count("sessions", "user_id = $1", [learnerA.user])).toBeGreaterThanOrEqual(2);
    const all = await h.m.link.handleLogoutAll(
      post(`/t/${slugB}/auth/logout-all`, {}, cookieB),
      slugB,
      deps,
    );
    expect(all.status).toBe(204);
    expect(await count("sessions", "user_id = $1", [learnerA.user])).toBe(0);
  });

  it("prunes expired rows on the next create, bounded at 100", async () => {
    const h = await harness();
    await owner.query(
      `insert into sessions (token_hash, tenant_id, membership_id, user_id, created_at, last_seen_at, expires_at, idle_expires_at)
       select encode(sha256(('old' || g)::bytea), 'hex'), $1, $2, $3,
         now() - interval '3 days', now() - interval '3 days', now() - interval '2 days', now() - interval '2 days'
       from generate_series(1, 150) g`,
      [tenantA, learnerA.membership, learnerA.user],
    );
    const old = () => count("sessions", "expires_at < now()");
    expect(await old()).toBe(150);
    // Issuing a link prunes one bounded batch of 100; creating the session prunes the next.
    await h.requestLink(slugA, learnerA.email);
    expect(await old()).toBe(50);
    expect((await h.verify(slugA, h.tokenFrom(h.sent.at(-1)!))).status).toBe(200);
    expect(await old()).toBe(0);
  });

  it("no-leak: console, reports and every column avoid the raw token, email and cookie", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) =>
      vi.spyOn(console, k),
    );
    const h = await harness();
    await h.requestLink(slugA, learnerA.email);
    const token = h.tokenFrom(h.sent.at(-1)!);
    const v = await h.verify(slugA, token);
    const cookieValue = h.cookieOf(v).split("=")[1]!;
    const logged = JSON.stringify([...spies.flatMap((s) => s.mock.calls), h.reports]);
    spies.forEach((s) => s.mockRestore());
    for (const secret of [token, cookieValue, learnerA.email]) expect(logged).not.toContain(secret);
    for (const t of ["sessions", "login_tokens"]) {
      const dump = JSON.stringify((await owner.query(`select row_to_json(x) from ${t} x`)).rows);
      for (const secret of [token, cookieValue]) expect(dump).not.toContain(secret);
    }
    const rows = await owner.query(
      "select token_hash from sessions union all select token_hash from login_tokens",
    );
    for (const r of rows.rows) expect(r.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
